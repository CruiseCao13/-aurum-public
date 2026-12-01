import Decimal from 'decimal.js';
import {isDate,type Currency} from '../core.ts';
import {brokerStatements,reconcileBrokerCash,type BrokerageStatement} from './broker.ts';
import type {Evidence} from './evidence.ts';

const Precise=Decimal.clone({precision:42,rounding:Decimal.ROUND_HALF_EVEN});
const zero=new Precise(0),one=new Precise(1);
const dayNumber=(date:string)=>Date.parse(date)/86400000;

export type InvestmentSeries={
  currency:Currency;
  complete:boolean;
  values:readonly {date:string;value:bigint|null}[];
  external:readonly {id:string;date:string;amount:bigint;timing:'open'|'close'}[];
};

function moneyWeighted(values:ReadonlyMap<string,bigint>) {
  const flows=[...values].filter(([,amount])=>amount!==0n).sort(([left],[right])=>left.localeCompare(right));
  let changes=0;
  for(let i=1;i<flows.length;i++) if((flows[i][1]>0n)!==(flows[i-1][1]>0n)) changes++;
  if(changes!==1) return null;
  const base=dayNumber(flows[0][0]);
  const present=flows.map(([date,amount])=>({time:new Precise(dayNumber(date)-base).div(365),amount:new Precise(String(amount))}));
  const npv=(logFactor:Decimal)=>present.reduce((sum,flow)=>sum.plus(flow.amount.mul(logFactor.mul(flow.time).neg().exp())),zero);
  let low=new Precise(-20),high=new Precise(20);
  const negative=npv(low).isNeg();
  if(negative===npv(high).isNeg()) return null;
  for(let step=0;step<90;step++) {
    const middle=low.plus(high).div(2),value=npv(middle);
    if(value.isZero()) return middle.exp().minus(1);
    if(value.isNeg()===negative) low=middle;
    else high=middle;
  }
  return low.plus(high).div(2).exp().minus(1);
}

/** Valuations are closing marks in one currency. Include valuations on every external-flow date. */
export function investmentReturns(input:InvestmentSeries) {
  const unavailable={twr:null,mwr:null,netInvestmentChange:null,currency:input.currency};
  const {values,external}=input;
  if(!input.complete||values.length<2||values.length>40_000||
     values.some((point,index)=>!isDate(point.date)||point.value===null||point.value<0n||index>0&&values[index-1].date>=point.date)) {
    return {...unavailable,status:'incomplete_valuation' as const};
  }
  const start=values[0],end=values.at(-1)!;
  const dates=new Set(values.slice(1).map(point=>point.date));
  const flows=new Map<string,{open:bigint;close:bigint}>();
  const ids=new Set<string>();
  for(const flow of external) {
    if(!flow.id||ids.has(flow.id)||!dates.has(flow.date)) return {...unavailable,status:'incomplete_flow_valuation' as const};
    ids.add(flow.id);
    const day=flows.get(flow.date)??{open:0n,close:0n};
    day[flow.timing]+=flow.amount;flows.set(flow.date,day);
  }
  const deposit=new Map<string,bigint>([[start.date,-start.value!]]);
  let factor:Decimal=one,total=0n,computable=true;
  for(let index=1;index<values.length;index++) {
    const point=values[index],flow=flows.get(point.date)??{open:0n,close:0n};
    const opening=values[index-1].value!+flow.open;
    const closing=point.value!-flow.close;
    if(opening<=0n||closing<0n) computable=false;
    if(computable) factor=factor.mul(new Precise(String(closing)).div(String(opening)));
    total+=flow.open+flow.close;
    // A day's opening contribution is measured at the start of that day for XIRR.
    const previousDay=new Date((dayNumber(point.date)-1)*86400000).toISOString().slice(0,10);
    if(flow.open) deposit.set(previousDay,(deposit.get(previousDay)??0n)-flow.open);
    if(flow.close) deposit.set(point.date,(deposit.get(point.date)??0n)-flow.close);
  }
  deposit.set(end.date,(deposit.get(end.date)??0n)+end.value!);
  return {currency:input.currency,status:'calculated' as const,twr:computable?factor.minus(1).toFixed(12):null,
    mwr:moneyWeighted(deposit)?.toFixed(12)??null,netInvestmentChange:String(end.value!-start.value!-total)};
}

