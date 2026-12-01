import type {Currency} from './core.ts';
import type {ExchangePreview as Preview} from './server/exchange-import.ts';
import {describeLedgerError,LedgerHttpError,requestV2} from './incremental-client.ts';

export type SelectedExchange={file:File;preview:Preview;op:string};
const labels:Record<string,[string,string]>={
  missing_balances:['Missing balances or totals','缺少余额或汇总金额'],
  row_count:['Row count differs','流水笔数不符'],
  missing_dates:['Missing posting date','缺少入账日期'],
  source_totals:['Totals differ from the statement','流水合计与账单不符'],
  unreconciled_statement:['Statement has not reconciled','账单尚未对平'],
  page_check:['Page totals require review','分页余额待核对'],
  balance_discrepancy:['Opening and closing do not reconcile','期初与期末余额无法对平'],
  running_balance:['Running balance differs','逐笔余额不符'],
  continuity:['Adjacent statement balances differ','相邻期间余额不衔接'],
  payroll_unmatched:['Bank salary credit not matched','尚未匹配工资到账'],
  payroll_unreconciled:['Payroll totals require review','工资汇总待核对'],
  broker_difference:['Reported NAV differs from its components','报告权益与现金及股票等构成有差额'],
  broker_incomplete:['Broker valuation data incomplete','券商估值资料不全'],
  source_only:['Source recorded without transactions','保留来源，未提供流水'],
};
type Translate=(en:string,zh:string)=>string;
export function exchangeIssue(key:string,tr:Translate) {
  return tr(...(labels[key]??['Needs review','待核对']));
}

export function exchangeRequest(file:File) {
  return {method:'POST',headers:{'Content-Type':'application/json','X-Aurum-Intent':'write','X-Aurum-File-Name':encodeURIComponent(file.name)},body:file};
}
export async function previewExchange(file:File):Promise<SelectedExchange> {
  return {file,preview:await requestV2<Preview>('exchange/preview',exchangeRequest(file)),op:crypto.randomUUID()};
}
export async function confirmExchange(selection:SelectedExchange) {
  const request=exchangeRequest(selection.file);
  const init={...request,headers:{...request.headers,'If-Match':'"'+selection.preview.revision+'"','Idempotency-Key':selection.op}};
  try {return await requestV2<{revision:number;duplicate?:boolean}>('exchange/confirm',init);}
  catch(error) {
    if(error instanceof LedgerHttpError) throw error;
    return requestV2<{revision:number;duplicate?:boolean}>('exchange/confirm',init);
  }
}
export function explainExchange(error:unknown,zh:boolean) {
  const tr:Translate=(en,han)=>zh?han:en;
  if(error instanceof LedgerHttpError) {
    const code=error.code??'';
    if(code==='exchange_version') return tr('Use an Aurum exchange draft 0.1 JSON package.','请选择 Aurum 交换协议 draft 0.1 的 JSON 文件。');
    if(code==='body_limit'||code==='exchange_ledger_limit') return tr('The package exceeds the import limit.','数据包超过单次导入上限。');
    if(code==='exchange_account_ambiguous'||code==='exchange_account_conflict') return tr(
      'An account alias conflicts with the ledger. Check the institution, currency and masked suffix.','账户标识与账本冲突，请核对机构、币种和脱敏尾号。');
    if(code.startsWith('exchange_schema_')) return tr('Invalid data in field ','字段格式不符：')+code.slice('exchange_schema_'.length);
    if(code.startsWith('exchange_')) return tr('The package references, dates or totals failed validation.','数据包的引用、日期或汇总未通过校验。')+' ('+code.slice(9)+')';
  }
  return describeLedgerError(error,zh);
}

