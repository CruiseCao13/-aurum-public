import {z} from 'zod';
import {currencies,isDate,type Currency} from '../core.ts';
import {decimal,exactDecimal,moment,roundRatio} from './journal.ts';
import type {Evidence} from './evidence.ts';

const day=z.string().refine(isDate);
const minor=z.string().regex(/^\d{1,24}$/);
const positive=decimal.refine(value=>exactDecimal(value).coefficient>0n);
const token=z.string().regex(/^[A-Za-z0-9_.:-]{1,80}$/);
const currency=z.enum(currencies);
const fill=z.strictObject({
  reference:token,symbol:token,currency,side:z.enum(['buy','sell']),quantity:positive,price:positive,fee:minor,
  activity:moment,locator:z.string().regex(/^P\d+:R\d+$/)
});
export const brokerCashParser='sg-broker-cash-v1';
const cashKind=z.enum(['deposit','withdrawal','buy','sell','dividend','interest','fee','tax','fx','unknown']);
const signedMinor=z.string().regex(/^-?(0|[1-9]\d{0,23})$/);
const cashLine=z.strictObject({date:moment.nullable(),kind:cashKind,label:z.string().min(1).max(180),amount:signedMinor.nullable(),
  balance:signedMinor.nullable(),reference:token.nullable(),related:token.optional(),locator:z.string().regex(/^P\d+:R\d+$/)});
const cashSection=z.strictObject({currency,opening:signedMinor,closing:signedMinor,rows:z.array(cashLine).min(1).max(1000)})
  .refine(section=>{
    const references=section.rows.flatMap(row=>row.reference?[row.reference]:[]);
    return new Set(references).size===references.length;
  });
export function brokerBankType(row:z.infer<typeof cashLine>) {
  if(row.amount===null) return undefined;
  const units=BigInt(row.amount);
  if(row.kind==='deposit'&&units>0n||row.kind==='withdrawal'&&units<0n) return 'transfer';
  if((row.kind==='dividend'||row.kind==='interest')&&units>0n||(row.kind==='fee'||row.kind==='tax')&&units<0n) return row.kind;
  return undefined;
}
export function reconcileBrokerCash(section:z.infer<typeof cashSection>) {
  let balance=BigInt(section.opening);
  const mismatch:string[]=[];
  const missing=section.rows.filter(row=>row.amount===null||row.balance===null||!row.date||!row.reference);
  if(missing.length) return {discrepancy:null,mismatch:missing.map(row=>row.locator)};
  for(const row of section.rows) {
    balance+=BigInt(row.amount!);
    if(balance!==BigInt(row.balance!)) mismatch.push(row.locator);
  }
  return {discrepancy:String(BigInt(section.closing)-balance),mismatch};
}

const holding=z.strictObject({symbol:token,currency,opening:decimal,closing:decimal,marketValue:minor,locator:z.string().regex(/^P\d+:R\d+$/)});
export const brokerageSchema=z.strictObject({
  broker:z.enum(['Tiger','Moomoo']),account:token,from:day,to:day,
  fills:z.array(fill).max(250),positions:z.array(holding).max(250),cash:z.array(cashSection).max(20).optional()
}).refine(item=>item.from<=item.to&&
  new Set(item.fills.map(row=>row.reference)).size===item.fills.length&&
  new Set(item.positions.map(row=>row.symbol+'/'+row.currency)).size===item.positions.length&&
  item.fills.every(row=>row.activity.date>=item.from&&row.activity.date<=item.to)&&
  (item.cash??[]).every(section=>section.rows.every(row=>!row.date||row.date.date>=item.from&&row.date.date<=item.to))&&
  new Set(item.cash?.map(section=>section.currency)).size===(item.cash?.length??0));
export const brokerMappings=z.array(z.strictObject({
  statement:token,currency,wallet:z.string().min(1).max(400)
})).min(1).max(48);
export type BrokerMappings=z.infer<typeof brokerMappings>;

