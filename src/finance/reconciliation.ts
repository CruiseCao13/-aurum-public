import {transferSources} from './transfer-review.ts';
import {bankSource,rowLocator,type BankRow,type Evidence,type EvidenceDocument,validateEvidence} from './evidence.ts';
import {accountKey,append,balancesOn,reversal,systemAccount,type Book,type JournalAccount,type JournalEvent,type Moment} from './journal.ts';
import {exchange,movement,pair,type Batch,type Header} from './operations.ts';
import {planTransfers} from './transfer-plan.ts';
import {bankOverlap} from './bank-overlap.ts';
import {cleanStatement,dayBefore} from './history.ts';
import {singaporeDate} from '../core.ts';

type Located = {row:BankRow;document:string;locator:string};
export type Exception = {id:string;reason:'unknown'|'transfer'|'account'|'duplicate'|'payroll'|'unposted';document:string;locator:string;row?:BankRow;event?:string; matches?:Array<{id:string;memo?:string;kind:JournalEvent['kind']}>; separate?:boolean};
type Decision = Evidence['decisions'][number];
type Choice = Exclude<Decision['action'],'undo'|'keep'|'match'>;
const activeEvents = (book:Book) => {
  const reversed = new Set(book.events.flatMap(event => event.reverses ? [event.reverses] : []));
  return book.events.filter(event => !event.reverses && !reversed.has(event.id));
};
const locatedRows = (docs: EvidenceDocument[]): Located[] =>
  docs.flatMap(doc => (!doc.statementCheck || cleanStatement(doc))
    ? doc.rows?.map((row,i) => ({row,document:doc.id,locator:rowLocator(row,i)})) ?? [] : []);
const confirmedDocs = (evidence:Evidence,id?:string) => {
  const accepted = new Set(evidence.batches.filter(item => item.status === 'confirmed' || item.id === id).flatMap(item => item.documents));
  return evidence.documents.filter(doc => accepted.has(doc.id));
};
const locatorId = (item:Located) => item.document+'/'+item.locator;
const accountFor = (book:Book,row:BankRow) => book.accounts.find(account =>
  account.id === accountKey(row.account) && account.role === 'asset' && account.currency === row.currency);
function sameMoment(first?:Moment,second?:Moment) {
  return !first||!second||(first.date===second.date&&
    (!('instant' in first)||!('instant' in second)||Date.parse(first.instant)===Date.parse(second.instant)));
}
function richerMoment(first?:Moment,second?:Moment) {
  return first&&('instant' in first||!second)?first:second;
}
function sameBankTransaction(first:BankRow,second:BankRow) {
  return first.account === second.account && first.amount === second.amount && first.currency === second.currency &&
    first.posted === second.posted && sameMoment(first.activity,second.activity) &&
    sameMoment(first.booking,second.booking)&&sameMoment(first.settled,second.settled)&&
    (!first.value || !second.value || first.value === second.value) &&
    (!first.balance || !second.balance || first.balance === second.balance) &&
    (!first.counterparty || !second.counterparty || first.counterparty === second.counterparty) &&
    (!first.transferRef || !second.transferRef || first.transferRef === second.transferRef) &&
    (!first.fx || !second.fx || (first.fx.rate === second.fx.rate && first.fx.source === second.fx.source)) &&
    (first.type === second.type || first.type === 'unknown' || second.type === 'unknown');
}
const uniqueBankRows = (items:Located[]) => {
  const unique = new Map<string,Located>();
  const conflicts = new Set<string>();
  for (const item of items) {
    const key = bankSource(item.row);
    const first = unique.get(key);
    if (!first) unique.set(key,item);
    else if (!sameBankTransaction(first.row,item.row)) conflicts.add(key);
    else unique.set(key,{...first,row:{...first.row,type:first.row.type === 'unknown' ? item.row.type : first.row.type,
      activity:richerMoment(first.row.activity,item.row.activity),booking:richerMoment(first.row.booking,item.row.booking),
      settled:richerMoment(first.row.settled,item.row.settled),
      value:first.row.value ?? item.row.value,counterparty:first.row.counterparty ?? item.row.counterparty,
      transferRef:first.row.transferRef ?? item.row.transferRef,fx:first.row.fx ?? item.row.fx}});
  }
  return {unique,conflicts};
};
function difference(a:string,b:string) {return (Date.parse(b)-Date.parse(a))/86400000;}

