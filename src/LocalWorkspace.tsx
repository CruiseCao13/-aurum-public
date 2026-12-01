import {useEffect,useState,type FormEvent,type ReactNode} from 'react';
import initSqlJs from 'sql.js';
import sqliteWasm from 'sql.js/dist/sql-wasm-browser.wasm?url';
import {BrandIcon} from './Brand.tsx';
import {IncrementalWorkspace} from './IncrementalWorkspace.tsx';
import {installLocalTransport} from './incremental-client.ts';
import {saveDownload} from './LedgerOriginal.tsx';
import {LocalDatabase,LocalVault} from './local/vault.ts';
import {segmentedArchiveLimit} from './local/segmented-backup.ts';

const rawMigrations=import.meta.glob<string>('../migrations/*.sql',{eager:true,query:'?raw',import:'default'});
const migrations=Object.keys(rawMigrations).sort().map(name=>rawMigrations[name]);
const database=new LocalDatabase();
let session:LocalVault|undefined;
let engine:ReturnType<typeof initSqlJs>|undefined;

installLocalTransport(async(input,init)=>{
  const url=new URL(input instanceof Request?input.url:String(input),location.origin);
  if(url.origin!==location.origin||!url.pathname.startsWith('/api/v2/')) return Response.json({error:'local_not_available'},{status:404});
  if(!session) return Response.json({error:'local_locked'},{status:423});
  const request=new Request(input instanceof Request?input:url,init);
  if(request.signal.aborted) throw new DOMException('Aborted','AbortError');
  return session.dispatch(url.pathname.slice('/api/v2'.length),request);
});

export default function LocalWorkspace({demo}:{demo:(exit:()=>void)=>ReactNode}) {
  const [vault,setVault]=useState<LocalVault>(),[exists,setExists]=useState<boolean>(),[error,setError]=useState('');
  const [busy,setBusy]=useState(false),[generation,setGeneration]=useState(0);
  const zh=navigator.language.startsWith('zh');
  const tr=(en:string,cn:string)=>zh?cn:en;
  function lock() {
    session?.lock();session=undefined;setVault(undefined);setError('');
  }
  useEffect(()=>{
    document.documentElement.lang=zh?'zh-Hans':'en';
    void database.exists().then(setExists,()=>setError(tr('Browser storage is unavailable.','浏览器存储暂不可用。')));
    const hide=(event:PageTransitionEvent)=>{if(event.persisted) lock();};
    window.addEventListener('pagehide',hide);
    if(import.meta.env.PROD&&import.meta.env.VITE_AURUM_PRIVATE!=='true'&&'serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js').catch(()=>{});
    return ()=>{window.removeEventListener('pagehide',hide);session?.lock();session=undefined;};
  },[]);
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if(busy||exists===undefined) return;
    const form=event.currentTarget,data=new FormData(form),phrase=String(data.get('password')??'');
    if(!exists&&phrase!==data.get('repeat')) {setError(tr('The passwords do not match.','两次输入的密码不同。'));return;}
    setBusy(true);setError('');
    try {
      if(!crypto.subtle) throw new Error('local_https');
      engine??=initSqlJs({locateFile:()=>new URL(sqliteWasm,location.href).href}).catch(error=>{engine=undefined;throw error;});
      const opened=await LocalVault.open(database,await engine,migrations,phrase,!exists);
      session=opened;setVault(opened);setExists(true);form.reset();
      void navigator.storage?.persist?.().catch(()=>{});
    } catch(error) {
      setError(error instanceof Error&&error.message==='local_https'?tr('Open Aurum from an HTTPS address.','请通过 HTTPS 打开 Aurum。'):
        exists?tr('Could not unlock the ledger. Check the password and browser storage.','无法解锁，请核对密码及浏览器存储。'):
          tr('Could not create the ledger. Check browser storage and try again.','无法创建账本，请检查浏览器存储后重试。'));
      void database.exists().then(setExists,()=>{});
    } finally {setBusy(false);}
  }
  if(vault) return <IncrementalWorkspace key={generation} demo={demo}
    local={{lock,data:<LocalDataPanel vault={vault} onRestored={()=>setGeneration(value=>value+1)}/>}}/>;
  return <main className="login"><div className="login-card"><BrandIcon large/><div className="wordmark">Aurum</div>
    <h1>{tr('On-device private ledger','本机私人账本')}</h1>
    <p>{tr('The ledger and statement originals are encrypted in this browser. Keep a separate backup in Files.',
      '账本和账单原件加密保存在此浏览器。请在「文件」中保留独立备份。')}</p>
    {exists!==undefined&&<form className="form" onSubmit={event=>void submit(event)}>
      <label>{tr('Ledger password','账本密码')}<input name="password" type="password" required minLength={12} maxLength={256}
        autoComplete={exists?'current-password':'new-password'} disabled={busy}/></label>
      {!exists&&<label>{tr('Repeat ledger password','再次输入账本密码')}<input name="repeat" type="password" required minLength={12}
        maxLength={256} autoComplete="new-password" disabled={busy}/></label>}
      <button className="primary" disabled={busy}>{busy?tr('Opening…','正在打开…'):exists?tr('Unlock ledger','解锁账本'):tr('Create private ledger','创建私人账本')}</button>
    </form>}
    {error&&<p className="message error" role="alert">{error}</p>}
  </div></main>;
}

