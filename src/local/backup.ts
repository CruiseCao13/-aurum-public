import {z} from 'zod';
import {append,bookSchema,emptyBook} from '../finance/journal.ts';
import {cleanStatement} from '../finance/history.ts';
import {emptyEvidence,evidenceSchema,validateEvidence} from '../finance/evidence.ts';
import {base64,decode,sha256} from '../server/crypto.ts';
import {maxUnifiedFileBytes,supportedFile} from '../server/archive.ts';
import type {FileRecord} from '../server/repository.ts';
import {legacySchema,originalRecord} from '../server/unified-evidence.ts';
import {localKey,newSalt,openLocal,sealLocal} from './crypto.ts';

const header='AURUM-LOCAL-1\n';
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
const magic=encoder.encode(header);
export const localBackupLimit=64*1024*1024;
const packet=z.strictObject({version:z.literal(1),createdAt:z.iso.datetime(),book:bookSchema,
  evidence:evidenceSchema,legacy:legacySchema.optional(),files:z.array(z.strictObject({...originalRecord.shape,bytes:z.string()})).max(10_000)});
export type LocalPacket=z.infer<typeof packet>;

export async function encryptBackup(packet:LocalPacket,password:string) {
  const plain=encoder.encode(JSON.stringify(packet));
  if(plain.length+magic.length+44>localBackupLimit) throw new Error('local_backup_size');
  const salt=newSalt(), key=await localKey(password,salt);
  const {nonce,ciphertext}=await sealLocal(key,plain,header);
  return new Blob([magic,salt,nonce,ciphertext],{type:'application/octet-stream'});
}

export async function decryptBackup(file:Blob,password:string) {
  if(file.size>localBackupLimit||file.size<magic.length+44) throw new Error('local_backup_size');
  const data=new Uint8Array(await file.arrayBuffer());
  if(magic.some((value,index)=>data[index]!==value)) throw new Error('local_backup_format');
  const salt=data.slice(magic.length,magic.length+16);
  const nonce=data.slice(magic.length+16,magic.length+28);
  const key=await localKey(password,salt);
  return readPacket(JSON.parse(decoder.decode(await openLocal(key,{nonce,ciphertext:data.slice(magic.length+28).buffer},header))));
}

export function localPacket(book:LocalPacket['book'],evidence:LocalPacket['evidence']=emptyEvidence(),legacy?:LocalPacket['legacy']) {
  return {version:1 as const,createdAt:new Date().toISOString(),book,evidence,legacy,files:[] as LocalPacket['files']};
}

export async function readPacket(raw:unknown) {
  const data=packet.parse(raw);
  if(new Set(data.book.accounts.map(account=>account.id)).size!==data.book.accounts.length||
    new Set(data.book.events.map(event=>event.id)).size!==data.book.events.length) throw new Error('local_backup_data');
  append(emptyBook(),data.book.accounts,data.book.events);
  validateEvidence(data.evidence,data.book);
  if(data.evidence.documents.some(doc=>doc.extraction==='ocr'&&!cleanStatement(doc))) throw new Error('local_backup_data');
  const seen=new Set<string>(),documents=new Set(data.evidence.documents.map(doc=>doc.id));
  const originals=[];
  for(const {bytes:encoded,...record} of data.files) {
    if(seen.has(record.id)||!documents.has(record.id)||encoded.length>Math.ceil(record.size/3)*4) throw new Error('local_backup_original');
    const bytes=decode(encoded);
    if(record.size!==bytes.length||!supportedFile(bytes,record.mime,maxUnifiedFileBytes)||await sha256(bytes)!==record.id) {
      throw new Error('local_backup_original');
    }
    seen.add(record.id);originals.push({file:record,bytes});
  }
  return {data,originals};
}

export function packOriginal(file:FileRecord,bytes:Uint8Array) {
  return {...originalRecord.parse(file),bytes:base64(bytes)};
}
