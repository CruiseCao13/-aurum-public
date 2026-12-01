import {z} from 'zod';
import type {R2Bucket} from '@cloudflare/workers-types';
import {base64,decode,Encryption,sha256} from './crypto.ts';
import {maxEvidenceFile} from '../finance/evidence.ts';
import {HttpError,validateState} from './state.ts';
import type {FileRecord,Repository} from './repository.ts';

export const maxFileBytes=256*1024;
export const maxArchiveBytes=12*1024*1024;
const maxArchivePlain=8*1024*1024;
const utf8=new TextEncoder();
const text=new TextDecoder('utf-8',{fatal:true});
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const type=z.enum(['application/pdf','image/png','image/jpeg']);
const archiveSchema=z.strictObject({
  format:z.literal('aurum-portable-1'), createdAt:z.iso.datetime(),
  revision:z.number().int().nonnegative(),stateDigest:digest,state:z.unknown(),
  files:z.array(z.strictObject({id:digest,mime:type,size:z.number().int().positive().max(maxFileBytes),
    stored_at:z.iso.datetime(),bytes:z.string()})).max(1024)
});

export const maxUnifiedFileBytes=maxEvidenceFile;
export function supportedFile(bytes:Uint8Array,mime:string,limit=maxFileBytes) {
  if (!bytes.length || bytes.length>limit) return false;
  const signature=(values:number[])=>values.every((value,index)=>bytes[index]===value);
  if(mime==='application/pdf')return signature([37,80,68,70,45]);
  if(mime==='image/png')return signature([137,80,78,71,13,10,26,10]);
  if(limit>maxFileBytes && ['text/csv','application/json'].includes(mime)) {
    try {return !text.decode(bytes).includes(String.fromCharCode(0));}
    catch {return false;}
  }
  return mime==='image/jpeg' && signature([255,216,255]);
}
export interface OriginalFiles {
  save(file:FileRecord,bytes:Uint8Array<ArrayBuffer>):Promise<void>;
  read(file:FileRecord):Promise<Uint8Array<ArrayBuffer>>;
}

export class Files implements OriginalFiles {
  private readonly bucket:R2Bucket;
  private readonly encryption:Encryption;
  private readonly limit:number;
  constructor(bucket:R2Bucket,encryption:Encryption,limit=maxFileBytes) {
    this.bucket=bucket;this.encryption=encryption;this.limit=limit;
  }
  async save(file:FileRecord,bytes:Uint8Array<ArrayBuffer>) {
    if(bytes.length!==file.size || !supportedFile(bytes,file.mime,this.limit) || await sha256(bytes)!==file.id) throw new HttpError(422,'invalid_file');
    const object='files/'+file.id;
    const sealed=await this.encryption.seal(bytes,file.id).catch(()=>{throw new HttpError(503,'encryption_unavailable','crypto_encrypt_failed');});
    const saved=await this.bucket.put(object,sealed,{onlyIf:{etagDoesNotMatch:'*'}}).catch(()=>{throw new HttpError(503,'r2_put_failed');});
    if(!saved) await this.read(file);
  }
  async read(file:FileRecord) {
    const object=await this.bucket.get('files/'+file.id).catch(()=>{throw new HttpError(503,'r2_get_failed');});
    if(!object) throw new Error('missing_file');
    const bytes=await this.encryption.open(await object.text(),file.id);
    if(file.size!==bytes.length || await sha256(bytes)!==file.id || !supportedFile(bytes,file.mime,this.limit)) throw new Error('invalid_integrity');
    return bytes;
  }
}
export async function exportArchive(repository:Repository,files:Files,key:Encryption) {
  const snapshot=await repository.archive();
  const state=JSON.stringify(snapshot.state);
  if(utf8.encode(state).length+snapshot.files.reduce((sum,file)=>sum+Math.ceil(file.size/3)*4,0)>maxArchivePlain) {
    throw new HttpError(413,'archive_limit');
  }
  const archive={format:'aurum-portable-1' as const, createdAt:new Date().toISOString(), revision:snapshot.revision,
    stateDigest:await sha256(utf8.encode(state)),state:snapshot.state,files:[] as Array<FileRecord&{bytes:string}>};
  for(const file of snapshot.files) archive.files.push({...file,bytes:base64(await files.read(file))});
  const encoded=utf8.encode(JSON.stringify(archive));
  if(encoded.length>maxArchivePlain) throw new HttpError(413,'archive_limit');
  return key.seal(encoded,'portable');
}
export async function openArchive(raw:string,key:Encryption) {
  try {
    const plain=await key.open(raw,'portable');
    if(plain.length>maxArchivePlain) throw new Error();
    const archive=archiveSchema.parse(JSON.parse(text.decode(plain)));
    if(archive.stateDigest!==await sha256(utf8.encode(JSON.stringify(archive.state)))) throw new Error();
    const state=validateState(archive.state,false);
    const docs=new Set(state.evidence?.documents.map(doc=>doc.id));
    const seen=new Set<string>();
    const files=[];
    for(const {bytes:encoded,...file} of archive.files) {
      const bytes=decode(encoded);
      if(!docs.has(file.id) || seen.has(file.id) || !supportedFile(bytes,file.mime) ||
        bytes.length!==file.size || await sha256(bytes)!==file.id) throw new Error();
      files.push({file,bytes});
      seen.add(file.id);
    }
    return {state,files,manifest:{format:archive.format,createdAt:archive.createdAt,revision:archive.revision,
      stateDigest:archive.stateDigest,files:files.map(item=>item.file)}};
  } catch {throw new HttpError(422,'invalid_archive');}
}