function bankEvent(header:Header,account:JournalAccount,row:BankRow):Batch {
  const amount = BigInt(row.amount);
  const unknown = ['unknown','transfer','refund'].includes(row.type);
  const role = unknown ? 'suspense' : amount > 0n ? 'income' : 'expense';
  const kind = unknown ? 'unknown' : role as 'income'|'expense';
  const offset = systemAccount(role,row.currency,unknown ? 'pending/'+header.id : role+'/'+(row.category??row.type));
  return {accounts:[offset],events:[pair(header,kind,amount > 0n ? account : offset,amount > 0n ? offset : account,amount > 0n ? amount : -amount)]};
}

function movementKey(date:string,account:string,amount:string) {return JSON.stringify([date,account,amount]);}
function manualMovements(book:Book) {
  const index=new Map<string,JournalEvent[]>();
  for(const event of activeEvents(book)) {
    if(!event.posted||!event.sourceKeys.some(key=>key.startsWith('manual/'))||!['income','expense','transfer'].includes(event.kind)) continue;
    for(const posting of event.postings) {
      const key=movementKey(event.posted,posting.account,posting.units);
      const values=index.get(key)??[];
      values.push(event);index.set(key,values);
    }
  }
  return (row:BankRow)=>accountFor(book,row)?index.get(movementKey(row.posted,accountKey(row.account),row.amount))??[]:[];
}

const bankHeaderFor=(item:Located,at:string):Header=>({
  id:'evidence/'+bankSource(item.row),posted:item.row.posted,recordedAt:at,sourceKeys:[bankSource(item.row)],
  dates:{activity:item.row.activity,booking:item.row.booking,settled:item.row.settled,value:item.row.value ? {date:item.row.value} : undefined},
  memo:item.row.description
});

function bankAliases(book:Book,evidence:Evidence,items:Located[]) {
  const active=new Map(activeEvents(book).map(event=>[event.id,event]));
  const aliases=new Map<string,JournalEvent>();
  for(const item of items) {
    if(!item.row.review) continue;
    const decision=latestDecision(evidence,locatorId(item));
    const event=decision?.event&&['match','keep'].includes(decision.action)?active.get(decision.event):undefined;
    if(event) aliases.set(bankSource(item.row),event);
  }
  return aliases;
}


function payrollMatch(doc:EvidenceDocument,candidates:Located[]) {
  const detail=doc.payroll;
  if(!detail) return undefined;
  const matches=candidates.filter(({row})=>(row.account===detail.account||row.sourceAccount===detail.account)&&row.currency===detail.slip.currency&&
    (row.reference===detail.slip.bankReference||row.referenceKind==='observed'||
      doc.exchange?.payrollDetail&&detail.slip.bankReference.startsWith('unmatched/'))&&row.type==='salary'&&
    row.amount===detail.slip.net&&Math.abs(difference(detail.slip.paidOn.date,row.posted))<=7);
  return matches.length===1?matches[0]:undefined;
}


function markBankOverlaps(book:Book,evidence:Evidence,documents:string[]) {
  const reviewedDocs=confirmedDocs(evidence);
  const compare=bankOverlap(reviewedDocs);
  const manual=manualMovements(book);
  const bookedKeys=new Set(book.events.flatMap(event=>event.sourceKeys));
  const aliases=bankAliases(book,evidence,locatedRows(reviewedDocs));
  const pendingIds=new Set(documents);
  const reviewed={...evidence,documents:evidence.documents.map(doc=>{
    if(!pendingIds.has(doc.id)||!doc.rows?.length) return doc;
    const reviewed=structuredClone(doc);
    // Rows in the same pending batch are equally authoritative. The conflict
    // pass below holds both when their provider identifiers disagree on facts.
    compare(reviewed,false);
    if(!reviewed.statementCheck||cleanStatement(reviewed)) for(const row of reviewed.rows??[]) {
      const id=bankSource(row);
      if(!bookedKeys.has(id)&&!aliases.has(id)&&manual(row).length) row.review='overlap';
    }
    return reviewed;
  })};
  return {evidence:reviewed,aliases};
}