export const brokerCorrections=z.array(z.strictObject({
  locator:z.string().regex(/^P\d+:R\d+$/),kind:cashKind,amount:signedMinor,balance:signedMinor,
  posted:day,reference:token.optional(),related:token.optional(),remember:z.boolean().optional()
})).max(64);
export type BrokerCorrections=z.infer<typeof brokerCorrections>;
export const brokerRules=z.array(z.strictObject({
  broker:z.enum(['Tiger','Moomoo']),label:z.string().min(1).max(180),kind:cashKind,
  document:z.string().regex(/^[0-9a-f]{64}$/),locator:z.string().regex(/^P\d+:R\d+$/),disabledAt:z.iso.datetime().optional()
})).max(128);

export type EvidenceBrokerRules=z.infer<typeof brokerRules>;
export type BrokerageStatement=z.infer<typeof brokerageSchema>;
export const brokerStatements=(document:Pick<Evidence['documents'][number],'brokerage'|'brokerageSections'>)=>
  [...document.brokerage?[document.brokerage]:[],...document.brokerageSections??[]];

type Lot={quantity:bigint;cost:bigint};
const precision=10n**16n;
function qty(value:string) {
  const ratio=exactDecimal(value);
  return ratio.coefficient*(precision/ratio.scale);
}
export type BrokerPerformance={broker:'Tiger'|'Moomoo';account:string;symbol:string;currency:Currency;asOf:string;quantity?:string;
  cost:string|null;realized:string|null;unrealized:string|null;marketValue:string|null;source:string;sourceKind?:'exchange';
  average?:{cost:string;realized:string|null;unrealized:string|null};
  status:'verified'|'missing_history'|'conflicting_statements'|'missing_valuation'};

export function indicatedHoldingValue(position:BrokerPerformance,quote:{
  symbol:string;currency:string;date:string;time:string;price:string;freshness:string
},now=Date.now()) {
  const at=Date.parse(quote.time);
  if(position.status==='conflicting_statements'||!position.quantity||
     quote.symbol!==position.symbol||quote.currency!==position.currency||quote.date<=position.asOf||
     !Number.isFinite(at)||at>now+60_000||now-at>30*60_000||quote.freshness==='stale') return null;
  const size=decimal.safeParse(position.quantity),price=decimal.safeParse(quote.price);
  if(!size.success||!price.success) return null;
  const quantity=exactDecimal(size.data),unit=exactDecimal(price.data);
  if(quantity.coefficient<=0n||unit.coefficient<=0n) return null;
  return roundRatio(quantity.coefficient*unit.coefficient*100n,quantity.scale*unit.scale);
}

const dayAfter=(date:string)=>new Date(Date.parse(date)+86400000).toISOString().slice(0,10);

