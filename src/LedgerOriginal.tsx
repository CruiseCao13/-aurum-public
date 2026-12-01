import {useState,type ReactNode} from 'react';
import {isLocalLedger,workspaceFetch} from './incremental-client.ts';

export function saveDownload(blob:Blob,name:string) {
  const url=URL.createObjectURL(blob),control=document.createElement('a');
  control.href=url;control.download=name;document.body.append(control);control.click();control.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30_000);
}

export function LedgerOriginal({id,name,className='text-action',children}:{id:string;name?:string;className?:string;children:ReactNode}) {
  const [error,setError]=useState(false),[busy,setBusy]=useState(false);
  const path='/api/v2/evidence/originals/'+encodeURIComponent(id);
  if(!isLocalLedger()) return <a className={className} href={path} download={name??true}>{children}</a>;
  async function load() {
    setError(false);setBusy(true);
    try {
      const response=await workspaceFetch(path);
      if(!response.ok) throw new Error('original_missing');
      saveDownload(await response.blob(),name??'Aurum original');
    } catch {setError(true);}
    finally {setBusy(false);}
  }
  return <><button className={className} type="button" disabled={busy} onClick={()=>void load()}>{children}</button>
    {error&&<span role="alert">{document.documentElement.lang.startsWith('zh')?'无法读取本机原件。':'Could not read the local original.'}</span>}</>;
}
