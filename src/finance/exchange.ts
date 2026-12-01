import {isDate} from '../core.ts';
import type {BankRow} from './evidence.ts';
import {exactDecimal,roundRatio,type Moment} from './journal.ts';
import type {Payroll} from './payroll.ts';
import {payrollTotals} from './payroll.ts';
import {exchangeSchema,exchangeVersion,type Exchange,type ExchangeBankRow,type ExchangeBroker,type ExchangeSource} from './exchange-schema.ts';

export class ExchangeError extends Error {
  constructor(code:string) {super(code);}
}

export function readExchange(bytes:Uint8Array) {
  let input:unknown;
  try {input=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}
  catch {throw new ExchangeError('invalid_json');}
  const version=input&&typeof input==='object'&&'schema_version' in input?input.schema_version:null;
  switch(version) {
    case exchangeVersion: {
      const parsed=exchangeSchema.safeParse(input);
      if(!parsed.success) throw new ExchangeError('exchange_schema_'+String(parsed.error.issues[0]?.path[0]??'package'));
      return inspectReferences(parsed.data);
    }
    default:throw new ExchangeError('exchange_version');
  }
}

export const institution=(value:string)=>/^dbs(?:\s*\/\s*posb)?$|^posb$/i.test(value)?'DBS / POSB':/^tiger$/i.test(value)?'Tiger':value;
export const sourceHash=(source:ExchangeSource)=>source.sha256.toLowerCase();
const bankKey=(source:string,account:string)=>source+'/'+account;

