import type {Currency} from '../core.ts';
import {exactDecimal,roundRatio,type JournalAccount,type JournalEvent} from './journal.ts';
import {marketConversion,type DatedMarketData} from './market-history.ts';

type Lot={quantity:bigint;units:bigint;acquired:string};
const scale=10n**16n;
const quantity=(value:string)=>{
  const number=exactDecimal(value);
  return number.coefficient*(scale/number.scale);
};
const previousDay=(date:string)=>new Date(Date.parse(date)-86400000).toISOString().slice(0,10);

export function attributeSecurity(position:JournalAccount,events:JournalEvent[],from:string,to:string,base:Currency,market:DatedMarketData) {
  const symbol=position.security!.symbol;
  const reversed=new Set(events.flatMap(event=>event.reverses?[event.reverses]:[]));
  const timeline=events.filter(event=>event.posted&&event.posted<=to&&!event.reverses&&!reversed.has(event.id)&&
    event.postings.some(line=>line.account===position.id)).sort((first,second)=>first.posted!.localeCompare(second.posted!));
  const credits=timeline.filter(event=>event.trade);
  if(!credits.length) return null;
  const lots:Lot[]=[];
  const gaps=new Set<string>();
  const convert=(units:bigint,date:string)=>{
    const amount=marketConversion(units,position.currency,base,date,market);
    if(amount===null) gaps.add('FX '+position.currency+'/'+base+' '+date);
    return amount;
  };
  const worth=(date:string)=>{
    const size=lots.reduce((total,lot)=>total+lot.quantity,0n);
    if(!size) return {native:0n,base:0n};
    const quote=market.price(symbol,position.currency,date);
    if(!quote) {gaps.add(symbol+' '+date);return null;}
    const price=exactDecimal(quote.value);
    const mark=roundRatio(size*price.coefficient*100n,scale*price.scale);
    const book=lots.reduce((total,lot)=>total+lot.units,0n);
    const cost=lots.map(lot=>convert(lot.units,lot.acquired));
    const end=convert(mark,date);
    return end===null||cost.some(item=>item===null)?null:{native:mark-book,base:end-cost.reduce<bigint>((sum,item)=>sum+item!,0n)};
  };
  let opening:ReturnType<typeof worth>|undefined;
  let realizedMarket=0n,realizedFx=0n,realizedAvailable=true;
  for(const event of timeline) {
    if(event.posted!>=from&&opening===undefined) opening=worth(previousDay(from));
    const trade=event.trade,entry=event.postings.find(line=>line.account===position.id)!;
    if(!trade) {gaps.add('Position history '+position.id);return {symbol,currency:base,realized:null,unrealized:null,gaps:[...gaps]};}
    let size=quantity(trade.quantity);
    const date=event.dates?.activity?.date??event.posted!;
    if(trade.side==='buy') {lots.push({quantity:size,units:BigInt(entry.units),acquired:date});continue;}
    let basis=0n;
    let translated:bigint|null=0n;
    for(const lot of lots) {
      if(!size) break;
      if(!lot.quantity) continue;
      const take=lot.quantity<size?lot.quantity:size;
      const expense=roundRatio(lot.units*take,lot.quantity);
      lot.quantity-=take;lot.units-=expense;size-=take;basis+=expense;
      if(event.posted!>=from) {
        const amount=convert(expense,lot.acquired);
        translated=amount===null||translated===null?null:translated+amount;
      }
    }
    if(size||basis!==-BigInt(entry.units)) {
      gaps.add('Cost history '+position.id);return {symbol,currency:base,realized:null,unrealized:null,gaps:[...gaps]};
    }
    if(event.posted!<from) continue;
    const proceeds=event.postings.find(line=>line.account===position.security!.wallet)?.units;
    const sale=proceeds?convert(BigInt(proceeds),date):null;
    const local=proceeds?convert(BigInt(proceeds)-basis,date):null;
    if(sale===null||local===null||translated===null) realizedAvailable=false;
    else {realizedMarket+=local;realizedFx+=sale-translated-local;}
  }
  if(opening===undefined) opening=worth(previousDay(from));
  const ending=worth(to);
  const localChange=ending&&opening?convert(ending.native-opening.native,to):null;
  const view=(market:bigint,fx:bigint)=>({market:String(market),fx:String(fx),total:String(market+fx)});
  return {symbol,currency:base,realized:realizedAvailable?view(realizedMarket,realizedFx):null,
    unrealized:localChange!==null&&ending&&opening?view(localChange,ending.base-opening.base-localChange):null,gaps:[...gaps]};
}
