import {HttpError} from './state.ts';
export async function bounded(request:Request,max:number) {
  if (!request.body) throw new HttpError(400,'body_required');
  if(Number(request.headers.get('Content-Length'))>max) throw new HttpError(413,'body_limit');
  const input=request.body.getReader();
  const parts:Uint8Array[]=[];
  let size=0;
  while(true) {
    const chunk=await input.read();
    if(chunk.done) break;
    size+=chunk.value.length;
    if(size>max) {
      await input.cancel();
      throw new HttpError(413,'body_limit');
    }
    parts.push(chunk.value);
  }
  const data=new Uint8Array(size);
  let offset=0;
  for(const part of parts) {data.set(part,offset);offset+=part.length;}
  return data;
}
export function requireType(request:Request,mime:string) {
  if(request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase()!==mime) throw new HttpError(415,'unsupported_type');
}
export function operation(request:Request,path:string) {
  const id=request.headers.get('Idempotency-Key');
  const match=/^"(0|[1-9]\d{0,14})"$/.exec(request.headers.get('If-Match')??'');
  if(!id || !/^[a-zA-Z0-9_-]{16,96}$/.test(id) || !match) throw new HttpError(428,'write_precondition_required');
  return {key:path+'/'+id,base:Number(match[1])};
}
export function queryNumber(value:string|null) {
  if(value===null) return undefined;
  if(!/^\d{1,15}$/.test(value)) throw new HttpError(400,'invalid_cursor');
  return Number(value);
}
