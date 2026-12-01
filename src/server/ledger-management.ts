import {z} from 'zod';
import {singaporeDate,type Currency} from '../core.ts';
import {LedgerReads} from './ledger-reads.ts';
import {UnifiedEvidence} from './unified-evidence.ts';
import {archiveId,SegmentedArchives,verifyBackupZip} from './segments.ts';
import {HttpError} from './state.ts';
import {sha256,type Encryption} from './crypto.ts';
import {ledgerProjection,type IncrementalLedger} from './incremental.ts';
import type {LedgerStorage} from './ledger-storage.ts';
import type {Files} from './archive.ts';
import {replacement} from './ledger-replacement.ts';

const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const lifetime=10*60*1000;
const token=z.string().min(1).max(2048);
const targetSchema=z.strictObject({id:archiveId,digest:z.string().regex(/^[a-f0-9]{64}$/),expires:z.number().int()});
const permitSchema=z.strictObject({
  action:z.enum(['reset','restore']),revision:z.number().int().nonnegative(),recovery:archiveId,
  target:targetSchema.optional(),expires:z.number().int(),nonce:z.uuid(),owner:z.string()
});

export const prepareDataBody=z.strictObject({
  action:z.enum(['reset','restore']),recovery:archiveId,target:token.optional()
}).refine(command=>(command.action==='restore')===Boolean(command.target));
export const confirmDataBody=z.strictObject({permit:token,confirmation:z.literal('reset-ledger')});

