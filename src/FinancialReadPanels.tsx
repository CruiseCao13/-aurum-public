import {LedgerOriginal,saveDownload} from './LedgerOriginal.tsx';
import type {ExchangeSnapshot} from './finance/exchange-portfolio.ts';
import {minor} from './finance/exchange.ts';
import {useState,type FormEvent} from 'react';
import {asDecimal,currencies,parseAmount,singaporeDate,type Currency} from './core.ts';
import type {BrokerPerformance} from './finance/broker.ts';
import type {brokerStatementReturns,investmentAllocation} from './finance/investment-returns.ts';
import {parseMarketHistory,type MarketObservation} from './finance/market-history.ts';
import type {attributeSecurity} from './finance/investment-attribution.ts';
import type {cashStatement,monthlySavings,FinancialReport} from './finance/report.ts';
import {momentInstant,type JournalAccount,type JournalEvent,type Moment} from './finance/journal.ts';
import {describeLedgerError,requestV2,LedgerHttpError,unifiedWrite} from './incremental-client.ts';
import {WorkspaceSheet} from './WorkspaceForms.tsx';

type Format=(units:bigint,currency:Currency)=>string;
type LinkedOriginal={document:string;locator:string;name:string;available:boolean;source?:{
  reference:string;counterparty?:string;activity:Moment;booking?:Moment;settled?:Moment
}};
type Trades={through:number;cursor:string|null;events:Array<{seq:number;event:JournalEvent}>};
export function TransactionPanel({chart,zh,format,revision,refresh}:{chart:JournalAccount[];zh:boolean;format:Format;revision:number;refresh:()=>Promise<void>}) {
  const [page,setPage]=useState<Trades|null>(null);
  const [query,setQuery]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const [change,setChange]=useState<{event:JournalEvent;mode:'correct'|'delete'}>();
  const [changeError,setChangeError]=useState('');
  const [signIn,setSignIn]=useState(false);
  const [proof,setProof]=useState<Record<string,LinkedOriginal[]>>({});
  const tr=(en:string,han:string)=>zh?han:en;
  async function read(filters:string,next?:Trades) {
    setBusy(true);setError(false);
    try {
      const params=new URLSearchParams(filters);
      if(next?.cursor) {params.set('through',String(next.through));params.set('cursor',next.cursor);}
      const data=await requestV2<Trades>('transactions?'+params);
      setPage(next?{...data,events:[...next.events,...data.events]}:data);
    } catch {setError(true);}
    finally {setBusy(false);}
  }
  function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values=new FormData(event.currentTarget),params=new URLSearchParams();
    for(const [key,value] of values) if(String(value).trim()) params.set(key,String(value).trim());
    setQuery(params.toString());void read(params.toString());
  }
  async function showProof(id:string) {
    if(proof[id]) return;
    try {
      const data=await requestV2<LinkedOriginal[]>('evidence/links?'+new URLSearchParams({event:id}));
      setProof(old=>({...old,[id]:data}));
    } catch {setError(true);}
  }
  async function submitChange(form:FormEvent<HTMLFormElement>) {
    form.preventDefault();
    if(!change||busy) return;
    const fields=new FormData(form.currentTarget);
    let body:unknown={action:'delete',id:change.event.id};
    if(change.mode==='correct') {
      try {
        const amount=parseAmount(String(fields.get('amount')));
        if(amount<=0n) throw new Error();
        body={action:'correct',id:change.event.id,amount:String(amount),posted:fields.get('date'),memo:fields.get('memo')};
      } catch {setChangeError(tr('Check the amount.','请核对金额。'));return;}
    }
    setBusy(true);setChangeError('');setSignIn(false);
    try {await unifiedWrite('transactions/change',revision,body);}
    catch(error) {
      setSignIn(error instanceof LedgerHttpError&&error.code==='fresh_access_required');
      setChangeError(describeLedgerError(error,zh));setBusy(false);return;
    }
    setChange(undefined);
    try {await refresh();await read(query);}
    catch {setError(true);}
    finally {setBusy(false);}
  }
  const labels:Record<string,string>={transfer:tr('Transfer','转账'),income:tr('Income','收入'),expense:tr('Expense','支出'),
    loan:tr('Loan','借贷'),trade:tr('Investment','投资'),send:tr('Funds in transit','在途资金'),receive:tr('Transfer received','转账到账'),
    exchange:tr('Currency exchange','换汇'),unknown:tr('Needs review','待确认'),classify:tr('Classification','分类调整')};
  return <section className="panel incremental-section">
    <h2 className="section-title">{tr('All transactions','全部交易')}</h2>
    <form className="form" onSubmit={submit}>
      <label>{tr('Search','搜索')}<input name="search" maxLength={100} placeholder={tr('Note or reference','摘要或编号')}/></label>
      <label>{tr('Account','账户')}<select name="account"><option value="">{tr('All accounts','全部账户')}</option>
        {chart.filter(row=>['asset','liability'].includes(row.role)).map(row=><option key={row.id} value={row.id}>{row.label??row.id}</option>)}</select></label>
      <div className="form-grid">
        <label>{tr('Currency','币种')}<select name="currency"><option value="">{tr('All','全部')}</option>{currencies.map(code=><option key={code}>{code}</option>)}</select></label>
        <label>{tr('Type','类别')}<select name="kind"><option value="">{tr('All','全部')}</option>
          {Object.entries(labels).map(([key,value])=><option key={key} value={key}>{value}</option>)}</select></label>
      </div>
      <button className="primary" disabled={busy}>{tr('Show transactions','查询交易')}</button>
      {error&&<p className="message error" role="alert">{tr('Could not load transactions.','暂时无法读取交易。')}</p>}
    </form>
    {page?.events.map(({seq,event})=>{
      const source=event.dates?.activity;
      return <details className="unified-evidence-row" key={seq}>
        <summary>{event.memo||labels[event.kind]||tr('Ledger entry','账本记录')} <small>{source?.date??event.posted??tr('Opening balance','期初余额')}</small></summary>
        <div className="form">
          {momentInstant(source)&&<p>{tr('Transaction time','交易时间')} {momentInstant(source)}</p>}
          {event.posted&&<p>{tr('Booking','入账')} {momentInstant(event.dates?.booking)??event.posted}</p>}
          {event.dates?.settled&&<p>{tr('Settlement','结算')} {momentInstant(event.dates.settled)??event.dates.settled.date}</p>}
          {event.postings.map(line=>{
            const account=chart.find(row=>row.id===line.account);
            return account&&['asset','liability','transit'].includes(account.role)?<p key={line.account}>{account.label??line.account} · {format(BigInt(line.units),account.currency)}</p>:null;
          })}
          {event.posted&&['income','expense','transfer'].includes(event.kind)&&event.sourceKeys.length===1&&
            event.sourceKeys[0].startsWith('manual/')&&<div className="data-actions">
            <button className="secondary compact" onClick={()=>{setChangeError('');setSignIn(false);setChange({event,mode:'correct'});}}>{tr('Correct entry','纠正交易')}</button>
            <button className="secondary compact" onClick={()=>{setChangeError('');setSignIn(false);setChange({event,mode:'delete'});}}>{tr('Delete entry','删除交易')}</button>
          </div>}
          <button className="secondary compact" onClick={()=>void showProof(event.id)}>{tr('View evidence','查看凭证')}</button>
          {proof[event.id]?.map(link=><div key={link.document+link.locator}>
            {link.available?<LedgerOriginal className="secondary compact" id={link.document} name={link.name}>{link.name} · {link.locator}</LedgerOriginal>:
              <p className="muted">{link.name} · {link.locator} · {tr('Original unavailable','原件缺失')}</p>}
            {link.source&&<p className="muted">{link.source.reference}{link.source.counterparty?' · '+link.source.counterparty:''}
              {momentInstant(link.source.activity)?' · '+momentInstant(link.source.activity):''}</p>}
          </div>)}
          {proof[event.id]?.length===0&&<p className="muted">{tr('No linked evidence','暂无关联凭证')}</p>}
        </div>
      </details>;
    })}
    {page&&page.events.length===0&&<p className="section-title muted">{tr('No transactions found.','暂无交易。')}</p>}
    {page?.cursor&&<div className="form"><button className="secondary" disabled={busy} onClick={()=>void read(query,page)}>{tr('Load more','加载更多')}</button></div>}
    {change&&<WorkspaceSheet tr={tr} close={()=>{if(!busy)setChange(undefined);}}
      title={change.mode==='delete'?tr('Delete this entry?','确认删除交易？'):tr('Correct this entry','纠正交易')}>
      <form className="form" onSubmit={event=>void submitChange(event)}>
        <p>{tr('Aurum records a reversal and keeps the original in the audit history.','Aurum 会记录冲销，并在审计历史中保留原交易。')}</p>
        {change.mode==='correct'&&<>
          <label>{tr('Amount','金额')}<input name="amount" inputMode="decimal" required
            defaultValue={asDecimal(BigInt(change.event.postings[0].units)).replace(/^-/,'')}/></label>
          <label>{tr('Date','日期')}<input name="date" type="date" required defaultValue={change.event.posted??''} max={singaporeDate()}/></label>
          <label>{tr('Note','备注')}<input name="memo" defaultValue={change.event.memo??''} maxLength={400}/></label>
        </>}
        {changeError&&<p role="alert" className="message error">{changeError}</p>}
        {signIn&&<a className="secondary" href="/cdn-cgi/access/logout">{tr('Sign in again','重新登录')}</a>}
        <button className="primary" disabled={busy}>{change.mode==='delete'?tr('Confirm delete','确认删除'):tr('Confirm correction','确认纠正')}</button>
      </form>
    </WorkspaceSheet>}
  </section>;
}

