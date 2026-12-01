import {packMetadata,unpackMetadata} from './evidence-metadata.ts';
import {z} from 'zod';
import type {R2Bucket} from '@cloudflare/workers-types';
import {append,balancesOn,chartAccount,emptyBook,type Book} from '../finance/journal.ts';
import {commandSchema,pageLimit} from '../finance/incremental.ts';
import {base64,decode,Encryption,sha256} from './crypto.ts';
import {evidenceSchema,validateEvidence} from '../finance/evidence.ts';
import {legacySchema,originalRecord} from './unified-evidence.ts';
import type {FileRecord} from './repository.ts';
import type {IncrementalLedger} from './incremental.ts';
import {HttpError} from './state.ts';
import {maxUnifiedFileBytes,supportedFile} from './archive.ts';
import {readBackupZip,verificationZipLimit} from '../backup-zip.ts';

export const archiveId=z.string().regex(/^(?:[a-f0-9-]{36}|daily-\d{4}-\d{2}-\d{2})$/);
const index=z.number().int().nonnegative().max(100_000_000);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const header=z.strictObject({
  format:z.literal('aurum-segmented-1'),createdAt:z.iso.datetime(),revision:z.number().int().nonnegative().optional(),through:index,accounts:z.array(chartAccount).max(512),
  evidence:evidenceSchema.optional(),legacy:legacySchema.optional(),originals:z.array(originalRecord).max(10000).optional()
});
const segment=z.strictObject({
  part:index,previous:digest,after:index,command:commandSchema.nullable(),
  original:z.strictObject({record:originalRecord,bytes:z.string()}).optional()
});
const ascii=new TextEncoder();
const utf8=new TextDecoder('utf-8',{fatal:true});
export type SegmentCipher=Pick<Encryption,'open'|'seal'>;
type Writer={save(record:FileRecord,bytes:Uint8Array<ArrayBuffer>):Promise<void>};
type Originals=Writer&{read(record:FileRecord):Promise<Uint8Array<ArrayBuffer>>};
function metadata(snapshot:z.infer<typeof header>) {
  return {evidence:snapshot.evidence,legacy:snapshot.legacy,originals:snapshot.originals};
}
const keyFor=(id:string,part:number)=>'segmented/'+id+'/'+part+'.ae1';
export const maxSegmentBytes=8*1024*1024;
function counts(snapshot:z.infer<typeof header>) {
  const chart=Math.ceil(snapshot.accounts.length/pageLimit);
  const endEvents=chart+Math.ceil(snapshot.through/pageLimit);
  return {chart,endEvents,last:endEvents+(snapshot.originals?.length??0)+1};
}
async function open<T>(crypt:SegmentCipher,schema:z.ZodType<T>,id:string,part:number,raw:string):Promise<T> {
    try {
      return schema.parse(JSON.parse(utf8.decode(await crypt.open(raw,id+'/'+part))));
    } catch {throw new HttpError(422,'invalid_segment');}
  }
type Snapshot=z.infer<typeof header>;
async function openHeader(crypt:SegmentCipher,id:string,raw:string) {
  const snapshot=await open(crypt,header,id,0,raw);
  if(new Set(snapshot.accounts.map(item=>item.id)).size!==snapshot.accounts.length) throw new HttpError(422,'invalid_segment');
  const ids=new Set(snapshot.evidence?.documents.map(doc=>doc.id));
  if(snapshot.originals?.some(file=>!ids.has(file.id))||
     new Set(snapshot.originals?.map(file=>file.id)).size!==(snapshot.originals?.length??0)) throw new HttpError(422,'invalid_archive_evidence');
  return snapshot;
}

function checkPart(item:z.infer<typeof segment>,part:number,sequence:number,previous:string|null,
  chart:number,through:number,originalCount:number) {
  if(item.after!==sequence||item.previous!==previous||item.part!==part) throw new HttpError(409,'restore_sequence');
  const endEvents=chart+Math.ceil(through/pageLimit);
  const last=endEvents+originalCount+1;
  if(part>last||(part>endEvents)!==(item.command===null)||
     (part>endEvents&&part<last)!==Boolean(item.original)) throw new HttpError(422,'invalid_segment');
  if(item.command && (part<=chart ? item.command.events.length!==0||item.command.accounts.length===0
      : item.command.accounts.length!==0||item.command.events.length!==Math.min(pageLimit,through-sequence))) throw new HttpError(422,'invalid_segment');
  return {endEvents,last};
}