export function pendingBankOverlaps(book:Book,evidence:Evidence) {
  return evidence.batches.filter(batch=>batch.status==='pending'&&evidence.documents.some(doc=>
    batch.documents.includes(doc.id)&&doc.statementCheck&&doc.report&&cleanStatement(doc)))
    .flatMap(batch=>exceptions(book,markBankOverlaps(book,evidence,batch.documents).evidence,batch.id).filter(item=>
      batch.documents.includes(item.document)&&item.reason==='duplicate'&&(item.matches?.length||item.separate)));
}

export function confirmBatch(book:Book,evidence:Evidence,id:string,at:string, checkTransit=true) {
  const batch = evidence.batches.find(item => item.id === id);
  if (!batch || batch.status === 'reversed') throw new Error('invalidEvidence');
  if (batch.status === 'confirmed') return {book,evidence};
  const marked=markBankOverlaps(book,evidence,batch.documents);
  const {aliases}=marked;
  evidence=marked.evidence;
  const docs = confirmedDocs(evidence,id);
  const located = locatedRows(docs).filter(item=>!item.row.review||aliases.has(bankSource(item.row)));
  const {unique,conflicts} = uniqueBankRows(located);
  const corrected=transferSources(evidence,book);
  const sources = new Map([...aliases,...book.events.flatMap(event => event.sourceKeys.map(key => [key,event] as const)),...corrected]);
  const priorSources = new Set(sources.keys());
  const approved = new Set(activeEvents(book).map(event => event.id));
  const pendingDocs = new Set(batch.documents);
  const today = singaporeDate(new Date(at));
  const ready = (item:Located) => (!item.row.review||aliases.has(bankSource(item.row))) && !conflicts.has(bankSource(item.row)) &&
    item.row.posted <= today && Boolean(accountFor(book,item.row)) &&
    !accountFor(book,item.row)?.profile?.archived;
  const candidates = [...unique.values()].filter(ready);
  const accounts:JournalAccount[] = [];
  const events:JournalEvent[] = [];
  const matchLinks:Evidence['links'] = [];
  const link = (document:string,locator:string,event:string) => ({document,locator,event});
  const links = [...evidence.links];
  const linkOnce = (relation:Evidence['links'][number]) => {
    if (!links.some(item => item.document === relation.document && item.locator === relation.locator && item.event === relation.event)) links.push(relation);
  };
  const add = (item:Located,entry:Batch) => {
    const key = bankSource(item.row);
    accounts.push(...entry.accounts);
    events.push(...entry.events);
    sources.set(key,entry.events[0]);
    approved.add(entry.events[0].id);
  };
  const header = (item:Located)=>bankHeaderFor(item,at);

  for (const plan of planTransfers(candidates.filter(item=>!corrected.has(bankSource(item.row))),book)) {
    const sides=[...plan.sent,...plan.received];
    if (!sides.some(item => pendingDocs.has(item.document))) continue;
    const prior = sides.map(item => sources.get(bankSource(item.row)));
    if (prior.every(Boolean) || prior.some((event,index) => event && (
      event.kind !== 'unknown' || !approved.has(event.id) || latestDecision(evidence,bankSource(sides[index].row))?.event
    ))) continue;
    const flow=bankSource(plan.sent[0].row);
    for (const [index,item] of sides.entries()) {
      const date = header(item);
      const original = prior[index];
      const amount = BigInt(item.row.amount);
      const outgoing=amount < 0n;
      if (!original) {
        add(item,movement(outgoing ? date : {...date,dates:{...date.dates,settled:item.row.settled}},
          outgoing ? 'send' : 'receive',accountFor(book,item.row)!,flow,outgoing ? -amount : amount));
      } else {
        const suspense = book.accounts.find(account => account.role === 'suspense' &&
          original.postings.some(line => line.account === account.id))!;
        const transit = systemAccount('transit',item.row.currency,'transit/'+flow);
        const event = {...pair({...date,id:'match/'+original.id+'/'+id,sourceKeys:[]},'classify',
          outgoing ? transit : suspense,outgoing ? suspense : transit,outgoing ? -amount : amount),flow};
        accounts.push(transit);
        events.push(event);
        for (const locatedItem of located.filter(candidate => bankSource(candidate.row) === bankSource(item.row))) {
          matchLinks.push(link(locatedItem.document,locatedItem.locator,event.id));
        }
      }
    }
    if (plan.fx) {
      const batch=exchange({id:'exchange/'+flow,posted:plan.lastSend,recordedAt:at,sourceKeys:[]},
        flow,plan.from,plan.to,plan.sentAmount,plan.receivedAmount,plan.fx.rate,plan.fx.source);
      accounts.push(...batch.accounts);
      events.push(...batch.events);
    }
  }
  const newRows=candidates.filter(item=>pendingDocs.has(item.document)&&!sources.has(bankSource(item.row)));
  for (const item of newRows.filter(item=>item.row.type!=='refund')) {
    add(item,bankEvent(header(item),accountFor(book,item.row)!,item.row));
  }
  const bookedRefunds=new Map<string,bigint>();
  const chart=new Map([...book.accounts,...accounts].map(row=>[row.id,row]));
  for(const event of activeEvents(book)) {
    if(event.kind!=='refund'||!event.flow) continue;
    const offset=event.postings.find(line=>chart.get(line.account)?.role==='expense');
    if(offset) bookedRefunds.set(event.flow,(bookedRefunds.get(event.flow)??0n)-BigInt(offset.units));
  }
  for (const item of newRows.filter(item=>item.row.type==='refund')) {
    const row=item.row,account=accountFor(book,row)!,amount=BigInt(row.amount);
    const reference=/^CARD REFUND REF ([A-Za-z0-9_.:-]{1,80})$/i.exec(row.description)?.[1];
    const key=reference?bankSource({...row,reference}):null;
    const original=key&&!conflicts.has(key)?sources.get(key):undefined;
    const offset=original?.kind==='expense'&&approved.has(original.id)&&original.posted&&original.posted<=row.posted&&
      original.postings.length===2?original.postings.find(line=>chart.get(line.account)?.role==='expense'):undefined;
    const expense=offset?chart.get(offset.account):undefined;
    const debit=original?.postings.find(line=>line.account===account.id);
    const flow=original?'refund/'+original.id:'';
    const already=bookedRefunds.get(flow)??0n;
    if(expense&&expense.currency===row.currency&&debit&&already+amount<=-BigInt(debit.units)) {
      add(item,{accounts:[],events:[{...pair(header(item),'refund',account,expense,amount),flow}]});
      bookedRefunds.set(flow,already+amount);
    } else add(item,bankEvent(header(item),account,row));
  }
  for (const item of located) {
    const event = sources.get(bankSource(item.row));
    if (event && approved.has(event.id) && !conflicts.has(bankSource(item.row))) linkOnce(link(item.document,item.locator,event.id));
  }
  for (const relation of matchLinks) linkOnce(relation);
  for(const doc of docs) {
    const matched=payrollMatch(doc,candidates);
    const key=matched&&bankSource(matched.row),event=key&&sources.get(key);
    if(event&&approved.has(event.id)&&(pendingDocs.has(doc.id)||!priorSources.has(key))) linkOnce(link(doc.id,'P1',event.id));
  }
  const images=new Map(docs.filter(doc => doc.format === 'image').map(doc => [doc.id,doc]));
  const observations=docs.flatMap(doc => doc.imageExtract ? [doc.imageExtract] : []);
  for (const observation of observations) {
    if (!images.has(observation.imageHash) || observations.filter(item => item.imageHash === observation.imageHash).length !== 1) continue;
    for (const item of observation.observations) {
      const source=bankSource(item);
      const event=sources.get(source);
      const candidate=unique.get(source)?.row;
      if (event && approved.has(event.id) && !conflicts.has(source) && candidate?.posted === item.posted &&
        candidate.currency === item.currency && candidate.amount === item.amount &&
        event.postings.some(line => line.account === accountKey(candidate.account) && line.units === item.amount)) {
        linkOnce(link(observation.imageHash,item.locator,event.id));
      }
    }
  }
  const posted = append(book,accounts,events,checkTransit);
  const next:Evidence = {...evidence,links,batches:evidence.batches.map(item => item.id === id
    ? {...item,status:'confirmed',events:events.map(event => event.id)} : item)};
  return {book:posted,evidence:validateEvidence(next,posted)};
}

