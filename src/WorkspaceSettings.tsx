import {ChevronRight,Cloud,Database,FlaskConical,Lock,LogOut,SlidersHorizontal} from 'lucide-react';
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {currencies,type Currency} from './core.ts';
import type {Language,Theme} from './store.ts';
import type {LedgerView} from './finance/incremental.ts';
import type {Translate} from './WorkspaceForms.tsx';
import {BackupVerificationPanel} from './BackupVerificationPanel.tsx';
import {requestV2,describeLedgerError} from './incremental-client.ts';

export type Preferences={language:Language;theme:Theme;currency:Currency;masked:boolean;watchlist:string[]};
type Readiness=Awaited<ReturnType<typeof import('./server/readiness.ts').privateStorageReadiness>>;

export function SettingsGroup({title,children}:{title:string;children:ReactNode}) {
  return <section className="settings-group"><h2>{title}</h2><div className="panel">{children}</div></section>;
}
export function SettingsAction({icon,title,detail,onClick}:{icon:ReactNode;title:string;detail?:string;onClick:()=>void}) {
  return <button className="row" onClick={onClick}><span className="row-icon">{icon}</span><span className="row-label">{title}{detail&&<small>{detail}</small>}</span><ChevronRight className="chevron" size={17}/></button>;
}

export function WorkspaceSettings({prefs,setPrefs,tr,openDemo,connections,signOut,showReadiness,onReset,localData}:{prefs:Preferences;setPrefs:(patch:Partial<Preferences>)=>void;tr:Translate;
  localData?:ReactNode;openDemo:()=>void;connections:()=>void;signOut:()=>void;showReadiness:boolean;onReset:(view:LedgerView)=>void}) {
  const [readiness,setReadiness]=useState<Readiness|null>(null);
  const [status,setStatus]=useState('');
  const [working,setWorking]=useState(false);
  const checked=useRef(false);
  const details=useRef<HTMLDetailsElement>(null);
  const zh=tr('en','zh')==='zh';
  async function check() {
    checked.current=true;
    setWorking(true);setStatus('');
    try {setReadiness(await requestV2<Readiness>('readiness',{method:'POST',headers:{'X-Aurum-Intent':'write'}}));}
    catch(error) {setStatus(describeLedgerError(error,zh));}
    finally {setWorking(false);}
  }
  useEffect(()=>{
    if(showReadiness) {
      details.current?.scrollIntoView({block:'center'});
    }
  },[showReadiness]);
  return <div className="settings-stack">
    <SettingsGroup title={tr('Preferences','偏好设置')}>
      <label className="setting-row"><span>{tr('Language','语言')}</span><select value={prefs.language} onChange={event=>setPrefs({language:event.target.value as Language})}>
        <option value="system">{tr('System','跟随系统')}</option><option value="zh">简体中文</option><option value="en">English</option>
      </select></label>
      <label className="setting-row"><span>{tr('Appearance','外观')}</span><select value={prefs.theme} onChange={event=>setPrefs({theme:event.target.value as Theme})}>
        <option value="system">{tr('System','跟随系统')}</option><option value="light">{tr('Light','浅色')}</option><option value="dark">{tr('Dark','深色')}</option><option value="aurum">Aurum</option>
      </select></label>
      <label className="setting-row"><span>{tr('Base currency','基准币种')}</span><select value={prefs.currency} onChange={event=>setPrefs({currency:event.target.value as Currency})}>
        {currencies.map(item=><option key={item}>{item}</option>)}
      </select></label>
    </SettingsGroup>
    <SettingsGroup title={tr('Privacy and connections','隐私与连接')}>
      <label className="setting-row"><span><Lock size={16}/>{tr('Hide amounts','隐藏金额')}</span><input className="switch" type="checkbox" checked={prefs.masked} onChange={event=>setPrefs({masked:event.target.checked})}/></label>
      <SettingsAction icon={<SlidersHorizontal size={17}/>} title={tr('Data sources','数据来源')} detail={tr('Statements and brokerage connections','账单与券商连接')} onClick={connections}/>
      {!localData&&<details ref={details} className="settings-detail" open={showReadiness||undefined}
        onToggle={event=>{if(event.currentTarget.open&&!checked.current) void check();}}><summary><Cloud size={17}/>{tr('Workspace status','工作区状态')}</summary>
        <div className="form">
          {working&&<p role="status">{tr('Checking your workspace…','正在检查工作区…')}</p>}
          {status&&<p role="alert">{status}</p>}
          {readiness&&<>
            <ul className="readiness-list" role="status">
              {([[tr('Ledger','账本'),readiness.ledger],[tr('Statement upload','账单上传'),readiness.originals],[tr('Encrypted backup','加密备份'),readiness.backup]] as const).map(([label,ok])=><li key={label}><span>{label}</span><strong>{ok?tr('Available','可用'):tr('Unavailable','暂不可用')}</strong></li>)}
            </ul>
            {readiness.checks&&<dl className="readiness-checks">
              {([
                [tr('R2 private storage','R2 私有存储'),readiness.checks.r2],
                [tr('File encryption','文件加密'),[readiness.checks.file]],
                [tr('Backup encryption','备份加密'),[readiness.checks.backup]],
                [tr('Key separation','密钥隔离'),[readiness.checks.separation]]
              ] as const).map(([label,values])=>{
                const problems=values.filter(code=>code!=='ok');
                return <div key={label}>
                  <dt>{label}</dt>
                  <dd>{problems.length?problems.map(code=><code key={code}>{code}</code>):tr('Passed','通过')}</dd>
                </div>;
              })}
            </dl>}
            {(!readiness.originals||!readiness.backup)&&<p className="muted">{tr('Share only the fault codes shown here.','如需排查，只需提供此处的故障代码。')}</p>}
          </>}
          {checked.current&&!working&&<button className="text-action" onClick={()=>void check()}>{tr('Refresh status','刷新状态')}</button>}
        </div>
      </details>}
    </SettingsGroup>
    <SettingsGroup title={tr('Data and session','数据与会话')}>
      <details className="settings-detail"><summary><Database size={17}/>{tr('Backup and recovery','备份与恢复')}</summary>
        {localData??<BackupVerificationPanel tr={tr} currency={prefs.currency} onReset={onReset}/>}
      </details>
      <SettingsAction icon={<FlaskConical size={17}/>} title={tr('Explore demo','体验演示')} detail={tr('Separate sample workspace','独立合成数据工作区')} onClick={openDemo}/>
      <SettingsAction icon={<LogOut size={17}/>} title={localData?tr('Lock this ledger','锁定本机账本'):tr('Sign out','退出登录')} onClick={signOut}/>
    </SettingsGroup>
    <p className="workspace-version">Aurum · V{__APP_VERSION__}</p>
  </div>;
}
