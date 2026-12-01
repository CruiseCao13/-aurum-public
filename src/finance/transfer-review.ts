import {bankSource,rowLocator,validateEvidence,type BankRow,type Evidence} from './evidence.ts';
import {cleanStatement} from './history.ts';
import {accountKey,append,reversal,systemAccount,type Book,type JournalAccount,type JournalEvent} from './journal.ts';
import {exchange,pair} from './operations.ts';
import {planTransfers} from './transfer-plan.ts';

type Row={document:string;locator:string;key:string;row:BankRow};
type Flow={id:string;rows:Row[]};
type Change={action:'unmatch-transfer';flow:string}|{action:'rematch-transfer';keys:string[]};
function transferRows(evidence:Evidence) {
  const active=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
  return evidence.documents.flatMap(doc=>!active.has(doc.id)||doc.statementCheck&&!cleanStatement(doc)?[]:
    doc.rows?.flatMap((row,index)=>row.type==='transfer'&&!row.review?
      [{document:doc.id,locator:rowLocator(row,index),key:bankSource(row),row}]:[])??[]);
}
function liveEvents(book:Book) {
  const reversed=new Set(book.events.flatMap(event=>event.reverses?[event.reverses]:[]));
  return new Map(book.events.filter(event=>!event.reverses&&!reversed.has(event.id)).map(event=>[event.id,event]));
}
const rowId=(item:Pick<Row,'document'|'locator'>)=>item.document+'/'+item.locator;
export function transferSources(evidence:Evidence,book:Book) {
  const indexed=new Map(book.events.map(event=>[event.id,event]));
  const result=new Map<string,JournalEvent>();
  for(const change of evidence.transferReviews??[]) for(const leg of change.legs) {
    const event=indexed.get(leg.event);
    if(event) result.set(leg.key,event);
  }
  return result;
}

function movements(evidence:Evidence,book:Book) {
  const index=new Map([...book.events.flatMap(event=>event.sourceKeys.map(key=>[key,event] as const)),...transferSources(evidence,book)]);
  const live=liveEvents(book),decisions=evidence.decisions;
  const undone=new Set(decisions.flatMap(item=>item.reverses?[item.reverses]:[]));
  const categorized=new Set(decisions.filter(item=>item.event&&!undone.has(item.id)&&['income','expense','loan'].includes(item.action)).map(item=>item.item));
  const rows=transferRows(evidence);
  const ids=new Set(rows.map(rowId));
  const attached=new Map<string,JournalEvent>();
  for(const link of evidence.links) {
    const event=live.get(link.event);
    if(ids.has(rowId(link))&&event?.flow&&['send','receive','classify'].includes(event.kind)) attached.set(rowId(link),event);
  }
  const matchedKeys=new Set(rows.filter(row=>attached.has(rowId(row))).map(row=>row.key));
  const flows=new Map<string,Flow>();
  const pending:Row[]=[];
  const seen=new Set<string>();
  for(const row of rows) {
    const active=attached.get(rowId(row));
    if(active) {
      const flow=flows.get(active.flow!)??{id:active.flow!,rows:[]};
      if(!flow.rows.some(item=>item.key===row.key)) flow.rows.push(row);
      flows.set(flow.id,flow);
    } else if(!matchedKeys.has(row.key)&&!seen.has(row.key)&&!categorized.has(row.key)) {
      const event=index.get(row.key);
      if(event?.kind==='unknown'&&live.has(event.id)) {pending.push(row);seen.add(row.key);}
    }
  }
  return {index,live,rows,flows,pending,attached};
}

export function reviewableTransfers(book:Book,evidence:Evidence) {
  const {flows,pending}=movements(evidence,book);
  const summary=(item:Row)=>({key:item.key,description:item.row.description,posted:item.row.posted,
    amount:item.row.amount,currency:item.row.currency,account:item.row.account});
  return {matched:[...flows.values()].filter(flow=>flow.rows.length>=2).map(flow=>({id:flow.id,rows:flow.rows.map(summary)})),pending:pending.map(summary)};
}

