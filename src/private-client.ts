import type {State} from './store.ts';

export const privateMode = import.meta.env.VITE_AURUM_PRIVATE === 'true';
export const privateArchiveLimit = 12 * 1024 * 1024;
export class PrivateRequestError extends Error {
  readonly status:number;
  constructor(status:number) {super('Private request failed');this.status=status;}
}
async function request(path:string,init?:RequestInit) {
  const response=await fetch('/api/v1/'+path,{...init,credentials:'same-origin',cache:'no-store',redirect:'manual'});
  if(!response.ok) throw new PrivateRequestError(response.type==='opaqueredirect' ? 401 : response.status);
  return response;
}
export async function readWorkspace():Promise<{state:State;revision:number}> {
  const data=await (await request('state')).json();
  if(data.api!==1 || !Number.isSafeInteger(data.revision) || data.revision<0 || data.state?.schema!==1) {
    throw new PrivateRequestError(502);
  }
  return data;
}
export async function writeWorkspace(path:'state'|'migrate'|'restore',revision:number,body:string|File) {
  const init:RequestInit={
    method:path==='state'?'PUT':'POST',body,
    headers:{'Content-Type':typeof body==='string'?'application/json':'application/octet-stream',
      'Idempotency-Key':crypto.randomUUID(),'If-Match':`"${revision}"`,'X-Aurum-Intent':'write'}
  };
  let response:Response;
  try {response=await request(path,init);}
  catch(error) {
    if(error instanceof PrivateRequestError && error.status < 500) throw error;
    // The server may have committed before the connection was interrupted.
    response=await request(path,init);
  }
  const result=await response.json();
  if(!Number.isSafeInteger(result.revision) || result.revision!==revision+1) throw new PrivateRequestError(502);
  return result as {revision:number;replayed:boolean};
}
export async function saveOriginal(id:string,file:File,mime:string) {
  await request('files/'+id,{method:'PUT',body:file,headers:{'Content-Type':mime,'X-Aurum-Intent':'write'}});
}
export async function downloadArchive() {return (await request('backup')).blob();}
