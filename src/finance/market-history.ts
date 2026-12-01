import Papa from 'papaparse';
import {z} from 'zod';
import {currencies,isDate,singaporeDate,type Currency} from '../core.ts';
import {decimal,exactDecimal,roundRatio} from './journal.ts';
import type {RateProvider} from './operations.ts';

const price=decimal.refine(value=>exactDecimal(value).coefficient>0n);
const common={date:z.string().refine(isDate),currency:z.enum(currencies),value:price,source:z.string().trim().min(1).max(180)};
const record=z.discriminatedUnion('kind',[
  z.strictObject({...common,kind:z.literal('fx'),item:z.enum(currencies)}).refine(row=>row.item!==row.currency),
  z.strictObject({...common,kind:z.literal('price'),item:z.string().regex(/^[a-zA-Z0-9_.:-]{1,80}$/)})
]);
export const marketHistorySchema=z.array(record).max(5000);
export type MarketObservation=z.infer<typeof record>;
const recordKey=(row:MarketObservation)=>JSON.stringify([row.kind,row.item,row.currency,row.date]);

export function parseMarketHistory(text:string) {
  const {data,errors}=Papa.parse<string[]>(text,{delimiter:',',skipEmptyLines:'greedy'});
  const header=data.shift();
  if(errors.length||header?.join(',')!=='kind,date,item,currency,value,source'||!data.length||data.length>500||
    data.some(row=>row.length!==6)) throw new Error('invalid_market_history');
  const records=marketHistorySchema.parse(data.map(([kind,date,item,currency,value,source])=>({kind,date,item,currency,value,source})));
  if(records.some(item=>item.date>singaporeDate())) throw new Error('invalid_market_history');
  return records;
}

export function mergeMarketHistory(known:MarketObservation[],incoming:MarketObservation[]) {
  const index=new Map(known.map(row=>[recordKey(row),row]));
  for(const row of incoming) {
    const id=recordKey(row),previous=index.get(id);
    if(previous) {
      const a=exactDecimal(previous.value),b=exactDecimal(row.value);
      if(a.coefficient*b.scale!==b.coefficient*a.scale) throw new Error('market_history_conflict');
    } else index.set(id,row);
  }
  if(index.size>5000) throw new Error('market_history_limit');
  return [...index.values()];
}

export interface DatedMarketData extends RateProvider {
  price(symbol:string,currency:Currency,date:string):MarketObservation|undefined;
}
export function datedMarketData(records:readonly MarketObservation[]):DatedMarketData {
  const index=new Map(records.map(item=>[recordKey(item),item]));
  const get=(kind:string,item:string,currency:Currency,date:string)=>index.get(JSON.stringify([kind,item,currency,date]));
  return {
    price:(symbol,currency,date)=>get('price',symbol,currency,date),
    quote(from,to,date) {
      if(from===to) return {from,to,asOf:date,type:'confirmed',source:'identity',ratio:'1'};
      const direct=get('fx',from,to,date),inverse=get('fx',to,from,date);
      if(direct&&inverse) {
        const first=exactDecimal(direct.value),second=exactDecimal(inverse.value);
        const product=first.coefficient*second.coefficient,identity=first.scale*second.scale;
        // A rounded reciprocal may differ by at most the two inputs' last-decimal tolerances.
        const error=product>identity?product-identity:identity-product;
        if(error>first.coefficient+second.coefficient) return undefined;
      }
      if(direct) return {from,to,asOf:date,type:'historical',source:direct.source,ratio:direct.value};
      if(!inverse) return undefined;
      const other=exactDecimal(inverse.value);
      return {from,to,asOf:date,type:'historical',source:inverse.source,numerator:other.scale,denominator:other.coefficient};
    }
  };
}

export function marketConversion(units:bigint,from:Currency,to:Currency,day:string,data:DatedMarketData) {
  if(!units) return 0n;
  const quote=data.quote(from,to,day);
  if(!quote) return null;
  const ratio='ratio' in quote?exactDecimal(quote.ratio):{coefficient:quote.numerator,scale:quote.denominator};
  return roundRatio(units*ratio.coefficient,ratio.scale);
}
