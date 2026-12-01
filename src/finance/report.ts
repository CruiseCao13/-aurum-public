import {roundRatio,type JournalAccount,type JournalEvent} from './journal.ts';
import type {Currency} from '../core.ts';

type Amounts={assets:bigint;liabilities:bigint;income:bigint;expenses:bigint;investmentCash:bigint;salary:bigint;realized:bigint};
export type FlowKind='income'|'salary'|'expenses'|'investmentCash'|'realized';
export type ReportFlow={day:string;currency:Currency;kind:FlowKind;category:string;units:string};

export function flowValues(chart:JournalAccount[],events:JournalEvent[],originals:JournalEvent[]) {
  const index=new Map(chart.map(account=>[account.id,account]));
  const sourceIndex=new Map(originals.map(event=>[event.id,event]));
  const flows=new Map<string,bigint>();
  for(const event of events) {
    if(!event.posted) continue;
    const source=event.reverses?sourceIndex.get(event.reverses):event;
    if(source?.kind==='exchange') continue;
    const investment=event.postings.some(line=>index.get(line.account)?.ownership?.purpose==='investment');
    for(const line of event.postings) {
      const account=index.get(line.account);
      if(!account||(account.role!=='income'&&account.role!=='expense')) continue;
      const units=-BigInt(line.units);
      const kind:FlowKind=source?.kind==='trade'?'realized':
        investment||account.id.endsWith('/income/dividend')?'investmentCash':
          account.role==='expense'?'expenses':account.id.endsWith('/salary')?'salary':'income';
      const category=kind==='expenses'?account.label??account.id.split('/').at(-1)!:'';
      const key=JSON.stringify([event.posted,account.currency,kind,category]);
      flows.set(key,(flows.get(key)??0n)+(kind==='expenses'?-units:units));
    }
  }
  return [...flows].map(([key,units])=>{
    const [day,currency,kind,category]=JSON.parse(key) as [string,Currency,FlowKind,string];
    return {day,currency,kind,category,units:String(units)};
  });
}

export function summarizedReport(chart:JournalAccount[],balances:Map<string,bigint>,flows:ReportFlow[],from:string,to:string,openingCurrencies:Currency[] = []) {
  const currencies=new Map<Currency,Amounts>();
  const breakdown=new Map<string,bigint>();
  const figures=(currency:Currency)=>{
    const row=currencies.get(currency)??{assets:0n,liabilities:0n,income:0n,expenses:0n,investmentCash:0n,salary:0n,realized:0n};
    currencies.set(currency,row);
    return row;
  };
  for(const currency of openingCurrencies) figures(currency);
  let unclassified=0;
  for(const account of chart) {
    if(account.componentOf||account.ownership?.scope==='excluded') continue;
    const amount=balances.get(account.id)??0n;
    if(!amount) continue;
    if(account.role==='suspense') {unclassified++;continue;}
    if(account.role!=='asset'&&account.role!=='liability'&&account.role!=='transit') continue;
    const share=account.role==='transit'?1_000_000:account.ownership?.ppm;
    if(share===null||share===undefined) {unclassified++;continue;}
    const selected=roundRatio(amount*BigInt(share),1_000_000n);
    if(account.role==='liability') figures(account.currency).liabilities-=selected;
    else figures(account.currency).assets+=selected;
  }
  for(const flow of flows) {
    const amount=BigInt(flow.units);
    const row=figures(flow.currency);
    row[flow.kind]+=amount;
    if(flow.kind==='salary') row.income+=amount;
    if(flow.kind==='expenses') {
      const key=JSON.stringify([flow.currency,flow.category]);
      breakdown.set(key,(breakdown.get(key)??0n)+amount);
    }
  }
  return {from,to,unclassified,currencies:[...currencies].sort(([a],[b])=>a.localeCompare(b)).map(([currency,row])=>{
    const savings=row.income-row.expenses;
    return {currency,...Object.fromEntries(Object.entries(row).map(([key,value])=>[key,String(value)])) as Record<keyof Amounts,string>,
      net:String(row.assets-row.liabilities),savings:String(savings),
      savingsBasisPoints:row.income>0n?String(roundRatio(savings*10000n,row.income)):null};
  }),categories:[...breakdown].map(([key,units])=>{
    const [currency,category]=JSON.parse(key) as [Currency,string];
    return {currency,category,units:String(units)};
  })};
}
export type FinancialReport=ReturnType<typeof summarizedReport>;

export function monthlySavings(flows:ReportFlow[]) {
  const groups=new Map<string,{month:string;currency:Currency;income:bigint;expenses:bigint}>();
  for(const row of flows) {
    if(!['salary','income','expenses'].includes(row.kind)) continue;
    const month=row.day.slice(0,7),key=month+'/'+row.currency;
    const item=groups.get(key)??{month,currency:row.currency,income:0n,expenses:0n};
    if(row.kind==='expenses') item.expenses+=BigInt(row.units);
    else item.income+=BigInt(row.units);
    groups.set(key,item);
  }
  return [...groups.values()].sort((a,b)=>a.month.localeCompare(b.month)||a.currency.localeCompare(b.currency)).map(row=>({
    month:row.month,currency:row.currency,income:String(row.income),expenses:String(row.expenses),
    savings:String(row.income-row.expenses),basisPoints:row.income>0n?String(roundRatio((row.income-row.expenses)*10000n,row.income)):null
  }));
}

export function cashStatement(chart:JournalAccount[],opening:Map<string,bigint>,closing:Map<string,bigint>) {
  const groups=new Map<Currency,{opening:bigint;closing:bigint}>();
  for(const account of chart) {
    if(account.role!=='asset'||account.componentOf||account.security||account.ownership?.scope!=='included'||
      account.ownership.ppm===null||!['bank','cash','savings','investment'].includes(account.profile?.kind??account.ownership.purpose)) continue;
    const row=groups.get(account.currency)??{opening:0n,closing:0n};
    row.opening+=roundRatio((opening.get(account.id)??0n)*BigInt(account.ownership.ppm),1000000n);
    row.closing+=roundRatio((closing.get(account.id)??0n)*BigInt(account.ownership.ppm),1000000n);
    if(row.opening||row.closing) groups.set(account.currency,row);
  }
  return [...groups].map(([currency,row])=>({currency,opening:String(row.opening),closing:String(row.closing),net:String(row.closing-row.opening)}));
}