function latestDecision(evidence:Evidence,id:string) {
  const undone = new Set(evidence.decisions.flatMap(item => item.reverses ? [item.reverses] : []));
  return evidence.decisions.findLast(item => item.item === id && item.action !== 'undo' && !undone.has(item.id));
}

export function exceptions(book:Book,evidence:Evidence,pending?:string):Exception[] {
  const docs = confirmedDocs(evidence,pending);
  const items = locatedRows(docs);
  const aliases=bankAliases(book,evidence,items);
  const {unique,conflicts} = uniqueBankRows(items.filter(item=>!item.row.review||aliases.has(bankSource(item.row))));
  const active = new Map(activeEvents(book).map(event => [event.id,event]));
  const links = new Map(evidence.links.filter(item => active.has(item.event)).map(item => [item.document+'/'+item.locator,item.event]));
  const manual=manualMovements(book);
  const claimed=new Map<string,Set<string>>();
  for(const item of items) {
    const event=aliases.get(bankSource(item.row));
    if(!event) continue;
    const claim=JSON.stringify([event.id,item.row.account]);
    const keys=claimed.get(claim)??new Set<string>();
    keys.add(bankSource(item.row));claimed.set(claim,keys);
  }
  const booked=new Set(book.events.flatMap(event=>event.sourceKeys));
  const result:Exception[] = items.filter(item=>item.row.review&&!links.has(locatorId(item))).map(item=>{
    const possible=manual(item.row);
    const matches=possible.filter(event=>{
      const keys=claimed.get(JSON.stringify([event.id,item.row.account]));
      return !keys||keys.has(bankSource(item.row));
    });
    return {id:locatorId(item),reason:'duplicate',document:item.document,locator:item.locator,row:item.row,
      matches:matches.slice(0,12).map(({id,memo,kind})=>({id,memo,kind})),
      separate:!booked.has(bankSource(item.row))&&!aliases.has(bankSource(item.row))&&possible.length>0};
  });
  for (const [key,item] of unique) {
    const event = active.get(links.get(locatorId(item)) ?? '');
    const reason = conflicts.has(key) ? 'duplicate' : !accountFor(book,item.row) ? 'account' :
      event?.kind === 'unknown' ? (item.row.type === 'transfer' ? 'transfer' : 'unknown') : !event ? 'unposted' : undefined;
    if (reason && (reason === 'duplicate' || !latestDecision(evidence,key)?.event)) {
      result.push({id:key,reason,document:item.document,locator:item.locator,row:item.row,event:event?.id});
    }
  }
  for (const doc of docs) {
    if (doc.payroll && !links.has(doc.id+'/P1')) result.push({id:'payroll/'+doc.id,reason:'payroll',document:doc.id,locator:'P1'});
  }
  return result;
}

