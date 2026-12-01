import type {BrokerPerformance} from './broker.ts';
import type {Evidence} from './evidence.ts';
import type {ExchangeBrokerSnapshot} from './exchange-schema.ts';
import {minor} from './exchange.ts';

export type ExchangeSnapshot=ExchangeBrokerSnapshot&{source:string;original:string|null};

export function exchangeSnapshots(evidence:Evidence,to?:string) {
  const confirmed=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
  const latest=new Map<string,ExchangeSnapshot>();
  const disputed=new Set<string>();
  for(const doc of evidence.documents) {
    const snapshot=doc.exchange?.broker;
    if(!snapshot||!confirmed.has(doc.id)||to&&snapshot.asOf>to) continue;
    const current=latest.get(snapshot.account);
    if(!current||current.asOf<snapshot.asOf) {
      latest.set(snapshot.account,{...snapshot,source:doc.id,original:doc.exchange?.packageId??null});
      disputed.delete(snapshot.account);
    } else if(current.asOf===snapshot.asOf) {
      const next={...snapshot,source:current.source,original:current.original};
      if(JSON.stringify(next)!==JSON.stringify(current)) disputed.add(snapshot.account);
    }
  }
  return [...latest.values()].filter(item=>!disputed.has(item.account));
}

export function combineExchangeHoldings(holdings:BrokerPerformance[],snapshots:ExchangeSnapshot[]) {
  const latest=new Map(snapshots.map(row=>[row.account.replace(/^account\//,''),row]));
  const native=holdings.filter(row=>row.broker!=='Tiger'||!latest.has(row.account)||latest.get(row.account)!.asOf<row.asOf);
  const newer=new Set(native.filter(row=>row.broker==='Tiger').map(row=>row.account));
  const units=(value:string|null)=>value===null?null:String(minor(value));
  for(const snap of snapshots) {
    const account=snap.account.replace(/^account\//,'');
    if(newer.has(account)) continue;
    for(const row of snap.positions) native.push({broker:'Tiger',account,symbol:row.symbol,currency:row.currency,
      asOf:snap.asOf,quantity:row.quantity??undefined,source:snap.original??snap.source,sourceKind:snap.original?'exchange':undefined,
      status:'missing_history',cost:units(row.cost),realized:null,unrealized:units(row.unrealized),marketValue:units(row.marketValue)});
  }
  return native;
}
