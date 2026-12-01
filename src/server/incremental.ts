import {packMetadata,unpackMetadata} from './evidence-metadata.ts';
import type {LedgerSession,LedgerStatement,LedgerStorage} from './ledger-storage.ts';
import {singaporeDate} from '../core.ts';
import {append,accountProfile,reversal,type Book,type JournalAccount,type JournalEvent} from '../finance/journal.ts';
import {z} from 'zod';
import {commandSchema,pageLimit,type FlowKind,type LedgerCommand,type LedgerPage,type LedgerView} from '../finance/incremental.ts';
import {bankSource,validateEvidence,type Evidence,type EvidenceDocument} from '../finance/evidence.ts';
import type {FileRecord} from './repository.ts';
import {flowValues} from '../finance/report.ts';
import {HttpError} from './state.ts';

type Head={revision:number;sequence:number;mode:'empty'|'active'|'restoring';restore_id:string|null;restore_part:number;restore_hash:string|null;restore_through:number|null;restore_chart_parts:number|null;restore_metadata:string};
type Receipt={revision:number;digest:string};
type Row={payload:string};
export type Move={id:string;hash:string;revision:number};
type Restore={id:string;part:number;hash:string;final:boolean};
const json=JSON.stringify;
const monthPattern=/^\d{4}-(0[1-9]|1[0-2])$/;
const key=(...values:string[])=>json(values);
function distinct<T>(values:T[]) {return [...new Set(values)];}
function parseRows<T>(rows:Row[]){return rows.map(row=>JSON.parse(row.payload) as T);}
function add(map:Map<string,bigint>,id:string,units:bigint) {map.set(id,(map.get(id)??0n)+units);}

export function ledgerProjection(book:Book,entries:JournalEvent[]) {
  const byAccount=new Map(book.accounts.map(account=>[account.id,account]));
  const byEvent=new Map(book.events.map(event=>[event.id,event]));
  const totals=new Map<string,bigint>(),days=new Map<string,bigint>(),months=new Map<string,bigint>();
  for(const event of entries) {
    const original=event.reverses?byEvent.get(event.reverses)!:event;
    const invested=event.postings.some(line=>byAccount.get(line.account)?.ownership?.purpose==='investment');
    for(const line of event.postings) {
      const units=BigInt(line.units),account=byAccount.get(line.account)!;
      add(totals,line.account,units);
      add(days,key(line.account,event.posted??''),units);
      if(!event.posted||original.kind==='exchange'||original.kind==='trade'||!['income','expense'].includes(account.role)) continue;
      const kind:FlowKind=invested||account.id.endsWith('/income/dividend')?'investment':account.role as 'income'|'expense';
      add(months,key(event.posted.slice(0,7),account.currency,kind),-units);
    }
  }
  const financial=flowValues(book.accounts,entries,book.events);
  return {byAccount,totals,days,months,financial};
}