export function decide(book:Book,evidence:Evidence,itemId:string,action:Choice,id:string,at:string,counterAccount?:string, checkTransit=true) {
  const item = exceptions(book,evidence).find(candidate => candidate.id === itemId);
  if (!item || (action !== 'defer' && item.reason !== 'unknown' && item.reason !== 'transfer') || evidence.decisions.some(decision => decision.id === id)) throw new Error('invalidEvidence');
  const original = book.events.find(event => event.id === item.event);
  let next = book;
  let event:JournalEvent | undefined;
  if (action !== 'defer' && action !== 'transfer') {
    if (!original || !item.row) throw new Error('invalidEvidence');
    const chart = new Map(book.accounts.map(account => [account.id,account]));
    const suspense = chart.get(original.postings.find(line => chart.get(line.account)?.role === 'suspense')?.account ?? '');
    if (!suspense) throw new Error('invalidEvidence');
    const debit = BigInt(item.row.amount) < 0n;
    const other = action === 'loan' ? chart.get(counterAccount ?? '') :
      systemAccount(action,item.row.currency,action+'/confirmed');
    if (!other || other.currency !== suspense.currency ||
      (action === 'loan' ? other.role !== (debit ? 'asset' : 'liability') :
        action !== (debit ? 'expense' : 'income'))) throw new Error('invalidEvidence');
    event = pair({id,posted:original.posted!,recordedAt:at,sourceKeys:[],memo:original.memo},
      'classify',debit ? other : suspense,debit ? suspense : other,debit ? -BigInt(item.row.amount) : BigInt(item.row.amount));
    next = append(book,[other],[event],checkTransit);
  }
  const decision:Decision = {id,item:itemId,at,action,event:event?.id};
  const links = event ? [...evidence.links,{document:item.document,locator:item.locator,event:event.id}] : evidence.links;
  return {book:next,evidence:validateEvidence({...evidence,links,decisions:[...evidence.decisions,decision]},next)};
}

