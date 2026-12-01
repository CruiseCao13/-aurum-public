import {BlobReader,BlobWriter,TextReader,Uint8ArrayWriter,ZipReader,ZipWriter,type FileEntry} from '@zip.js/zip.js/index-native.js';
import {z} from 'zod';
import {base64,decode,Encryption} from '../server/crypto.ts';
import {archiveId,backupSegments,maxSegmentBytes,SegmentedRestorer,type SegmentCipher} from '../server/segments.ts';
import type {OriginalFiles} from '../server/archive.ts';
import type {IncrementalLedger} from '../server/incremental.ts';
import {localKey,newSalt,openLocal,sealLocal} from './crypto.ts';

export const segmentedArchiveLimit=2*1024*1024*1024;
const maxEntries=12_000;
const options={useWebWorkers:false};
const stamp='aurum-local-segments.json';
const descriptor=z.strictObject({version:z.literal(1),id:archiveId,salt:z.string().length(24)});
const envelope=z.strictObject({nonce:z.string().length(16),data:z.string()});
const text=new TextDecoder('utf-8',{fatal:true});
const partPattern=/^([^/]+)\/(0|[1-9]\d{0,8})\.ae1$/;

async function passwordCipher(phrase:string,salt:Uint8Array<ArrayBuffer>):Promise<SegmentCipher> {
  const key=await localKey(phrase,salt);
  const aad=(id:string)=>'aurum/local-backup/1/'+id;
  return {
    async seal(bytes,id) {
      const {nonce,ciphertext}=await sealLocal(key,bytes,aad(id));
      return JSON.stringify({nonce:base64(nonce),data:base64(new Uint8Array(ciphertext))});
    },
    async open(raw,id) {
      const {nonce,data}=envelope.parse(JSON.parse(raw));
      return openLocal(key,{nonce:decode(nonce),ciphertext:decode(data).buffer},aad(id));
    }
  };
}

function workerCipher(phrase:string,first:string) {
  const key=phrase.trim();
  const kid=z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/).parse(JSON.parse(first)?.kid);
  return new Encryption('backup',kid,key.startsWith('{')?key:JSON.stringify({[kid]:key}));
}

async function streamTarget(id:string) {
  if(typeof navigator==='undefined'||!navigator.storage?.getDirectory) return undefined;
  try {
    const root=await navigator.storage.getDirectory();
    const folder=await root.getDirectoryHandle('aurum-encrypted-downloads',{create:true});
    const expires=Date.now()-7*86400000;
    const entries=folder as FileSystemDirectoryHandle&{keys?:()=>AsyncIterable<string>};
    if(entries.keys) for await(const name of entries.keys()) {
      const time=Number(name.split('-')[0]);
      if(Number.isFinite(time)&&time<expires) await folder.removeEntry(name).catch(()=>{});
    }
    const name=Date.now()+'-'+id+'.zip';
    const file=await folder.getFileHandle(name,{create:true});
    if(!file.createWritable) {await folder.removeEntry(name);return undefined;}
    const writable=await file.createWritable();
    return {file,writable,discard:()=>folder.removeEntry(name)};
  } catch {return undefined;}
}

export async function exportSegmented(ledger:IncrementalLedger,files:Pick<OriginalFiles,'read'>,phrase:string) {
  const salt=newSalt(),id=crypto.randomUUID(),cipher=await passwordCipher(phrase,salt);
  const target=await streamTarget(id);
  const writer=new ZipWriter(target?.writable??new BlobWriter('application/zip'),options);
  let length=0;
  try {
    const manifest={version:1,id,salt:base64(salt)};
    await writer.add(stamp,new TextReader(JSON.stringify(manifest)),{...options,level:0});
    for await(const {part,raw} of backupSegments(ledger,cipher,id,files)) {
      length+=raw.length;
      if(part>=maxEntries-1||length>segmentedArchiveLimit-2*1024*1024) throw new Error('archive_limit');
      await writer.add(id+'/'+part+'.ae1',new TextReader(raw),{...options,level:0});
    }
    const output=await writer.close();
    return target?await target.file.getFile():output as Blob;
  } catch(error) {
    if(target) {
      await target.writable.abort().catch(()=>{});
      await target.discard().catch(()=>{});
    } else await writer.close().catch(()=>{});
    throw error;
  }
}

async function read(entry:FileEntry) {
  const writer=new Uint8ArrayWriter();
  return text.decode(await entry.getData(writer,{...options,checkSignature:true}));
}

export async function isSegmentedBackup(file:Blob) {
  const prefix=new Uint8Array(await file.slice(0,4).arrayBuffer());
  return prefix[0]===80&&prefix[1]===75&&prefix[2]===3&&prefix[3]===4;
}

export async function importSegmented(file:Blob,ledger:IncrementalLedger,files:OriginalFiles,phrase:string) {
  if(file.size>segmentedArchiveLimit||file.size<22) throw new Error('archive_limit');
  const reader=new ZipReader(new BlobReader(file),options);
  try {
    const entries=new Map<number,FileEntry>();
    let id='',local:FileEntry|undefined,count=0,total=0;
    for await(const entry of reader.getEntriesGenerator()) {
      if(++count>maxEntries) throw new Error('archive_limit');
      if(entry.directory) {
        if(!archiveId.safeParse(entry.filename.slice(0,-1)).success||entry.uncompressedSize!==0) throw new Error('invalid_zip');
        continue;
      }
      if(entry.encrypted||entry.compressionMethod!==0||entry.uncompressedSize!==entry.compressedSize||!entry.uncompressedSize||
        entry.uncompressedSize>maxSegmentBytes||(total+=entry.uncompressedSize)>segmentedArchiveLimit) throw new Error('invalid_zip');
      if(entry.filename===stamp) {
        if(local||entry.uncompressedSize>384) throw new Error('invalid_zip');
        local=entry;continue;
      }
      const match=partPattern.exec(entry.filename);
      if(!match||!archiveId.safeParse(match[1]).success||id&&id!==match[1]||entries.has(Number(match[2]))) throw new Error('invalid_zip');
      id=match[1];entries.set(Number(match[2]),entry);
    }
    const first=entries.get(0);
    if(!first||entries.size<2) throw new Error('invalid_zip');
    const firstRaw=await read(first);
    let cipher:SegmentCipher;
    if(local) {
      const data=descriptor.parse(JSON.parse(await read(local)));
      if(data.id!==id) throw new Error('invalid_zip');
      cipher=await passwordCipher(phrase,decode(data.salt));
    } else cipher=workerCipher(phrase,firstRaw);
    const restorer=new SegmentedRestorer(ledger,cipher,files);
    let status=await restorer.restoreHeader(id,firstRaw);
    if(status.parts!==entries.size) throw new Error('invalid_zip');
    for(let offset=1;offset<status.parts;offset++) {
      const entry=entries.get(offset);
      if(!entry) throw new Error('invalid_zip');
      const next=await restorer.restorePart(id,offset,await read(entry),status.revision);
      status={...status,revision:next.revision};
    }
    return ledger.backupStart();
  } finally {await reader.close();}
}
