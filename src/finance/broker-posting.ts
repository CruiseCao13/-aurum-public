import {singaporeDate} from '../core.ts';
import {brokerBankType,brokerStatements,reconcileBrokerCash,type BrokerCorrections,type BrokerMappings} from './broker.ts';
import {bankSource,rowLocator,ruleDescription,validateEvidence,type BankRow,type Evidence,type EvidenceDocument} from './evidence.ts';
import {accountKey,append,exactDecimal,roundRatio,systemAccount,type Book,type JournalAccount,type JournalEvent} from './journal.ts';
import {exchange,movement,pair,securityTrade} from './operations.ts';
import {confirmBatch} from './reconciliation.ts';

type Statement=ReturnType<typeof brokerStatements>[number];
type ParsedCash=NonNullable<Statement['cash']>[number];
type CashRow=ParsedCash['rows'][number];
type VerifiedRow=CashRow&{date:NonNullable<CashRow['date']>;amount:string;balance:string;reference:string};
type Cash=Omit<ParsedCash,'rows'>&{rows:VerifiedRow[]};
type Scope={statement:Statement;cash:Cash;wallet:JournalAccount;id:string};
export const brokerScope=(statement:string,currency:string)=>JSON.stringify([statement,currency]);
const key=async (parts:string[])=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
  new TextEncoder().encode(JSON.stringify(parts)))),part=>part.toString(16).padStart(2,'0')).join('');
const requireProof=(condition:unknown,code='broker_cash_unreconciled')=>{if(!condition) throw new Error(code);};

export function brokerScopes(doc:EvidenceDocument,mappings:BrokerMappings,book:Book,edits:BrokerCorrections=[]):Scope[] {
  const corrected=new Map(edits.map(row=>[row.locator,row]));
  requireProof(corrected.size===edits.length,'broker_correction_invalid');
  const reports=brokerStatements(doc).map(statement=>({...statement,cash:statement.cash?.map(section=>({...section,rows:section.rows.map(row=>{
    const edit=corrected.get(row.locator);
    if(!edit) return row;
    requireProof(edit.posted>=statement.from&&edit.posted<=statement.to,'broker_correction_invalid');
    corrected.delete(row.locator);
    return {...row,kind:edit.kind,amount:edit.amount,balance:edit.balance,
      date:row.date?.date===edit.posted?row.date:{date:edit.posted},reference:edit.reference??row.reference,related:edit.related};
  })}))}));
  requireProof(!corrected.size,'broker_correction_invalid');
  const map=new Map(mappings.map(item=>[brokerScope(item.statement,item.currency),item.wallet]));
  const chart=new Map(book.accounts.map(item=>[item.id,item]));
  const wallets=new Set<string>();
  const scopes=reports.flatMap(statement=>(statement.cash??[]).map(cash=>{
    const id=brokerScope(statement.account,cash.currency);
    const wallet=chart.get(map.get(id)??'');
    requireProof(wallet&&wallet.role==='asset'&&wallet.currency===cash.currency&&wallet.id.startsWith('account/')&&
      wallet.profile?.kind==='investment'&&wallet.ownership?.purpose==='investment'&&wallet.ownership.scope==='included'&&
      wallet.ownership.ppm===1_000_000&&!wallet.componentOf&&!wallet.security&&!wallet.profile?.archived&&
      !book.accounts.some(account=>account.componentOf===wallet.id)&&!wallets.has(wallet.id),'broker_cash_account');
    wallets.add(wallet!.id);
    const rows=cash.rows.filter((row):row is VerifiedRow=>row.date!==null&&row.reference!==null&&row.amount!==null&&row.balance!==null);
    requireProof(rows.length===cash.rows.length&&new Set(rows.map(item=>item.reference)).size===rows.length&&
      rows.every((item,index)=>index===0||item.date.date>=rows[index-1].date.date),'broker_correction_invalid');
    return {statement,cash:{...cash,rows},wallet:wallet!,id};
  }));
  requireProof(scopes.length>0&&scopes.length===map.size&&map.size===mappings.length&&
    reports.every(statement=>statement.fills.every(fill=>map.has(brokerScope(statement.account,fill.currency)))),'broker_cash_account');
  return scopes;
}