export class LedgerManagement {
  private readonly storage;
  private readonly db;
  private readonly ledger;
  private readonly key;
  private readonly archives;
  private readonly files;
  private readonly owner;
  constructor(db:LedgerStorage,ledger:IncrementalLedger,key:Encryption,archives:SegmentedArchives|undefined,files:Files|undefined,owner:string) {
    this.storage=db;this.db=db.withSession('first-primary');this.ledger=ledger;this.key=key;this.archives=archives;this.files=files;this.owner=owner;
  }
  private async open<T extends {expires:number}>(schema:z.ZodType<T>,value:string,purpose:string) {
    let claim:T;
    try {claim=schema.parse(JSON.parse(decoder.decode(await this.key.open(token.parse(value),purpose))));}
    catch {throw new HttpError(422,'invalid_data_proof');}
    if(claim.expires<Date.now()) throw new HttpError(409,'data_proof_expired');
    return claim;
  }
  private seal(claim:unknown,purpose:string) {
    return this.key.seal(encoder.encode(JSON.stringify(claim)),purpose);
  }
  async verify(bytes:Uint8Array<ArrayBuffer>) {
    const restored=await verifyBackupZip(this.key,bytes);
    const {counts,createdAt,id}=restored;
    const proof=await this.seal({id,digest:await sha256(bytes),expires:Date.now()+lifetime},'data/verified');
    return {counts,createdAt,proof};
  }
  async prepare(input:z.infer<typeof prepareDataBody>) {
    if(!this.archives) throw new HttpError(503,'backup_unavailable');
    const target=input.target?await this.open(targetSchema,input.target,'data/verified'):undefined;
    const [head,recovery]=await Promise.all([this.ledger.assertReadable(),this.archives.status(input.recovery)]);
    if(!recovery.complete||recovery.revision!==head.revision||recovery.through!==head.sequence) {
      throw new HttpError(409,'recovery_backup_required');
    }
    const expires=Math.min(Date.now()+lifetime,target?.expires??Infinity);
    const permit=await this.seal({action:input.action,target,expires,revision:head.revision,recovery:input.recovery,
      nonce:crypto.randomUUID(),owner:this.owner},'data/authorize');
    return {permit,revision:head.revision,recovery:input.recovery};
  }
  async apply(action:'reset'|'restore',value:string,bytes?:Uint8Array<ArrayBuffer>) {
    if(!this.archives) throw new HttpError(503,'backup_unavailable');
    const permit=await this.open(permitSchema,value,'data/authorize');
    if(permit.owner!==this.owner||permit.action!==action) throw new HttpError(403,'invalid_data_proof');
    const receipt=()=>this.db.prepare('SELECT previous_revision FROM ledger_data_change WHERE id=?')
      .bind(permit.nonce).first<number>('previous_revision');
    const previous=await receipt();
    if(previous===null) {
      if((await this.ledger.assertReadable()).revision!==permit.revision) throw new HttpError(409,'data_revision_changed');
      if(!(await this.archives.status(permit.recovery)).complete) throw new HttpError(409,'recovery_backup_required');
    }
    let recovered:Awaited<ReturnType<typeof verifyBackupZip>>|undefined;
    if(action==='restore') {
      if(!bytes||!permit.target||await sha256(bytes)!==permit.target.digest) throw new HttpError(422,'backup_preview_changed');
      recovered=await verifyBackupZip(this.key,bytes);
      if(recovered.id!==permit.target.id) throw new HttpError(422,'backup_preview_changed');
    }
    const result=async()=>{
      const revision=permit.revision+1;
      if(!recovered) return {revision,recovery:permit.recovery};
      try {
        const view=await this.confirmRestored(revision,recovered);
        return {revision,recovery:permit.recovery,verified:true,view};
      } catch {
        // The replacement has committed. A failed read must not turn it into a new replacement attempt.
        return {revision,recovery:permit.recovery,verified:false};
      }
    };
    if(previous!==null) return result();
    const statements=await replacement(this.db,permit,recovered);
    for(const {expected,bytes} of recovered?.originals??[]) {
      if(!this.files) throw new HttpError(503,'storage_unavailable');
      await this.files.save(expected,bytes);
    }
    try {await this.db.batch(statements);}
    catch(error) {
      const prior=await receipt();
      if(prior!==null) return result();
      if((await this.ledger.head()).revision!==permit.revision) throw new HttpError(409,'data_revision_changed');
      throw error;
    }
    return result();
  }
  private async confirmRestored(revision:number,recovered:Awaited<ReturnType<typeof verifyBackupZip>>) {
    const month=singaporeDate().slice(0,7);
    const [view,state,count]=await Promise.all([
      this.ledger.overview(month),this.ledger.backupStart(),
      this.db.prepare('SELECT count(*) AS n FROM ledger_event').first<number>('n')
    ]);
    const {totals,months}=ledgerProjection(recovered.book,recovered.book.events);
    const expectedMonths=[...months].flatMap(([key,units])=>{
      const [period,currency,kind]=JSON.parse(key);
      return period===month?[{month:period,currency,kind,units:String(units)}]:[];
    });
    const equal=(left:unknown,right:unknown)=>JSON.stringify(left)===JSON.stringify(right);
    const ordered=<T>(rows:T[],key:(row:T)=>string)=>[...rows].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
    if(view.revision!==revision||state.revision!==revision||view.sequence!==recovered.through||count!==recovered.through||
      !equal(ordered(state.accounts,row=>row.id),ordered(recovered.book.accounts,row=>row.id))||
      !equal(state.evidence,recovered.snapshot.evidence)||
      !equal(state.legacy,recovered.snapshot.legacy)||
      !equal(state.originals??[],ordered(recovered.originals.map(row=>row.expected),row=>row.id))||
      !equal(view.balances,ordered([...totals].map(([account,units])=>({account,units:String(units)})),row=>row.account))||
      !equal(view.monthly,ordered(expectedMonths,row=>row.currency+'/'+row.kind))||
      (await this.ledger.assertReadable()).revision!==revision) throw new HttpError(409,'restore_check_incomplete');
    return view;
  }
  async confirmEmpty(revision:number,currency:Currency) {
    const today=singaporeDate(),month=today.slice(0,7),reads=new LedgerReads(this.storage,this.ledger);
    const [view,activity,documents,history,report,snapshots]=await Promise.all([
      this.ledger.overview(month),this.ledger.activity({limit:1}),new UnifiedEvidence(this.storage,this.ledger).workspace(),
      reads.wealthHistory(currency,'ALL',today),reads.report(month+'-01',today),reads.snapshots(currency)
    ]);
    if(view.revision!==revision||!view.emptyAfterReset||view.sequence||view.chart.length||view.balances.length||view.monthly.length||
       activity.events.length||documents.evidence.documents.length||documents.evidence.batches.length||documents.evidence.links.length||
       documents.originals.length||documents.exceptions.length||history.points.length||snapshots.length||
       report.revision!==revision||report.currencies.length||report.unclassified||report.categories.length||
       (await this.ledger.assertReadable()).revision!==revision) throw new HttpError(409,'empty_check_incomplete');
    return {view};
  }
}