async function verifiedOriginal(original:NonNullable<z.infer<typeof segment>['original']>,expected:FileRecord|undefined) {
  if(!expected||JSON.stringify(expected)!==JSON.stringify(original.record)) throw new HttpError(422,'invalid_archive_evidence');
  let bytes:Uint8Array<ArrayBuffer>;
  try {bytes=decode(original.bytes);} catch {throw new HttpError(422,'invalid_original');}
  if(!supportedFile(bytes,expected.mime,maxUnifiedFileBytes)||bytes.length!==expected.size||
     await sha256(bytes)!==expected.id) throw new HttpError(422,'invalid_original');
  return {expected,bytes};
}

async function restorePreview(crypt:SegmentCipher,id:string,parts:Uint8Array[]) {
  const originals:Array<{expected:FileRecord;bytes:Uint8Array<ArrayBuffer>}>=[];
  let book:Book=emptyBook();
  const raw=utf8.decode(parts[0]);
  const snapshot=await openHeader(crypt,id,raw);
  const {chart,last}=counts(snapshot);
  if(snapshot.through>2048) throw new HttpError(413,'verification_limit');
  if(parts.length!==last+1) throw new HttpError(422,'invalid_zip');
  let previous=await sha256(ascii.encode(raw));
  for(let part=1;part<=last;part++) {
    const raw=utf8.decode(parts[part]);
    const item=await open(crypt,segment,id,part,raw);
    const {endEvents}=checkPart(item,part,book.events.length,previous,chart,snapshot.through,snapshot.originals?.length??0);
    if(item.command) {
      const command=item.command;
      if(part<=chart&&JSON.stringify(command.accounts)!==JSON.stringify(snapshot.accounts.slice((part-1)*pageLimit,part*pageLimit))) {
        throw new HttpError(422,'invalid_segment');
      }
      const next=append(book,command.accounts,command.events,false);
      if(next.events.length!==book.events.length+command.events.length) throw new HttpError(422,'invalid_segment');
      const balances=balancesOn(next);
      if(next.accounts.some(account=>account.role==='liability'&&(balances.get(account.id)??0n)>0n||
        account.ownership?.purpose==='receivable'&&(balances.get(account.id)??0n)<0n)) throw new HttpError(422,'invalid_segment');
      book=next;
    }
    if(item.original) originals.push(await verifiedOriginal(item.original,snapshot.originals?.[part-endEvents-1]));
    if(part<last) previous=await sha256(ascii.encode(raw));
  }
  append(book,[],[]); // Recompute and validate the final transit balance, as the persistent restorer does.
  if(snapshot.evidence) validateEvidence(snapshot.evidence,book);
  await packMetadata(metadata(snapshot));
  return {book,snapshot,originals,createdAt:snapshot.createdAt,revision:snapshot.revision,through:snapshot.through,
    counts:{accounts:book.accounts.filter(account=>!account.componentOf&&['asset','liability'].includes(account.role)).length,
      events:book.events.length,evidence:snapshot.evidence?.documents.length??0,originals:snapshot.originals?.length??0}};
}

export async function verifyBackupZip(crypt:SegmentCipher,bytes:Uint8Array) {
  try {
    const {id,parts}=readBackupZip(bytes,verificationZipLimit);
    return {id,...await restorePreview(crypt,id,parts)};
  } catch(error) {
    if(error instanceof HttpError&&error.status===413) throw error;
    throw new HttpError(422,'invalid_verification_backup');
  }
}

async function backupSnapshot(database:IncrementalLedger) {
  const snapshot=header.parse({format:'aurum-segmented-1',createdAt:new Date().toISOString(),...await database.backupStart()});
  await packMetadata(metadata(snapshot));
  return snapshot;
}

async function segmentData(database:IncrementalLedger,snapshot:Snapshot,part:number,previous:string,originals?:Pick<Originals,'read'>) {
  const {chart,endEvents}=counts(snapshot);
  const after=Math.max(0,(part-1-chart)*pageLimit);
  const command=part<=chart ? {accounts:snapshot.accounts.slice((part-1)*pageLimit,part*pageLimit),events:[]}
    : part>endEvents ? null : {accounts:[],events:await database.backupEvents(after,snapshot.through)};
  const record=snapshot.originals?.[part-endEvents-1];
  let original;
  if(record) {
    if(!originals) throw new HttpError(503,'original_store_unavailable');
    original={record,bytes:base64(await originals.read(record))};
  }
  if(command&&part>chart&&command.events.length!==Math.min(pageLimit,snapshot.through-after)) throw new HttpError(409,'backup_source_changed');
  return {part,previous,after:Math.min(after,snapshot.through),command,original};
}

