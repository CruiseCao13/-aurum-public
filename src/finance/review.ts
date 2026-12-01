import {bankSource,ruleDescription,validateEvidence,type BankRow,type Evidence,type VerifiedRule} from './evidence.ts';
import {decide,exceptions,undoDecision,type Exception} from './reconciliation.ts';
import type {Book} from './journal.ts';

const undone = (evidence:Evidence,id:string) => evidence.decisions.some(item => item.reverses === id);
function sameScope(rule:VerifiedRule,row:BankRow) {
  return rule.institution === row.institution && rule.account === row.account &&
    rule.currency === row.currency && rule.description === ruleDescription(row.description) &&
    (rule.action === 'expense') === (BigInt(row.amount) < 0n);
}
function matchingRules(evidence:Evidence,row:BankRow) {
  return row.type==='unknown'?evidence.rules?.filter(rule=>!rule.disabledAt&&!undone(evidence,rule.decision)&&sameScope(rule,row))??[]:[];
}
export function suggestRule(evidence:Evidence,row:BankRow) {
  const match=matchingRules(evidence,row);
  return match.length===1?match[0]:undefined;
}
export const ruleBatchLimit=8;
export function ruleImpact(evidence:Evidence,rule:VerifiedRule,items:Exception[]) {
  const candidates:Exception[]=[],conflicts:Exception[]=[];
  if(!rule.disabledAt&&!undone(evidence,rule.decision)) for(const item of items) {
    if(!item.row||item.row.type!=='unknown'||!sameScope(rule,item.row)) continue;
    if(item.reason==='unknown'&&suggestRule(evidence,item.row)?.id===rule.id) candidates.push(item);
    else conflicts.push(item);
  }
  return {candidates,conflicts};
}

export function rememberRule(book:Book,evidence:Evidence,decisionId:string,id:string,at:string) {
  const decision=evidence.decisions.find(item => item.id === decisionId);
  if (!decision || !decision.event || undone(evidence,decision.id) ||
    (decision.action !== 'income' && decision.action !== 'expense')) throw new Error('invalidRule');
  const row=evidence.documents.flatMap(item => item.rows ?? []).find(row =>
    bankSource(row) === decision.item && row.type === 'unknown');
  if (!row || !ruleDescription(row.description) || matchingRules(evidence,row).length) throw new Error('invalidRule');
  const rule:VerifiedRule={id,decision:decisionId,at,institution:row.institution,account:row.account,
    currency:row.currency,description:ruleDescription(row.description),action:decision.action};
  return {book,evidence:validateEvidence({...evidence,rules:[...(evidence.rules ?? []),rule]},book)};
}

export function disableRule(book:Book,evidence:Evidence,id:string,at:string) {
  if (!evidence.rules?.some(rule => rule.id === id && !rule.disabledAt)) throw new Error('invalidRule');
  return {book,evidence:validateEvidence({...evidence,rules:evidence.rules.map(rule =>
    rule.id === id ? {...rule,disabledAt:at} : rule)},book)};
}

export function decideMany(book:Book,evidence:Evidence,items:{id:string;action:'income'|'expense'|'defer'}[],batch:string,at:string,checkTransit=true) {
  if (!items.length || new Set(items.map(item => item.id)).size !== items.length) throw new Error('invalidEvidence');
  return items.reduce((result,item,index) => decide(result.book,result.evidence,item.id,item.action,batch+'/'+index,at,undefined,checkTransit),{book,evidence});
}


export function applyRule(book:Book,evidence:Evidence,ruleId:string,items:string[],id:string,at:string) {
  const rule=evidence.rules?.find(item=>item.id===ruleId);
  if(!rule||!items.length||items.length>ruleBatchLimit) throw new Error('invalid_rule_preview');
  const allowed=new Set(ruleImpact(evidence,rule,exceptions(book,evidence)).candidates.map(item=>item.id));
  if(items.some(item=>!allowed.has(item))) throw new Error('invalid_rule_preview');
  const result=decideMany(book,evidence,items.map(item=>({id:item,action:rule.action})),id,at,false);
  const run={id,at,rule:ruleId,decisions:items.map((_,index)=>id+'/'+index)};
  return {...result,evidence:validateEvidence({...result.evidence,ruleRuns:[...(evidence.ruleRuns??[]),run]},result.book)};
}

export function undoRuleRun(book:Book,evidence:Evidence,id:string,at:string) {
  const run=evidence.ruleRuns?.find(item=>item.id===id);
  if(!run||run.undoneAt) throw new Error('invalid_rule_preview');
  let result={book,evidence};
  const decisions=new Map(evidence.decisions.map(item=>[item.id,item]));
  for(const [index,entry] of run.decisions.entries()) {
    if(!undone(result.evidence,entry)) result=undoDecision(result.book,result.evidence,decisions.get(entry)!.item,id+'/undo/'+index,at,false);
  }
  return {...result,evidence:validateEvidence({...result.evidence,ruleRuns:evidence.ruleRuns!.map(item=>
    item.id===id?{...item,undoneAt:at}:item)},result.book)};
}
