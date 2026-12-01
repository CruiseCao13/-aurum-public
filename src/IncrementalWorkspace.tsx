import {LedgerOriginal} from './LedgerOriginal.tsx';
import type {ExchangeSnapshot} from './finance/exchange-portfolio.ts';
import {minor} from './finance/exchange.ts';
import {useEffect,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {ArrowDownLeft,ArrowRight,ArrowUpRight,Building2,ChartNoAxesCombined,ChevronRight,CirclePlus,Eye,EyeOff,FileText,
  Landmark,Layers3,NotebookPen,Plus,Settings2,Upload,Wallet} from 'lucide-react';
import {BrandIcon} from './Brand.tsx';
import {ReportPanel,TransactionPanel} from './FinancialReadPanels.tsx';
import {UnifiedImportPanel} from './UnifiedImportPanel.tsx';
import {PrivateWealthChart} from './PrivateWealthChart.tsx';
import {WorkspaceMarkets} from './WorkspaceMarkets.tsx';
import {WorkspaceSettings,type Preferences} from './WorkspaceSettings.tsx';
import {AccountForm,EntryForm,WorkspaceSheet,kindOf,kindName,payOptions,type EntryKind} from './WorkspaceForms.tsx';
import {PrivateRestorePanel} from './PrivateRestorePanel.tsx';
import {asDecimal,currencies,expenseCategories,incomeCategories,isDate,parseAmount,singaporeDate,type Currency} from './core.ts';
import {accountKinds,roundRatio,systemAccount,type AccountKind,type JournalAccount,type JournalEvent} from './finance/journal.ts';
import type {BrokerPerformance} from './finance/broker.ts';
import {valueOn} from './finance/operations.ts';
import type {LedgerCommand,LedgerPage,LedgerView} from './finance/incremental.ts';
import {describeLedgerError,ledgerHttp,LedgerHttpError,requestV2,unifiedWrite} from './incremental-client.ts';
import {copy} from './labels.ts';

const ledger=ledgerHttp();
const tabs={overview:Layers3,assets:Wallet,capture:CirclePlus,markets:ChartNoAxesCombined,settings:Settings2};
type Tab=keyof typeof tabs;
type Sheet='account'|'edit'|'detail'|'entry'|'report'|'transactions'|'logout';
type Operation={label:string;command:LedgerCommand;key:string;account?:JournalAccount;deleteAccount?:string;deleteEntry?:string};
const currentTab=():Tab=>Object.hasOwn(tabs,location.hash.slice(1))?location.hash.slice(1) as Tab:'overview';
const monthNow=()=>singaporeDate().slice(0,7);
const prefsKey='aurum.private.preferences';
const field=(data:FormData,key:string)=>String(data.get(key)??'').trim();

function preferences(local=false):Preferences {
  const defaults:Preferences={language:'system',theme:'system',currency:'SGD',masked:false,watchlist:[]};
  try {
    const saved=JSON.parse(localStorage.getItem(local?prefsKey+'.local':prefsKey)??'null');
    if(!saved) return defaults;
    return {language:['system','en','zh'].includes(saved.language)?saved.language:defaults.language,
      theme:['system','light','dark','aurum'].includes(saved.theme)?saved.theme:defaults.theme,
      currency:currencies.includes(saved.currency)?saved.currency:defaults.currency,masked:saved.masked===true,
      watchlist:!local&&Array.isArray(saved.watchlist)?saved.watchlist.filter((symbol:unknown)=>typeof symbol==='string'&&/^[A-Z]{2}\.[A-Z0-9][A-Z0-9.\-]{0,18}$/.test(symbol)).slice(0,20):[]};
  } catch {return defaults;}
}
function money(units:bigint,code:Currency,numbers:Intl.NumberFormat) {
  const [whole,fraction]=asDecimal(units).replace(/^-/,'').split('.');
  return (units<0n?'−':'')+code+' '+numbers.format(BigInt(whole))+'.'+fraction;
}

export function IncrementalWorkspace({demo,local}:{demo:(exit:()=>void)=>ReactNode;local?:{data:ReactNode;lock:()=>void}}) {
  const [tab,setTab]=useState(currentTab);
  const [prefs,setPrefs]=useState(()=>preferences(Boolean(local)));
  const [view,setView]=useState<LedgerView|null>(null);
  const [sheet,setSheet]=useState<Sheet|null>(null);
  const [selected,setSelected]=useState('');
  const [operation,setOperation]=useState<Operation|null>(null);
  const [statement,setStatement]=useState<LedgerPage|null>(null);
  const [recent,setRecent]=useState<LedgerPage|null>(null);
  const [brokerSnapshots,setBrokerSnapshots]=useState<ExchangeSnapshot[]>([]);
  const [returns,setReturns]=useState<BrokerPerformance[]>([]);
  const [openReadiness,setOpenReadiness]=useState(false);
  const [showArchived,setShowArchived]=useState(false);
  const [filter,setFilter]=useState<AccountKind|''>('');
  const [demoOpen,setDemoOpen]=useState(false);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');
  const [pending,setPending]=useState(false);
  const [conflict,setConflict]=useState(false);
  const [restoring,setRestoring]=useState(false);
  const busy=useRef(false);
  const activityTicket=useRef(0);
  const zh=prefs.language==='zh'||prefs.language==='system'&&navigator.language.startsWith('zh');
  const tr=(en:string,han:string)=>zh?han:en;
  const date=singaporeDate();
  const locale=zh?'zh-SG':'en-SG';
  const numbers=new Intl.NumberFormat(locale);
  const dates=new Intl.DateTimeFormat(locale,{timeZone:'UTC',dateStyle:'medium'});
  const shortDate=(day:string)=>dates.format(new Date(day+'T00:00:00Z'));
  const format=(amount:bigint,code:Currency)=>prefs.masked?'••••':money(amount,code,numbers);
  const chart=view?.chart??[];
  const wallets=chart.filter(item=>!item.componentOf&&!item.profile?.deletedAt&&['asset','liability'].includes(item.role));
  const active=wallets.filter(item=>!item.profile?.archived);
  const visibleArchived=showArchived&&wallets.some(item=>item.profile?.archived);
  const cash=payOptions(wallets);
  const hasInvestments=wallets.some(item=>kindOf(item)==='investment');
  const actual=wallets.find(item=>item.id===selected);
  const balances=new Map(chart.map(item=>[item.id,0n]));
  for(const row of view?.balances??[]) balances.set(row.account,BigInt(row.units));
  const byBrokerAccount=new Map(brokerSnapshots.map(item=>[item.account,item]));
  const datedBrokerage=brokerSnapshots.some(item=>wallets.some(account=>account.id===item.account&&account.ownership?.scope!=='excluded')&&
    !balances.get(item.account));
  const total=view&&!datedBrokerage?valueOn({version:2,accounts:chart,events:[]},date,prefs.currency,{quote:()=>undefined},balances).total:null;
  const display=(item:JournalAccount)=>{
    const snapshot=byBrokerAccount.get(item.id);
    const amount=balances.get(item.id)??0n;
    if(!amount&&snapshot) return snapshot.observedEquity===null?'—':format(minor(snapshot.observedEquity),snapshot.currency);
    return format(amount*(item.role==='liability'?-1n:1n),item.currency);
  };
  const changePrefs=(patch:Partial<Preferences>)=>setPrefs(current=>({...current,...patch}));

  useEffect(()=>{
    const changed=()=>{setTab(currentTab());setNotice('');};
    const onReturn=(event:PageTransitionEvent)=>{if(event.persisted) location.reload();};
    window.addEventListener('hashchange',changed);window.addEventListener('pageshow',onReturn);
    return ()=>{window.removeEventListener('hashchange',changed);window.removeEventListener('pageshow',onReturn);};
  },[]);
  useEffect(()=>{
    if(!demoOpen) {document.documentElement.lang=zh?'zh-Hans':'en';document.documentElement.dataset.theme=prefs.theme;}
  },[demoOpen,zh,prefs.theme]);
  useEffect(()=>{try {localStorage.setItem(local?prefsKey+'.local':prefsKey,JSON.stringify(local?{...prefs,watchlist:[]}:prefs));}catch { /* Use preferences in memory. */ }},[prefs,local]);
  useEffect(()=>{void load();},[]);
  const revision=view?.revision;
  useEffect(()=>{
    if(revision===undefined||tab!=='overview'||demoOpen) return;
    let current=true;
    void ledger.activity({limit:5}).then(data=>{if(current)setRecent(data)},()=>{if(current)setRecent(null)});
    return ()=>{current=false;};
  },[revision,tab,demoOpen]);
  useEffect(()=>{
    if(!hasInvestments) {setReturns([]);setBrokerSnapshots([]);return;}
    if(revision===undefined||!['overview','assets'].includes(tab)||demoOpen) return;
    let current=true;
    void requestV2<{holdings:BrokerPerformance[];snapshots?:ExchangeSnapshot[]}>('portfolio').then(data=>{
      if(current) {setReturns(data.holdings);setBrokerSnapshots(data.snapshots??[]);}
    },()=>{if(current){setReturns([]);setBrokerSnapshots([]);}});
    return ()=>{current=false;};
  },[revision,tab,demoOpen,hasInvestments]);

  async function refresh() {
    const next=await ledger.overview(monthNow());
    setView(next);setConflict(false);setRestoring(false);
  }
  function fail(reason:unknown) {
    if(reason instanceof LedgerHttpError) {
      if([401,403].includes(reason.status)) {setView(null);setStatement(null);setSheet(null);setOperation(null);}
      if(reason.status===409) setConflict(true);
      if(reason.code==='restore_in_progress') {setRestoring(true);setView(null);}
    }
    setError(describeLedgerError(reason,zh));
  }
  async function load() {
    if(busy.current) return;
    busy.current=true;setPending(true);setError('');
    try {await refresh();}
    catch(reason) {fail(reason);}
    finally {busy.current=false;setPending(false);}
  }
  function navigate(page:Tab) {
    if(tab!==page) {setNotice('');setError('');}
    setTab(page);location.hash=page;
    window.scrollTo(0,0);
  }
  function open(target:Sheet,id='') {
    setError('');setNotice('');setOperation(null);setSheet(target);setSelected(id);
    if(target==='detail') void history(id);
  }
  function close() {
    if(pending) return;
    if(operation) setOperation(null);
    else setSheet(null);
    setError('');
  }
  async function history(id:string,next?:LedgerPage) {
    const ticket=++activityTicket.current;
    if(!next) setStatement(null);
    try {
      const page=await ledger.activity({account:id,limit:20,through:next?.through,before:next?.next??undefined});
      if(ticket===activityTicket.current) setStatement(next?{...page,events:[...next.events,...page.events]}:page);
    } catch(reason) {if(ticket===activityTicket.current) fail(reason);}
  }
  async function write(draft:Operation) {
    if(!view||busy.current) return;
    busy.current=true;setPending(true);setError('');setNotice('');
    let committed=false;
    try {
      if(draft.deleteAccount) await unifiedWrite('accounts/delete',view.revision,{id:draft.deleteAccount});
      else if(draft.deleteEntry) await unifiedWrite('transactions/change',view.revision,{action:'delete',id:draft.deleteEntry});
      else if(draft.account) await unifiedWrite('accounts',view.revision,{id:draft.account.id,name:draft.account.label,profile:draft.account.profile});
      else await ledger.append(draft.command,view.revision,draft.key);
      committed=true;setOperation(null);setSheet(null);
      await refresh();
      setNotice(draft.label);
    } catch(reason) {
      if(committed) setError(tr('Saved. Reload to see your updated balances.','已保存。请刷新查看更新后的余额。'));
      else fail(reason);
    } finally {busy.current=false;setPending(false);}
  }

  function accountSubmit(event:FormEvent<HTMLFormElement>,kind:AccountKind) {
    event.preventDefault();setError('');
    const data=new FormData(event.currentTarget),label=field(data,'name');
    const profile={kind,institution:field(data,'institution')||undefined,archived:actual?.profile?.archived||undefined};
    if(!label) {setError(tr('Enter an account name.','请输入账户名称。'));return;}
    if(sheet==='edit'&&actual) {
      void write({label:tr('Account updated.','账户已更新。'),command:{accounts:[],events:[]},key:crypto.randomUUID(),account:{...actual,label,profile}});
      return;
    }
    try {
      const currency=field(data,'currency') as Currency,posted=field(data,'date');
      const opening=parseAmount(field(data,'opening')||'0');
      if(!currencies.includes(currency)||!isDate(posted)||posted>date||(['liability','receivable'].includes(kind)&&opening<0n)) throw new Error();
      const item:JournalAccount={id:'account/'+crypto.randomUUID(),label,currency,role:kind==='liability'?'liability':'asset',profile,
        ownership:{registration:[],beneficial:'personal',ppm:1_000_000,scope:'included',purpose:kind}};
      const equity=systemAccount('equity',currency,'opening-balance');
      const id=crypto.randomUUID(),units=kind==='liability'?-opening:opening;
      const entry:JournalEvent={id,kind:'opening',posted,recordedAt:new Date().toISOString(),sourceKeys:['opening/'+item.id],memo:'Opening balance',
        postings:[{account:item.id,units:String(units)},{account:equity.id,units:String(-units)}]};
      void write({label:tr('Account added.','账户已添加。'),key:id,command:{accounts:opening?[item,equity]:[item],events:opening?[entry]:[]}});
    } catch {setError(tr('Check the opening amount and date.','请核对期初金额及日期。'));}
  }
  function capture(event:FormEvent<HTMLFormElement>,type:EntryKind) {
    event.preventDefault();setError('');
    const data=new FormData(event.currentTarget);
    try {
      const wallet=cash.find(item=>item.id===field(data,'account')),posted=field(data,'date');
      const amount=parseAmount(field(data,'amount'));
      if(!wallet||amount<=0n||!isDate(posted)||posted>date) throw new Error();
      const to=cash.find(item=>item.id===field(data,'to'));
      if(type==='transfer'&&(!to||wallet.id===to.id||wallet.currency!==to.currency)) throw new Error();
      const category=field(data,'category');
      const options=type==='income'?incomeCategories:[...expenseCategories,'education','health','self-development'];
      const other=type==='transfer'?to!:systemAccount(type,wallet.currency,type+'/'+(options.some(item=>item===category)?category:'other'));
      const id=crypto.randomUUID(),units=type==='income'?amount:-amount;
      const entry:JournalEvent={id,kind:type,posted,recordedAt:new Date().toISOString(),sourceKeys:['manual/'+id],
        memo:field(data,'memo'),postings:[{account:wallet.id,units:String(units)},{account:other.id,units:String(-units)}]};
      setOperation({key:id,command:{accounts:type==='transfer'?[]:[other],events:[entry]},
        label:copy[type][zh?1:0]+' · '+format(amount,wallet.currency)+'\n'+(wallet.label??wallet.currency)+(to?' → '+(to.label??to.currency):'')+' · '+shortDate(posted)});
    } catch {setError(tr('Check the amount, accounts and date.','请核对金额、账户和日期。'));}
  }
  function reverse(event:JournalEvent) {
    const id=crypto.randomUUID();
    setOperation({key:id,deleteEntry:event.id,command:{accounts:[],events:[]},
      label:tr('Reverse ','冲销 ')+(event.memo||shortDate(event.posted??date))});
  }
  function archive() {
    if(!actual) return;
    const archived=!actual.profile?.archived;
    setOperation({label:archived?tr('Archive this account? Its balance stays in your wealth totals.','归档此账户？其余额仍会计入净资产。'):
      tr('Restore this account to your active list?','将此账户恢复为常用账户？'),
      command:{accounts:[],events:[]},key:crypto.randomUUID(),account:{...actual,label:actual.label??kindName(kindOf(actual),tr),
        profile:{kind:kindOf(actual),institution:actual.profile?.institution,archived}}});
  }
  const noticeBox=notice&&<p className="message" role="status">{notice}</p>;
  const errorBox=error&&<p className="message error" role="alert">{error}</p>;
  const labels={overview:tr('Overview','总览'),assets:tr('Assets','资产'),capture:tr('Capture','录入'),markets:tr('Markets','市场'),settings:tr('Settings','设置')};
  const title=sheet==='account'?tr('Add account','添加账户'):sheet==='edit'?tr('Edit account','编辑账户'):
    sheet==='detail'?actual?.label??tr('Account','账户'):sheet==='entry'?tr('Manual entry','手动记账'):
    sheet==='report'?tr('Personal statement','个人财报'):sheet==='transactions'?tr('All transactions','全部交易'):tr('Sign out','退出登录');
  const entryName=(event:JournalEvent)=>event.kind==='opening'?tr('Opening balance','期初余额'):
    event.memo||({income:tr('Income','收入'),expense:tr('Expense','支出'),transfer:tr('Transfer','转账'),refund:tr('Refund','退款'),
      reversal:tr('Reversal','冲销'),unknown:tr('To review','待核对')} as Partial<Record<JournalEvent['kind'],string>>)[event.kind]||tr('Ledger entry','入账记录');
  const statementImport=()=>navigate('capture');
  const eligible=wallets.filter(row=>row.ownership?.scope!=='excluded'&&row.ownership?.ppm!==null);
  const groups=(rows:JournalAccount[])=>{
    const amounts=new Map<Currency,bigint>();
    for(const row of rows) {
      if(row.ownership?.scope==='excluded'||row.ownership?.ppm==null) continue;
      const units=roundRatio((balances.get(row.id)??0n)*BigInt(row.ownership?.ppm??0),1_000_000n);
      amounts.set(row.currency,(amounts.get(row.currency)??0n)+(row.role==='liability'?-units:units));
    }
    return groupDisplay(amounts);
  };
  const groupDisplay=(items:Map<Currency,bigint>)=>items.size?[...items].map(([code,value])=>format(value,code)).join(' · '):'—';
  const monthly=(kind:'income'|'expense'|'saved'|'investment')=>{
    const amounts=new Map<Currency,bigint>();
    for(const row of view?.monthly??[]) if(kind===row.kind||(kind==='saved'&&row.kind!=='investment')) {
      const units=BigInt(row.units)*(kind==='expense'?-1n:1n);
      amounts.set(row.currency,(amounts.get(row.currency)??0n)+units);
    }
    if(!amounts.size&&wallets.length&&kind!=='investment') amounts.set(prefs.currency,0n);
    return groupDisplay(amounts);
  };
  const accountRow=(item:JournalAccount)=><button className="row" key={item.id} onClick={()=>open('detail',item.id)}>
    <span className="row-icon">{item.role==='liability'?<ArrowUpRight size={18}/>:<Landmark size={18}/>}</span>
    <span className="row-label"><strong>{item.label??kindName(kindOf(item),tr)}</strong><small>{item.profile?.institution??[kindName(kindOf(item),tr),item.currency].join(' · ')}
      {byBrokerAccount.has(item.id)&&!balances.get(item.id)&&' · '+tr('Statement ','结单 ')+byBrokerAccount.get(item.id)!.asOf}</small></span>
    <strong className="row-value">{display(item)}</strong><ChevronRight className="chevron" size={16}/>
  </button>;
  const transactionRow=(event:JournalEvent,account?:JournalAccount)=>{
    const line=account?event.postings.find(row=>row.account===account.id):event.postings.find(row=>wallets.some(item=>item.id===row.account));
    const code=(account??wallets.find(row=>row.id===line?.account))?.currency;
    return <div className="row" key={event.id}><span className="row-icon">{event.kind==='income'?<ArrowDownLeft size={17}/>:<FileText size={16}/>}</span>
      <span className="row-label"><strong>{entryName(event)}</strong><small>{shortDate(event.posted??date)}</small></span>
      <span className="row-value">{line&&code?format(BigInt(line.units),code):'—'}</span>
      {account&&event.posted&&!event.reverses&&event.sourceKeys.length===1&&event.sourceKeys[0].startsWith('manual/')&&['income','expense','transfer'].includes(event.kind)&&<button className="link-btn" onClick={()=>reverse(event)}>{tr('Reverse','冲销')}</button>}
    </div>;
  };
  function enterDemo() {location.hash='overview';setDemoOpen(true);}
  if(demoOpen) return demo(()=>{setDemoOpen(false);navigate('settings');});
  if(!view) return <main className="login"><div className="login-card"><BrandIcon large/><div className="wordmark">Aurum</div>
    <h1>{tr('Your wealth workspace','你的财富工作区')}</h1>
    <p role="status">{pending?tr('Opening your workspace…','正在打开工作区…'):tr('Your accounts, statements and reports, together.','账户、账单和财报都在这里。')}</p>
    {errorBox}
    {restoring&&<PrivateRestorePanel tr={tr} onRestored={load}/>}
    {!pending&&<button className="primary" onClick={()=>void load()}>{tr('Open workspace','打开工作区')}<ArrowRight size={17}/></button>}
  </div></main>;

  return <div className="shell incremental aurum-product">
    <aside className="sidebar"><a className="brand" href="#overview" onClick={()=>navigate('overview')}><BrandIcon/><span className="wordmark">Aurum</span></a>
      <nav aria-label={tr('Main navigation','主要导航')}>{Object.entries(tabs).map(([key,Icon])=>
        <a href={'#'+key} key={key} aria-current={tab===key?'page':undefined} onClick={()=>navigate(key as Tab)}><Icon size={21}/><span>{labels[key as Tab]}</span></a>)}</nav>
      <div className="sidebar-foot"><small>V{__APP_VERSION__}</small></div>
    </aside>
    <main className="workspace" id="workspace">
      <header className="top"><a className="top-brand" href="#overview" onClick={()=>navigate('overview')}><BrandIcon/><span className="wordmark">Aurum</span></a>
        <button type="button" className="icon-btn privacy-eye" aria-label={prefs.masked?tr('Show amounts','显示金额'):tr('Hide amounts','隐藏金额')}
          aria-pressed={prefs.masked} onClick={()=>changePrefs({masked:!prefs.masked})}>{prefs.masked?<EyeOff size={20}/>:<Eye size={20}/>}</button>
      </header>
      <div className="content finance-content">
        <div className="page-header finance-heading"><div><h1>{labels[tab]}</h1>{tab==='overview'&&<time dateTime={date}>{shortDate(date)}</time>}</div>
          {tab==='assets'&&<button className="primary compact" onClick={()=>open('account')}><Plus size={17}/>{tr('Add account','添加账户')}</button>}
        </div>
        {!sheet&&errorBox}{noticeBox}
        {tab==='overview'&&<>
          <section className="wealth-hero"><div className="hero-amount"><p className="eyebrow">{tr('Net worth','总净资产')}</p>
            <p className="net-number">{prefs.masked?'••••':!wallets.length?'—':total===null?tr('Incomplete','待补齐'):format(total,prefs.currency)}</p></div>
            {wallets.length?<div className="wealth-breakdown">
              <div><small>{tr('Assets','资产')}</small><b>{groups(eligible.filter(row=>row.role==='asset'))}</b></div>
              <div><small>{tr('Liabilities','负债')}</small><b>{groups(eligible.filter(row=>row.role==='liability'))}</b></div>
              <div><small>{tr('Available cash','可用资金')}</small><b>{groups(cash)}</b></div>
            </div>:<div className="wealth-welcome"><p>{tr('Start with the account you use most. Add a balance or bring in a statement.','从最常用的账户开始，录入余额或导入账单。')}</p>
              <button className="primary" onClick={()=>open('account')}><Plus size={18}/>{tr('Add your first account','添加首个账户')}</button></div>}
          </section>
          {!!wallets.length&&total===null&&!prefs.masked&&<p className="finance-note">{tr('Some balances need classification, ownership confirmation or exchange rates.','部分余额缺少分类、归属或汇率，暂无法汇总。')}</p>}
          {datedBrokerage&&!prefs.masked&&<p className="finance-note">{tr('Broker statement values are dated. View them under Assets or Markets.','券商估值有结单日期，可在资产或市场查看。')}</p>}
          {!!wallets.length&&!prefs.masked&&<PrivateWealthChart currency={prefs.currency} revision={view.revision} zh={zh} format={format}/>}
          {wallets.length?<>
          <section className="finance-section"><div className="section-heading"><h2>{tr('This month','本月收支')}</h2><button className="text-action" onClick={()=>open('report')}>{tr('Personal statement','个人财报')}<ChevronRight size={16}/></button></div>
            <div className="panel cashflow-grid">
              {([['income',tr('Income','收入'),ArrowDownLeft],['expense',tr('Expenses','支出'),ArrowUpRight],['saved',tr('Net savings','净储蓄'),Wallet]] as const).map(([kind,label,Icon])=>
                <div key={kind}><span><Icon size={16}/>{label}</span><strong>{monthly(kind)}</strong></div>)}
            </div>
          </section>
          <section className="finance-section"><div className="section-heading"><h2>{tr('Asset breakdown','资产分布')}</h2><button className="text-action" onClick={()=>navigate('assets')}>{tr('View accounts','查看账户')}<ChevronRight size={16}/></button></div>
            {eligible.length?<div className="panel allocation-list">{accountKinds.filter(kind=>eligible.some(row=>kindOf(row)===kind)).map(kind=>
              <button className="row" key={kind} onClick={()=>{setFilter(kind);navigate('assets');}}>
                <span className={'allocation-dot '+kind}/><span className="row-label">{kindName(kind,tr)}</span><strong className="row-value">{groups(eligible.filter(row=>kindOf(row)===kind))}</strong><ChevronRight className="chevron" size={16}/>
              </button>)}</div>:<p className="finance-note">{tr('Account balances will appear here after setup.','添加账户后即可查看余额与资产结构。')}</p>}
          </section>
          {active.length>0&&<section className="finance-section"><div className="section-heading"><h2>{tr('Account balances','账户余额')}</h2><button className="text-action" onClick={()=>navigate('assets')}>{tr('All accounts','全部账户')}<ChevronRight size={16}/></button></div>
            <div className="panel">{active.slice(0,4).map(accountRow)}</div>
          </section>}
          <section className="finance-section"><div className="section-heading"><h2>{tr('Investment returns','投资收益')}</h2><button className="text-action" onClick={()=>navigate('markets')}>{tr('View holdings','查看持仓')}<ChevronRight size={16}/></button></div>
            <div className="panel">
              {returns.some(row=>row.unrealized!==null)?returns.filter(row=>row.unrealized!==null).slice(0,3).map(row=><div className="row" key={row.broker+row.account+row.symbol}>
                <span className="row-label">{row.symbol}<small>{tr('Unrealized · ','未实现 · ')}{row.asOf}</small></span><b className="row-value">{format(BigInt(row.unrealized!),row.currency)}</b>
              </div>):<p className="section-title muted">{tr('Import a brokerage statement to add investment performance.','导入券商结单后即可查看投资表现。')}</p>}
              {monthly('investment')!=='—'&&<div className="row"><span className="row-label">{tr('Investment cash flow','投资现金流')}</span><strong>{monthly('investment')}</strong></div>}
            </div>
          </section>
          <section className="finance-section"><div className="section-heading"><h2>{tr('Recent activity','最近交易')}</h2><button className="text-action" onClick={()=>open('transactions')}>{tr('All transactions','全部交易')}<ChevronRight size={16}/></button></div>
            <div className="panel">{recent?.events.length?recent.events.map(({event})=>transactionRow(event)):<p className="section-title muted">{tr('Your confirmed transactions will appear here.','确认后的交易会显示在这里。')}</p>}</div>
          </section>
          </>:<section className="finance-section">
            <h2>{tr('Other ways to begin','也可以这样开始')}</h2>
            <div className="panel"><button className="row" onClick={statementImport}><span className="row-icon"><Upload size={18}/></span>
              <span className="row-label"><strong>{tr('Upload a statement','上传账单')}</strong><small>{tr('Preview a file before adding transactions','查看文件预览，再确认入账')}</small></span><ChevronRight size={17}/></button>
              <button className="row" onClick={enterDemo}><span className="row-icon"><ChartNoAxesCombined size={18}/></span>
                <span className="row-label"><strong>{tr('Try the demo','体验演示')}</strong><small>{tr('Explore with sample accounts and holdings','使用合成账户和持仓试用')}</small></span><ChevronRight size={17}/></button></div>
          </section>}
        </>}
        {tab==='assets'&&<>
          {!wallets.length?<section className="panel guided-empty"><span className="visual-icon"><Building2 size={22}/></span><h2>{tr('All your accounts, together','把账户放在一起管理')}</h2>
            <p>{tr('Add a bank account, brokerage or another asset to organize your wealth.','添加银行、证券或其他资产账户，开始整理你的财富。')}</p>
            <button className="primary" onClick={()=>open('account')}><Plus size={17}/>{tr('Add your first account','添加首个账户')}</button></section>:<>
            <div className="asset-tools"><label>{tr('Account category','账户分类')}<select value={filter} onChange={event=>setFilter(event.target.value as AccountKind|'')}>
              <option value="">{tr('All categories','全部分类')}</option>{accountKinds.map(kind=><option key={kind} value={kind}>{kindName(kind,tr)}</option>)}
            </select></label>{wallets.some(item=>item.profile?.archived)&&<label className="archive-toggle"><input type="checkbox" checked={visibleArchived} onChange={event=>setShowArchived(event.target.checked)}/>{tr('Archived','已归档')}</label>}</div>
            {accountKinds.filter(kind=>!filter||filter===kind).map(kind=>{
              const rows=wallets.filter(item=>kindOf(item)===kind&&!!item.profile?.archived===visibleArchived);
              return rows.length?<section className="finance-section" key={kind}><h2>{kindName(kind,tr)}</h2><div className="panel">{rows.map(accountRow)}</div></section>:null;
            })}
            {!wallets.some(item=>(!filter||filter===kindOf(item))&&!!item.profile?.archived===visibleArchived)&&<p className="finance-note">{tr('No accounts in this group.','此分类暂无账户。')}</p>}
          </>}
          <button className="secondary compact" onClick={()=>open('transactions')}>{tr('All transactions','全部交易')}<ChevronRight size={16}/></button>
        </>}
        {tab==='capture'&&<>
          <button className="panel capture-choice" aria-label={tr('Manual entry','手动记账')} onClick={()=>open('entry')}><span className="visual-icon"><NotebookPen size={21}/></span><span><strong>{tr('Manual entry','手动记账')}</strong><small>{tr('Income, spending and transfers','收入、支出及转账')}</small></span><ChevronRight size={18}/></button>
          <UnifiedImportPanel revision={view.revision} refresh={refresh} zh={zh} format={format} chart={chart}
            newAccount={()=>open('account')} openStatus={()=>{setOpenReadiness(true);navigate('settings');}}/>
        </>}
        {tab==='markets'&&<WorkspaceMarkets tr={tr} masked={prefs.masked} format={format} legacyWatchlist={prefs.watchlist} clearLegacyWatchlist={()=>changePrefs({watchlist:[]})} refresh={refresh}
          importFiles={statementImport} newAccount={()=>navigate('assets')} revision={view.revision} ledgerBalance={groups(eligible.filter(row=>kindOf(row)==='investment'&&view.balances.some(amount=>amount.account===row.id)))}/>}
        {tab==='settings'&&<WorkspaceSettings prefs={prefs} setPrefs={changePrefs} tr={tr} openDemo={enterDemo}
          connections={()=>navigate('markets')} showReadiness={openReadiness} localData={local?.data} signOut={local?local.lock:()=>open('logout')} onReset={next=>{setView(next);setRecent(null);setReturns([]);setBrokerSnapshots([]);setStatement(null);setConflict(false);}}/>}
      </div>
    </main>
    {sheet&&<WorkspaceSheet title={operation?tr('Review','核对'):title} tr={tr} close={close}>
      {errorBox}
      {conflict&&<div className="form"><button className="secondary compact" disabled={pending} onClick={()=>void load()}>{tr('Reload latest balances','刷新余额')}</button></div>}
      {operation?<div className="form"><p className="entry-review">{operation.label}</p>
        <button className="primary" disabled={pending||conflict} onClick={()=>void write({...operation,label:operation.account?tr('Account updated.','账户已更新。'):tr('Entry posted.','交易已入账。')})}>
          {pending?tr('Saving…','正在保存…'):tr('Confirm','确认')}</button>
      </div>:<>
        {(sheet==='account'||sheet==='edit')&&<AccountForm account={sheet==='edit'?actual:undefined} defaultCurrency={prefs.currency} tr={tr} busy={pending||conflict} submit={accountSubmit}/>}
        {sheet==='entry'&&(cash.length?<EntryForm accounts={cash} tr={tr} accountId={selected} busy={pending||conflict} submit={capture}/>:
          <div className="guided-empty"><h3>{tr('Add an account first','先添加一个账户')}</h3><p>{tr('Choose where the money is held before recording a transaction.','记账前，请先选择资金所在的账户。')}</p>
            <button className="primary" onClick={()=>open('account')}>{tr('Add account','添加账户')}</button></div>)}
        {sheet==='detail'&&actual&&<div className="account-detail">
          <div className="account-balance"><small>{actual.profile?.institution??kindName(kindOf(actual),tr)} · {actual.currency}</small><strong>{display(actual)}</strong></div>
          {!actual.security&&<div className="detail-actions">
            <button className="secondary compact" onClick={()=>open('edit',actual.id)}>{tr('Edit account','编辑账户')}</button>
            {cash.some(row=>row.id===actual.id)&&<button className="secondary compact" onClick={()=>open('entry',actual.id)}>{tr('Record entry','记一笔')}</button>}
            <button className="secondary compact" onClick={()=>setOperation({key:crypto.randomUUID(),deleteAccount:actual.id,
              command:{accounts:[],events:[]},label:tr('Delete this account from active lists? Its existing transactions stay in your history.',
                '将此账户从列表删除？已有流水将保留在历史和财报中。')})}>{tr('Delete account','删除账户')}</button>
            <button className="secondary compact" onClick={archive}>{actual.profile?.archived?tr('Restore account','恢复账户'):tr('Archive account','归档账户')}</button>
          </div>}
          <AccountEvidenceDetail id={actual.id} currency={actual.currency} zh={zh} format={format} openImport={()=>{close();statementImport();}}/>
          <h3 className="section-title">{tr('Transactions','交易记录')}</h3>
          {statement?.events.length?statement.events.map(({event})=>transactionRow(event,actual)):
            <p className="section-title muted">{statement?tr('No recorded activity.','暂无交易。'):tr('Loading activity…','正在加载交易…')}</p>}
          {statement?.next&&<div className="form"><button className="secondary compact" onClick={()=>void history(actual.id,statement)}>{tr('Load more','加载更多')}</button></div>}
        </div>}
        {sheet==='report'&&<ReportPanel zh={zh} format={format} masked={prefs.masked} currency={prefs.currency}/>}
        {sheet==='transactions'&&<TransactionPanel chart={chart} zh={zh} format={format} revision={view.revision} refresh={refresh}/>}
        {sheet==='logout'&&<div className="form"><p>{tr('Sign out of Aurum on this device.','退出此设备上的 Aurum 登录。')}</p>
          <button className="danger" onClick={()=>location.replace('/cdn-cgi/access/logout')}>{tr('Sign out','退出登录')}</button></div>}
      </>}
    </WorkspaceSheet>}
  </div>;
}

function AccountEvidenceDetail({id,currency,zh,format,openImport}:{id:string;currency:Currency;zh:boolean;format:(amount:bigint,currency:Currency)=>string;openImport:()=>void}) {
  type Statement={id:string;name:string;from:string;to:string;closing:string;status:'verified'|'unresolved'|null;original:boolean};
  const [rows,setRows]=useState<Statement[]|null>(null);
  const [failed,setFailed]=useState(false);
  const tr=(en:string,han:string)=>zh?han:en;
  useEffect(()=>{
    let active=true;
    void requestV2<Statement[]>('evidence/statements?'+new URLSearchParams({account:id})).then(value=>{if(active)setRows(value);},
      ()=>{if(active)setFailed(true);});
    return ()=>{active=false;};
  },[id]);
  return <section className="account-evidence-detail"><h3>{tr('Statements and balance history','账单与历史余额')}</h3>
    {rows?.length?rows.map(row=><div className="row" key={row.id}>
      <span className="row-label">{row.original?<LedgerOriginal className="text-action" id={row.id} name={row.name}>{row.name}</LedgerOriginal>:row.name}
        <small>{row.to} · {row.status==='verified'?tr('Reconciled','已对账'):row.status==='unresolved'?tr('Needs review','待核对'):tr('Pending','待确认')}</small></span>
      <strong className="row-value">{format(BigInt(row.closing),currency)}</strong>
    </div>):<p className="muted">{failed?tr('Statements could not be loaded.','暂时无法加载账单。'):rows?tr('Upload a statement to check recorded balances.','上传账单可核对历史余额。'):tr('Loading statements…','正在加载账单…')}</p>}
    <button className="text-action" onClick={openImport}>{tr('Open statement importer','打开账单导入')}<ChevronRight size={16}/></button>
  </section>;
}