function check(valid:unknown,code:string):asserts valid {
  if(!valid) throw new ExchangeError('exchange_'+code);
}
function unique<T>(items:T[],get:(item:T)=>string,code:string) {
  check(new Set(items.map(get)).size===items.length,code);
}
function inspectReferences(data:Exchange) {
  unique(data.sources,item=>item.id,'duplicate_source');
  unique(data.sources,sourceHash,'duplicate_source_hash');
  unique(data.accounts,item=>item.id,'duplicate_account');
  unique(data.bank_transactions,item=>item.id,'duplicate_transaction');
  unique(data.bank_transactions,item=>[item.source_id,item.page,item.source_row].join('/'),'duplicate_location');
  unique(data.bank_statements,item=>[item.source_id,item.account_id,item.period_start,item.period_end].join('/'),'duplicate_statement');
  unique(data.payroll,item=>item.source_id,'duplicate_payroll');
  unique(data.broker_statements,item=>[item.source_id,item.account_id,item.as_of].join('/'),'duplicate_broker');
  const sources=new Map(data.sources.map(source=>[source.id,source]));
  const accounts=new Map(data.accounts.map(account=>[account.id,account]));
  for(const source of sources.values()) {
    check(source.period_start<=source.period_end,'period');
    if(Array.isArray(source.pages)) unique(source.pages,String,'duplicate_page');
  }
  for(const account of accounts.values()) {
    const provider=institution(account.institution);
    check(account.type==='broker'?provider==='Tiger':['DBS / POSB','OCBC'].includes(provider),'account_institution');
    if(account.ownership_share!=null) check(/^([01])(?:\.\d{1,6})?$/.test(String(account.ownership_share)),'ownership_share');
  }
  function sourceFor(id:string,from:string,to:string) {
    const source=sources.get(id);
    check(source,'source_reference');
    check(from<=to&&from>=source.period_start&&to<=source.period_end,'period');
    return source;
  }
  const pages=(source:ExchangeSource,page:number)=>Array.isArray(source.pages)?source.pages.includes(page):page<=source.pages;
  const statements=new Map<string,Exchange['bank_statements']>();
  for(const report of data.bank_statements) {
    const source=sourceFor(report.source_id,report.period_start,report.period_end);
    const account=accounts.get(report.account_id);
    check(account?.type==='bank'&&institution(source.institution)===institution(account.institution),'account_reference');
    check(!report.sha256||report.sha256.toLowerCase()===sourceHash(source),'source_hash');
    unique(report.page_checks??[],item=>String(item.page),'duplicate_page');
    check((report.page_checks??[]).every(item=>pages(source,item.page)),'location');
    const key=bankKey(report.source_id,report.account_id);
    statements.set(key,[...(statements.get(key)??[]),report]);
  }
  for(const [key,items] of statements) {
    const ordered=[...items].sort((a,b)=>a.period_start.localeCompare(b.period_start));
    check(ordered.every((item,index)=>index===0||ordered[index-1].period_end<item.period_start),'overlapping_source_periods');
    statements.set(key,ordered);
  }
  const rows=new Map<Exchange['bank_statements'][number],ExchangeBankRow[]>();
  for(const entry of data.bank_transactions) {
    const source=sources.get(entry.source_id),account=accounts.get(entry.account_id);
    check(source&&account?.type==='bank','account_reference');
    check(account.currency===entry.currency,'currency');
    check(pages(source,entry.page),'location');
    const ranges=statements.get(bankKey(entry.source_id,entry.account_id))??[];
    const matching=entry.posted_date?ranges.filter(report=>entry.posted_date!>=report.period_start&&entry.posted_date!<=report.period_end):ranges;
    check(matching.length===1,'transaction_period');
    if(entry.activity_time) check(entry.activity_date,'activity_date');
    if(entry.activity_time&&entry.activity_date) exchangeMoment(entry.activity_date,entry.activity_time,data.timezone);
    const details=typeof entry.classification==='object'?entry.classification:null;
    if(details?.counterparty_account_id) check(accounts.has(details.counterparty_account_id)&&details.counterparty_account_id!==entry.account_id,'account_reference');
    if(details?.fx_rate!==undefined) check(!details.fx_rate.startsWith('-')&&/[1-9]/.test(details.fx_rate),'invalid_fx');
    const report=matching[0];
    const list=rows.get(report)??[];
    list.push(entry);
    rows.set(report,list);
  }
  for(const slip of data.payroll) {
    const source=sources.get(slip.source_id),account=accounts.get(slip.deposit_account_id);
    check(source?.institution==='SMRT'&&account?.type==='bank','payroll_reference');
    check(account.currency===slip.currency,'currency');
    check(slip.components.every(item=>pages(source,item.source_page)),'location');
  }
  for(const statement of data.broker_statements) {
    const source=sourceFor(statement.source_id,statement.as_of,statement.as_of);
    const account=accounts.get(statement.account_id);
    check(account?.type==='broker'&&institution(source.institution)==='Tiger','broker_reference');
    check(account.currency===statement.base_currency,'currency');
    unique(statement.cash_by_currency,item=>item.currency,'duplicate_currency');
    unique(statement.positions,item=>item.currency+'/'+item.symbol.toUpperCase(),'duplicate_position');
    for(const row of [...statement.positions,...statement.dividends]) {
      check(row.source_id===statement.source_id&&row.account_id===statement.account_id,'broker_reference');
      check(pages(source,row.page),'location');
    }
    check(statement.positions.every(row=>row.as_of===statement.as_of),'period');
    check(statement.fx.every(row=>pages(source,row.source_page)&&row.base!==row.quote&&!row.rate.startsWith('-')&&/[1-9]/.test(row.rate)),'invalid_fx');
  }
  return {data,sources,accounts,rows};
}
export type CheckedExchange=ReturnType<typeof readExchange>;