export function resolveOverlap(book:Book,evidence:Evidence,itemId:string,action:'match'|'keep',id:string,at:string,target?:string) {
  const item=exceptions(book,evidence).find(candidate=>candidate.id===itemId&&candidate.reason==='duplicate');
  if(!item?.row||item.row.posted>singaporeDate(new Date(at))) throw new Error('invalidEvidence');
  const row=item.row,account=accountFor(book,row);
  if(!account||account.profile?.archived) throw new Error('invalidEvidence');
  let next=book;
  let event:string;
  if(action==='match') {
    if(!target||!item.matches?.some(candidate=>candidate.id===target)) throw new Error('invalidEvidence');
    event=target;
  } else {
    if(!item.separate) throw new Error('invalidEvidence');
    const header=bankHeaderFor({row,document:item.document,locator:item.locator},at);
    const batch=bankEvent({...header,id,sourceKeys:['review/'+id]},account,row);
    next=append(book,batch.accounts,batch.events,false);
    event=id;
  }
  const decision:Decision={id,item:itemId,at,action,event};
  const links=[...evidence.links,{document:item.document,locator:item.locator,event}];
  const batches=action==='keep'?evidence.batches.map(batch=>batch.documents.includes(item.document)?
    {...batch,events:[...batch.events,event]}:batch):evidence.batches;
  const updated={...evidence,links,batches,decisions:[...evidence.decisions,decision]};
  if(row.type==='salary') {
    const docs=confirmedDocs(updated),located=locatedRows(docs),aliases=bankAliases(next,updated,located);
    const {unique,conflicts}=uniqueBankRows(located.filter(candidate=>!candidate.row.review||aliases.has(bankSource(candidate.row))));
    const candidates=[...unique.values()].filter(candidate=>!conflicts.has(bankSource(candidate.row)));
    for(const doc of docs) {
      const match=payrollMatch(doc,candidates);
      if(match&&bankSource(match.row)===bankSource(row)&&!links.some(link=>link.document===doc.id&&link.locator==='P1')) {
        links.push({document:doc.id,locator:'P1',event});
      }
    }
  }
  return {book:next,evidence:validateEvidence(updated,next)};
}

