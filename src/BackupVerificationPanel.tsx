import {useEffect,useRef,useState} from 'react';
import {singaporeDate,type Currency} from './core.ts';
import type {LedgerView} from './finance/incremental.ts';
import {describeLedgerError,LedgerHttpError,requestV2} from './incremental-client.ts';
import {WorkspaceSheet,type Translate} from './WorkspaceForms.tsx';
import {buildSafetyBackup,createBackupDownload,downloadBackup,type BackupInfo} from './backup-client.ts';
import {PrivateBackupPanel} from './PrivateBackupPanel.tsx';

type Verification={createdAt:string;counts:{accounts:number;events:number;evidence:number;originals:number};proof:string};
type BackupEntry=BackupInfo&{hidden:boolean};
type History={entries:BackupEntry[];cursor:string|null};
type Action='reset'|'restore';
type Area=Action|'history';
type Status={message?:string;failure?:string;signIn?:boolean};
type Replacement={revision:number;verified?:boolean;view?:LedgerView};
const intent={'X-Aurum-Intent':'write'};
function write(method:string,body:unknown) {
  return {method,headers:{...intent,'Content-Type':'application/json'},body:JSON.stringify(body)};
}

export function BackupVerificationPanel({tr,currency,onReset}:{tr:Translate;currency:Currency;onReset:(view:LedgerView)=>void}) {
  const [target,setTarget]=useState<{file:File;preview?:Verification;verifiedAt:number}>();
  const [confirmation,setConfirmation]=useState<Action>();
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<Partial<Record<Area,Status>>>({});
  const [history,setHistory]=useState<History>();
  const [automatic,setAutomatic]=useState<boolean>();
  const [showHidden,setShowHidden]=useState(false);
  const [download,setDownload]=useState<{url:string;name:string}>();
  const safety=useRef<{id:string;next:number}|undefined>(undefined);
  const running=useRef(false);
  const pendingPermit=useRef<string>(undefined);
  const zh=tr('en','zh')==='zh';
  const date=new Intl.DateTimeFormat(zh?'zh-SG':'en-SG',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Singapore'});
  useEffect(()=>()=>{if(download) URL.revokeObjectURL(download.url);},[download]);
  useEffect(()=>{
    void requestV2<{automatic:boolean}>('data/preferences').then(data=>setAutomatic(data.automatic),()=>{});
  },[]);

  function show(area:Area,value:Status) {
    setStatus(previous=>({...previous,[area]:value}));
  }
  async function perform(area:Area,effect:()=>Promise<unknown>) {
    if(running.current) return;
    running.current=true;
    setBusy(true);
    show(area,{});
    try {await effect();}
    catch(error) {
      const code=error instanceof LedgerHttpError?error.code:undefined;
      if(['data_revision_changed','recovery_backup_required','backup_source_changed'].includes(code??'')) {
        safety.current=undefined;
        pendingPermit.current=undefined;
      }
      if(code==='data_proof_expired') pendingPermit.current=undefined;
      show(area,{failure:describeLedgerError(error,zh),signIn:code==='fresh_access_required'});
    }
    finally {running.current=false;setBusy(false);}
  }
  async function verify(file:File,report=true) {
    if(report) {
      setTarget({file,verifiedAt:0});
      show('restore',{message:tr('Checking the encrypted backup in isolation…','正在隔离校验加密备份…')});
    }
    const preview=await requestV2<Verification>('restore/verify',{method:'POST',headers:{...intent,'Content-Type':'application/zip'},body:file});
    setTarget({file,preview,verifiedAt:Date.now()});
    if(report) show('restore',{message:tr('Independent recovery check passed.','独立恢复校验通过。')});
    return preview;
  }
  function loadHistory(cursor?:string) {
    void perform('history',async()=>{
      show('history',{message:tr('Loading backups…','正在加载备份…')});
      const page=await requestV2<History>('data/backups'+(cursor?'?'+new URLSearchParams({cursor}):''));
      setHistory(previous=>cursor&&previous?{entries:[...previous.entries,...page.entries],cursor:page.cursor}:page);
      show('history',{});
    });
  }
  function historyFile(entry:BackupEntry,preview:boolean) {
    if(preview&&!running.current) {
      pendingPermit.current=undefined;
      setTarget(undefined);
      setStatus(previous=>({...previous,restore:{}}));
    }
    void perform('history',async()=>{
      show('history',{message:tr('Reading the saved encrypted backup…','正在读取加密备份…')});
      const file=await downloadBackup(createBackupDownload(entry.id),false,(done,total)=>show('history',{message:tr(
        'Reading '+done+' of '+total,'读取 '+done+' / '+total+' 段')}));
      if(!file) return;
      if(preview) {
        show('history',{});
        document.getElementById('restore-backup')?.scrollIntoView({block:'nearest'});
        try {await verify(file);}
        catch(error) {show('restore',{failure:describeLedgerError(error,zh)});}
      } else {
        setDownload({url:URL.createObjectURL(file),name:file.name});
        show('history',{message:tr('Backup ready to download.','备份已就绪。')});
      }
    });
  }
  function openConfirmation(action:Action) {
    if(running.current||action==='restore'&&!target?.preview) return;
    show(action,{});
    setConfirmation(action);
  }
  function confirm() {
    const action=confirmation;
    if(!action||action==='restore'&&!target) return;
    void perform(action,async()=>{
      const notify=(en:string,cn:string)=>show(action,{message:tr(en,cn)});
      let permit=pendingPermit.current;
      if(!permit) {
        notify('Checking your identity…','正在验证身份…');
        const identity=await requestV2<{recent:boolean}>('data/identity');
        if(!identity.recent) throw new LedgerHttpError(403,'fresh_access_required');
        notify('Creating a safety backup of your current ledger…','正在备份当前账本…');
        const job=safety.current??{id:crypto.randomUUID(),next:1};
        safety.current=job;
        const current=await requestV2<{id:string|null}>('data/current-backup');
        const recovery=current.id??await buildSafetyBackup(job,(done,total)=>notify(
          'Safety backup '+done+' of '+total,'安全备份 '+done+' / '+total+' 段'),
          ()=>notify('Safety backup will continue shortly…','安全备份将在限流结束后继续…'));
        // Renew the preview proof automatically if building the safety backup took time.
        let proof=action==='restore'?target?.preview?.proof:undefined;
        if(action==='restore'&&target&&Date.now()-target.verifiedAt>8*60_000) {
          notify('Checking the selected backup again…','正在核对所选备份…');
          proof=(await verify(target.file,false)).proof;
        }
        const result=await requestV2<{permit:string}>('data/prepare',write('POST',{action,recovery,target:proof}));
        permit=result.permit;
        pendingPermit.current=permit;
      }
      notify(action==='reset'?'Resetting and checking the ledger…':'Restoring and checking the ledger…',
        action==='reset'?'正在重置并核验账本…':'正在恢复并核验账本…');
      const apply=()=>action==='restore'?requestV2<Replacement>('data/restore',{method:'POST',
        headers:{...intent,'Content-Type':'application/zip','X-Aurum-Permit':permit,'X-Aurum-Confirm':'restore-ledger'},body:target!.file}):
        requestV2<Replacement>('data/reset',write('POST',{permit,confirmation:'reset-ledger'}));
      let result:Replacement;
      try {result=await apply();}
      catch(error) {
        if(error instanceof LedgerHttpError&&error.status<500) throw error;
        result=await apply(); // The server recognizes the same permit even if the first response was lost.
      }
      setConfirmation(undefined);
      if(action==='restore') setTarget(undefined);
      setHistory(undefined);
      pendingPermit.current=undefined;
      safety.current=undefined;
      try {
        if(action==='reset') {
          const {view}=await requestV2<{view:LedgerView}>('data/empty?'+new URLSearchParams({currency,revision:String(result.revision)}));
          onReset(view);
          notify('Accounts, transactions, evidence, chart and reports are empty.','账户、流水、凭证、资产曲线及财报均已核验为空。');
        } else {
          if(!result.verified||!result.view) throw new Error('restore_check_incomplete');
          onReset(result.view);
          notify('Backup restored and verified. Your safety backup is in Backup history.','备份已恢复并核验。覆盖前的副本保留在备份历史。');
        }
      } catch {
        try {onReset(await requestV2<LedgerView>('overview?month='+singaporeDate().slice(0,7)));}
        catch { /* The change has committed even when the connection used to refresh it has failed. */ }
        show(action,{failure:action==='reset'?
          tr('Ledger reset. The empty workspace check could not finish. The safety backup is available.','账本已重置。初始状态核验未能完成，安全备份可用。'):
          tr('Backup restored. The integrity check could not finish. The safety backup is available.','备份已恢复。完整性核验未能完成，安全备份可用。')});
      }
    });
  }
  function feedback(area:Area) {
    const state=status[area];
    return <>
      {state?.message&&<p className="message" role="status">{state.message}</p>}
      {state?.failure&&<p className="message error" role="alert">{state.failure}</p>}
      {state?.signIn&&<a className="secondary" href="/cdn-cgi/access/logout">{tr('Sign in again to verify your identity','重新登录以验证身份')}</a>}
    </>;
  }
  const counts=target?.preview?.counts;
  const resetting=confirmation==='reset';
  return <>
    <PrivateBackupPanel zh={zh} onBackup={()=>setHistory(undefined)}/>
    <section className="form backup-verification">
      <h3>{tr('Automatic backup','自动备份')}</h3>
      <label className="reset-agreement"><input className="switch" type="checkbox" checked={automatic??false} disabled={busy||automatic===undefined}
        onChange={event=>{
          const value=event.target.checked,prior=automatic;
          setAutomatic(value);
          void perform('history',async()=>{
            try {setAutomatic((await requestV2<{automatic:boolean}>('data/preferences',write('PUT',{automatic:value}))).automatic);}
            catch(error) {setAutomatic(prior);throw error;}
          });
        }}/>{tr('Back up changes automatically','自动备份更改')}</label>
      {automatic===undefined&&<button className="text-action" disabled={busy} onClick={()=>void perform('history',async()=>{
        setAutomatic((await requestV2<{automatic:boolean}>('data/preferences')).automatic);
      })}>{tr('Load backup settings','读取备份设置')}</button>}
      <h3>{tr('Backup history','备份历史')}</h3>
      <button className="secondary" disabled={busy} onClick={()=>loadHistory()}>{tr(history?'Refresh backups':'Show backup history',history?'刷新备份':'查看备份历史')}</button>
      {history&&<>
        <label className="reset-agreement"><input type="checkbox" checked={showHidden} onChange={event=>setShowHidden(event.target.checked)}/>
          {tr('Show hidden backups','显示已隐藏备份')}</label>
        <ul className="backup-history">{history.entries.filter(item=>showHidden||!item.hidden).map(entry=><li key={entry.id}>
          <time dateTime={entry.createdAt}>{date.format(new Date(entry.createdAt))}</time>
          <small>{entry.complete?tr(entry.through+' entries',entry.through+' 条账本事件'):tr('Incomplete','未完成')}</small>
          <div className="data-actions">
            <button className="secondary compact" disabled={busy||!entry.complete} onClick={()=>historyFile(entry,true)}>{tr('Preview backup','预览备份')}</button>
            <button className="secondary compact" disabled={busy||!entry.complete} onClick={()=>historyFile(entry,false)}>{tr('Download','下载')}</button>
            <button className="text-action" disabled={busy||!entry.complete} onClick={()=>void perform('history',async()=>{
              const {hidden}=await requestV2<{hidden:boolean}>('data/backups/'+entry.id,write('PUT',{hidden:!entry.hidden}));
              setHistory({...history,entries:history.entries.map(item=>item.id===entry.id?{...item,hidden}:item)});
            })}>{entry.hidden?tr('Show','取消隐藏'):tr('Hide','隐藏')}</button>
          </div>
        </li>)}</ul>
        {history.entries.length===0&&!history.cursor&&<p className="muted">{tr('No saved backups yet.','暂无备份。')}</p>}
        {history.cursor&&<button className="secondary compact" disabled={busy} onClick={()=>loadHistory(history.cursor??undefined)}>{tr('More backups','查看更早备份')}</button>}
      </>}
      {download&&<a className="secondary" href={download.url} download={download.name}>{tr('Download encrypted ZIP','下载加密 ZIP')}</a>}
      {feedback('history')}
    </section>
    <section className="form backup-verification" id="restore-backup">
      <h3>{tr('Verify or restore a backup','验证或恢复备份')}</h3>
      <p className="muted">{tr('Choose an encrypted ZIP from Files, or preview a backup from history.','从「文件」选择加密 ZIP，或从备份历史中预览。')}</p>
      <input type="file" className="file-choice" aria-label={tr('Select an encrypted ZIP to verify','选择要验证的加密 ZIP')}
        accept=".zip,application/zip,application/x-zip-compressed" disabled={busy} onChange={event=>{
          const file=event.currentTarget.files?.[0];
          event.currentTarget.value='';
          if(file) {
            pendingPermit.current=undefined;
            void perform('restore',()=>verify(file));
          }
        }}/>
      {target&&<p className="muted" dir="auto">{target.file.name}</p>}
      {!confirmation&&feedback('restore')}
      {counts&&<p className="muted">{date.format(new Date(target!.preview!.createdAt))} · {tr(
        `${counts.accounts} accounts · ${counts.events} entries · ${counts.evidence} evidence records · ${counts.originals} originals`,
        `${counts.accounts} 个账户 · ${counts.events} 笔流水 · ${counts.evidence} 条凭证 · ${counts.originals} 份原件`)}</p>}
      <button className="secondary" disabled={busy||!target?.preview} onClick={()=>openConfirmation('restore')}>{tr('Restore backup','恢复备份')}</button>
    </section>
    <section className="form backup-verification" id="reset-ledger">
      <h3>{tr('Reset ledger','重置账本')}</h3>
      <p className="muted">{tr('Aurum creates a safety backup before clearing accounts, transactions and evidence.','清除账户、流水和凭证前，Aurum 会自动创建安全备份。')}</p>
      <button className="secondary reset-action" disabled={busy} onClick={()=>openConfirmation('reset')}>{tr('Reset ledger','重置账本')}</button>
      {!confirmation&&feedback('reset')}
    </section>
    {confirmation&&<WorkspaceSheet tr={tr} close={()=>{if(!busy){pendingPermit.current=undefined;setConfirmation(undefined);}}}
      title={resetting?tr('Reset ledger?','确认重置账本？'):tr('Replace ledger with this backup?','确认用此备份覆盖账本？')}>
      <div className="form">
        <p>{resetting?tr('All accounts, transactions and evidence will be cleared. The safety backup remains in Backup history.',
          '所有账户、流水及凭证将清空。安全备份保留在备份历史。'):
          tr('The selected backup will replace your current ledger. The safety backup can restore the current data.',
            '所选备份将覆盖当前账本。安全备份可用于恢复当前资料。')}</p>
        {feedback(confirmation)}
        <button className="primary reset-confirm" disabled={busy} onClick={confirm}>
          {busy?tr('Applying…','正在执行…'):resetting?tr('Confirm ledger reset','确认重置账本'):tr('Confirm restore','确认恢复')}</button>
      </div>
    </WorkspaceSheet>}
  </>;
}
