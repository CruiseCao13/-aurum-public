import {base64,decode} from './crypto.ts';
import {HttpError} from './state.ts';

const plainLimit=4*1024*1024;
const storedLimit=1_750_000;
const compressionThreshold=1_000_000;
const tag='gzip:';
const encoder=new TextEncoder();

export function serializedMetadata(value:unknown) {
  const raw=JSON.stringify(value);
  const bytes=encoder.encode(raw);
  if(bytes.length>plainLimit) throw new HttpError(413,'evidence_metadata_limit');
  return {raw,bytes};
}

export async function packMetadata(value:unknown) {
  const {raw,bytes}=serializedMetadata(value);
  if(bytes.length<=compressionThreshold) return raw;
  const compressed=await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const packed=tag+base64(new Uint8Array(compressed));
  if(packed.length>storedLimit) throw new HttpError(413,'evidence_metadata_limit');
  return packed;
}

export async function unpackMetadata(raw:string):Promise<unknown> {
  if(!raw.startsWith(tag)) return JSON.parse(raw);
  if(raw.length>storedLimit) throw new Error('invalid_metadata');
  const read=new Blob([decode(raw.slice(tag.length))]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  let size=0,result='';
  const streamDecoder=new TextDecoder('utf-8',{fatal:true});
  for(;;) {
    const {done,value}=await read.read();
    if(done) return JSON.parse(result+streamDecoder.decode());
    size+=value.length;
    if(size>plainLimit) {await read.cancel();throw new Error('invalid_metadata');}
    result+=streamDecoder.decode(value,{stream:true});
  }
}