type Attribution=NonNullable<ReturnType<typeof attributeSecurity>>;
type OverviewReport=FinancialReport&{year?:number;cashFlow:ReturnType<typeof cashStatement>;monthlySavings:ReturnType<typeof monthlySavings>;
  attribution?:Array<Attribution&{account:string}>;revision:number;allocation?:ReturnType<typeof investmentAllocation>;investmentReturns?:ReturnType<typeof brokerStatementReturns>;brokerage:BrokerPerformance[];brokerageSnapshots?:ExchangeSnapshot[];
  wealth:Array<{currency:Currency;opening:string;change:string|null;other:string|null}>};
function offsetMonth(day:string,shift:number) {
  const value=new Date(day+'T00:00:00Z');
  const first=new Date(Date.UTC(value.getUTCFullYear(),value.getUTCMonth()+shift,1));
  const end=new Date(Date.UTC(first.getUTCFullYear(),first.getUTCMonth()+1,0)).getUTCDate();
  first.setUTCDate(Math.min(value.getUTCDate(),end));
  return first.toISOString().slice(0,10);
}
function categoryLabel(value:string,zh:boolean) {
  const map:Record<string,[string,string]>={education:['Education','教育'],health:['Health','健康'],
    'self-development':['Personal development','自我提升'],expense:['Other expenses','其他支出']};
  return map[value]?.[zh?1:0]??value;
}
export function ReportPanel({zh,format,masked,currency}:{zh:boolean;format:Format;masked:boolean;currency:Currency}) {
  const [snapshots,setSnapshots]=useState<Array<{id:string;date:string;currency:Currency;net:string|null}>>([]);
  const [report,setReport]=useState<OverviewReport|null>(null)
  const [comparison,setComparison]=useState<OverviewReport|null>(null);
  const [compare,setCompare]=useState('none');
  const [compareUnavailable,setCompareUnavailable]=useState(false);
  const [error,setError]=useState(false);
  const [waiting,setWaiting]=useState(false);
  const [period,setPeriod]=useState('month');
  const [quotes,setQuotes]=useState<{csv:string;rows:MarketObservation[]}>();
  const [quoteStatus,setQuoteStatus]=useState('');
  const [quoteWriting,setQuoteWriting]=useState(false);
  const today=singaporeDate();
  const tr=(en:string,han:string)=>zh?han:en;
  const brokerSnapshots=report?.brokerageSnapshots??[];
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();setWaiting(true);setError(false);setCompareUnavailable(false);
    const form=new FormData(event.currentTarget);
    const from=period==='2026'?'2026-01-01':period==='year'?today.slice(0,4)+'-01-01':period==='month'?today.slice(0,7)+'-01':String(form.get('from'));
    const to=period==='custom'?String(form.get('to')):period==='2026'&&today>'2026-12-31'?'2026-12-31':today;
    try {
      const statement=await requestV2<OverviewReport>('reports?'+new URLSearchParams(period==='2026'?{year:'2026',currency}:{from,to,currency}));
      setReport(statement);setSnapshots([]);setComparison(null);
      if(compare!=='none') {
        const shift=compare==='year'?-12:-1;
        try {
          const previous=await requestV2<OverviewReport>('reports?'+new URLSearchParams({from:offsetMonth(from,shift),to:offsetMonth(to,shift),currency}));
          if(previous.revision===statement.revision&&statement.currencies.some(row=>previous.currencies.some(prior=>prior.currency===row.currency)))
            setComparison(previous);
          else setCompareUnavailable(true);
        } catch {setCompareUnavailable(true);}
      }
      try {
        const values=await requestV2<typeof snapshots>('snapshots?'+new URLSearchParams({currency}));
        setSnapshots(values.filter(item=>item.date>=from&&item.date<=to));
      } catch {setSnapshots([]);}
    }
    catch {setReport(null);setError(true);}
    finally {setWaiting(false);}
  }
  async function quoteFile(file?:File) {
    setQuotes(undefined);setQuoteStatus('');
    if(!file) return;
    try {
      if(file.size>120*1024) throw new Error('size');
      const csv=await file.text();
      const rows=parseMarketHistory(csv);
      setQuotes({csv,rows});
    } catch {setQuoteStatus(tr('Check the CSV columns, dates and decimal values.','请核对 CSV 列、日期和小数值。'));}
  }
  async function confirmQuotes() {
    if(!quotes||quoteWriting) return;
    setQuoteWriting(true);setQuoteStatus('');
    try {
      const head=await requestV2<{revision:number}>('overview?month='+today.slice(0,7));
      await unifiedWrite('market-history',head.revision,{csv:quotes.csv});
      setQuotes(undefined);setReport(null);setComparison(null);setSnapshots([]);
      setQuoteStatus(tr('Historical prices and rates saved. Generate the statement again.','历史价格与汇率已保存，可重新生成财报。'));
    } catch(error) {setQuoteStatus(describeLedgerError(error,zh));}
    finally {setQuoteWriting(false);}
  }
  function print() {
    document.body.classList.add('print-financial-report');
    window.addEventListener('afterprint',()=>document.body.classList.remove('print-financial-report'),{once:true});
    window.print();
  }
  return <section className="panel incremental-section">
    <h2 className="section-title">{tr('Personal statement','个人财报')}</h2>
    <form className="form" onSubmit={submit}>
      <label>{tr('Period','期间')}<select value={period} onChange={event=>setPeriod(event.target.value)}>
        <option value="month">{tr('This month','本月')}</option><option value="year">{tr('This year','本年')}</option><option value="2026">{tr('2026 annual statement','2026 年度财报')}</option><option value="custom">{tr('Custom dates','自定义')}</option>
      </select></label>
      {period==='custom'&&<div className="form-grid"><label>{tr('From','开始')}<input type="date" name="from" required/></label>
        <label>{tr('To','结束')}<input type="date" name="to" required/></label></div>}
      <label>{tr('Compare','比较')}<select value={compare} onChange={event=>setCompare(event.target.value)}>
        <option value="none">{tr('None','不比较')}</option><option value="month">{tr('Previous month','上月同期')}</option>
        <option value="year">{tr('Previous year','上年同期')}</option>
      </select></label>
      <button className="primary" disabled={waiting}>{tr('Generate statement','生成财报')}</button>
    </form>
    <details className="unified-evidence-row">
      <summary>{tr('Historical prices and exchange rates','历史价格与汇率')}</summary>
      <div className="form">
        <p>{tr('Use source prices and rates for the exact valuation date. Add a source to every CSV row.',
          '请导入估值当日的原始价格和汇率，并为每行注明来源。')}</p>
        <button className="secondary compact" onClick={()=>saveDownload(new Blob(['kind,date,item,currency,value,source\n'],
          {type:'text/csv'}),'Aurum-market-history-template.csv')}>{tr('Download CSV template','下载 CSV 模板')}</button>
        <label>{tr('Choose historical values CSV','选择历史数据 CSV')}<input type="file" accept=".csv,text/csv" disabled={quoteWriting}
          onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';void quoteFile(file);}}/></label>
        {quotes&&<>
          <p>{quotes.rows.length} {tr('dated observations','条有日期的记录')}</p>
          <ul>{quotes.rows.slice(0,5).map((row,index)=><li key={index}>{row.date} · {row.item}/{row.currency} · {row.value} · {row.source}</li>)}</ul>
          <button className="secondary compact" disabled={quoteWriting} onClick={()=>void confirmQuotes()}>{tr('Confirm historical data','确认历史数据')}</button>
        </>}
        {quoteStatus&&<p role="status">{quoteStatus}</p>}
      </div>
    </details>
    {error&&<p className="message error" role="alert">{tr('Report unavailable. Try a shorter period.','暂时无法生成，或请缩短日期范围。')}</p>}
    {report&&report.currencies.length===0&&report.brokerage.length===0&&snapshots.length===0&&brokerSnapshots.length===0&&
      <p className="section-title muted">{tr('No financial records in this period.','此期间暂无财务记录。')}</p>}
    {report&&(report.currencies.length>0||report.brokerage.length>0||snapshots.length>0||brokerSnapshots.length>0)&&<>
      <div id="financial-report">
        {report.year&&<h3 className="section-title">{report.year} {tr('Annual statement','年度个人财报')}</h3>}
        <h3 className="section-title">{tr('Aurum personal statement','Aurum 个人财报')}</h3>
        <p className="section-title muted">{report.from} — {report.to}</p>
        {report.unclassified>0&&<p className="message">{tr('Some amounts require classification or ownership confirmation.','部分金额仍需确认分类或所有权。')}</p>}
        {report.currencies.map(row=><div key={row.currency}>
          <h4 className="section-title">{row.currency}</h4>
          {([
            [brokerSnapshots.length?tr('Ledger assets','账本资产'):tr('Assets','资产'),row.assets],
            [tr('Liabilities','负债'),row.liabilities],[brokerSnapshots.length?tr('Ledger net assets','账本净资产'):tr('Net assets','净资产'),row.net],
            [tr('Income','收入'),row.income],[tr('Of which salary','其中工资'),row.salary],[tr('Expenses','支出'),row.expenses],[tr('Net savings','净储蓄'),row.savings],
            [tr('Investment cash flow','投资现金流'),row.investmentCash],[tr('Ledger realized investment result','账本已实现投资损益'),row.realized]
          ] as const).map(([label,units])=><div className="row" key={label}><span>{label}</span><strong className="row-value">{format(BigInt(units),row.currency)}</strong></div>)}
          <div className="row"><span>{tr('Savings rate','储蓄率')}</span><strong className="row-value">{masked?'••••':row.savingsBasisPoints===null?'—':formatRate(row.savingsBasisPoints)}</strong></div>
        </div>)}
        {compareUnavailable&&<p className="section-title muted">{tr('Comparison unavailable for this period','此期间暂无可比较的数据')}</p>}
        {comparison&&<div>
          <h4 className="section-title">{tr('Net savings comparison','净储蓄比较')}</h4>
          <p className="section-title muted">{comparison.from} — {comparison.to}</p>
          {report.currencies.map(row=>{
            const prior=comparison.currencies.find(item=>item.currency===row.currency);
            if(!prior) return null;
            const amounts=[BigInt(row.savings),BigInt(prior.savings)];
            const scale=amounts.reduce((largest,value)=>{const abs=value<0n?-value:value;return abs>largest?abs:largest;},1n);
            return <div className="report-compare" key={row.currency}>{amounts.map((units,index)=>{
              const abs=units<0n?-units:units;
              return <div key={index}><span>{index?tr('Prior','对照期'):tr('Current','本期')}</span>
                <strong className="row-value">{format(units,row.currency)}</strong>
                {!masked&&<i aria-hidden="true" data-negative={units<0n} style={{inlineSize:(Number(abs*1000n/scale)/10)+'%'}}/>}</div>;
            })}</div>;
          })}
        </div>}
        {report.wealth.some(row=>row.change!==null)&&<details className="unified-evidence-row">
          <summary>{tr('Wealth movement','财富变动')}</summary>
          {report.wealth.map(row=>row.change===null?null:<div key={row.currency}>
            <div className="row"><span>{tr('Net change','净变动')} · {row.currency}</span>
              <strong className="row-value">{format(BigInt(row.change),row.currency)}</strong></div>
            {row.other!==null&&<div className="row"><span>{tr('Other movement','其他变动')}<small>{tr('Includes transfers and valuation changes','含转账及估值差异')}</small></span>
              <strong className="row-value">{format(BigInt(row.other),row.currency)}</strong></div>}
          </div>)}
        </details>}
        {brokerSnapshots.length>0&&<h4 className="section-title">{tr('Dated Tiger account values','Tiger 结单估值')}</h4>}
        {brokerSnapshots.map(row=><div className="row" key={row.source}>
          <span>{row.asOf}<small>{tr('Cash, securities and accrued dividends','现金、证券及应收股息')}</small></span>
          <strong>{row.observedEquity===null?'—':format(minor(row.observedEquity),row.currency)}</strong>
        </div>)}
        {report.brokerage.length>0&&<h4 className="section-title">{tr('Broker statement analysis','券商结单分析')}</h4>}
        {report.brokerage.map(row=><details key={row.broker+row.account+row.symbol+row.currency} className="unified-evidence-row">
          <summary>{row.broker} · {row.symbol} · {row.currency}<small>{row.asOf}</small></summary>
          <div className="form">
            <p>{tr('Cost basis','持仓成本')} · {row.cost===null?'—':format(BigInt(row.cost),row.currency)}</p>
            <p>{tr('Realized','已实现损益')} · {row.realized===null?'—':format(BigInt(row.realized),row.currency)}</p>
            <p>{tr('Unrealized','未实现损益')} · {row.unrealized===null?'—':format(BigInt(row.unrealized),row.currency)}</p>
            {row.average&&<p>{tr('Average-cost basis','移动平均成本')} · {format(BigInt(row.average.cost),row.currency)}
              {row.average.realized!==null&&<> · {tr('Realized at average cost','按平均成本已实现')} {format(BigInt(row.average.realized),row.currency)}</>}</p>}
            {row.status!=='verified'&&<p className="muted">{tr('Some cost history or valuation is unavailable.','缺少部分成本历史或同日估值。')}</p>}
            <LedgerOriginal className="secondary compact" id={row.source}>{row.sourceKind==='exchange'?tr('Source package','来源数据包'):tr('Source statement','原始结单')}</LedgerOriginal>
          </div>
        </details>)}
        {report.year&&<>
          <h4 className="section-title">{tr('Cash movements by currency','现金流量表（原币）')}</h4>
          {report.cashFlow.length?report.cashFlow.map(row=><div className="row" key={row.currency}>
            <span>{row.currency}<small>{tr('Opening cash','期初现金')} {format(BigInt(row.opening),row.currency)} ·
              {' '+tr('Closing cash','期末现金')} {format(BigInt(row.closing),row.currency)}</small></span>
            <strong>{format(BigInt(row.net),row.currency)}</strong>
          </div>):<p className="muted">{tr('No reconciled cash balances for this period.','此期间没有可列示的现金余额。')}</p>}
          <h4 className="section-title">{tr('Monthly savings rate','月度储蓄率')}</h4>
          {report.monthlySavings.map(row=><div className="row" key={row.month+row.currency}>
            <span>{row.month} · {row.currency}<small>{tr('Savings','净储蓄')} {format(BigInt(row.savings),row.currency)}</small></span>
            <strong>{row.basisPoints===null?'—':asDecimal(BigInt(row.basisPoints))+'%'}</strong>
          </div>)}
        </>}
        {report.attribution?.length?<h4 className="section-title">{tr('Investment price and FX attribution','投资价格与汇率归因')}</h4>:null}
        {report.attribution?.map(row=><details className="unified-evidence-row" key={row.account}>
          <summary>{row.symbol} · {row.currency}</summary>
          {([['realized',tr('Realized','已实现')],['unrealized',tr('Change in unrealized','未实现变动')]] as const).map(([key,label])=>
            <p key={key}>{label} · {row[key]?format(BigInt(row[key].total),row.currency):'—'}
              {row[key]&&<> · {tr('Price','价格')} {format(BigInt(row[key].market),row.currency)}
                {' · '+tr('FX','汇率')} {format(BigInt(row[key].fx),row.currency)}</>}</p>)}
          {!!row.gaps.length&&<p className="muted">{tr('Missing inputs','缺少数据')} · {row.gaps.join(' · ')}</p>}
        </details>)}
        {report.investmentReturns?.map(item=><details className="unified-evidence-row" key={item.broker+item.account}>
          <summary>{item.broker} · {tr('Investment return from dated statements','结单期间的投资回报')}</summary>
          <p>{tr('Change excluding deposits and withdrawals','扣除存提款后的变化')} · {format(BigInt(item.netInvestmentChange),item.currency)}</p>
          <p>{tr('Time-weighted return','时间加权收益率')} · {item.twr===null?'—':
            new Intl.NumberFormat(zh?'zh-SG':'en-SG',{style:'percent',maximumFractionDigits:2}).format(Number(item.twr))}</p>
          <p>{tr('Annualized money-weighted return','年化资金加权收益率')} · {item.mwr===null?'—':
            new Intl.NumberFormat(zh?'zh-SG':'en-SG',{style:'percent',maximumFractionDigits:2}).format(Number(item.mwr))}</p>
        </details>)}
        {!!report.allocation?.length&&<details className="unified-evidence-row">
          <summary>{tr('Reported securities by currency','按原币查看已报告证券配置')}</summary>
          {report.allocation.map(row=><div className="row" key={row.currency+row.symbol}><span>{row.symbol}<small>{row.currency}</small></span>
            <strong>{new Intl.NumberFormat(zh?'zh-SG':'en-SG',{style:'percent',maximumFractionDigits:2}).format(Number(row.fraction))}</strong></div>)}
        </details>}
        {report.categories.length>0&&<h4 className="section-title">{tr('Expenses by category','分类支出')}</h4>}
        {report.categories.map(row=><div className="row" key={row.currency+row.category}><span>{categoryLabel(row.category,zh)}</span>
          <strong className="row-value">{format(BigInt(row.units),row.currency)}</strong></div>)}
        {snapshots.length>0&&<h4 className="section-title">{tr('Recorded historical values','已记录的历史估值')}</h4>}
        {snapshots.map(item=><div className="row" key={item.id}><time dateTime={item.date}>{item.date}</time>
          <strong className="row-value">{item.net===null?tr('Exchange rate unavailable','缺少汇率'):format(BigInt(item.net),item.currency)}</strong></div>)}
        <p className="section-title muted">{tr('Original currencies. Investment returns need verified valuation and cost data.','按原币列示。投资收益需要已核实的估值和成本。')}</p>
      </div>
      <div className="form"><button className="secondary" onClick={print}>{tr('Print or save PDF','打印或另存 PDF')}</button></div>
    </>}
  </section>;
}
function formatRate(raw:string) {
  const units=BigInt(raw),abs=units<0n?-units:units;
  return (units<0n?'−':'')+String(abs/100n)+'.'+String(abs%100n).padStart(2,'0')+'%';
}