async function sealSegment(crypt:SegmentCipher,id:string,part:number,payload:unknown) {
  const raw=await crypt.seal(ascii.encode(JSON.stringify(payload)),id+'/'+part);
  if(raw.length>maxSegmentBytes) throw new HttpError(413,'archive_limit');
  return raw;
}

export async function* backupSegments(database:IncrementalLedger,crypt:SegmentCipher,id:string,originals:Pick<Originals,'read'>) {
  const snapshot=await backupSnapshot(database);
  let raw=await sealSegment(crypt,id,0,snapshot);
  yield {part:0,raw};
  for(let part=1;part<=counts(snapshot).last;part++) {
    const previous=await sha256(ascii.encode(raw));
    raw=await sealSegment(crypt,id,part,await segmentData(database,snapshot,part,previous,originals));
    yield {part,raw};
  }
}

export class SegmentedArchives {
  private readonly database:IncrementalLedger;
  private readonly bucket:R2Bucket;
  private readonly crypt:SegmentCipher;
  private readonly originals?:Originals;
  constructor(database:IncrementalLedger,bucket:R2Bucket,crypt:SegmentCipher,originals?:Originals) {
    this.database=database;this.bucket=bucket;this.crypt=crypt;this.originals=originals;
  }
  async download(id:string,part:number) {
    const blob=await this.bucket.get(keyFor(id,part));
    if(!blob) throw new HttpError(404,'segment_missing');
    return blob;
  }
  private async text(id:string,part:number) {
    const blob=await this.download(id,part);
    if(blob.size>maxSegmentBytes) throw new HttpError(422,'archive_limit');
    return blob.text();
  }
  private async save(id:string,part:number,payload:unknown) {
    const raw=await sealSegment(this.crypt,id,part,payload);
    await this.bucket.put(keyFor(id,part),raw,{onlyIf:{etagDoesNotMatch:'*'}});
  }
  async start(id:string) {
    if(!await this.bucket.head(keyFor(id,0))) {
      await this.save(id,0,await backupSnapshot(this.database));
    }
    return this.status(id);
  }
  async status(id:string) {
    const state=await open(this.crypt,header,id,0,await this.text(id,0));
    const last=counts(state).last;
    return {id,createdAt:state.createdAt,parts:last+1,through:state.through,revision:state.revision,complete:Boolean(await this.bucket.head(keyFor(id,last)))};
  }
  async writePart(id:string,part:number) {
    const snapshot=await open(this.crypt,header,id,0,await this.text(id,0));
    const {last}=counts(snapshot);
    if(!Number.isSafeInteger(part)||part<1||part>last) throw new HttpError(400,'invalid_segment_index');
    if(!await this.bucket.head(keyFor(id,part))) {
      if(snapshot.revision!==undefined) await this.database.assertSnapshot(snapshot.revision);
      const previous=await sha256(ascii.encode(await this.text(id,part-1)));
      const data=await segmentData(this.database,snapshot,part,previous,this.originals);
      if(snapshot.revision!==undefined) await this.database.assertSnapshot(snapshot.revision);
      await this.save(id,part,data);
    }
    if(part===last&&snapshot.revision!==undefined) await this.database.rememberBackup(id,snapshot.revision,snapshot.createdAt);
    return {part,complete:part===last};
  }
  async history(cursor?:string) {
    const list=await this.bucket.list({prefix:'segmented/',delimiter:'/',limit:12,cursor});
    const entries=await Promise.all(list.delimitedPrefixes.flatMap(prefix=>{
      const id=prefix.slice('segmented/'.length,-1);
      return archiveId.safeParse(id).success?[this.status(id).catch(()=>null)]:[];
    }));
    return {entries:entries.flatMap(item=>item?[item]:[]).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)),
      cursor:list.truncated?list.cursor:null};
  }
  restoreHeader(id:string,raw:string,revision=0) {return new SegmentedRestorer(this.database,this.crypt,this.originals).restoreHeader(id,raw,revision);}
  restorePart(id:string,part:number,raw:string,revision:number) {return new SegmentedRestorer(this.database,this.crypt,this.originals).restorePart(id,part,raw,revision);}
  async tick(day:string) {
    const id='daily-'+day;
    const latest='segmented/last-complete';
    if(!await this.bucket.head(keyFor(id,0))) {
      const previous=await this.bucket.get(latest);
      if(previous) {
        const known=z.strictObject({id:archiveId,revision:z.number().int().nonnegative()}).safeParse(JSON.parse(await previous.text()));
        const head=await this.database.assertReadable();
        if(known.success&&known.data.revision===head.revision) {
          const status=await this.status(known.data.id).catch(error=>{
            if(error instanceof HttpError&&error.status===404) return null;
            throw error;
          });
          if(status?.complete&&status.revision===head.revision) return;
        }
      }
    }
    const {parts,revision}=await this.start(id);
    const pointer='segmented/'+id+'/next';
    const raw=await this.bucket.get(pointer);
    const next=raw?Number(await raw.text()):1;
    if(next<parts) {
      const part=await this.writePart(id,next);
      await this.bucket.put(pointer,String(next+1),{onlyIf:raw?{etagMatches:raw.etag}:{etagDoesNotMatch:'*'}});
      if(!part.complete) return;
    }
    if(revision===undefined) return;
    const previous=await this.bucket.get(latest);
    const known=previous?JSON.parse(await previous.text()) as {revision?:number}:null;
    if((known?.revision??-1)>revision) return;
    await this.bucket.put(latest,JSON.stringify({id,revision}),
      {onlyIf:previous?{etagMatches:previous.etag}:{etagDoesNotMatch:'*'}});
  }
}