export function ExchangePreview({selection,busy,accept,close,tr,format}:{selection:SelectedExchange;busy:boolean;accept:()=>void;close:()=>void;tr:Translate;format:(amount:bigint,currency:Currency)=>string}) {
  const {preview,file}=selection;
  return <div className="form statement-preview" aria-busy={busy}>
    <h3>{tr('Review exchange package','核对 JSON 数据包')}</h3>
    <p dir="auto">{file.name}</p>
    <p className="muted">{preview.baseCurrency} · {preview.zone}</p>
    {preview.duplicate?<p role="status">{tr('All sources are already in the ledger.','所有来源均已导入。')}</p>:<>
      <p>{tr(
        `Ledger entries ${preview.posted} · Opening balances ${preview.openingCount} · Payslips ${preview.payroll} · Positions ${preview.holdings}`,
        `入账 ${preview.posted} 笔 · 期初余额 ${preview.openingCount} 个 · 工资单 ${preview.payroll} 份 · 持仓 ${preview.holdings} 项`)}</p>
      <p className="muted">{tr(
        `Matched transfers ${preview.matchedTransfers} · Awaiting match ${preview.transferCandidates} · Duplicates ${preview.duplicates} · To review ${preview.unresolved}`,
        `已匹配 ${preview.matchedTransfers} 组转账 · ${preview.transferCandidates} 笔待匹配 · 重复 ${preview.duplicates} 笔 · 待核对 ${preview.unresolved} 项`)}</p>
    </>}
    <details className="unified-evidence-row" open><summary>{tr('Accounts and ownership','账户及归属')}</summary>
      <ul className="backup-history">{preview.accounts.map(item=><li key={item.id}>
        <strong>{item.name} · {item.currency}</strong>
        <small>{[item.institution,item.suffix,item.created?tr('New account','新建账户'):tr('Existing account','关联已有账户')].filter(Boolean).join(' · ')}</small>
        <small>{item.ppm===null?tr('Ownership share unknown','归属比例未知'):new Intl.NumberFormat(tr('en-SG','zh-SG'),{style:'percent',maximumFractionDigits:4}).format(item.ppm/1_000_000)}
          {' · '}{({personal:tr('Personal','个人'),joint:tr('Joint','共有'),custodial:tr('Custodial','代管'),unknown:tr('Unknown','未知')})[item.ownership]}</small>
      </li>)}</ul>
    </details>
    {!!(preview.gaps.length||preview.statements.some(row=>row.issue.length)||preview.otherIssues.length||preview.reviewNotes.length)&&<div>
      <h4>{tr('Needs review','待核对')}</h4>
      {preview.gaps.map(item=><p key={item.account}>{item.account} · {tr('Coverage gaps','账期缺口')} · {item.months.join(' · ')}</p>)}
      {preview.statements.filter(row=>row.issue.length).map((row,index)=><p key={index}>
        {row.account} · {row.from} → {row.to} · {row.issue.map(issue=>exchangeIssue(issue,tr)).join(' · ')}</p>)}
      {preview.otherIssues.map((item,index)=><p key={index}>{item.name} · {item.issues.map(issue=>exchangeIssue(issue,tr)).join(' · ')}</p>)}
      {preview.reviewNotes.map((note,index)=><p dir="auto" key={index}>{note}</p>)}
    </div>}
    {!!preview.transfers.length&&<details className="unified-evidence-row">
      <summary>{tr('Transfers awaiting a counterpart','待匹配转账')}</summary>
      <ul className="backup-history">{preview.transfers.map((row,index)=><li key={index}>
        <strong>{row.description||row.account} · {format(BigInt(row.amount),row.currency)}</strong>
        <small>{row.account} · {row.date}</small></li>)}</ul>
    </details>}
    <details className="unified-evidence-row"><summary>{tr('Sources','资料来源')}</summary>
      <ul className="backup-history">{preview.sources.map((source,index)=><li key={index}><strong dir="auto">{source.name}</strong>
        <small>{source.from} → {source.to}{source.duplicate?' · '+tr('Previously imported','已导入'):''}</small></li>)}</ul>
    </details>
    <div className="data-actions">
      {!preview.duplicate&&<button className="primary" disabled={busy} onClick={accept}>
        {busy?tr('Confirming…','正在确认…'):tr('Confirm package import','确认导入数据包')}</button>}
      <button className="secondary compact" disabled={busy} onClick={close}>{tr('Close preview','关闭预览')}</button>
    </div>
  </div>;
}
