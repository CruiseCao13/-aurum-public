import {useEffect,useId,useRef,useState,type FormEvent,type ReactNode} from 'react';
import {ArrowDownLeft,ArrowLeftRight,ArrowUpRight,X} from 'lucide-react';
import {currencies,expenseCategories,incomeCategories,singaporeDate,type Currency} from './core.ts';
import {accountKinds,type AccountKind,type JournalAccount} from './finance/journal.ts';
import {copy} from './labels.ts';

export type Translate=(en:string,zh:string)=>string;
export const kindOf=(account:JournalAccount):AccountKind=>account.profile?.kind??
  (account.role==='liability'?'liability':account.ownership?.purpose==='investment'?'investment':
    account.ownership?.purpose==='receivable'?'receivable':'cash');
export const kindName=(kind:AccountKind,tr:Translate)=>({
  bank:tr('Bank','银行'),cash:tr('Cash','现金'),investment:tr('Brokerage','证券'),
  savings:tr('Savings','储蓄'),receivable:tr('Receivables','应收款'),liability:tr('Liabilities','负债'),other:tr('Other assets','其他资产')
})[kind];
export const payOptions=(accounts:JournalAccount[])=>accounts.filter(account=>!account.profile?.archived&&account.role==='asset'&&
  ['bank','cash','savings'].includes(kindOf(account)));
const providers=['DBS / POSB','OCBC','Tiger','Moomoo'];
export type EntryKind='income'|'expense'|'transfer';

export function WorkspaceSheet({title,close,tr,children}:{title:string;close:()=>void;tr:Translate;children:ReactNode}) {
  const ref=useRef<HTMLDialogElement>(null);
  const id=useId();
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className="workspace-sheet" aria-labelledby={id} onCancel={event=>{event.preventDefault();close();}}>
    <header className="dialog-head"><h2 id={id}>{title}</h2><button type="button" className="icon-btn" aria-label={tr('Close','关闭')} onClick={close}><X size={19}/></button></header>
    {children}
  </dialog>;
}

export function AccountForm({account,defaultCurrency,tr,busy,submit}:{account?:JournalAccount;defaultCurrency:Currency;tr:Translate;busy:boolean;submit:(event:FormEvent<HTMLFormElement>,kind:AccountKind)=>void}) {
  const [kind,setKind]=useState<AccountKind>(account?kindOf(account):'bank');
  const [institution,setInstitution]=useState(account?.profile?.institution??'');
  const [preset,setPreset]=useState(providers.includes(institution)?institution:institution?'custom':'');
  const [name,setName]=useState(account?.label??'');
  return <form className="form workspace-form" onSubmit={event=>submit(event,kind)}>
    <label>{tr('Account type','账户类型')}<select aria-label={tr('Account type','账户类型')} value={kind} disabled={!!account} onChange={event=>setKind(event.target.value as AccountKind)}>
      {accountKinds.map(item=><option key={item} value={item}>{kindName(item,tr)}</option>)}
    </select></label>
    <label>{tr('Institution','机构')}<select aria-label={tr('Institution','机构')} value={preset} onChange={event=>{
      const value=event.target.value;
      setPreset(value);setInstitution(value==='custom'?'':value);
      if(!name&&providers.includes(value)) setName(value);
      if(!account&&['Tiger','Moomoo'].includes(value)) setKind('investment');
    }}>
      <option value="">{tr('No institution','无所属机构')}</option>
      {providers.map(item=><option key={item}>{item}</option>)}
      <option value="custom">{tr('Custom institution','自定义机构')}</option>
    </select></label>
    {preset==='custom'&&<label>{tr('Institution name','机构名称')}<input value={institution} onChange={event=>setInstitution(event.target.value)} maxLength={80} required/></label>}
    <input name="institution" type="hidden" value={institution}/>
    <label>{tr('Account name','账户名称')}<input name="name" value={name} onChange={event=>setName(event.target.value)} maxLength={80} required placeholder={tr('Everyday account','例如：日常支出')}/></label>
    <div className="form-grid">
      <label>{tr('Currency','币种')}<select aria-label={tr('Currency','币种')} name="currency" defaultValue={account?.currency??defaultCurrency} disabled={!!account}>
        {currencies.map(item=><option key={item}>{item}</option>)}
      </select></label>
      {!account&&<label>{tr('Opening balance','期初余额')}<input name="opening" inputMode="decimal" maxLength={18} placeholder="0.00"/></label>}
    </div>
    {!account&&<label>{tr('Balance date','余额日期')}<input name="date" type="date" defaultValue={singaporeDate()} max={singaporeDate()} required/></label>}
    {account&&<p className="muted">{tr('The original currency and account type are tied to its ledger history.','原始币种和账户类型随已有流水保留。')}</p>}
    <button className="primary" disabled={busy}>{tr('Save account','保存账户')}</button>
  </form>;
}