export function investmentAllocation(rows:readonly {currency:Currency;asOf:string;symbol:string;marketValue:string|null}[],asOf:string) {
  const groups=new Map<Currency,Map<string,bigint>>();
  const unavailable=new Set<Currency>();
  for(const row of rows) {
    if(row.asOf!==asOf||row.marketValue===null||BigInt(row.marketValue)<0n) {unavailable.add(row.currency);continue;}
    const group=groups.get(row.currency)??new Map<string,bigint>();
    group.set(row.symbol,(group.get(row.symbol)??0n)+BigInt(row.marketValue));groups.set(row.currency,group);
  }
  return [...groups].flatMap(([currency,symbols])=>{
    const total=[...symbols.values()].reduce((sum,value)=>sum+value,0n);
    if(!total||unavailable.has(currency)) return [];
    return [...symbols].filter(([,value])=>value!==0n).map(([symbol,value])=>({currency,symbol,total:String(total),value:String(value),
      fraction:new Precise(String(value)).div(String(total)).toFixed(12)}));
  });
}


/** Use dated statements only when they cover the whole period and every funding date. */
export function brokerStatementReturns(evidence:Evidence,from:string,to:string) {
  const before=new Date((dayNumber(from)-1)*86400000).toISOString().slice(0,10);
  const confirmed=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
  const groups=new Map<string,BrokerageStatement[]>();
  for(const document of evidence.documents) {
    if(!confirmed.has(document.id)) continue;
    for(const statement of brokerStatements(document)) {
      if(statement.to<before||statement.from>to) continue;
      const key=statement.broker+'/'+statement.account;
      const history=groups.get(key)??[];
      history.push(statement);groups.set(key,history);
    }
  }
  return [...groups.values()].flatMap(rows=>{
    const periods=rows.sort((a,b)=>a.to.localeCompare(b.to)),first=periods[0];
    if(periods.length<2||periods.length>25||first.to!==before||periods.at(-1)?.to!==to) return [];
    const currency=first.cash?.[0]?.currency;
    if(!currency) return [];
    const values:Array<InvestmentSeries['values'][number]>=[],external:Array<InvestmentSeries['external'][number]>=[];
    for(const [index,statement] of periods.entries()) {
      const cash=statement.cash?.[0];
      const symbols=new Set(statement.positions.map(position=>position.symbol));
      if(!cash||statement.cash?.length!==1||cash.currency!==currency||!symbols.size||
         (index>0&&dayNumber(statement.from)!==dayNumber(periods[index-1].to)+1)||
         statement.positions.some(position=>position.currency!==currency)||
         statement.fills.some(fill=>fill.currency!==currency||!symbols.has(fill.symbol))||
         cash.rows.some(row=>row.kind==='unknown'||row.kind==='fx')) return [];
      const balance=reconcileBrokerCash(cash);
      if(balance.discrepancy!=='0'||balance.mismatch.length>0) return [];
      const previous=periods[index-1];
      const prior=new Map(previous?.positions.map(position=>[position.symbol,new Precise(position.closing)]));
      const expected=new Map(statement.positions.map(position=>[position.symbol,new Precise(position.opening)]));
      if(previous&&(previous.cash![0].closing!==cash.opening||
        [...new Set([...prior.keys(),...expected.keys()])].some(symbol=>!(prior.get(symbol)??zero).eq(expected.get(symbol)??zero)))) return [];
      for(const trade of statement.fills) {
        const units=new Precise(trade.quantity);
        expected.set(trade.symbol,expected.get(trade.symbol)!.plus(trade.side==='buy'?units:units.neg()));
      }
      if(statement.positions.some(position=>!expected.get(position.symbol)!.eq(position.closing))) return [];
      const value=BigInt(cash.closing)+statement.positions.reduce((sum,position)=>sum+BigInt(position.marketValue),0n);
      values.push({date:statement.to,value});
      if(index===0) continue;
      for(const row of cash.rows) {
        if(row.kind!=='deposit'&&row.kind!=='withdrawal') continue;
        const units=BigInt(row.amount!);
        if(row.kind==='deposit'?units<=0n:units>=0n) return [];
        external.push({id:row.reference!,date:row.date!.date,amount:units,timing:units>0n?'open':'close'});
      }
    }
    const result=investmentReturns({currency,complete:true,values,external});
    if(result.status!=='calculated') return [];
    return [{broker:first.broker,account:first.account,...result}];
  });
}