export class IncrementalLedger {
  private readonly db:LedgerSession;
  constructor(database:LedgerStorage) {this.db=database.withSession('first-primary');}
  async head() {
    const result=await this.db.prepare('SELECT * FROM ledger_head').first<Head>();
    if(!result) throw new HttpError(503,'storage_unavailable');
    return result;
  }
  async isLegacy() {
    return (await this.db.prepare('SELECT revision FROM workspace').first<number>('revision')??0)>0;
  }
  async assertReadable() {
    const [head,legacy]=await Promise.all([this.head(),this.isLegacy()]);
    if(head.mode==='restoring') throw new HttpError(409,'restore_in_progress');
    if(legacy) throw new HttpError(409,'legacy_workspace');
    return head;
  }
  async overview(month:string):Promise<LedgerView> {
    if(!monthPattern.test(month)) throw new HttpError(400,'invalid_month');
    const [header,legacy,chart,balances,monthly]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT revision,sequence,mode FROM ledger_head'),
      this.db.prepare('SELECT revision FROM workspace'),
      this.db.prepare('SELECT payload FROM ledger_chart ORDER BY id'),
      this.db.prepare('SELECT account,units FROM ledger_total ORDER BY account'),
      this.db.prepare('SELECT month,currency,kind,units FROM ledger_month WHERE month=? ORDER BY currency,kind').bind(month)
    ]);
    const head=header.results[0] as Pick<Head,'revision'|'sequence'|'mode'>;
    if(head.mode==='restoring') throw new HttpError(409,'restore_in_progress');
    if(Number(legacy.results[0].revision)>0) throw new HttpError(409,'legacy_workspace');
    return {revision:head.revision,sequence:head.sequence,...(head.mode==='empty'&&head.revision>0?{emptyAfterReset:true as const}:{}),chart:parseRows(chart.results as Row[]),
      balances:balances.results as unknown as LedgerView['balances'],monthly:monthly.results as unknown as LedgerView['monthly']};
  }
  async activity(input:{before?:number;through?:number;account?:string;limit?:number}):Promise<LedgerPage> {
    const head=await this.assertReadable();
    const through=input.through??head.sequence;
    const before=input.before??through+1;
    const limit=input.limit??50;
    if(!Number.isSafeInteger(through)||through<0||through>head.sequence||
       !Number.isSafeInteger(before)||before<1||before>through+1||
       !Number.isInteger(limit)||limit<1||limit>pageLimit) throw new HttpError(400,'invalid_cursor');
    const statement=input.account===undefined
      ? this.db.prepare('SELECT seq,payload FROM ledger_event WHERE seq<=? AND seq<? ORDER BY seq DESC LIMIT ?').bind(through,before,limit+1)
      : this.db.prepare('SELECT e.seq,e.payload FROM ledger_line l JOIN ledger_event e ON e.seq=l.seq WHERE l.account=? AND l.seq<=? AND l.seq<? ORDER BY l.seq DESC LIMIT ?').bind(input.account,through,before,limit+1);
    const rows=(await statement.all<Row&{seq:number}>()).results;
    const page=rows.slice(0,limit);
    return {through,next:rows.length>limit?page.at(-1)!.seq:null,
      events:page.map(row=>({seq:row.seq,event:JSON.parse(row.payload) as JournalEvent}))};
  }
  async reconciliation(account:string,from:string,to:string) {
    const [header,legacy,chart,days]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT revision,mode FROM ledger_head'),
      this.db.prepare('SELECT revision FROM workspace'),
      this.db.prepare('SELECT id FROM ledger_chart WHERE id=?').bind(account),
      this.db.prepare('SELECT day,units FROM ledger_day WHERE account=? AND day<=? ORDER BY day LIMIT 37001').bind(account,to)
    ]);
    if(header.results[0].mode==='restoring'||Number(legacy.results[0].revision)>0) throw new HttpError(409,'workspace_unavailable');
    if(!chart.results.length) throw new HttpError(404,'account_missing');
    if(days.results.length>37000) throw new HttpError(413,'reconciliation_limit');
    let opening=0n,movement=0n;
    for(const row of days.results) {
      if(String(row.day)<from) opening+=BigInt(String(row.units));
      else movement+=BigInt(String(row.units));
    }
    return {revision:Number(header.results[0].revision),opening:String(opening),movement:String(movement),closing:String(opening+movement)};
  }
  async replay(move:Move) {
    const record=await this.db.prepare('SELECT revision,digest FROM ledger_receipt WHERE id=?').bind(move.id).first<Receipt>();
    if(!record) return null;
    if(record.digest!==move.hash || record.revision!==move.revision+1) throw new HttpError(409,'idempotency_conflict');
    return {revision:record.revision,replayed:true};
  }
  async commit(move:Move,input:unknown,restore?:Restore,extra?:{
    writes:LedgerStatement[]; legacy?:LedgerCommand; empty?:boolean
  }) {
    const existing=await this.replay(move);
    if(existing) return existing;
    const head=await this.head();
    if(extra?.empty&&(head.mode!=='empty'||head.revision!==0)) throw new HttpError(409,'migration_requires_empty_workspace');
    if(head.revision!==move.revision) throw new HttpError(409,'revision_conflict');
    if(restore ? head.mode!=='restoring'||head.restore_id!==restore.id||head.restore_part+1!==restore.part
      : head.mode==='restoring') throw new HttpError(409,'restore_conflict');
    if(head.mode==='empty' && await this.isLegacy()) throw new HttpError(409,'legacy_workspace');
    const parse=commandSchema.safeParse(input);
    if(!parse.success && !restore?.final && !extra) throw new HttpError(422,'invalid_command');
    const command=extra?.legacy??(parse.success?parse.data:{accounts:[],events:[]});
    const writes=command.accounts.length||command.events.length?await this.plan(command,head.sequence,Boolean(restore)):[];
    if(restore?.final) await this.verifyTransit();
    const statements=[this.db.prepare('INSERT INTO ledger_receipt VALUES(?,?,?,?)').bind(move.id,head.revision+1,move.hash,head.mode),
      ...writes,...(extra?.writes??[]),
      this.db.prepare("UPDATE ledger_head SET revision=revision+1,sequence=sequence+?,mode=?,restore_id=?,restore_part=?,restore_hash=?,restore_metadata=CASE WHEN ? THEN '{}' ELSE restore_metadata END")
        .bind(command.events.length,restore&&!restore.final?'restoring':'active',restore?.id??null,restore?.part??0,restore?.hash??null,restore?.final?1:0)];
    try {await this.db.batch(statements);}
    catch(error) {
      const replay=await this.replay(move);
      if(replay) return replay;
      const current=await this.head();
      if(current.revision!==move.revision||current.mode!==head.mode) throw new HttpError(409,'revision_conflict');
      if(error instanceof Error && /UNIQUE constraint failed/.test(error.message)) throw new HttpError(409,'duplicate_ledger_record');
      throw error;
    }
    return {revision:head.revision+1,replayed:false};
  }
  async account(id:string) {
    const row=await this.db.prepare('SELECT payload FROM ledger_chart WHERE id=?').bind(id).first<string>('payload');
    return row?JSON.parse(row) as JournalAccount:null;
  }
  async editAccount(move:Move,input:unknown) {
    const receipt=await this.replay(move);
    if(receipt) return receipt;
    const patch=z.strictObject({id:z.string().min(1).max(400),name:z.string().trim().min(1).max(80),profile:accountProfile}).safeParse(input);
    if(!patch.success) throw new HttpError(422,'invalid_account');
    const head=await this.assertReadable();
    if(head.revision!==move.revision) throw new HttpError(409,'revision_conflict');
    const prior=await this.account(patch.data.id);
    if(!prior) throw new HttpError(404,'not_found');
    const {profile,name}=patch.data;
    if(prior.profile?.deletedAt||profile.deletedAt) throw new HttpError(409,'account_deleted');
    if(!['asset','liability'].includes(prior.role)||prior.componentOf||prior.security||
       (profile.kind==='liability')!==(prior.role==='liability')||
       (prior.profile&&prior.profile.kind!==profile.kind)) throw new HttpError(422,'invalid_account');
    return this.commit(move,{},undefined,{writes:[this.db.prepare('UPDATE ledger_chart SET payload=? WHERE id=?')
      .bind(json({...prior,label:name,profile}),prior.id)]});
  }

  async deleteAccount(move:Move,id:string) {
    const receipt=await this.replay(move);
    if(receipt) return receipt;
    const prior=await this.account(id);
    if(!prior||!['asset','liability'].includes(prior.role)||prior.componentOf||prior.security||prior.profile?.deletedAt) {
      throw new HttpError(409,'invalid_account');
    }
    const balance=await this.db.prepare('SELECT units FROM ledger_total WHERE account=?').bind(id).first<string>('units');
    if(BigInt(balance??'0')!==0n) throw new HttpError(409,'account_has_balance');
    if(await this.db.prepare("SELECT id FROM ledger_chart WHERE payload->>'$.componentOf'=? OR payload->>'$.security.wallet'=? LIMIT 1").bind(id,id).first()) {
      throw new HttpError(409,'account_has_components');
    }
    const profile={kind:prior.role==='liability'?'liability':prior.ownership?.purpose==='investment'?'investment':'bank',
      ...prior.profile,archived:true,deletedAt:new Date().toISOString()};
    return this.commit(move,{},undefined,{writes:[this.db.prepare('UPDATE ledger_chart SET payload=? WHERE id=?')
      .bind(json({...prior,profile}),id)]});
  }
  async changeManualEntry(move:Move,id:string,input:{amount?:string;posted?:string;memo?:string}) {
    const receipt=await this.replay(move);
    if(receipt) return receipt;
    const raw=await this.db.prepare('SELECT payload FROM ledger_event WHERE id=?').bind(id).first<string>('payload');
    const original=raw?JSON.parse(raw) as JournalEvent:null;
    if(!original?.posted||!['income','expense','transfer'].includes(original.kind)||original.postings.length!==2||
       original.sourceKeys.length!==1||!original.sourceKeys[0].startsWith('manual/')) throw new HttpError(409,'entry_requires_evidence');
    if(await this.db.prepare('SELECT id FROM ledger_event WHERE reverses=?').bind(id).first()) throw new HttpError(409,'entry_already_corrected');
    const now=new Date().toISOString(),operationId=crypto.randomUUID();
    const events=[reversal(original,operationId,original.posted,now)];
    if(input.amount!==undefined) {
      const units=BigInt(input.amount);
      if(units<=0n||!input.posted||input.posted>singaporeDate()) throw new HttpError(422,'invalid_posting');
      const replacementId=crypto.randomUUID();
      events.push({...original,id:replacementId,revises:original.id,sourceKeys:['manual/'+replacementId],
        dates:undefined,posted:input.posted,recordedAt:now,memo:input.memo,
        postings:original.postings.map(line=>({...line,units:String(BigInt(line.units)<0n?-units:units)}))});
    }
    return this.commit(move,{accounts:[],events});
  }

  /** A backup fixes both the account chart and append-only sequence in one transaction. */
  async backupStart() {
    const [header,legacy,chart,evidence,metadata,files]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT * FROM ledger_head'),
      this.db.prepare('SELECT revision FROM workspace'),
      this.db.prepare('SELECT payload FROM ledger_chart ORDER BY id'),
      this.db.prepare('SELECT payload FROM ledger_evidence'),
      this.db.prepare('SELECT payload FROM ledger_legacy_metadata'),
      this.db.prepare('SELECT id,mime,size,stored_at FROM ledger_original ORDER BY id')
    ]);
    const head=header.results[0] as unknown as Head;
    if(head.mode==='restoring'||Number(legacy.results[0].revision)>0) throw new HttpError(409,'workspace_unavailable');
    const proof=await unpackMetadata(String(evidence.results[0].payload)) as Evidence;
    return {through:head.sequence,revision:head.revision,accounts:parseRows<JournalAccount>(chart.results as Row[]).sort((a,b)=>Number(Boolean(a.componentOf))-Number(Boolean(b.componentOf))),
      evidence:proof.documents.length||proof.marketHistory?.length||proof.watchlist!==undefined?proof:undefined,legacy:parseRows<unknown>(metadata.results as Row[])[0],
      originals:files.results.length?files.results as unknown as FileRecord[]:undefined};
  }
  restoredOriginal(record:FileRecord,revision:number) {
    return this.db.prepare('INSERT INTO ledger_original (id,mime,size,stored_at,revision) VALUES (?,?,?,?,?)')
      .bind(record.id,record.mime,record.size,record.stored_at,revision);
  }
  async restoredMetadata(evidence?:Evidence,legacy?:unknown) {
    const writes:LedgerStatement[]=[];
    if(evidence) {
      const ids=distinct([...evidence.links.map(link=>link.event),...evidence.batches.flatMap(batch=>batch.events),
        ...evidence.decisions.flatMap(decision=>decision.event?[decision.event]:[]),
        ...(evidence.transferReviews??[]).flatMap(item=>[...item.events,...item.legs.map(leg=>leg.event)])]);
      const rows=await this.db.prepare('SELECT payload FROM ledger_event WHERE id IN (SELECT value FROM json_each(?))')
        .bind(json(ids)).all<Row>();
      try {validateEvidence(evidence,{version:2,accounts:[],events:parseRows<JournalEvent>(rows.results)});}
      catch {throw new HttpError(422,'invalid_archive_evidence');}
      writes.push(this.db.prepare('UPDATE ledger_evidence SET payload=?').bind(await packMetadata(evidence)));
    }
    if(legacy) writes.push(this.db.prepare('INSERT INTO ledger_legacy_metadata VALUES(1,?)').bind(json(legacy)));
    return writes;
  }
  async currentBackup(revision:number) {
    return this.db.prepare('SELECT id FROM ledger_backup_index WHERE revision=? ORDER BY created_at DESC LIMIT 1')
      .bind(revision).first<string>('id');
  }
  async rememberBackup(id:string,revision:number,createdAt:string) {
    await this.db.prepare('INSERT INTO ledger_backup_index VALUES (?,?,?) ON CONFLICT(id) DO NOTHING').bind(id,revision,createdAt).all();
  }
  async assertSnapshot(revision:number) {
    const replacement=await this.db.prepare('SELECT previous_revision FROM ledger_data_change WHERE previous_revision>=? LIMIT 1').bind(revision).first();
    if(replacement) throw new HttpError(409,'backup_source_changed');
  }
  async backupEvents(after:number,through:number) {
    return parseRows<JournalEvent>((await this.db.prepare('SELECT payload FROM ledger_event WHERE seq>? AND seq<=? ORDER BY seq LIMIT ?')
      .bind(after,through,pageLimit).all<Row>()).results);
  }
  async startRestore(id:string,hash:string,through:number,chartParts:number,metadata='{}',revision=0) {
    const result=await this.db.prepare("UPDATE ledger_head SET mode='restoring',restore_id=?,restore_hash=?,restore_through=?,restore_chart_parts=?,restore_metadata=? WHERE mode='empty' AND revision=? AND (SELECT revision FROM workspace)=0 RETURNING revision")
      .bind(id,hash,through,chartParts,metadata,revision).first();
    if(!result) {
      const head=await this.head();
      if(head.mode!=='restoring'||head.restore_id!==id||head.restore_part===0&&head.restore_hash!==hash) throw new HttpError(409,'restore_requires_empty_workspace');
    }
    return this.head();
  }
  async matchingBook(evidence:Evidence,anchor?:EvidenceDocument):Promise<Book> {
    await this.assertReadable();
    const keys=distinct(evidence.documents.flatMap(doc=>doc.rows?.map(bankSource)??[]));
    const identities=distinct([...evidence.links.map(link=>link.event),
      ...evidence.batches.flatMap(batch=>batch.events),
      ...evidence.decisions.flatMap(item=>item.event?[item.event]:[]),
      ...(evidence.transferReviews??[]).flatMap(item=>[...item.events,...item.legs.map(leg=>leg.event)])]);
    const pending=new Set(evidence.batches.filter(batch=>batch.status==='pending').flatMap(batch=>batch.documents));
    const scopes=distinct(evidence.documents.flatMap(doc=>doc.rows?.filter(row=>row.review||pending.has(doc.id))
      .map(row=>json([row.account,row.posted,row.amount]))??[]));
    const selected=this.db.prepare(`WITH picked AS (
      SELECT value AS id FROM json_each(?)
      UNION SELECT s.event_id AS id FROM json_each(?) k JOIN ledger_source s ON s.id=k.value
      UNION SELECT e.id FROM json_each(?) k
        JOIN ledger_event e ON e.posted=k.value->>'$[1]'
        JOIN ledger_line l ON l.seq=e.seq AND l.account='account/'||(k.value->>'$[0]')
        WHERE e.payload->>'$.sourceKeys[0]' LIKE 'manual/%'
          AND EXISTS(SELECT 1 FROM json_each(e.payload,'$.postings') p
            WHERE p.value->>'$.account'=l.account AND p.value->>'$.units'=k.value->>'$[2]')
    ), context AS (
      SELECT id FROM picked
      UNION SELECT e.id FROM picked JOIN ledger_event e ON e.reverses=picked.id
      UNION SELECT e.reverses FROM picked JOIN ledger_event e ON e.id=picked.id WHERE e.reverses IS NOT NULL
    )
    SELECT e.seq,e.payload FROM context JOIN ledger_event e ON e.id=context.id ORDER BY e.seq`)
      .bind(json(identities),json(keys),json(scopes));
    const [chart,matching]=await this.db.batch<Row&{seq?:number}>([
      this.db.prepare('SELECT payload FROM ledger_chart ORDER BY id'),selected
    ]);
    const events=new Map(matching.results.map(row=>[row.seq!,row.payload]));
    if(anchor?.report) {
      // An opening anchor must see existing account history, including any unrelated manual postings.
      const rows=await this.db.prepare(`SELECT e.seq,e.payload FROM ledger_line l JOIN ledger_event e ON e.seq=l.seq
        WHERE l.account=? AND (e.posted IS NULL OR e.posted<=?) ORDER BY l.seq LIMIT ?`)
        .bind('account/'+anchor.report.account,anchor.report.to,(anchor.rows?.length??0)+1).all<Row&{seq:number}>();
      for(const row of rows.results) events.set(row.seq,row.payload);
    }
    return {version:2,accounts:parseRows<JournalAccount>(chart.results),
      events:[...events].sort(([a],[b])=>a-b).map(([,payload])=>JSON.parse(payload) as JournalEvent)};
  }
  async occupiedAccounts(ids:string[]) {
    const rows=await this.db.prepare(`SELECT DISTINCT a.value AS account FROM json_each(?) a
      WHERE EXISTS (SELECT 1 FROM ledger_line l WHERE l.account=a.value)`)
      .bind(json(ids)).all<{account:string}>();
    return new Set(rows.results.map(row=>row.account));
  }
  async evidenceBalances(documents:EvidenceDocument[]) {
    const ranges=documents.flatMap(doc=>doc.report?[{id:doc.id,account:'account/'+doc.report.account,
      currency:doc.report.currency,from:doc.report.from,to:doc.report.to}]:[]);
    return this.rangeBalances(ranges);
  }
  async rangeBalances(ranges:Array<{id:string;account:string;currency:JournalAccount['currency'];from:string;to:string}>) {
    const balances=new Map(ranges.map(item=>[item.id,{opening:0n,movement:0n,available:false,hasEarlier:false}]));
    if(!ranges.length) return balances;
    const rows=await this.db.prepare(`SELECT r.value->>'$.id' AS id,d.day,d.units FROM json_each(?) r
      JOIN ledger_chart c ON c.id=r.value->>'$.account' AND c.payload->>'$.currency'=r.value->>'$.currency'
      LEFT JOIN ledger_day d ON d.account=c.id AND d.day<=r.value->>'$.to' ORDER BY id,d.day`)
      .bind(json(ranges)).all<{id:string;day:string|null;units:string|null}>();
    const starts=new Map(ranges.map(item=>[item.id,item.from]));
    for(const row of rows.results) {
      const item=balances.get(row.id)!;item.available=true;
      if(row.day===null||row.units===null) continue;
      if(row.day<starts.get(row.id)!) {item.opening+=BigInt(row.units);item.hasEarlier=true;}
      else item.movement+=BigInt(row.units);
    }
    return balances;
  }
  private async transitDays(ids:string[]) {
    const rows=(await this.db.prepare('SELECT account,day,units FROM ledger_day WHERE account IN (SELECT value FROM json_each(?)) ORDER BY account,day LIMIT 10001')
      .bind(json(ids)).all<{account:string;day:string;units:string}>()).results;
    if(rows.length>10000) throw new HttpError(413,'transit_history_limit');
    return rows;
  }
  private checkTransit(ids:string[],rows:Array<{account:string;day:string;units:string}>) {
    const available=new Map(ids.map(id=>[id,0n]));
    for(const row of rows.sort((a,b)=>a.day<b.day?-1:a.day>b.day?1:0)) {
      const old=available.get(row.account);
      if(old===undefined) continue;
      const next=old+BigInt(row.units);
      if(next<0n) throw new HttpError(422,'unfunded_transit');
      available.set(row.account,next);
    }
  }
  private async verifyTransit() {
    const rows=await this.db.prepare("SELECT id FROM ledger_chart WHERE json_extract(payload,'$.role')='transit'").all<{id:string}>();
    const ids=rows.results.map(row=>row.id);
    if(ids.length) this.checkTransit(ids,await this.transitDays(ids));
  }
  private async plan(command:LedgerCommand,sequence:number,restoring:boolean):Promise<LedgerStatement[]> {
    const {accounts,events}=command;
    if(new Set(accounts.map(item=>item.id)).size!==accounts.length || new Set(events.map(item=>item.id)).size!==events.length) throw new HttpError(422,'duplicate_in_command');
    // Read only chart rows and reversal targets referenced by this command.
    const ids=distinct([...accounts.flatMap(item=>item.componentOf?[item.id,item.componentOf]:[item.id]),...events.flatMap(event=>event.postings.map(line=>line.account))]);
    const refs=distinct(events.flatMap(event=>[event.reverses,event.revises].filter((id):id is string=>id!==undefined)));
    const [priorChart,originals,reversals]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT payload FROM ledger_chart WHERE id IN (SELECT value FROM json_each(?)) OR id IN (SELECT json_extract(payload,\'$.componentOf\') FROM ledger_chart WHERE id IN (SELECT value FROM json_each(?)))').bind(json(ids),json(ids)),
      this.db.prepare('SELECT payload FROM ledger_event WHERE id IN (SELECT value FROM json_each(?))').bind(json(refs)),
      this.db.prepare('SELECT payload FROM ledger_event WHERE reverses IN (SELECT value FROM json_each(?))').bind(json(refs))
    ]);
    const chart=parseRows<JournalAccount>(priorChart.results as Row[]);
    const originalsById=new Map(parseRows<JournalEvent>(originals.results as Row[]).map(event=>[event.id,event]));
    const existingEvents=[...originalsById.values(),...parseRows<JournalEvent>(reversals.results as Row[]).filter(event=>!originalsById.has(event.id))];
    const priorIds=new Set(chart.map(account=>account.id));
    let book;
    try {
      const today=restoring?null:singaporeDate();
      if(!restoring) {
        const deleted=new Set(chart.filter(account=>Boolean(account.profile?.deletedAt)).map(account=>account.id));
        if(events.some(event=>event.postings.some(line=>deleted.has(line.account)))) throw new Error('account_deleted');
      }
      if(today&&events.some(event=>event.posted!==null && event.posted>today)) throw new Error('future_event');
      book=append({version:2,accounts:chart,events:existingEvents},accounts,events,false);
      if(book.events.length!==existingEvents.length+events.length) throw new Error('duplicate_event');
    } catch {throw new HttpError(422,'invalid_posting');}
    const inserted=book.accounts.filter(account=>!priorIds.has(account.id));
    const rows=book.events.slice(existingEvents.length).map((event,index)=>({seq:sequence+index+1,event}));
    if(!restoring && inserted.length) {
      const count=await this.db.prepare('SELECT count(*) AS n FROM ledger_chart').first<number>('n');
      if((count??0)+inserted.length>512) throw new HttpError(413,'account_limit');
    }
    const output:LedgerStatement[]=[];
    if(inserted.length) output.push(this.db.prepare("INSERT INTO ledger_chart SELECT value->>'$.id',value FROM json_each(?)").bind(json(inserted)));
    if(!rows.length) return output;
    const records=json(rows);
    output.push(
      this.db.prepare("INSERT INTO ledger_event SELECT value->>'$.seq',value->>'$.event.id',value->>'$.event.posted',value->>'$.event.reverses',value->'$.event' FROM json_each(?) ORDER BY key").bind(records),
      this.db.prepare("INSERT INTO ledger_source SELECT s.value,e.value->>'$.event.id' FROM json_each(?) e,json_each(e.value,'$.event.sourceKeys') s").bind(records),
      this.db.prepare("INSERT INTO ledger_line SELECT e.value->>'$.seq',p.value->>'$.account' FROM json_each(?) e,json_each(e.value,'$.event.postings') p").bind(records)
    );
    const {byAccount,totals,days,months,financial}=ledgerProjection(book,rows.map(row=>row.event));
    const financialKeys=financial.map(row=>[row.day,row.currency,row.kind,row.category]);
    const [oldTotals,oldDays,oldMonths,oldFinancial]=await this.db.batch<Record<string,unknown>>([
      this.db.prepare('SELECT account,units FROM ledger_total WHERE account IN (SELECT value FROM json_each(?))').bind(json([...totals.keys()])),
      this.db.prepare("SELECT t.account,t.day,t.units FROM json_each(?) j JOIN ledger_day t ON t.account=j.value->>0 AND t.day=j.value->>1").bind(json([...days.keys()].map(value=>JSON.parse(value)))),
      this.db.prepare("SELECT t.month,t.currency,t.kind,t.units FROM json_each(?) j JOIN ledger_month t ON t.month=j.value->>0 AND t.currency=j.value->>1 AND t.kind=j.value->>2").bind(json([...months.keys()].map(value=>JSON.parse(value)))),
      this.db.prepare("SELECT t.* FROM json_each(?) j JOIN ledger_report_day t ON (t.day,t.currency,t.kind,t.category)=(j.value->>0,j.value->>1,j.value->>2,j.value->>3)").bind(json(financialKeys))
    ]);
    const existingFinancial=new Map(oldFinancial.results.map(row=>[key(String(row.day),String(row.currency),String(row.kind),String(row.category)),BigInt(String(row.units))]));
    if(financial.length) output.push(this.db.prepare("INSERT INTO ledger_report_day SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?) WHERE true ON CONFLICT(day,currency,kind,category) DO UPDATE SET units=excluded.units")
      .bind(json(financial.map((row,index)=>[...financialKeys[index],
        String(BigInt(row.units)+(existingFinancial.get(json(financialKeys[index]))??0n))]))));

    for(const item of oldTotals.results) add(totals,String(item.account),BigInt(String(item.units)));
    for(const item of oldDays.results) add(days,key(String(item.account),String(item.day)),BigInt(String(item.units)));
    for(const item of oldMonths.results) add(months,key(String(item.month),String(item.currency),String(item.kind)),BigInt(String(item.units)));
    if(!restoring) {
      const transit=book.accounts.filter(account=>account.role==='transit'&&totals.has(account.id)).map(account=>account.id);
      if(transit.length) {
        const touched=new Set(days.keys());
        const history=await this.transitDays(transit);
        for(const row of history) if(!touched.has(key(row.account,row.day))) days.set(key(row.account,row.day),BigInt(row.units));
        this.checkTransit(transit,[...days].map(([id,units])=>{
          const [account,day]=JSON.parse(id) as [string,string];return {account,day,units:String(units)};
        }));
        // Only rows touched by this command belong in its write set.
        for(const id of days.keys()) if(!touched.has(id)) days.delete(id);
      }
    }
    for(const [id,units] of totals) {
      const account=byAccount.get(id)!;
      if((account.role==='liability' && units>0n)||(account.ownership?.purpose==='receivable' && units<0n)) throw new HttpError(422,'negative_debt');
    }
    output.push(
      this.db.prepare("INSERT INTO ledger_total SELECT value->>0,value->>1 FROM json_each(?) WHERE true ON CONFLICT(account) DO UPDATE SET units=excluded.units").bind(json([...totals].map(([id,units])=>[id,String(units)]))),
      this.db.prepare("INSERT INTO ledger_day SELECT value->>0,value->>1,value->>2 FROM json_each(?) WHERE true ON CONFLICT(account,day) DO UPDATE SET units=excluded.units").bind(json([...days].map(([id,units])=>[...JSON.parse(id),String(units)]))),
      this.db.prepare("INSERT INTO ledger_month SELECT value->>0,value->>1,value->>2,value->>3 FROM json_each(?) WHERE true ON CONFLICT(month,currency,kind) DO UPDATE SET units=excluded.units").bind(json([...months].map(([id,units])=>[...JSON.parse(id),String(units)])))
    );
    return output;
  }
}