export function minor(value:string) {
  const [whole,fraction='']=value.replace(/^-/,'').split('.');
  return (value.startsWith('-')?-1n:1n)*(BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0')));
}

export function major(units:bigint) {
  const abs=units<0n?-units:units;
  return (units<0n?'-':'')+abs/100n+'.'+String(abs%100n).padStart(2,'0');
}

export const nullableMinor=(value:string|null)=>value===null?null:minor(value);

export function exchangeMoment(date:string,clock:string|null,zone:string):Moment {
  if(!clock) return {date};
  if(clock.includes('T')) {
    check(clock.slice(0,10)===date&&Number.isFinite(Date.parse(clock)),'activity_time');
    return {date,instant:clock,zone};
  }
  const time=/^([\d:]+)(Z|[+-][\d:]+)?$/.exec(clock)!;
  const wall=date+'T'+time[1].padEnd(8,':00');
  if(time[2]) return {date,instant:wall+time[2],zone};
  const format=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const at=Date.parse(wall+'Z');
  const local=(stamp:number)=>format.format(stamp).replace(' ','T');
  const offsets=new Set([at-86400000,at,at+86400000].map(stamp=>String(Date.parse(local(stamp)+'Z')-stamp)));
  const matches=[...offsets].map(offset=>at-Number(offset)).filter(stamp=>local(stamp)===wall);
  check(matches.length===1,'activity_time');
  return {date,instant:new Date(matches[0]).toISOString(),zone};
}

const bankTypes=new Set<BankRow['type']>(['salary','interest','income','expense','transfer','unknown','refund','dividend','fee','tax']);
const categories:Record<string,BankRow['type']>={
  payroll:'salary',wages:'salary',salary_credit:'salary',purchase:'expense',spending:'expense',card_purchase:'expense',
  bank_interest:'interest',dividend_credit:'dividend',internal_transfer:'transfer',broker_transfer:'transfer',
  transfer_candidate:'transfer',incoming_transfer:'transfer',outgoing_transfer:'transfer'
};
const expenseCategories=new Set(['housing','living','transport','investmentFee','otherExpense','education','health','self-development','groceries','dining','shopping']);
export function classify(row:ExchangeBankRow) {
  const data=typeof row.classification==='object'?row.classification:null;
  const label=(data?.type??(typeof row.classification==='string'?row.classification:'unknown')).trim().toLowerCase().replace(/[ -]+/g,'_');
  const type=Object.hasOwn(categories,label)?categories[label]:bankTypes.has(label as BankRow['type'])?label as BankRow['type']:'unknown';
  const signed=minor(row.amount);
  const known=['salary','interest','income','refund','dividend'].includes(type)?signed>0n:['expense','fee','tax'].includes(type)?signed<0n:true;
  return {type:known?type:'unknown' as const,category:known&&type==='expense'&&data?.category&&expenseCategories.has(data.category)?data.category:undefined,
    reference:data?.reference??row.id,referenceKind:data?.reference?undefined:'observed' as const,
    transferRef:data?.transfer_ref,counterparty:data?.counterparty_account_id,fx:data?.fx_rate};
}

export function bankCheck(report:Exchange['bank_statements'][number],rows:ExchangeBankRow[]) {
  const opening=nullableMinor(report.opening),closing=nullableMinor(report.closing);
  const magnitude=rows.map(row=>minor(row.amount));
  const outgoing=magnitude.reduce((n,value)=>n+(value<0n?-value:0n),0n);
  const incoming=magnitude.reduce((n,value)=>n+(value>0n?value:0n),0n);
  const issue:string[]=[];
  if(opening===null||closing===null||[report.withdrawals,report.deposits,...report.source_totals].includes(null)) issue.push('missing_balances');
  if(report.row_count!==rows.length) issue.push('row_count');
  if(rows.some(row=>row.posted_date===null)) issue.push('missing_dates');
  if([report.withdrawals,report.source_totals[0]].some(value=>value!==null&&minor(value)!==outgoing)||
     [report.deposits,report.source_totals[1]].some(value=>value!==null&&minor(value)!==incoming)) issue.push('source_totals');
  if(report.reconciled!==true) issue.push('unreconciled_statement');
  if(report.page_checks?.some(page=>page.pass!==true||page.computed!==null&&page.closing!==null&&minor(page.computed)!==minor(page.closing))) issue.push('page_check');
  const discrepancy=opening===null||closing===null?null:closing-opening-incoming+outgoing;
  if(discrepancy) issue.push('balance_discrepancy');
  let balance=opening;
  const running=new Map<string,string>();
  for(const row of rows) {
    if(balance===null) break;
    balance+=minor(row.amount);
    if([row.reported_balance,row.computed_balance].some(value=>value!==null&&minor(value)!==balance)) {
      if(!issue.includes('running_balance')) issue.push('running_balance');
    }
    running.set(row.id,String(balance));
  }
  return {opening,closing,discrepancy,issue,running};
}

const payrollNames:Array<[RegExp,Payroll['lines'][number]['type']]>=[
  [/deduct|cpf|扣款/i,'deduction'],[/off.day.*ot/i,'offDayOvertime'],[/rest.day/i,'restDay'],
  [/split.shift/i,'splitShift'],[/shift/i,'shift'],[/overtime|\bot\b|加班/i,'overtime'],
  [/arrear|补发/i,'arrears'],[/thirteenth|13th/i,'thirteenth'],[/bonus|花红/i,'bonus'],
  [/base|basic|salary|底薪/i,'base'],[/fixed/i,'fixedAllowance']
];
export function exchangePayroll(slip:Exchange['payroll'][number],reference:string):Payroll|null {
  if(slip.reconciled!==true||!slip.credit_date||slip.gross===null||slip.net===null||slip.deductions_signed===null||
     slip.components.some(line=>line.amount===null)||minor(slip.deductions_signed)>0n||
     minor(slip.gross)+minor(slip.deductions_signed)!==minor(slip.net)) return null;
  const payroll:Payroll={id:slip.source_id,currency:slip.currency,paidOn:{date:slip.credit_date},bankReference:reference,
    gross:String(minor(slip.gross)),net:String(minor(slip.net)),lines:slip.components.map(line=>{
      const amount=minor(line.amount!);
      const type=amount<0n?'deduction':payrollNames.find(([pattern])=>pattern.test(line.label))?.[1]??'allowance';
      const hours=line.reported_dys_hrs&&/(?:hrs?|hours?|小时)/i.test(line.label)&&!line.reported_dys_hrs.startsWith('-')?line.reported_dys_hrs:undefined;
      return {type,workMonth:line.earned_period,hours,paid:String(amount<0n?-amount:amount)};
    })};
  try {payrollTotals(payroll);return payroll.lines.length?payroll:null;}
  catch {return null;}
}

export function brokerObservation(statement:ExchangeBroker,account:string) {
  const components=[statement.ending_cash_base,statement.stock_value_base,statement.accrued_dividend_base].map(nullableMinor);
  const equity=components.some(value=>value===null)?null:components.reduce<bigint>((sum,value)=>sum+(value??0n),0n);
  const nav=nullableMinor(statement.ending_nav);
  return {account,asOf:statement.as_of,currency:statement.base_currency,nav:statement.ending_nav,cash:statement.ending_cash_base,
    stock:statement.stock_value_base,accrued:statement.accrued_dividend_base,observedEquity:equity===null?null:major(equity),
    difference:equity===null||nav===null?null:major(nav-equity),cashByCurrency:statement.cash_by_currency,
    history:statement.trade_history_status,positions:statement.positions.map(row=>{
      const size=row.quantity===null||row.quantity.startsWith('-')?null:exactDecimal(row.quantity);
      const price=row.cost_price===null||row.cost_price.startsWith('-')?null:exactDecimal(row.cost_price);
      return {symbol:row.symbol.toUpperCase(),currency:row.currency,quantity:row.quantity,sourcePage:row.page,
        marketValue:row.market_value,unrealized:row.unrealized_pnl,
        cost:size&&price?major(roundRatio(size.coefficient*price.coefficient*100n,size.scale*price.scale)):null};
    })};
}

export function dateAfter(date:string) {
  const next=new Date(Date.parse(date+'T00:00:00Z')+86400000).toISOString().slice(0,10);
  check(isDate(next),'period');
  return next;
}

export const exchangeAliasType=(account:Exchange['accounts'][number])=>account.type==='broker'?'investment' as const:'bank' as const;