export function EntryForm({accounts,tr,accountId,busy,submit}:{accounts:JournalAccount[];tr:Translate;accountId?:string;busy:boolean;submit:(event:FormEvent<HTMLFormElement>,kind:EntryKind)=>void}) {
  const [type,setType]=useState<EntryKind>('expense');
  const [account,setAccount]=useState(accounts.some(row=>row.id===accountId)?accountId!:accounts[0]?.id??'');
  const wallet=accounts.find(row=>row.id===account);
  const targets=accounts.filter(row=>row.id!==account&&row.currency===wallet?.currency);
  const zh=tr('en','zh')==='zh';
  const types=[['expense',tr('Expense','支出'),ArrowUpRight],['income',tr('Income','收入'),ArrowDownLeft],['transfer',tr('Transfer','转账'),ArrowLeftRight]] as const;
  const categories=type==='income'?incomeCategories:expenseCategories;
  return <form className="form workspace-form" onSubmit={event=>submit(event,type)}>
    <div className="segments entry-types" role="group" aria-label={tr('Entry type','记账类型')}>
      {types.map(([key,label,Icon])=><button key={key} type="button" aria-pressed={type===key} onClick={()=>setType(key)}><Icon size={16}/>{label}</button>)}
    </div>
    <label className="entry-amount">{tr('Amount','金额')}<span><b>{wallet?.currency}</b><input aria-label={tr('Amount','金额')} name="amount" inputMode="decimal" placeholder="0.00" maxLength={18} required/></span></label>
    <div className="form-grid">
      <label>{tr('Account','账户')}<select aria-label={tr('Account','账户')} name="account" value={account} onChange={event=>setAccount(event.target.value)} required>
        {accounts.map(row=><option key={row.id} value={row.id}>{row.label??row.id} · {row.currency}</option>)}
      </select></label>
      <label>{tr('Date','日期')}<input name="date" type="date" defaultValue={singaporeDate()} max={singaporeDate()} required/></label>
    </div>
    {type==='transfer'?targets.length>0?<label>{tr('Destination account','转入账户')}<select aria-label={tr('Destination account','转入账户')} name="to" required key={account}>
      {targets.map(row=><option key={row.id} value={row.id}>{row.label??row.id}</option>)}
    </select></label>:<p className="muted">{tr('Add a second account in this currency to transfer.','转账需要另一个同币种账户。')}</p>:
    <label>{tr('Category','分类')}<select name="category" key={type}><option value="">{tr('Other','其他')}</option>
      {categories.map(item=><option key={item} value={item}>{copy[item][zh?1:0]}</option>)}
      {type==='expense'&&<><option value="education">{tr('Education','教育')}</option><option value="health">{tr('Health','健康')}</option><option value="self-development">{tr('Personal development','自我提升')}</option></>}
    </select></label>}
    <label>{tr('Note','备注')}<input name="memo" maxLength={120} placeholder={tr('Optional','可选')}/></label>
    <button className="primary" disabled={busy||!wallet||(type==='transfer'&&!targets.length)}>{tr('Review entry','核对交易')}</button>
  </form>;
}