function LocalDataPanel({vault,onRestored}:{vault:LocalVault;onRestored:()=>void}) {
  const zh=document.documentElement.lang.startsWith('zh');
  const tr=(en:string,cn:string)=>zh?cn:en;
  const [message,setMessage]=useState(''),[fault,setFault]=useState(''),[busy,setBusy]=useState(false);
  const [file,setFile]=useState<File>(),[preview,setPreview]=useState<Awaited<ReturnType<LocalVault['prepareBackup']>>>();
  const [recovery,setRecovery]=useState(false),[reviewPrevious,setReviewPrevious]=useState(false);
  useEffect(()=>{void vault.hasRecovery().then(setRecovery,()=>{});},[vault]);
  function perform(event:FormEvent<HTMLFormElement>,work:(phrase:string)=>Promise<void>) {
    event.preventDefault();
    if(busy)return;
    const form=event.currentTarget,phrase=String(new FormData(form).get('phrase')??'');
    setBusy(true);setMessage(tr('Working…','正在处理…'));setFault('');
    void work(phrase).then(()=>form.reset(),error=>{
      setMessage('');
      setFault(error instanceof Error&&error.message==='revision_conflict'?
        tr('The ledger changed. Preview the backup again.','账本已更新，请重新预览备份。'):
        tr('Could not complete this operation. Check the password, backup and device storage.',
          '操作未完成，请核对密码、备份文件和设备存储。'));
    }).finally(()=>setBusy(false));
  }
  return <div className="form">
    <form className="form" onSubmit={event=>perform(event,async phrase=>{
      const archive=await vault.exportBackup(phrase);
      saveDownload(archive,'Aurum-'+new Date().toISOString().slice(0,10)+'.zip');
      setMessage(tr('Encrypted backup ready to save in Files.','加密备份已生成，可保存到「文件」。'));
    })}>
      <label>{tr('New backup password','新备份密码')}<input type="password" name="phrase" minLength={12} maxLength={256}
        autoComplete="new-password" required disabled={busy}/></label>
      <button type="submit" className="secondary compact" disabled={busy}>{tr('Download encrypted backup','下载加密备份')}</button>
    </form>
    <label>{tr('Select a local backup','选择本机备份')}<input className="file-choice" type="file" accept=".aurum,.zip,application/zip,application/octet-stream" disabled={busy}
      onChange={event=>{
        const current=event.currentTarget,chosen=current.files?.[0];
        current.value='';if(preview) void preview.discard().catch(()=>{});setFile(undefined);setPreview(undefined);setFault('');setMessage('');
        if(chosen&&chosen.size>segmentedArchiveLimit) {setFault(tr('The backup exceeds 2 GiB.','备份超过 2 GiB。'));return;}
        setFile(chosen);
      }}/></label>
    {file&&!preview&&<form className="form" onSubmit={event=>perform(event,async phrase=>{
      setPreview(await vault.prepareBackup(file,phrase));setMessage('');
    })}>
      <strong dir="auto">{file.name}</strong>
      <p className="muted">{tr('For a Worker ZIP, enter its backup key on this device. A keyring JSON is also accepted.',
        'Worker ZIP 使用对应备份密钥。在本机输入即可，也可填写密钥集 JSON。')}</p>
      <label>{tr('Backup password','备份密码')}<input type="password" name="phrase" aria-label={tr('Backup password','备份密码')} required
        minLength={12} maxLength={4096} autoComplete="off" disabled={busy}/></label>
      <button className="secondary compact" disabled={busy}>{tr('Verify backup','验证备份')}</button>
    </form>}
    {preview&&<form className="form" onSubmit={event=>perform(event,async phrase=>{
      await preview.apply(phrase);
      onRestored();
    })}>
      <p>{tr('Verified backup','备份已验证')} · {preview.events} {tr('entries','笔交易')} · {preview.originals} {tr('originals','份原件')}</p>
      <p>{tr('Restoring replaces this ledger. A recovery copy is saved on this device first.',
        '恢复会替换当前账本。系统先在此设备保留恢复副本。')}</p>
      <label>{tr('Confirm with ledger password','用账本密码确认')}<input type="password" name="phrase" required
        minLength={12} maxLength={256} autoComplete="current-password" disabled={busy}/></label>
      <button className="danger" disabled={busy}>{tr('Replace and restore','替换并恢复')}</button>
      <button type="button" className="secondary compact" disabled={busy} onClick={()=>{void preview.discard().catch(()=>{});setPreview(undefined);setFile(undefined);}}>
        {tr('Cancel','取消')}</button>
    </form>}
    {recovery&&(!reviewPrevious?<button type="button" className="secondary compact" disabled={busy}
      onClick={()=>setReviewPrevious(true)}>{tr('Recover previous ledger','找回替换前的账本')}</button>:
      <form className="form" onSubmit={event=>perform(event,async phrase=>{await vault.recoverPrevious(phrase);onRestored();})}>
        <label>{tr('Confirm with ledger password','用账本密码确认')}<input type="password" name="phrase" required
          minLength={12} maxLength={256} autoComplete="current-password" disabled={busy}/></label>
        <button className="danger" disabled={busy}>{tr('Restore previous ledger','恢复替换前的账本')}</button>
        <button className="secondary compact" type="button" onClick={()=>setReviewPrevious(false)}>{tr('Cancel','取消')}</button>
      </form>)}
    {message&&<p className="message" role="status">{message}</p>}
    {fault&&<p className="message error" role="alert">{fault}</p>}
  </div>;
}
