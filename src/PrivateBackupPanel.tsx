import {useEffect,useRef,useState} from 'react';
import {LedgerHttpError} from './incremental-client.ts';
import {createBackupDownload,downloadBackup,type BackupDownload} from "./backup-client.ts";

export function PrivateBackupPanel({zh,onBackup}:{zh:boolean;onBackup?:()=>void}) {
  const [message,setMessage]=useState('');
  const [running,setRunning]=useState(false);
  const [download,setDownload]=useState<{url:string;name:string;file:File}|null>(null);
  const file=useRef<BackupDownload|null>(null);
  const current=useRef(false);
  const cancelled=useRef(false);
  const tr=(en:string,han:string)=>zh?han:en;
  useEffect(()=>{
    cancelled.current=false;
    return ()=>{cancelled.current=true;};
  },[]);
  useEffect(()=>()=>{if(download)URL.revokeObjectURL(download.url);},[download]);

  async function prepare() {
    if(current.current) return;
    current.current=true;setRunning(true);setDownload(null);
    const job=file.current??createBackupDownload(crypto.randomUUID());
    file.current=job;
    setMessage(tr('Preparing an encrypted backup…','正在准备加密备份…'));
    try {
      const backup=await downloadBackup(job,true,(done,total)=>setMessage(tr(
        'Encrypted parts '+done+' of '+total,'已准备 '+done+' / '+total+' 段')),()=>cancelled.current);
      if(!backup||cancelled.current) return;
      setDownload({url:URL.createObjectURL(backup),name:backup.name,file:backup});
      file.current=null;
      onBackup?.();
      setMessage(tr('Backup ready. Save a copy to Files.','备份已就绪，请将副本存到「文件」。'));
    } catch(error) {
      if(cancelled.current) return;
      if(error instanceof LedgerHttpError&&[401,403].includes(error.status)) {
        setMessage(tr('Your session expired. Sign in again to continue.','登录已失效，请重新登录后继续。'));
      } else if(error instanceof LedgerHttpError&&error.status===413) {
        file.current=null;setMessage(tr('This backup exceeds the phone download limit.','备份超过手机打包上限。'));
      } else if(error instanceof LedgerHttpError&&error.status===429) {
        setMessage(tr('Pause for one minute, then resume preparing the same backup.','请等待一分钟，再继续准备同一份备份。'));
      } else {
        setMessage(tr('Backup paused. Resume after checking your connection.','备份已暂停。检查网络后可继续。'));
      }
    } finally {
      current.current=false;
      if(!cancelled.current) setRunning(false);
    }
  }

  return <section className="form private-backup">
    <p className="muted">{tr('Save a portable copy of the ledger and its original documents. Keep your recovery key separately.',
      '保存账本及原始凭证的可迁移副本。请单独保管恢复密钥。')}</p>
    <button className="secondary" disabled={running} onClick={()=>void prepare()}>
      {file.current&&!running?tr('Resume encrypted backup','继续加密备份'):tr('Prepare encrypted backup','准备加密备份')}
    </button>
    {message&&<p className="message" role="status">{message}</p>}
    {download&&<div className="data-actions">
      <a className="secondary" href={download.url} download={download.name}>{tr('Download encrypted ZIP','下载加密 ZIP')}</a>
      {typeof navigator.canShare==='function'&&navigator.canShare({files:[download.file]})&&
        <button className="secondary" onClick={()=>void navigator.share({files:[download.file]}).catch(()=>{})}>{tr('Share or save to Files','共享或存储到「文件」')}</button>}
    </div>}
  </section>;
}
