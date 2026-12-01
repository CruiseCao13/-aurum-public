import {requestV2,LedgerHttpError} from './incremental-client.ts';

export type BackupInfo={id:string;createdAt:string;parts:number;through:number;revision?:number;complete:boolean};
export type BackupDownload={id:string;parts:Uint8Array[];size:number};
const intent={'X-Aurum-Intent':'write'};
export const createBackupDownload=(id:string):BackupDownload=>({id,parts:[],size:0});

export async function buildSafetyBackup(job:{id:string;next:number},progress:(done:number,total:number)=>void,waiting:()=>void) {
  const headers={...intent,'Idempotency-Key':job.id};
  async function write<T>(path:string,method:string) {
    for(let attempt=0;;attempt++) {
      try {return await requestV2<T>(path,{method,headers});}
      catch(error) {
        if(attempt>=2||!(error instanceof LedgerHttpError)||error.status!==429) throw error;
        waiting();
        await new Promise(resolve=>setTimeout(resolve,60_000));
      }
    }
  }
  const state=await write<BackupInfo>('archives','POST');
  if(!state.complete) for(let part=job.next;part<state.parts;part++) {
    await write('archives/'+state.id+'/'+part,'PUT');
    job.next=part+1;
    progress(part+1,state.parts);
  }
  return state.id;
}

export async function downloadBackup(job:BackupDownload,create:boolean,progress:(done:number,total:number)=>void,stop=()=>false) {
  const headers={...intent,'Idempotency-Key':job.id};
  const state=create?await requestV2<BackupInfo>('archives',{method:'POST',headers}):await requestV2<BackupInfo>('archives/'+job.id);
  if(!create&&!state.complete) throw new LedgerHttpError(409,'backup_in_progress');
  for(let part=job.parts.length;part<state.parts;part++) {
    if(stop()) return null;
    if(create&&!state.complete&&part) await requestV2('archives/'+state.id+'/'+part,{method:'PUT',headers});
    const response=await fetch('/api/v2/archives/'+state.id+'/'+part,{cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(24_000)});
    if(!response.ok) throw new LedgerHttpError(response.type==='opaqueredirect'?401:response.status);
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(job.size+bytes.length>64*1024*1024) throw new LedgerHttpError(413,'backup_download_limit');
    job.size+=bytes.length;job.parts.push(bytes);
    progress(part+1,state.parts);
  }
  const {zipSync}=await import('fflate');
  if(stop()) return null;
  const files=Object.fromEntries(job.parts.map((bytes,part)=>[state.id+'/'+part+'.ae1',bytes]));
  const zip=zipSync(files,{level:0});
  return new File([new Uint8Array(zip)],'aurum-'+state.createdAt.slice(0,10)+'-'+state.id+'.zip',{type:'application/zip'});
}