const qty=(value:string)=>{
  const number=exactDecimal(value);
  return number.coefficient*(10n**16n/number.scale);
};
function consume(lots:{quantity:bigint;cost:bigint}[],quantity:bigint) {
  let cost=0n;
  for(const lot of lots) {
    if(!quantity) break;
    if(!lot.quantity) continue;
    const size=quantity<lot.quantity?quantity:lot.quantity;
    const part=roundRatio(lot.cost*size,lot.quantity);
    lot.quantity-=size;lot.cost-=part;quantity-=size;cost+=part;
  }
  requireProof(quantity===0n,'broker_cost_unavailable');
  return cost;
}

export async function postBrokerBatch(book:Book,evidence:Evidence,batchId:string,doc:EvidenceDocument,
  scopes:Scope[],at:string,cashBalances:Map<string,{opening:bigint;movement:bigint;available:boolean}>,edits:BrokerCorrections=[]) {
  const batch=evidence.batches.find(item=>item.id===batchId);
  requireProof(batch?.status==='pending'&&batch.documents.length===1,'invalid_evidence_action');
  for(const scope of scopes) {
    const actual=cashBalances.get(scope.id),section=reconcileBrokerCash(scope.cash);
    requireProof(actual?.available&&actual.opening===BigInt(scope.cash.opening)&&actual.movement===0n&&
      section.discrepancy==='0'&&!section.mismatch.length&&scope.statement.to<=singaporeDate(new Date(at)));
  }
  const accountIndex=new Map(book.accounts.map(item=>[item.id,item]));
  const sources=new Set(book.events.flatMap(event=>event.sourceKeys));
  const accounts=new Map<string,JournalAccount>(),events:JournalEvent[]=[];
  const links:Evidence['links']=[],rows:BankRow[]=[];
  const bind=(locator:string,event:string)=>{links.push({document:doc.id,locator,event});};
  const push=(part:{accounts:JournalAccount[];events:JournalEvent[]})=>{
    for(const account of part.accounts) if(!accountIndex.has(account.id)) accounts.set(account.id,account);
    events.push(...part.events);
  };
  const mint=async(scope:Scope,row:Cash['rows'][number])=>{
    const source='broker-cash/'+await key([scope.statement.broker,scope.statement.account,scope.cash.currency,row.reference]);
    requireProof(!sources.has(source),'broker_duplicate_movement');
    sources.add(source);
    return {id:source,posted:row.date.date,recordedAt:at,dates:{booking:row.date},sourceKeys:[source],memo:row.label};
  };
  for(const scope of scopes) for(const row of scope.cash.rows) {
    requireProof(row.kind!=='unknown'&&BigInt(row.amount)!==0n,'broker_cash_unidentified');
    const val=brokerBankType(row);
    if(!val) {requireProof(['buy','sell','fx'].includes(row.kind));continue;}
    const [,page,line]=/^P(\d+):R(\d+)$/.exec(row.locator)!;
    const standard:BankRow={institution:scope.statement.broker,account:scope.wallet.id.slice(8),
      sourceAccount:scope.statement.account,reference:row.reference,referenceKind:'observed',
      posted:row.date.date,booking:row.date,currency:scope.cash.currency,amount:row.amount,description:row.label,
      type:val,balance:row.balance,observedBalance:row.balance,transferRef:row.related,location:{page:Number(page),row:Number(line),y:0}};
    requireProof(!sources.has(bankSource(standard))&&!rows.some(item=>bankSource(item)===bankSource(standard)),'broker_duplicate_movement');
    rows.push(standard);
  }

  const converted=new Set<string>();
  for(const first of scopes) for(const debit of first.cash.rows.filter(row=>row.kind==='fx'&&BigInt(row.amount)<0n)) {
    requireProof(debit.related,'broker_fx_unlinked');
    const legs=scopes.filter(scope=>scope!==first&&scope.statement.account===first.statement.account).flatMap(scope=>
      scope.cash.rows.filter(row=>row.kind==='fx'&&row.related===debit.related).map(row=>({scope,row})));
    requireProof(legs.length===1,'broker_fx_unlinked');
    const {scope:second,row:credit}=legs[0];
    const units=-BigInt(debit.amount),proceeds=BigInt(credit.amount);
    requireProof(proceeds>0n&&credit.date.date>=debit.date.date&&!converted.has(credit.locator),'broker_fx_unlinked');
    const precision=10n**16n,ratio=roundRatio(proceeds*precision,units);
    const rate=String(ratio/precision)+'.'+String(ratio%precision).padStart(16,'0');
    const send=await mint(first,debit),receive=await mint(second,credit),flow=send.id;
    push(movement(send,'send',first.wallet,flow,units));
    push(exchange({...send,id:flow+'/fx',sourceKeys:[]},flow,first.cash.currency,second.cash.currency,units,proceeds,rate,'broker-statement-cash-legs'));
    push(movement({...receive,dates:{booking:credit.date,settled:credit.date}},'receive',second.wallet,flow,proceeds));
    bind(debit.locator,send.id);bind(debit.locator,flow+'/fx');bind(credit.locator,receive.id);bind(credit.locator,flow+'/fx');
    converted.add(debit.locator);converted.add(credit.locator);
  }
  requireProof(scopes.every(scope=>scope.cash.rows.every(row=>row.kind!=='fx'||converted.has(row.locator))),'broker_fx_unlinked');

  for(const scope of scopes) {
    const {cash,statement,wallet}=scope;
    const settlements=cash.rows.filter(row=>row.kind==='buy'||row.kind==='sell');
    const used=new Set<string>();
    const reversed=new Set(book.events.flatMap(event=>event.reverses?[event.reverses]:[]));
    const state=new Map<string,{position:JournalAccount;lots:{cost:bigint;quantity:bigint}[]}>();
    for(const fill of statement.fills.filter(fill=>fill.currency===cash.currency)) {
      requireProof(settlements.filter(row=>row.related===fill.reference&&row.kind===fill.side).length===1,'broker_trade_unlinked');
    }
    for(const row of settlements) {
      const fill=statement.fills.find(fill=>fill.currency===cash.currency&&fill.reference===row.related&&fill.side===row.kind);
      requireProof(fill&&fill.activity.date<=row.date.date&&!used.has(fill.reference),'broker_trade_unlinked');
      if(!fill) throw new Error('broker_trade_unlinked');
      used.add(fill.reference);
      const positionId=accountKey('broker-position/'+await key([wallet.id,fill.symbol]));
      if(!state.has(positionId)) {
        const position=accountIndex.get(positionId)??{id:positionId,role:'asset',currency:cash.currency,label:fill.symbol,
          ownership:{...wallet.ownership!},profile:{kind:'investment'},security:{symbol:fill.symbol,wallet:wallet.id}};
        const lots:{cost:bigint;quantity:bigint}[]=[];
        for(const event of book.events) {
          const posting=event.postings.find(line=>line.account===positionId);
          if(!posting||event.reverses||reversed.has(event.id)) continue;
          requireProof(event.trade&&event.posted!<statement.from,'broker_cost_unavailable');
          if(event.trade!.side==='buy') lots.push({quantity:qty(event.trade!.quantity),cost:BigInt(posting.units)});
          else consume(lots,qty(event.trade!.quantity));
        }
        state.set(positionId,{position,lots});if(!accountIndex.has(positionId)) accounts.set(positionId,position);
      }
      const {position,lots}=state.get(positionId)!;
      const price=exactDecimal(fill.price),size=qty(fill.quantity);
      const gross=roundRatio(size*price.coefficient*100n,10n**16n*price.scale);
      const cashChange=BigInt(row.amount),paid=fill.side==='buy'?-cashChange-gross:gross-cashChange;
      const linkedFee=cash.rows.filter(cost=>cost.related===fill.reference&&cost.kind==='fee').reduce((sum,fee)=>sum-BigInt(fee.amount),0n);
      requireProof(gross>0n&&paid>=0n&&paid+linkedFee===BigInt(fill.fee)&&(fill.side==='buy'?cashChange<0n:cashChange>0n),'broker_trade_unlinked');
      const cost=fill.side==='sell'?consume(lots,size):undefined;
      if(fill.side==='buy') lots.push({quantity:size,cost:gross});
      const header=await mint(scope,row);
      const flow='broker-trade/'+await key([statement.broker,statement.account,cash.currency,fill.reference]);
      const trade=securityTrade({...header,dates:{activity:fill.activity,booking:row.date,settled:row.date}},wallet,position,
        fill.side,fill.symbol,fill.quantity,fill.price,cost);
      trade.events[0].flow=flow;
      trade.events[0].sourceKeys.push(flow);
      requireProof(!sources.has(flow),'broker_duplicate_movement');
      sources.add(flow);push(trade);bind(row.locator,header.id);bind(fill.locator,header.id);
      if(paid) {
        const fee=systemAccount('expense',cash.currency,'expense/fee');
        push({accounts:[fee],events:[{...pair({...header,id:header.id+'/fee',sourceKeys:[]},'expense',fee,wallet,paid),flow}]});
        bind(row.locator,header.id+'/fee');
      }
      for(const related of cash.rows.filter(item=>item.related===row.related&&['fee','tax'].includes(item.kind))) {
        const original=rows.find(item=>rowLocator(item,0)===related.locator);
        if(original) {bind(row.locator,bankSource(original));bind(related.locator,header.id);}
      }
    }
    for(const {position,lots} of state.values()) {
      const mark=statement.positions.find(item=>item.symbol===position.security!.symbol&&item.currency===cash.currency);
      requireProof(mark&&lots.reduce((sum,lot)=>sum+lot.quantity,0n)===qty(mark.closing),'broker_cost_unavailable');
    }
  }

  for(const scope of scopes) for(const payout of scope.cash.rows.filter(item=>item.kind==='dividend'&&item.related)) {
    const siblings=scope.cash.rows.filter(item=>item.kind==='dividend'&&item.related===payout.related);
    if(siblings.length!==1) continue;
    const original=rows.find(item=>rowLocator(item,0)===payout.locator)!;
    for(const tax of scope.cash.rows.filter(item=>item.kind==='tax'&&item.related===payout.related)) bind(tax.locator,bankSource(original));
  }
  const normalized={...doc,rows,report:undefined,statementCheck:undefined,parser:'broker-booked-v1',
    brokerCorrections:edits.length?edits:undefined,brokerMappings:scopes.map(scope=>({statement:scope.statement.account,currency:scope.cash.currency,wallet:scope.wallet.id}))};
  const base={...evidence,documents:evidence.documents.map(item=>item.id===doc.id?normalized:item)};
  const ordinary=confirmBatch(book,base,batchId,at,false);
  const supported=new Set(ordinary.evidence.links.filter(link=>link.document===doc.id).map(link=>link.locator));
  requireProof(rows.every((row,index)=>supported.has(rowLocator(row,index))),'broker_cash_overlap');
  const linked=links.map(link=>link.event.startsWith('bank/')?{...link,event:
    ordinary.book.events.find(event=>event.sourceKeys.includes(link.event))!.id}:link);
  const next=append(ordinary.book,[...accounts.values()],events,false);
  const projected=next.events.slice(book.events.length);
  for(const scope of scopes) {
    const cash=projected.flatMap(event=>event.postings).filter(line=>line.account===scope.wallet.id)
      .reduce((sum,line)=>sum+BigInt(line.units),0n);
    requireProof(cash===BigInt(scope.cash.closing)-BigInt(scope.cash.opening));
  }
  const learned=edits.filter(edit=>edit.remember&&edit.kind!=='unknown').flatMap(edit=>brokerStatements(doc).flatMap(statement=>
    (statement.cash??[]).flatMap(section=>section.rows.filter(row=>row.locator===edit.locator).map(row=>({
      broker:statement.broker,label:ruleDescription(row.label),kind:edit.kind,document:doc.id,locator:row.locator
    })))));
  const previous=ordinary.evidence.brokerRules??[];
  const result={...ordinary.evidence,brokerRules:learned.length?[...previous,...learned.filter(item=>
    !previous.some(rule=>!rule.disabledAt&&rule.broker===item.broker&&rule.label===item.label&&rule.kind===item.kind))]:ordinary.evidence.brokerRules,links:[...ordinary.evidence.links,...linked.filter(link=>
    !ordinary.evidence.links.some(item=>item.document===link.document&&item.locator===link.locator&&item.event===link.event))],
    batches:ordinary.evidence.batches.map(item=>item.id===batchId?{...item,events:projected.map(event=>event.id)}:item)};
  return {book:next,evidence:validateEvidence(result,next)};
}
