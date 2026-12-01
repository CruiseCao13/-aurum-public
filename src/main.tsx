import {lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowDownLeft, ArrowRight, ArrowUpRight, Building2, ChartNoAxesCombined, ChevronRight, CirclePlus, Coins, Eye, EyeOff, Layers3, Landmark, Search, Settings2, Upload, Wallet, X} from 'lucide-react';
import {asOf, balance, convert, currencies, expenseCategories, fixtureFx, incomeCategories, kinds, parseAmount, singaporeDate, valuation, type Account, type Currency, type Entry, type Kind} from './core.ts';
import {accountNames, holdings, indexFixtures} from './fixtures.ts';
import {copy, type Key} from './labels.ts';
import {accountKey, balancesOn} from './finance/journal.ts';
import {extraDeltas, importLegacy, journalMonthlyFlows, migrateLegacy} from './finance/migration.ts';
import {valueOn} from './finance/operations.ts';
import {emptyEvidence, configurePdf, type Evidence} from './finance/evidence.ts';
import {acceptAnchor,cleanStatement} from './finance/history.ts';
import {reconcileBalance} from './finance/reconciliation.ts';
import {EvidenceCapture,AccountEvidence} from './FinancePanel.tsx';
import {emptyState, initial, maxBackupSize, parseBackup, save, storageKey, type State} from './store.ts';
import {assertPosting, balanceAt, captureAccounts, captureDestinations, captureTypes, draftEntries, reversePosting, takeSnapshot, type CaptureType} from './ledger.ts';
import {maxCsvSize, parseStatement} from './import.ts';
import {Trend, type Range} from './Trend.tsx';
import {downloadArchive, privateArchiveLimit, privateMode as cloudMode, PrivateRequestError, readWorkspace, saveOriginal, writeWorkspace} from './private-client.ts';
import {BrandIcon, HomeScreenStudy, isHomeScreenStudy} from './Brand.tsx';
import {BankPdfCheck} from './BankPdfCheck.tsx';
import {IncrementalWorkspace} from './IncrementalWorkspace.tsx';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import './style.css';

configurePdf(pdfWorkerUrl);

const destinations = {overview:Layers3, assets:Wallet, capture:CirclePlus, markets:ChartNoAxesCombined, settings:Settings2};
type Page = keyof typeof destinations;
const kindIcons = {bank:Landmark, cash:Wallet, investment:ChartNoAxesCombined, receivable:ArrowDownLeft, liability:ArrowUpRight};
const quickTypes = ['income','expense','transfer'] as const;
const palette = ['var(--accent)', 'var(--good)', 'var(--blue)', 'var(--plum)', 'var(--bad)'];
function locationPage(): Page {
  const hash = location.hash.slice(1);
  return Object.hasOwn(destinations,hash) ? hash as Page : 'overview';
}
function readState(privateMode:boolean,key=storageKey) {
  if (privateMode) return {state:emptyState(),failed:false,raw:null};
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key);
    const state = raw === null ? initial() : parseBackup(raw);
    return {state:{...state,journal:state.journal ?? migrateLegacy(state.accounts,state.entries)},failed:false,raw};
  } catch {
    return {state:initial(),failed:true,raw};
  }
}
function Modal({title, close, children}: {title:string; close:()=>void; children:ReactNode}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog ref={ref} aria-labelledby="dialog-title" onCancel={event => {event.preventDefault();close();}}>
    <header className="dialog-head"><h2 id="dialog-title">{title}</h2><button className="icon-btn" aria-label={closeLabel()} onClick={close}><X size={20}/></button></header>
    {children}
  </dialog>;
}
function closeLabel() { return document.documentElement.lang === 'zh-Hans' ? '关闭' : 'Close'; }
function Row({icon, title, subtitle, value, action}: {icon?:ReactNode;title:string;subtitle?:string;value?:ReactNode;action?:()=>void}) {
  const body = <>{icon && <span className="row-icon">{icon}</span>}<span className="row-label"><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span>{value !== undefined && <span className="row-value">{value}</span>}{action && <ChevronRight className="chevron" size={17}/>}</>;
  return action ? <button className="row" onClick={action}>{body}</button> : <div className="row">{body}</div>;
}

