import type {D1Database,D1DatabaseSession,D1PreparedStatement} from '@cloudflare/workers-types';
import type {State} from '../store.ts';
import {enforceTransition,HttpError} from './state.ts';
export interface Revision {revision:number;state:State}
export interface FileRecord {id:string;mime:string;size:number;stored_at:string}
export interface Commit {key:string;digest:string;base:number;state:State;fresh?:boolean;files?:FileRecord[]}
export interface Repository {
  read():Promise<Revision>;
  commit(command:Commit):Promise<{revision:number;replayed:boolean}>;
  file(id:string):Promise<FileRecord|null>;
  attach(file:FileRecord):Promise<void>;
  archive():Promise<{revision:number;state:State;files:FileRecord[]}>;
  throttle(slot:string,limit:number):Promise<void>;
}
export class D1Repository implements Repository {
  private db:D1DatabaseSession;
  constructor(db:D1Database) {this.db=db.withSession('first-primary');}
  async read():Promise<Revision> {
    const result=await this.db.prepare('SELECT revision,payload FROM workspace WHERE singleton=1').first<{revision:number;payload:string}>();
    if (!result) throw new HttpError(503,'unavailable');
    return {revision:result.revision,state:JSON.parse(result.payload)};
  }
  private async receipt(key:string,digest:string) {
    const prior=await this.db.prepare('SELECT previous_revision,digest FROM operation WHERE id=?').bind(key).first<{previous_revision:number;digest:string}>();
    if (!prior) return null;
    if (prior.digest!==digest) throw new HttpError(409,'idempotency_conflict');
    return {revision:prior.previous_revision+1,replayed:true};
  }
  async commit(command:Commit) {
    const {key,digest,base,state}=command;
    const existing=await this.receipt(key,digest);
    if (existing) return existing;
    const prior=await this.read();
    if (prior.revision!==base || (command.fresh && prior.revision!==0)) throw new HttpError(409,'revision_conflict');
    enforceTransition(prior.state,state);
    const chart=state.journal!.accounts.slice(prior.state.journal!.accounts.length);
    const events=state.journal!.events.slice(prior.state.journal!.events.length);
    const docs=(state.evidence?.documents??[]).slice(prior.state.evidence?.documents.length??0);
    const links=(state.evidence?.links??[]).slice(prior.state.evidence?.links.length??0);
    const operation:D1PreparedStatement[]=[
      this.db.prepare('INSERT INTO operation (id,previous_revision,digest) VALUES (?,?,?)').bind(key,base,digest)
    ];
    if(chart.length) operation.push(this.db.prepare(
      "INSERT INTO chart SELECT value->>'$.id', value->>'$.currency', value FROM json_each(?)"
    ).bind(JSON.stringify(chart)));
    if(events.length) {
      const json=JSON.stringify(events);
      operation.push(
        this.db.prepare("INSERT INTO event SELECT value->>'$.id', value->>'$.posted', value->>'$.reverses', value FROM json_each(?) ORDER BY key").bind(json),
        this.db.prepare("INSERT INTO posting SELECT e.value->>'$.id', p.value->>'$.account', p.value->>'$.units' FROM json_each(?) e, json_each(e.value,'$.postings') p").bind(json),
        this.db.prepare("INSERT INTO event_source SELECT s.value,e.value->>'$.id' FROM json_each(?) e, json_each(e.value,'$.sourceKeys') s").bind(json)
      );
    }
    if(docs.length) operation.push(this.db.prepare("INSERT INTO evidence_document SELECT value->>'$.id',value FROM json_each(?)").bind(JSON.stringify(docs)));
    if(links.length) operation.push(this.db.prepare(
      "INSERT INTO evidence_relation SELECT value->>'$.document',value->>'$.locator',value->>'$.event' FROM json_each(?)"
    ).bind(JSON.stringify(links)));
    if(command.files?.length) operation.push(this.db.prepare(
      "INSERT INTO stored_file SELECT value->>'$.id',value->>'$.mime',value->>'$.size',value->>'$.stored_at' FROM json_each(?)"
    ).bind(JSON.stringify(command.files)));
    operation.push(this.db.prepare('UPDATE workspace SET revision=revision+1,payload=? WHERE singleton=1').bind(JSON.stringify(state)));
    try {await this.db.batch(operation);}
    catch (error) {
      const replay=await this.receipt(key,digest);
      if(replay) return replay;
      if((await this.read()).revision!==base) throw new HttpError(409,'revision_conflict');
      throw error;
    }
    return {revision:base+1,replayed:false};
  }
  file(id:string) {return this.db.prepare('SELECT * FROM stored_file WHERE id=?').bind(id).first<FileRecord>();}
  async attach(file:FileRecord) {
    await this.db.prepare("INSERT INTO stored_file (id,mime,size,stored_at) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING")
      .bind(file.id,file.mime,file.size,file.stored_at).run();
  }
  async archive() {
    const [workspace,files]=await this.db.batch([
      this.db.prepare('SELECT revision,payload FROM workspace WHERE singleton=1'),
      this.db.prepare('SELECT id,mime,size,stored_at FROM stored_file ORDER BY id')
    ]);
    const state=workspace.results[0] as {revision:number;payload:string};
    return {revision:Number(state.revision),state:JSON.parse(String(state.payload)),files:files.results as unknown as FileRecord[]};
  }
  async throttle(slot:string,limit:number) {
    // A bounded slot table avoids write amplification from retaining historic counters.
    const now=Math.floor(Date.now()/60000);
    const key=slot+':'+now;
    const [hit]=await this.db.batch<{hits:number}>([
      this.db.prepare('INSERT INTO throttle VALUES (?,1) ON CONFLICT(slot) DO UPDATE SET hits=hits+1 RETURNING hits').bind(key),
      this.db.prepare("DELETE FROM throttle WHERE CAST(substr(slot,instr(slot,':')+1) AS INTEGER) < ?").bind(now-2)
    ]);
    if (hit.results[0].hits>limit) throw new HttpError(429,'rate_limit');
  }
}