export class SegmentedRestorer {
  private readonly database:IncrementalLedger;
  private readonly crypt:SegmentCipher;
  private readonly originals?:Writer;
  constructor(database:IncrementalLedger,crypt:SegmentCipher,originals?:Writer) {
    this.database=database;this.crypt=crypt;this.originals=originals;
  }
  async restoreHeader(id:string,raw:string,revision=0) {
    const snapshot=await openHeader(this.crypt,id,raw);
    const head=await this.database.startRestore(id,await sha256(ascii.encode(raw)),snapshot.through,counts(snapshot).chart,
      await packMetadata({...metadata(snapshot),accounts:snapshot.accounts}),revision);
    return {revision:head.revision,part:head.restore_part,parts:counts(snapshot).last+1};
  }
  async restorePart(id:string,part:number,raw:string,revision:number) {
    if(!Number.isSafeInteger(part)||part<1) throw new HttpError(400,'invalid_segment_index');
    const item=await open(this.crypt,segment,id,part,raw);
    const hash=await sha256(ascii.encode(raw));
    const move={id:'restore/'+id+'/'+part,hash,revision};
    const state=await this.database.head();
    // A response can be lost after a segment commits, including the final segment.
    if(state.revision>revision) {
      const prior=await this.database.replay(move);
      if(prior) return prior;
    }
    if(state.mode!=='restoring'||state.restore_id!==id||state.restore_part+1!==part) throw new HttpError(409,'restore_sequence');
    const through=state.restore_through!,chart=state.restore_chart_parts!;
    const {originals,evidence,legacy,accounts}=await unpackMetadata(state.restore_metadata) as Partial<Pick<Snapshot,'originals'|'evidence'|'legacy'|'accounts'>>;
    const {endEvents,last}=checkPart(item,part,state.sequence,state.restore_hash,chart,through,originals?.length??0);
    if(accounts&&part<=chart&&JSON.stringify(item.command?.accounts)!==JSON.stringify(accounts.slice((part-1)*pageLimit,part*pageLimit))) {
      throw new HttpError(422,'invalid_segment');
    }
    const writes=part===last?await this.database.restoredMetadata(evidence,legacy):[];
    if(item.original) {
      if(!this.originals) throw new HttpError(422,'invalid_archive_evidence');
      const {expected,bytes}=await verifiedOriginal(item.original,originals?.[part-endEvents-1]);
      await this.originals.save(expected,bytes);
      writes.push(this.database.restoredOriginal(expected,revision+1));
    }
    return this.database.commit(move,item.command??{accounts:[],events:[]},{id,part,hash,final:part===last},{writes});
  }
}