function App({leaveDemo}:{leaveDemo?:()=>void}={}) {
  const privateMode=cloudMode&&!leaveDemo;
  const key=leaveDemo?'aurum.v08.demo':storageKey;
  const [boot] = useState(()=>readState(privateMode,key));
  const [state, setState] = useState(boot.state);
  const latestState = useRef<State>(state);
  const [loadFailed, setLoadFailed] = useState(boot.failed);
  const stored = useRef(boot.raw);
  const revision = useRef(0);
  const sessionGeneration = useRef(0);
  const working = useRef(false);
  const [syncing,setSyncing] = useState(false);
  const [archiveFile,setArchiveFile] = useState<File|null>(null);
  const [backup, setBackup] = useState<State | null>(null);
  const [captureAccount, setCaptureAccount] = useState('');
  const [csvPending, setCsvPending] = useState(false);
  const [backupPending, setBackupPending] = useState(false);
  const [logged, setLogged] = useState(() => {
    if (privateMode) return false;
    if(leaveDemo) return true;
    try { return sessionStorage.getItem('aurum.demo') === 'yes'; }
    catch { return false; }
  });
  const [page, setPage] = useState(locationPage);
  const [range, setRange] = useState<Range>('all');
  const [expanded, setExpanded] = useState(false);
  const [filter, setFilter] = useState<Kind | ''>('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Account | null>(null);
  const [editor, setEditor] = useState<Account | 'new' | null>(null);
  const [editorKind, setEditorKind] = useState<Kind>('bank');
  const [archive, setArchive] = useState(false);
  const [draftType, setDraftType] = useState<CaptureType>('income');
  const [draft, setDraft] = useState<Entry[] | null>(null);
  const lastPost = useMemo(() => {
  const reversedPostingIds = new Set(state.history.filter(item => item.action === 'undo').map(item => item.id));
  const recent = state.history.findLast(item => item.action === 'post');
  const recentEntry = recent && !reversedPostingIds.has(recent.id) ? state.entries.find(entry => entry.id === recent.id) : undefined;
  const postedIds = new Set(recent && Array.isArray(recent.before) ? recent.before.map(entry => entry.id) : []);
  return recentEntry ? state.entries.filter(entry => !entry.reverses &&
    (recentEntry.link ? entry.link === recentEntry.link : entry.id === recentEntry.id ||
      (recentEntry.source === 'csv' && entry.source === 'csv' && postedIds.has(entry.id)))) : [];
  },[state.history,state.entries]);
  const [error, setError] = useState<Key | null>(boot.failed ? 'unreadable' : null);
  const [notice, setNotice] = useState<Key | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [updateReady,setUpdateReady]=useState(false);
  useEffect(() => {
    if (privateMode || leaveDemo || !import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let registration:ServiceWorkerRegistration|undefined;
    let installing:ServiceWorker|null=null;
    let cancelled=false;
    let lastCheck=Date.now();
    const check=()=>{
      if(navigator.serviceWorker.controller && registration?.waiting) setUpdateReady(true);
    };
    const track=()=>{
      installing?.removeEventListener('statechange',check);
      installing=registration?.installing??null;
      installing?.addEventListener('statechange',check);
    };
    const onVisible=()=>{
      if(document.visibilityState==='visible' && Date.now()-lastCheck>300_000) {
        lastCheck=Date.now();
        void registration?.update().catch(()=>undefined);
      }
    };
    void navigator.serviceWorker.register('/sw.js').then(result=>{
      if(cancelled) return;
      registration=result;
      registration.addEventListener('updatefound',track);
      track();check();
    }).catch(()=>undefined);
    document.addEventListener('visibilitychange',onVisible);
    return ()=>{
      cancelled=true;
      document.removeEventListener('visibilitychange',onVisible);
      registration?.removeEventListener('updatefound',track);
      installing?.removeEventListener('statechange',check);
    };
  },[]);
  const {prefs, accounts, entries} = state;
  const today = singaporeDate();
  const reportingDate = privateMode || today >= asOf ? today : asOf;
  const journal = useMemo(() => state.journal ?? migrateLegacy(accounts,entries),[state.journal,accounts,entries]);
  const balances = useMemo(() => balancesOn(journal,reportingDate),[journal,reportingDate]);
  const confirmedBalance = (account: Account) => (balances.get(accountKey(account.id)) ?? 0n)*(account.kind === 'liability' ? -1n : 1n);
  const operationalEntries = useMemo(() => [...entries,...extraDeltas(journal,accounts)],[entries,journal,accounts]);
  const zh = prefs.language === 'zh' || (prefs.language === 'system' && navigator.language.startsWith('zh'));
  const lang = zh ? 'zh-Hans' : 'en';
  const locale = zh ? 'zh-SG' : 'en-SG';
  const t = (key: Key) => copy[key][zh ? 1 : 0];
  const active = useMemo(() => accounts.filter(account => !account.archived ||
    (privateMode && (balances.get(accountKey(account.id))??0n)!==0n)),[accounts,balances]);
  const accountName = (account: Account) => {
    const fixtureNames: Record<string,string> = {overseas:'Statement sandbox',everyday:'Everyday account',reserve:'Savings reserve',wallet:'Cash wallet',receivable:'Shared trip reimbursement',card:'Card balance'};
    return zh && fixtureNames[account.id] === account.name ? accountNames[account.id] : account.name;
  };
  const nameOf = (id: string) => {
    const account = accounts.find(item => item.id === id);
    return account ? accountName(account) : id;
  };

  const formatters=useMemo(() => ({
    money:new Map<string,Intl.NumberFormat>(),
    date:new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'UTC'}),
    month:new Intl.DateTimeFormat(locale,{month:'long',timeZone:'UTC'})
  }),[locale]);
  const money = (minor: bigint, currency = prefs.currency, original = false) => {
    if (prefs.privacy) return '••••';
    const digits = original ? 2 : 0;
    const key=currency+digits;
    let formatter=formatters.money.get(key);
    if (!formatter) {
      formatter=new Intl.NumberFormat(locale,{style:'currency',currency,currencyDisplay:'code',minimumFractionDigits:digits,maximumFractionDigits:digits});
      formatters.money.set(key,formatter);
    }
    const abs = minor < 0n ? -minor : minor;
    const whole = (abs + (original ? 0n : 50n)) / 100n;
    const signed = minor < 0n ? -whole || -0 : whole;
    return formatter.formatToParts(signed).map(part =>
      part.type === 'fraction' ? String(abs % 100n).padStart(2,'0') : part.value
    ).join('');
  };
  const dateLabel = (value: string) => formatters.date.format(new Date(value));
  const formatAccount = (account: Account) => money(confirmedBalance(account),account.currency,true);
  const rates=privateMode?{}:fixtureFx;
  const groupValue = (items: Account[]) => valuation(items.map(account => ({...account,opening:String(confirmedBalance(account))})),prefs.currency,rates);
  const groupMoney = (items: Account[], sign=1n, extra=0n, includeTransit=false) => {
    if(privateMode) {
      const ids=new Set(items.map(item=>accountKey(item.id)));
      const selected=journal.accounts.filter(item=>ids.has(item.id) || (includeTransit && item.role==='transit'));
      const group=valueOn({...journal,accounts:selected},reportingDate,prefs.currency,{quote:()=>undefined},balances);
      return group.total===null ? t('uncertainty') : money(group.total*sign);
    }
    const value=groupValue(items);
    return value.missing.length ? t('uncertainty') : money(value.total*sign+extra);
  };
  const cash = active.filter(account => account.kind === 'bank' || account.kind === 'cash');
  const eligible = captureAccounts(accounts,draftType);
  const destinationsForDraft = captureDestinations(accounts,draftType);
  const monthlyLabel = formatters.month.format(new Date(reportingDate));
  const evidence = useMemo(() => state.evidence ?? emptyEvidence(),[state.evidence]);
  const {importedHistory,reportGap}=useMemo(() => {
  const confirmedEvidence = new Set(evidence.batches.filter(batch => batch.status === 'confirmed').flatMap(batch => batch.documents));
  const importedHistory = evidence.documents.some(doc => confirmedEvidence.has(doc.id) && doc.status === 'parsed');
  const reportGap = evidence.documents.some(doc => confirmedEvidence.has(doc.id) && doc.report &&
    (reconcileBalance(journal,doc.report)?.status !== 'verified' || Boolean(doc.statementCheck && !cleanStatement(doc))));
  return {importedHistory,reportGap};
  },[evidence,journal]);
  const totalValue=useMemo(() => {
  const excluded = new Set(accounts.filter(account => account.archived && (!privateMode || (balances.get(accountKey(account.id))??0n)===0n)).map(account => accountKey(account.id)));
  const wealthBook = {...journal,accounts:journal.accounts.map(account => account.ownership && excluded.has(account.id)
    ? {...account,ownership:{...account.ownership,scope:'excluded' as const}} : account)};
  return valueOn(wealthBook,reportingDate,prefs.currency,{quote(from,to,date) {
    if (privateMode || date !== reportingDate) return undefined;
    const first = fixtureFx[from]!;
    const second = fixtureFx[to]!;
    return {from,to,numerator:first,denominator:second,asOf:date,source:'synthetic reporting quote',type:'market'};
  }},balances);
  },[journal,accounts,reportingDate,prefs.currency,balances]);
  const transit = journal.accounts.filter(account => account.role === 'transit').reduce((sum,account) =>
    sum+(convert(balances.get(account.id) ?? 0n,account.currency,prefs.currency,rates) ?? 0n),0n);
  const hasTransit=journal.accounts.some(account=>account.role==='transit' && balances.get(account.id)!==0n);
  const transitTotal=journal.accounts.filter(account=>account.role==='transit').reduce((sum,account)=>
    sum+(account.currency===prefs.currency ? balances.get(account.id)??0n : 0n),0n);
  const transitUnknown=journal.accounts.some(account=>account.role==='transit' && account.currency!==prefs.currency && balances.get(account.id)!==0n);
  const uncertain = totalValue.total === null || reportGap;
  const total = totalValue.total ?? 0n;
  const flows = useMemo(() => journalMonthlyFlows(journal,accounts,reportingDate.slice(0,7),prefs.currency,privateMode?{}:fixtureFx),[journal,accounts,reportingDate,prefs.currency]);
  const flowMoney=(amount:bigint)=>flows.missing.length?t('uncertainty'):money(amount);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dataset.theme = prefs.theme;
  },[lang,prefs.theme]);
  useEffect(() => {
    const onHash = () => {
      setPage(locationPage());
      setError(loadFailed ? 'unreadable' : null);
      setNotice(null);
      window.scrollTo(0,0);
    };
    const connectivity = () => setOnline(navigator.onLine);
    window.addEventListener('hashchange',onHash);
    window.addEventListener('online',connectivity);
    window.addEventListener('offline',connectivity);
    return () => {
      window.removeEventListener('hashchange',onHash);
      window.removeEventListener('online',connectivity);
      window.removeEventListener('offline',connectivity);
    };
  },[loadFailed]);
  async function commit(next: State, restoring = false) {
    if (latestState.current !== state) {setError('storageChanged');return false;}
    if (loadFailed && !restoring) {setError('unreadable');return false;}
    if (privateMode) return persistPrivate(restoring?'migrate':'state',next);
    try {
      if (localStorage.getItem(key) !== stored.current) {setError('storageChanged');return false;}
      const updated = {...next,journal:next.journal
        ? importLegacy(next.journal,next.accounts,next.entries,new Date().toISOString())
        : migrateLegacy(next.accounts,next.entries)};
      stored.current = save({getItem:()=>localStorage.getItem(key),setItem:(_key,value)=>localStorage.setItem(key,value)},updated);
      latestState.current = updated;
      setState(updated);
      if (restoring) setLoadFailed(false);
      setError(null);
      return true;
    } catch {setError('dataError');return false;}
  }
  function applyWorkspace(next:State,nextRevision:number) {
    revision.current=nextRevision;
    latestState.current=next;
    setState(next);
  }
  function clearPrivate() {
    sessionGeneration.current++;
    applyWorkspace(emptyState(),0);
    setLogged(false);setDraft(null);setBackup(null);setArchiveFile(null);setSelected(null);setEditor(null);
    setArchive(false);setNotice(null);setExpanded(false);setCaptureAccount('');setSearch('');
  }
  useEffect(() => {
    if (!privateMode) return;
    // A later history navigation must revalidate the Access session.
    const restorePage=(event:PageTransitionEvent) => {if(event.persisted) location.reload();};
    window.addEventListener('pageshow',restorePage);
    return () => window.removeEventListener('pageshow',restorePage);
  },[]);
  async function persistPrivate(path:'state'|'migrate'|'restore',next:State|File) {
    if (working.current) return false;
    working.current=true;setSyncing(true);setError(null);
    const generation=sessionGeneration.current;
    try {
      const updated=next instanceof File || path==='migrate' ? next : {...next,journal:next.journal
        ? importLegacy(next.journal,next.accounts,next.entries,new Date().toISOString())
        : migrateLegacy(next.accounts,next.entries)};
      const result=await writeWorkspace(path,revision.current,updated instanceof File ? updated : JSON.stringify(updated));
      if(generation!==sessionGeneration.current) return false;
      if(path==='state' && !(updated instanceof File)) applyWorkspace(updated,result.revision);
      else {
        const current=await readWorkspace();
        if(generation!==sessionGeneration.current) return false;
        applyWorkspace(current.state,current.revision);
      }
      return true;
    } catch(error) {
      if (generation!==sessionGeneration.current) return false;
      if(error instanceof PrivateRequestError && [401,403].includes(error.status)) {
        clearPrivate();setError('cloudSession');
      } else {
        setError(error instanceof PrivateRequestError && error.status===409 ? 'cloudConflict' : 'cloudFailed');
      }
      return false;
    } finally {working.current=false;setSyncing(false);}
  }
  async function openPrivate(refresh=false) {
    if(working.current) return;
    working.current=true;setSyncing(true);setError(null);
    const generation=sessionGeneration.current;
    try {
      const current=await readWorkspace();
      if(generation!==sessionGeneration.current) return;
      applyWorkspace(current.state,current.revision);
      setLogged(true);
      if(refresh) {setDraft(null);setEditor(null);setArchive(false);setExpanded(false);setSelected(null);}
    } catch(error) {
      if(generation!==sessionGeneration.current) return;
      const expired=error instanceof PrivateRequestError && [401,403].includes(error.status);
      if(expired) clearPrivate();
      setError(expired?'cloudSession':'cloudFailed');
    } finally {working.current=false;setSyncing(false);}
  }
  function reportError(issue: unknown, fallback: Key) {
    const message = issue instanceof Error ? issue.message : fallback;
    setError(Object.hasOwn(copy,message) ? message as Key : fallback);
  }
  function preference<K extends keyof State['prefs']>(key: K, value: State['prefs'][K]) {
    commit({...state,prefs:{...prefs,[key]:value}});
  }
  function session(value: boolean) {
    if(!value&&leaveDemo) {leaveDemo();return;}
    if(privateMode) {
      if(value) void openPrivate();
      else {clearPrivate();location.replace('/cdn-cgi/access/logout');}
      return;
    }
    try {
      if (value) sessionStorage.setItem('aurum.demo','yes');
      else sessionStorage.removeItem('aurum.demo');
    } catch { /* The in-memory demo can still be entered. */ }
    setLogged(value);
    setPage('overview');
    if (locationPage() !== 'overview') location.hash = 'overview';
  }
  function edit(account: Account | 'new') {
    setEditor(account);
    setEditorKind(account === 'new' ? 'bank' : account.kind);
    setError(null);
  }
  async function saveAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    try {
      const previous = editor === 'new' ? undefined : editor ?? undefined;
      const name = String(data.get('name')).trim();
      const opening = previous ? BigInt(previous.opening) : parseAmount(String(data.get('opening')));
      if (!name || (['liability','receivable'].includes(editorKind) && opening < 0n)) throw new Error('invalidAccount');
      const alias = String(data.get('statementId') ?? '').trim();
      if (!previous && alias && (!/^[a-zA-Z0-9_.:-]{1,80}$/.test(alias) || accounts.some(item => item.id === alias))) throw new Error('invalidAccount');
      const account: Account = {id:previous?.id ?? (alias || crypto.randomUUID()),name,kind:editorKind,
        currency:previous?.currency ?? String(data.get('currency')) as Currency,opening:String(opening),due:String(data.get('due') ?? '') || undefined};
      if (['liability','receivable'].includes(account.kind) && balance(account,entries) < 0n) throw new Error('invalidAccount');
      if (await commit({...state,accounts:previous ? accounts.map(item => item.id === account.id ? account : item) : [...accounts,account],
        history:[...state.history,{at:new Date().toISOString(),action:'save',id:account.id,before:previous}]})) {
        setEditor(null); setSelected(account);
      }
    } catch (issue) {setError(issue instanceof Error && issue.message === 'invalidAccount' ? 'invalidAccount' : 'invalidAmount');}
  }
  async function archiveAccount(account: Account) {
    if(privateMode && confirmedBalance(account)!==0n) {setError('cloudArchiveBalance');return;}
    if (await commit({...state,accounts:accounts.map(item => item.id === account.id ? {...item,archived:true} : item),
      history:[...state.history,{at:new Date().toISOString(),action:'archive',id:account.id,before:account}]})) {
      setSelected(null);setArchive(false);
    }
  }
  function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const data = new FormData(event.currentTarget);
    try {
      const proposed = draftEntries(accounts,operationalEntries,{
        id:crypto.randomUUID(),type:draftType,account:String(data.get('account')),
        destination:String(data.get('destination') ?? ''),amount:parseAmount(String(data.get('amount'))),
        date:String(data.get('date')),note:String(data.get('note')),
        category:String(data.get('category') ?? ''),direction:String(data.get('direction') ?? '')
      },today);
      assertPosting(accounts,operationalEntries,proposed);
      setDraft(proposed);
    } catch (issue) {reportError(issue,'invalidAmount');}
  }
  async function loadStatement(file: File | undefined) {
    if (!file) return;
    setError(null);
    if (!/\.csv$/i.test(file.name) || file.size > maxCsvSize) {setError('invalidCsv');return;}
    setCsvPending(true);
    try {
      const text = await file.text();
      setDraft(parseStatement(text,accounts,operationalEntries,today,() => crypto.randomUUID()));
    } catch (issue) {reportError(issue,'invalidCsv');}
    finally {setCsvPending(false);}
  }
  async function post() {
    if (!draft) return;
    try {
      assertPosting(accounts,operationalEntries,draft);
      if (await commit({...state,entries:[...entries,...draft],history:[...state.history,{at:new Date().toISOString(),action:'post',id:draft[0].id,before:draft}]})) {
        setDraft(null);setNotice('posted');
      }
    } catch (issue) {reportError(issue,'invalidAccount');}
  }
  async function undo() {
    if (!lastPost.length) return;
    try {
      const reversed = reversePosting(entries,lastPost,crypto.randomUUID());
      assertPosting(accounts,operationalEntries,reversed,false);
      if (await commit({...state,entries:[...entries,...reversed],history:[...state.history,{at:new Date().toISOString(),action:'undo',id:lastPost[0].id,before:lastPost}]})) {
        setNotice('undone');
      }
    } catch (issue) {reportError(issue,'invalidAccount');}
  }
  async function snapshotNow() {
    const snapshot = privateMode ? {id:crypto.randomUUID(),date:reportingDate,recordedAt:new Date().toISOString(),
      balances:active.map(account=>({account:account.id,kind:account.kind,currency:account.currency,opening:String(confirmedBalance(account))})),
      fx:{},source:'private-ledger' as const} : takeSnapshot(crypto.randomUUID(),reportingDate,new Date().toISOString(),accounts,operationalEntries);
    if (await commit({...state,snapshots:[...state.snapshots,snapshot],history:[...state.history,{at:snapshot.recordedAt,action:'snapshot',id:snapshot.id}]})) {
      setNotice('snapshotSaved');
    }
  }
  async function loadBackup(file: File | undefined) {
    if (!file) return;
    setError(null);
    if(privateMode && file.name.endsWith('.ae1')) {
      if(file.size > privateArchiveLimit || revision.current!==0) {setError('cloudRestoreEmpty');return;}
      setArchiveFile(file);return;
    }
    if(privateMode && revision.current!==0) {setError('cloudRestoreEmpty');return;}
    if (file.size > maxBackupSize) {setError('unreadable');return;}
    setBackupPending(true);
    try {setBackup(parseBackup(await file.text()));}
    catch {setError('unreadable');}
    finally {setBackupPending(false);}
  }
  async function restoreBackup() {
    if ((archiveFile && await persistPrivate('restore',archiveFile)) || (backup && await commit(backup,true))) {
      setArchiveFile(null);
      setBackup(null);
      setDraft(null);
      setCaptureAccount('');
      setNotice('restored');
    }
  }
  async function exportData() {
    let data:Blob;
    try {data=privateMode ? await downloadArchive() : new Blob([JSON.stringify(state,null,2)],{type:'application/json'});}
    catch {setError('cloudFailed');return;}
    const href = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = href;link.download = privateMode?'aurum-backup.ae1':'aurum-demo-v1.json';link.click();
    setTimeout(() => URL.revokeObjectURL(href),1000);
  }
  const version = t('version')+' '+__APP_VERSION__;
  const chooseDraft = (type: CaptureType) => {setDraftType(type);setCaptureAccount('');setError(null);};
  const captureLabel = (type: CaptureType): Key => type === 'adjustment' ? 'updateBalance' : type;
  const updatesBalance = draftType === 'adjustment';
  const needsDestination = ['transfer','repayment','loan','investmentMove'].includes(draftType);
  const netLabel = privateMode && !active.length ? '—' : uncertain ? t('uncertainty') : money(total);
  const trend = {t,total,endDate:reportingDate,currency:prefs.currency,locale,hidden:prefs.privacy,format:money,range,setRange,saved:state.snapshots};
  const errorBox = error && <>
    <p className="message error" role="alert">{t(error)}</p>
    {privateMode && logged && (error==='cloudConflict' || error==='cloudFailed') &&
      <button className="secondary compact recovery-action" disabled={syncing} onClick={() => void openPrivate(true)}>{t('cloudRefresh')}</button>}
  </>;
  const syncBox = syncing && <p className="message sync-message" role="status">{t('cloudSyncing')}</p>;
  const entryLabel = (entry: Entry) => entry.source === 'fixture' && ['salary','rent','living'].includes(entry.id) ? t(entry.id as Key) :
    entry.note || t(entry.category ?? (entry.kind === 'adjustment' ? 'adjustments' : entry.kind));
  const entryDetail = (entry: Entry) => [
    dateLabel(entry.date), entry.source === 'csv' && t('csvSource'), entry.reverses && t('reversal'), entry.category && t(entry.category)
  ].filter(Boolean).join(' · ');
  const section = (title: Key, children: ReactNode) => <section className="panel"><h2 className="section-title">{title === 'monthly' ? (zh ? monthlyLabel+t(title) : monthlyLabel+' '+t(title)) : t(title)}</h2>{children}</section>;
  const optAccounts = (list: Account[]) => list.map(account => <option key={account.id} value={account.id}>{accountName(account)} · {account.currency}</option>);

  if (!privateMode && isHomeScreenStudy) return <HomeScreenStudy zh={zh}/>;
  if (!logged) return <main className="login">
    <div className="login-card"><BrandIcon large/><div className="wordmark">Aurum</div>
    <h1>{t('welcome')}</h1><p>{t(privateMode?'cloudLogin':'loginNote')}</p>
    {errorBox}<button className="primary" disabled={syncing} onClick={() => session(true)}>{t(syncing?'cloudSyncing':privateMode?'cloudEnter':'enter')} <ArrowRight size={17}/></button>
    <span className="demo-badge"><span/>{t(privateMode?'cloudWorkspace':'demoOnly')}</span></div>
  </main>;

  return <div className="shell">
    <aside className="sidebar">
      <a className="brand" href="#overview"><BrandIcon/><span className="wordmark">Aurum</span></a>
      <nav aria-label={t(privateMode?'cloudWorkspace':'demo')}>{Object.entries(destinations).map(([key,Icon]) =>
        <a href={'#'+key} key={key} aria-current={page === key ? 'page' : undefined}><Icon size={20}/><span>{t(key as Page)}</span></a>)}</nav>
      <div className="sidebar-foot"><span className="demo-badge"><span/>{t(privateMode?'cloudWorkspace':'demo')}</span><small>{version}</small></div>
    </aside>
    <main className="workspace" id="workspace">
      <header className="top"><a href="#overview" className="top-brand"><BrandIcon/><span className="wordmark">Aurum</span></a><span className="demo-badge"><span/>{t(privateMode?'cloudWorkspace':'demoOnly')}</span>
        <button className="icon-btn" aria-label={t('privacy')} aria-pressed={prefs.privacy} onClick={() => preference('privacy',!prefs.privacy)}>{prefs.privacy ? <EyeOff size={19}/> : <Eye size={19}/>}</button>
      </header>
      <div className="content">
        {leaveDemo&&<div className="demo-ribbon"><span>{zh?'演示工作区 · 合成数据':'Demo workspace · Sample data'}</span><button className="text-action" onClick={leaveDemo}>{zh?'返回私人工作区':'Return to private workspace'}</button></div>}
        {updateReady && <p className="message" role="status">{t('updateReady')}</p>}
        {!online && <p className="message" role="status">{t(privateMode?'cloudOffline':'offline')}</p>}
        <div className="page-header"><h1>{t(page)}</h1>{page === 'overview' && <time dateTime={reportingDate}>{dateLabel(reportingDate)}</time>}{page === 'assets' && <button className="primary compact" onClick={() => edit('new')}><CirclePlus size={17}/>{t('add')}</button>}</div>
        {!editor && !draft && !archive && !backup && !archiveFile && errorBox}
        {!draft && !editor && !archive && !backup && !archiveFile && syncBox}
        {notice && <p className="message" role="status">{t(notice)} {notice === 'posted' && lastPost.length > 0 && <button className="link-btn" onClick={undo}>{t('undo')}</button>}</p>}
        {page === 'overview' && <>
          <section className="hero" aria-label={t('net')}>
            <div className="hero-amount"><p className="eyebrow">{t('net')}</p><div className={'net-number'+(netLabel.length > 16 ? ' wide-amount' : '')}>{netLabel}</div></div>
            <dl className="hero-metrics">
              <div><dt>{t(uncertain ? 'knownAssets' : 'grossAssets')}</dt><dd>{groupMoney(active.filter(account => account.kind !== 'liability'),1n,transit,true)}</dd></div>
              <div><dt>{t('liability')}</dt><dd>{groupMoney(active.filter(account => account.kind === 'liability'),-1n)}</dd></div>
              <div className="hero-side"><dt>{t('available')}</dt><dd>{groupMoney(cash)}</dd></div>
            </dl>
          </section>
          {uncertain && <p className="message">{t('uncertaintyHelp')} <a href="#capture">{t('reviewInbox')}</a></p>}
          {privateMode || importedHistory || uncertain ? <section className="panel trend"><h2>{t('trend')}</h2><p className="muted">{t('historyGap')}</p></section> :
            <Trend {...trend} expand={() => setExpanded(true)}/>}
          <div className="columns overview-columns">
            {section('allocation',kinds.map((kind,i) => {
              return <Row key={kind} icon={<span className="dot" style={{background:palette[i]}}/>} title={t(kind)} value={groupMoney(active.filter(account=>account.kind===kind))} action={() => {setFilter(kind);location.hash = 'assets';}}/>;
            }).concat((privateMode ? hasTransit : transit!==0n) ? [<Row key="transit" title={t('inTransit')} value={privateMode ? transitUnknown ? t('uncertainty') : money(transitTotal) : money(transit)}/>] : []))}
            {section('monthly',<>
              <Row icon={<ArrowDownLeft size={17}/>} title={t('income')} value={flowMoney(flows.income)}/>
              <Row icon={<ArrowUpRight size={17}/>} title={t('expense')} value={flowMoney(flows.expense)}/>
              <Row icon={<Coins size={17}/>} title={t('saved')} value={flowMoney(flows.income+flows.expense)}/>
              {flows.investment !== 0n && <Row title={t('investmentCashFlow')} value={money(flows.investment)}/>}
            </>)}
          </div>
          {leaveDemo&&<details className="panel demo-report"><summary>{zh?'个人财报':'Personal statement'}</summary>
            <Row title={t('net')} value={netLabel}/><Row title={t('income')} value={flowMoney(flows.income)}/>
            <Row title={t('expense')} value={flowMoney(flows.expense)}/><Row title={t('saved')} value={flowMoney(flows.income+flows.expense)}/>
          </details>}
          {!privateMode && <p className="muted footnote">{t('fixtureRates')} · {t('actualValue')}</p>}
        </>}
        {page === 'assets' && <>
          <div className="assets-summary"><div><p className="eyebrow">{t(uncertain ? 'knownAssets' : 'grossAssets')}</p><div className="assets-number">{groupMoney(active.filter(account => account.kind !== 'liability'),1n,transit,true)}</div></div><button className="secondary compact" onClick={snapshotNow}>{t('saveSnapshot')}</button></div>
          <div className="toolbar"><div className="search-field"><Search size={18}/><input aria-label={t('search')} placeholder={t('search')} value={search} onChange={event => setSearch(event.target.value)}/></div><select aria-label={t('kind')} value={filter} onChange={event => setFilter(event.target.value as Kind | '')}><option value="">{t('all')}</option>{kinds.map(kind => <option key={kind} value={kind}>{t(kind)}</option>)}</select></div>
          <div className="asset-groups">
          {kinds.filter(kind => !filter || kind === filter).map(kind => {
            const group = active.filter(account => account.kind === kind);
            const matches = group.filter(account => accountName(account).toLowerCase().includes(search.trim().toLowerCase()));
            const Icon = kindIcons[kind];
            if (!matches.length) return null;
            return <section key={kind} className="panel asset-group">
              <header><h2>{t(kind)}</h2><strong>{groupMoney(matches,kind === 'liability' ? -1n : 1n)}</strong></header>
              {matches.map(account => {
                const converted = convert(confirmedBalance(account),account.currency,prefs.currency,rates);
                return <Row key={account.id} icon={<Icon size={19}/>} title={accountName(account)} subtitle={account.due ? t('due')+' '+dateLabel(account.due) : account.currency}
                  value={<>{formatAccount(account)}{account.currency !== prefs.currency && !prefs.privacy && converted !== null && <small>≈ {money(converted)}</small>}</>} action={() => setSelected(account)}/>;
              })}
            </section>;
          })}
          </div>
          {!active.some(account => (!filter || account.kind === filter) && accountName(account).toLowerCase().includes(search.trim().toLowerCase())) && <p className="message">{t('empty')}</p>}
          {state.history.some(item => item.action === 'save' || item.action === 'archive') && section('corrections',state.history.filter(item => item.action === 'save' || item.action === 'archive').slice().reverse().map((item,index) =>
            <Row key={item.at+index} title={nameOf(item.id)} subtitle={t(item.action === 'save' ? 'correctionSave' : 'correctionArchive')+' · '+dateLabel(item.at)}/>))}
        </>}
        {page === 'capture' && <>
          {!privateMode&&<BankPdfCheck zh={zh} format={(units,currency)=>money(units,currency,true)}/>}
          <EvidenceCapture book={journal} evidence={evidence} t={t} money={money} accounts={active} accountName={nameOf}
            privateMode={privateMode} saveOriginal={saveOriginal} commit={(book,updated:Evidence) => commit({...state,journal:book,evidence:updated})}/>
          <div className="columns capture-columns legacy-capture">
          {section('manual',<form onSubmit={review} className="form">
            <div className="quick-choices" role="group" aria-label={t('quick')}>{quickTypes.map(type =>
              <button key={type} type="button" className="choice" aria-pressed={draftType === type} onClick={() => chooseDraft(type)}>{t(type)}</button>)}</div>
            <label>{t('draftType')}<select aria-label={t('draftType')} value={draftType} onChange={event => chooseDraft(event.target.value as CaptureType)}>
              {captureTypes.map(type => <option key={type} value={type}>{t(captureLabel(type))}</option>)}
            </select></label>
            <label>{draftType === 'investmentMove' ? t('brokerAccount') : t('account')}<select aria-label={draftType === 'investmentMove' ? t('brokerAccount') : t('account')} key={draftType+captureAccount} name="account" required defaultValue={eligible.some(account => account.id === captureAccount) ? captureAccount : eligible[0]?.id ?? ''}><option value="" disabled>{t('account')}</option>{optAccounts(eligible)}</select></label>
            {needsDestination && <label>{t(draftType === 'investmentMove' ? 'cashAccount' : 'destination')}<select aria-label={t(draftType === 'investmentMove' ? 'cashAccount' : 'destination')} name="destination" required defaultValue=""><option value="" disabled>{t('account')}</option>{optAccounts(destinationsForDraft)}</select></label>}
            {draftType === 'investmentMove' && <label>{t('direction')}<select aria-label={t('direction')} name="direction"><option value="in">{t('fundInvestment')}</option><option value="out">{t('withdrawInvestment')}</option></select></label>}
            {(draftType === 'income' || draftType === 'expense') && <label>{t('category')}<select key={draftType} name="category" aria-label={t('category')} defaultValue=""><option value="">{t('uncategorized')}</option>{(draftType === 'income' ? incomeCategories : expenseCategories).map(item => <option key={item} value={item}>{t(item)}</option>)}</select></label>}
            <div className="form-grid"><label>{t(updatesBalance ? 'newBalance' : 'amount')}<input key={draftType} name="amount" inputMode="decimal" required placeholder="0.00" maxLength={14}/></label>
            <label>{t('date')}<input name="date" type="date" required defaultValue={today} max={today}/></label></div>
            <label>{t('note')}<input name="note" maxLength={120}/></label>
            <button className="primary" type="submit">{t('review')} <ArrowRight size={17}/></button>
          </form>)}
          <div className="settings-stack">
            {section('imports',<div className="form">
              <p className="muted">{t('csvInstructions')}</p>
              <div className="file-actions"><label className="file-trigger secondary compact"><Upload size={16}/>{t(csvPending ? 'readingFile' : 'chooseCsv')}<input aria-label={t('chooseCsv')} type="file" accept=".csv,text/csv" disabled={csvPending}
                onChange={event => {const file = event.currentTarget.files?.[0];event.currentTarget.value='';void loadStatement(file);}}/></label>
              <a className="secondary compact" href="/statement-template.csv" download>{t('csvTemplate')}</a></div>
              {!privateMode && <small>{t('mockImport')}</small>}
            </div>)}
            {lastPost.length > 0 && notice !== 'posted' && section('activity',<Row title={t('undoLast')} action={undo}/>)}
          </div>
        </div></>}
        {page === 'markets' && privateMode && <>
          <p className="message">{t('noMarket')}</p>
          {section('brokers',active.filter(account=>account.kind==='investment').map(account=><Row key={account.id} title={account.name} value={formatAccount(account)}/>))}
        </>}
        {page === 'markets' && !privateMode && <>
          <div className="message market-status"><Building2 size={19}/><div><strong>{t('noMarket')}</strong><small>{t('outdated')} · {dateLabel(asOf)}</small></div></div>
          <div className="assets-summary markets-summary"><div><p className="eyebrow">{t('ownerEquity')}</p><div className="assets-number">{groupMoney(active.filter(account => account.kind === 'investment'))}</div></div>
            <dl className="hero-metrics">
              <div><dt>{t('sampleCash')}</dt><dd>{money(500000n,'USD')}</dd></div>
              <div><dt>{t('unrealized')}</dt><dd>{money(holdings.reduce((total,item) => total+item.amount-item.cost,0n),'USD')}</dd></div>
            </dl>
          </div>
          <div className="columns">
            {section('brokers',active.filter(account => account.kind === 'investment').map(account =>
              <Row key={account.id} icon={<Building2 size={17}/>} title={account.name}
                subtitle={['moomoo','tiger'].includes(account.id) ? t('sampleCash')+' '+money(account.id === 'moomoo' ? 450000n : 50000n,'USD',true) : account.currency}
                value={formatAccount(account)}/>))}
            {section('holdings',holdings.map(item => <Row key={item.symbol} title={item.symbol} subtitle={item.title+' · '+item.venue}
              value={<>{money(item.amount,'USD',true)}<small>{t('cost')} {money(item.cost,'USD',true)}</small></>}/>))}
          </div>
          <div className="columns market-lower">
            {section('watchlist',holdings.map(item => <Row key={item.symbol} title={item.symbol} subtitle={item.title} value="—"/>))}
            {section('indexes',indexFixtures.map(item => <Row key={item.symbol} title={item.symbol} value={item.change}/>))}
          </div>
          <div className="market-lower">{section('fixtureRates',currencies.map(currency => <Row key={currency} title={currency} value={prefs.privacy ? '••••' : new Intl.NumberFormat(locale,{maximumFractionDigits:3}).format(Number(fixtureFx[currency])/1e6)+' SGD'}/>))}</div>
        </>}
        {page === 'settings' && <div className="settings-stack">
          {section('appearance',<>
            <label className="setting-row">{t('theme')}<select aria-label={t('theme')} value={prefs.theme} onChange={event => preference('theme',event.target.value as State['prefs']['theme'])}>{(['system','light','dark','aurum'] as const).map(value => <option key={value} value={value}>{t(value)}</option>)}</select></label>
            <label className="setting-row">{t('language')}<select aria-label={t('language')} value={prefs.language} onChange={event => preference('language',event.target.value as State['prefs']['language'])}>{(['system','en','zh'] as const).map(value => <option key={value} value={value}>{t(value)}</option>)}</select></label>
            <label className="setting-row">{t('base')}<select aria-label={t('base')} value={prefs.currency} onChange={event => preference('currency',event.target.value as Currency)}>{currencies.map(currency => <option key={currency}>{currency}</option>)}</select></label>
          </>)}
          {section(privateMode?'cloudWorkspace':'local',<label className="setting-row">{t('privacy')}<input className="switch" type="checkbox" checked={prefs.privacy} onChange={event => preference('privacy',event.target.checked)}/></label>)}
          {section('dataBackup',<><Row title={t('export')} subtitle={t(privateMode?'cloudBackupHint':'demoBackupHint')} action={exportData}/>
            <label className="row file-trigger"><span className="row-label"><strong>{t(backupPending ? 'readingFile' : 'restore')}</strong></span><ChevronRight className="chevron" size={17}/><input aria-label={t('restore')} type="file" accept={privateMode?'.ae1,.json':'.json,application/json'} disabled={backupPending}
              onChange={event => {const file = event.currentTarget.files?.[0];event.currentTarget.value='';void loadBackup(file);}}/></label></>)}
          {privateMode && section('cloudWorkspace',<Row title={t('cloudRefresh')} action={() => void openPrivate(true)}/>)}
          {section('connections',<Row title="Moomoo / Tiger" subtitle={t('disconnected')}/>)}
          {section('security',<Row title={t('signOut')} subtitle={t(privateMode?'cloudWorkspace':'mockSession')} action={() => session(false)}/>)}
          {section('feedback',<form className="form feedback-form" onSubmit={async event => {
            event.preventDefault();
            const form = event.currentTarget;
            const content = String(new FormData(form).get('feedback')).trim();
            if (content && await commit({...state,feedback:[...state.feedback,content]})) {form.reset();setNotice('feedbackSaved');}
          }}><label>{t('feedbackHint')}<textarea name="feedback" required maxLength={500} rows={2}/></label><button className="secondary">{t('save')}</button></form>)}
          <small className="muted">{version}</small>
        </div>}
      </div>
    </main>
    {expanded && <Modal title={t('detail')} close={() => setExpanded(false)}><Trend {...trend}/></Modal>}
    {selected && !editor && <Modal title={accountName(selected)} close={() => {setSelected(null);setArchive(false);}}>
      {archive ? <div className="form"><p>{t('archiveQuestion')}</p>{errorBox}<button className="danger" onClick={() => archiveAccount(selected)}>{t('archive')}</button><button className="secondary" onClick={() => setArchive(false)}>{t('cancel')}</button></div> :
      <><Row title={t('balance')} value={formatAccount(selected)}/>{selected.due && <Row title={t('due')} value={dateLabel(selected.due)}/>}
      <AccountEvidence book={journal} evidence={evidence} t={t} money={money} account={selected} accountName={nameOf}
        onAnchor={async documentId => {
          try {
            const result=acceptAnchor(journal,evidence,documentId,new Date().toISOString());
            return commit({...state,journal:result.book,evidence:result.evidence});
          } catch {return false;}
        }}/>
      <h3 className="section-title">{t('activity')}</h3>
      {entries.filter(entry => entry.account === selected.id).slice().reverse().map(entry => <Row key={entry.id} title={entryLabel(entry)} subtitle={entryDetail(entry)} value={money(BigInt(entry.amount),selected.currency,true)}/>)}
      {!entries.some(entry => entry.account === selected.id) && <p className="muted section-title">{t('noEntries')}</p>}
      {state.snapshots.some(snapshot => snapshot.balances.some(item => item.account === selected.id)) && <><h3 className="section-title">{t('snapshotHistory')}</h3>
        {state.snapshots.slice().reverse().map(snapshot => {
          const item = snapshot.balances.find(record => record.account === selected.id);
          return item && <Row key={snapshot.id} title={dateLabel(snapshot.date)} value={money(BigInt(item.opening),item.currency,true)}/>;
        })}</>}
      <div className="modal-actions"><button className="primary" onClick={() => {chooseDraft('adjustment');setCaptureAccount(selected.id);setSelected(null);location.hash='capture';}}>{t('updateBalance')}</button><button className="secondary" onClick={() => edit(selected)}>{t('edit')}</button><button className="link-btn" onClick={() => setArchive(true)}>{t('archive')}</button></div></>}
    </Modal>}
    {editor && <Modal title={t(editor === 'new' ? 'add' : 'edit')} close={() => {setEditor(null);setError(null);}}>
      <form className="form" onSubmit={saveAccount}>
        {syncBox}{errorBox}<label>{t('name')}<input name="name" required maxLength={48} defaultValue={editor === 'new' ? '' : editor.name}/></label>
        {editor === 'new' && <label>{t('statementAlias')}<input name="statementId" maxLength={80}/></label>}
        <label>{t('kind')}<select aria-label={t('kind')} value={editorKind} disabled={editor !== 'new'} onChange={event => setEditorKind(event.target.value as Kind)}>{kinds.map(kind => <option key={kind} value={kind}>{t(kind)}</option>)}</select></label>
        <div className="form-grid"><label>{t('currency')}<select aria-label={t('currency')} name="currency" disabled={editor !== 'new'} defaultValue={editor === 'new' ? prefs.currency : editor.currency}>{currencies.map(currency => <option key={currency}>{currency}</option>)}</select></label>
        {editor === 'new' && !prefs.privacy && <label>{t('opening')}<input name="opening" inputMode="decimal" required maxLength={14} defaultValue="0"/></label>}
        {editor === 'new' && prefs.privacy && <input name="opening" type="hidden" value="0"/>}</div>
        {['receivable','liability'].includes(editorKind) && <label>{t('due')}<input name="due" type="date" defaultValue={editor === 'new' ? '' : editor.due}/></label>}
        <button className="primary" disabled={syncing}>{t('save')}</button>
      </form>
    </Modal>}
    {(backup || archiveFile) && <Modal title={t('restore')} close={() => {setBackup(null);setArchiveFile(null);setError(null);}}>
      <div className="form"><p>{t(privateMode?'cloudRestoreConfirm':'restoreQuestion')}</p>{syncBox}{errorBox}</div>
      {backup && <><Row title={t('assets')} value={backup.accounts.length}/><Row title={t('activity')} value={backup.entries.length}/></>}
      {archiveFile && <p>{archiveFile.name}</p>}
      <div className="modal-actions"><button className="danger" disabled={syncing} onClick={restoreBackup}>{t('confirmRestore')}</button><button className="secondary" onClick={() => {setBackup(null);setArchiveFile(null);setError(null);}}>{t('cancel')}</button></div>
    </Modal>}
    {draft && <Modal title={t('review')} close={() => {setDraft(null);setError(null);}}>
      {syncBox}{errorBox}
      {draft[0].kind === 'adjustment' && (() => {
        const account = accounts.find(item => item.id === draft[0].account)!;
        return <Row title={t('newBalance')} value={money(balanceAt(account,[...operationalEntries,...draft],draft[0].date),account.currency,true)}/>;
      })()}
      {draft.map(entry => <Row key={entry.id} title={nameOf(entry.account)} subtitle={entryDetail(entry)+' · '+entryLabel(entry)} value={money(BigInt(entry.amount),accounts.find(account => account.id === entry.account)?.currency,true)}/>)}
      <div className="modal-actions"><button className="primary" disabled={syncing} onClick={post}>{t('confirm')}</button><button className="secondary" onClick={() => {setDraft(null);setError(null);}}>{t('cancel')}</button></div>
    </Modal>}
  </div>;
}
const ownDevice=new URLSearchParams(location.search).get('ledger')==='local'||
  !cloudMode&&import.meta.env.VITE_AURUM_LOCAL==='true';
const LocalWorkspace=lazy(()=>import('./LocalWorkspace.tsx'));
createRoot(document.getElementById('root')!).render(ownDevice?
  <Suspense fallback={<main className="login"><div className="login-card"><BrandIcon large/></div></main>}>
    <LocalWorkspace demo={exit=><App leaveDemo={exit}/>}/>
  </Suspense>:cloudMode && import.meta.env.VITE_AURUM_INCREMENTAL === 'true' ? <IncrementalWorkspace demo={exit=><App leaveDemo={exit}/>}/> : <App/>);