export function changeTransfer(book:Book,evidence:Evidence,change:Change,id:string,at:string) {
  const {index,live,rows,flows,pending,attached}=movements(evidence,book);
  const chart=new Map(book.accounts.map(account=>[account.id,account]));
  const accounts:JournalAccount[]=[],events:JournalEvent[]=[];
  const registries=new Map<string,string>();
  const rowLinks=new Map<string,string>();
  let flow:string;
  if(change.action==='unmatch-transfer') {
    const matched=flows.get(change.flow);
    if(!matched||matched.rows.length<2) throw new Error('invalid_transfer_review');
    flow=matched.id;
    const members=[...live.values()].filter(event=>event.flow===flow&&['send','receive','classify','exchange'].includes(event.kind));
    const registered=new Set(matched.rows.map(row=>attached.get(rowId(row))?.id));
    if(members.some(event=>event.kind!=='exchange'&&!registered.has(event.id))) throw new Error('invalid_transfer_review');
    for(const [position,member] of members.entries()) {
      if(!member.posted) throw new Error('invalid_transfer_review');
      events.push(reversal(member,id+'/undo/'+position,member.posted,at));
    }
    for(const [position,item] of matched.rows.entries()) {
      const origin=index.get(item.key),wallet=chart.get(accountKey(item.row.account));
      if(!origin||!wallet||!live.has(origin.id)) throw new Error('invalid_transfer_review');
      if(origin.kind==='unknown') {registries.set(item.key,origin.id);rowLinks.set(item.key,origin.id);continue;}
      if(!['send','receive'].includes(origin.kind)||!registered.has(origin.id)||origin.posted!==item.row.posted) throw new Error('invalid_transfer_review');
      const amount=BigInt(item.row.amount);
      const suspense=systemAccount('suspense',item.row.currency,'pending/'+id+'/'+position);
      const replacement=pair({id:id+'/pending/'+position,posted:item.row.posted,recordedAt:at,sourceKeys:[],
        memo:origin.memo,dates:origin.dates},'unknown',amount>0n?wallet:suspense,amount>0n?suspense:wallet,amount>0n?amount:-amount);
      accounts.push(suspense);events.push({...replacement,revises:origin.id});
      registries.set(item.key,replacement.id);rowLinks.set(item.key,replacement.id);
    }
  } else {
    const keys=new Set(change.keys);
    const selected=pending.filter(item=>keys.has(item.key));
    if(keys.size<2||keys.size>12||selected.length!==keys.size) throw new Error('invalid_transfer_review');
    flow=id;
    const outgoing=selected.find(item=>BigInt(item.row.amount)<0n),incoming=selected.find(item=>BigInt(item.row.amount)>0n);
    if(!outgoing||!incoming) throw new Error('invalid_transfer_review');
    const plans=planTransfers(selected.map(item=>({...item,row:{...item.row,transferRef:flow,
      counterparty:BigInt(item.row.amount)<0n?incoming.row.account:outgoing.row.account}})),book);
    if(plans.length!==1||plans[0].sent.length+plans[0].received.length!==selected.length) throw new Error('invalid_transfer_review');
    const plan=plans[0];
    for(const [position,item] of selected.entries()) {
      const origin=index.get(item.key)!;
      const suspense=origin.postings.map(line=>chart.get(line.account)!).find(account=>account?.role==='suspense');
      if(!suspense||!origin.postings.some(line=>line.account===accountKey(item.row.account)&&line.units===item.row.amount)) throw new Error('invalid_transfer_review');
      const amount=BigInt(item.row.amount),transit=systemAccount('transit',item.row.currency,'transit/'+flow);
      const event=pair({id:id+'/link/'+position,posted:item.row.posted,recordedAt:at,sourceKeys:[],memo:origin.memo},'classify',
        amount<0n?transit:suspense,amount<0n?suspense:transit,amount<0n?-amount:amount);
      accounts.push(transit);events.push({...event,flow});registries.set(item.key,origin.id);rowLinks.set(item.key,event.id);
    }
    if(plan.fx) {
      const batch=exchange({id:id+'/fx',posted:plan.lastSend,recordedAt:at,sourceKeys:[]},
        flow,plan.from,plan.to,plan.sentAmount,plan.receivedAmount,plan.fx.rate,plan.fx.source);
      accounts.push(...batch.accounts);events.push(...batch.events);
    }
  }
  const next=append(book,[...new Map(accounts.map(item=>[item.id,item])).values()],events,false);
  const links=[...evidence.links];
  for(const item of rows) {
    const event=rowLinks.get(item.key);
    if(event&&!links.some(link=>link.document===item.document&&link.locator===item.locator&&link.event===event)) {
      links.push({document:item.document,locator:item.locator,event});
    }
  }
  const audit={id,at,flow,action:change.action,legs:[...registries].map(([key,event])=>({key,event})),events:events.map(event=>event.id)};
  return {book:next,evidence:validateEvidence({...evidence,links,transferReviews:[...(evidence.transferReviews??[]),audit]},next)};
}