export function brokeragePerformance(evidence:Evidence,from:string,to:string):BrokerPerformance[] {
  const confirmed=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
  const groups=new Map<string,Array<{doc:string;statement:BrokerageStatement}>>();
  for(const item of evidence.documents) {
    if(!confirmed.has(item.id)) continue;
    for(const s of brokerStatements(item)) {
      if(s.to>to) continue;
      const id=s.broker+'/'+s.account;
      groups.set(id,[...groups.get(id)??[],{doc:item.id,statement:s}]);
    }
  }
  const output:BrokerPerformance[]=[];
  for(const documents of groups.values()) {
    const ordered=documents.slice().sort((a,b)=>a.statement.from.localeCompare(b.statement.from)||a.statement.to.localeCompare(b.statement.to));
    const tracker=new Map<string,{symbol:string;currency:Currency;lots:Lot[];gain:bigint;pool:Lot;poolGain:bigint;status:BrokerPerformance['status'];
      asOf:string;quantity?:string;value:bigint|null;source:string}>();
    let required=from;
    for(const {statement} of ordered) {
      if(statement.from<=required&&statement.to>=required) required=dayAfter(statement.to);
    }
    const covered=required>to;
    let terminal='';
    const refs=new Map<string,string>();
    for(const {doc,statement:s} of ordered) {
      const {positions,fills}=s;
      const touched=new Map(positions.map(row=>[row.symbol+'/'+row.currency,row]));
      for(const item of fills) if(!touched.has(item.symbol+'/'+item.currency)) {
        touched.set(item.symbol+'/'+item.currency,{symbol:item.symbol,currency:item.currency,opening:'0',closing:'0',marketValue:'0',locator:''});
      }
      const expected=terminal?dayAfter(terminal):'';
      for(const [id,position] of touched) {
        const raw=tracker.get(id);
        const row=raw??{symbol:position.symbol,currency:position.currency,lots:[],gain:0n,pool:{quantity:0n,cost:0n},poolGain:0n,status:'verified' as const,asOf:s.to,value:null,source:doc};
        tracker.set(id,row);
        if((terminal&&s.from<expected)||row.status==='conflicting_statements') {row.status='conflicting_statements';continue;}
        if((terminal&&s.from!==expected&&row.lots.length)||
           row.lots.reduce((total,lot)=>total+lot.quantity,0n)!==qty(position.opening)) row.status='missing_history';
        if(!position.locator) row.status='missing_history';
        if(row.status==='missing_valuation') row.status='verified';
        row.asOf=s.to;row.source=doc;row.quantity=position.locator?position.closing:undefined;
        const trades=fills.filter(item=>item.symbol===position.symbol&&item.currency===position.currency);
        // Equal date-only executions cannot establish order when the sides differ.
        if(trades.some((fill,index)=>trades.slice(index+1).some(other=>other.side!==fill.side&&
          other.activity.date===fill.activity.date&&(!('instant' in fill.activity)||!('instant' in other.activity)||
            Date.parse(fill.activity.instant)===Date.parse(other.activity.instant))))) row.status='missing_history';
        for(const item of trades.slice().sort((a,b)=>{
          if(a.activity.date!==b.activity.date) return a.activity.date.localeCompare(b.activity.date);
          return 'instant' in a.activity&&'instant' in b.activity?Date.parse(a.activity.instant)-Date.parse(b.activity.instant):0;
        })) {
          const content=JSON.stringify({...item,locator:undefined});
          const previous=refs.get(item.reference);
          if(previous!==undefined) {
            if(previous!==content) row.status='conflicting_statements';
            continue;
          }
          refs.set(item.reference,content);
          if(row.status==='missing_history') continue;
          const quantity=qty(item.quantity),price=exactDecimal(item.price);
          const gross=roundRatio(quantity*price.coefficient*100n,precision*price.scale);
          const fee=BigInt(item.fee);
          if(item.side==='buy') {
            row.lots.push({quantity,cost:gross+fee});
            row.pool.quantity+=quantity;row.pool.cost+=gross+fee;
          } else {
            let remaining=quantity,cost=0n;
            for(const lot of row.lots) {
              if(remaining===0n) break;
              const consumed=remaining<lot.quantity?remaining:lot.quantity;
              const part=consumed===lot.quantity?lot.cost:roundRatio(lot.cost*consumed,lot.quantity);
              cost+=part;remaining-=consumed;lot.quantity-=consumed;lot.cost-=part;
            }
            row.lots=row.lots.filter(lot=>lot.quantity>0n);
            if(remaining>0n||fee>gross) row.status='missing_history';
            else {
              const pooledCost=quantity===row.pool.quantity?row.pool.cost:roundRatio(row.pool.cost*quantity,row.pool.quantity);
              row.pool.quantity-=quantity;row.pool.cost-=pooledCost;
              if(item.activity.date>=from) {row.gain+=gross-fee-cost;row.poolGain+=gross-fee-pooledCost;}
            }
          }
        }
        if(row.lots.reduce((total,lot)=>total+lot.quantity,0n)!==qty(position.closing)&&row.status==='verified') row.status='missing_history';
        row.value=position.locator?BigInt(position.marketValue):null;
      }
      terminal=s.to;
    }
    for(const row of tracker.values()) {
      const valid=row.status==='verified';
      const cost=row.lots.reduce((total,lot)=>total+lot.cost,0n);
      const marked=row.asOf===to?row.value:null;
      output.push({broker:ordered[0].statement.broker,account:ordered[0].statement.account,
        symbol:row.symbol,currency:row.currency,asOf:row.asOf,quantity:row.quantity,
        source:row.source,status:valid&&marked===null?'missing_valuation':row.status,
        cost:valid?String(cost):null,realized:valid&&covered?String(row.gain):null,
        marketValue:marked===null?null:String(marked),unrealized:marked!==null&&valid?String(marked-cost):null,
        ...(valid?{average:{cost:String(row.pool.cost),realized:covered?String(row.poolGain):null,
          unrealized:marked===null?null:String(marked-row.pool.cost)}}:{})});
    }
  }
  return output;
}