export function undoDecision(book:Book,evidence:Evidence,itemId:string,id:string,at:string, checkTransit=true) {
  const previous = latestDecision(evidence,itemId);
  if (!previous) throw new Error('invalidEvidence');
  const original = book.events.find(event => event.id === previous.event);
  const reviewed=previous.action==='match'||previous.action==='keep'?locatedRows(evidence.documents).find(item=>locatorId(item)===itemId):undefined;
  const key=reviewed&&bankSource(reviewed.row);
  if(previous.action==='keep'&&key&&latestDecision(evidence,key)?.event) throw new Error('undoClassificationFirst');
  const event = original&&previous.action!=='match' ? reversal(original,id,original.posted!,at) : undefined;
  const next = event ? append(book,[],[event],checkTransit) : book;
  const decision:Decision = {id,item:itemId,at,action:'undo',event:event?.id,reverses:previous.id};
  const affected=key?new Set(locatedRows(evidence.documents).filter(item=>bankSource(item.row)===key).map(locatorId)):undefined;
  const attachedPayroll=reviewed?.row.type==='salary'?new Set(evidence.documents.filter(doc=>payrollMatch(doc,[reviewed])).map(doc=>doc.id)):undefined;
  const links=affected?evidence.links.filter(item=>item.event!==previous.event||
    !affected.has(item.document+'/'+item.locator)&&!(item.locator==='P1'&&attachedPayroll?.has(item.document))):evidence.links;
  const documents=key?evidence.documents.map(doc=>doc.rows?.some(row=>bankSource(row)===key)?
    {...doc,rows:doc.rows.map(row=>bankSource(row)===key?{...row,review:'overlap' as const}:row)}:doc):evidence.documents;
  const batches=previous.action==='keep'?evidence.batches.map(batch=>({...batch,events:batch.events.filter(event=>event!==previous.event)})):evidence.batches;
  return {book:next,evidence:validateEvidence({...evidence,documents,links,batches,decisions:[...evidence.decisions,decision]},next)};
}

export function undoBatch(book:Book,evidence:Evidence,id:string,at:string, checkTransit=true) {
  const batch = evidence.batches.find(item => item.id === id);
  if (!batch || batch.status !== 'confirmed') throw new Error('invalidEvidence');
  const batchRows = locatedRows(evidence.documents.filter(doc => batch.documents.includes(doc.id)));
  if (batchRows.some(item => latestDecision(evidence,bankSource(item.row))?.event)) throw new Error('undoClassificationFirst');
  const events = book.events.filter(event => batch.events.includes(event.id));
  const next = append(book,[],events.map((event,index) => reversal(event,'revoke/'+id+'/'+index,event.posted!,at)),checkTransit);
  return {book:next,evidence:validateEvidence({...evidence,batches:evidence.batches.map(item => item.id === id
    ? {...item,status:'reversed',reversedAt:at} : item)},next)};
}

export type BalanceReport = NonNullable<EvidenceDocument['report']>;
export function reconcileBalance(book:Book,report:BalanceReport) {
  const account = book.accounts.find(item => item.id === accountKey(report.account) && item.currency === report.currency);
  if (!account) return null;
  const previousDay = dayBefore(report.from);
  const ledgerOpening = balancesOn(book,previousDay).get(account.id)!;
  const ledgerClosing = balancesOn(book,report.to).get(account.id)!;
  const movement = ledgerClosing-ledgerOpening;
  const calculated = BigInt(report.opening)+movement;
  const difference = BigInt(report.closing)-calculated;
  const openingDifference = BigInt(report.opening)-ledgerOpening;
  return {reported:BigInt(report.closing),ledgerOpening,ledgerClosing,movement,calculated,difference,openingDifference,
    status:difference === 0n && openingDifference === 0n ? 'verified' as const : 'unresolved' as const};
}

export function uncoveredMonths(reports:BalanceReport[],from:string,to:string) {
  const result:string[] = [];
  const date = new Date(from+'-01');
  while (date.toISOString().slice(0,7) <= to) {
    const start = date.toISOString().slice(0,10);
    date.setUTCMonth(date.getUTCMonth()+1);
    const end = new Date(date.getTime()-86400000).toISOString().slice(0,10);
    if (!reports.some(report => report.from <= start && report.to >= end)) result.push(start.slice(0,7));
  }
  return result;
}
