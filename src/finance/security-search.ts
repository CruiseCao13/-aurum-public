import Fuse from 'fuse.js';
import {z} from 'zod';

export const securityCode=z.string().regex(/^[A-Z]{2}\.[A-Z0-9][A-Z0-9.\-]{0,18}$/);
export const watchlistSchema=z.array(securityCode).max(20).refine(list=>new Set(list).size===list.length);
const catalogueSchema=z.array(z.tuple([securityCode,z.string().min(1).max(256),z.string().min(1).max(32)])).max(15000);
export type SecurityListing={symbol:string;bare:string;name:string;exchange:string};

export function securitySearch(raw:unknown,additional:SecurityListing[] = []) {
  const items=new Map(catalogueSchema.parse(raw).map(([symbol,name,exchange])=>
    [symbol,{symbol,bare:symbol.slice(3),name,exchange}]));
  for(const listing of additional) if(!items.has(listing.symbol)) items.set(listing.symbol,listing);
  const index=new Fuse([...items.values()],{
    keys:[{name:'symbol',weight:0.35},{name:'bare',weight:0.35},{name:'name',weight:0.3}],
    threshold:0.35,ignoreLocation:true,minMatchCharLength:2,includeScore:true
  });
  return (input:string)=>{
    const query=input.trim().slice(0,80);
    if(query.length<2) return [];
    const direct=items.get(query.toUpperCase())??items.get('US.'+query.toUpperCase());
    return [
      ...direct?[direct]:[],
      ...index.search(query,{limit:12}).map(result=>result.item).filter(result=>result.symbol!==direct?.symbol)
    ].slice(0,10);
  };
}
