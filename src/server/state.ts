import {parseBackup,type State} from '../store.ts';
import {accountKey,balancesOn} from '../finance/journal.ts';
import {migrateLegacy} from '../finance/migration.ts';

export const maxStateBytes=1_500_000;
export {emptyState} from '../store.ts';
export class HttpError extends Error {
  readonly status:number;
  readonly code:string;
  readonly detail?:string;
  constructor(status:number,code:string,detail?:string) {super(code);this.status=status;this.code=code;this.detail=detail;}
}
export function validateState(input:unknown,allowLegacy:boolean):State {
  if (!input || typeof input !== 'object') throw new HttpError(422,'invalid_state');
  const raw=JSON.stringify(input);
  if (new TextEncoder().encode(raw).length > maxStateBytes) throw new HttpError(413,'state_limit');
  let state:State;
  try {
    state=parseBackup(raw);
    if (!state.journal) {
      if (!allowLegacy) throw new Error();
      state.journal=migrateLegacy(state.accounts,state.entries);
    }
    if (state.entries.some(item=>item.source==='fixture') || state.snapshots.some(item=>item.source==='local-demo')) throw new Error();
  } catch {throw new HttpError(422,'invalid_state');}
  return state;
}
function same(a:unknown,b:unknown):boolean {
  if (a===b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length===b.length && a.every((value,i)=>same(value,b[i]));
  if (!a || !b || typeof a!=='object' || typeof b!=='object' || Array.isArray(a) || Array.isArray(b)) return false;
  const A=a as Record<string,unknown>, B=b as Record<string,unknown>;
  const keys=Object.keys(A).filter(key=>A[key]!==undefined);
  return keys.length===Object.keys(B).filter(key=>B[key]!==undefined).length && keys.every(key=>Object.hasOwn(B,key)&&same(A[key],B[key]));
}
export function enforceTransition(before:State,after:State) {
  const a=before.journal!,b=after.journal!;
  function prefix(previous:unknown[],next:unknown[]) {
    if(previous.length>next.length || previous.some((item,i)=>!same(item,next[i]))) throw new HttpError(409,'append_only');
  }
  prefix(a.accounts,b.accounts);
  prefix(a.events,b.events);
  prefix(before.entries,after.entries);
  prefix(before.snapshots,after.snapshots);
  prefix(before.history,after.history);
  prefix(before.evidence?.documents??[],after.evidence?.documents??[]);
  prefix(before.evidence?.links??[],after.evidence?.links??[]);
  prefix(before.evidence?.decisions??[],after.evidence?.decisions??[]);
  const indexed=new Map(after.accounts.map(item=>[item.id,item]));
  const newlyArchived=[];
  for (const old of before.accounts) {
    const next=indexed.get(old.id);
    if (!next || old.currency!==next.currency || old.kind!==next.kind || old.opening!==next.opening) throw new HttpError(409,'append_only');
    if(!old.archived && next.archived) newlyArchived.push(accountKey(old.id));
  }
  if(newlyArchived.length) {
    const balances=balancesOn(b);
    if(newlyArchived.some(id=>balances.get(id)!==0n)) throw new HttpError(409,'archive_balance');
  }
  for(const old of before.evidence?.batches??[]) {
    const next=after.evidence?.batches.find(item=>item.id===old.id);
    if (!next || !same(old.documents,next.documents) || old.at!==next.at ||
      (old.status==='reversed' && !same(old,next)) ||
      (old.status==='confirmed' && next.status==='pending')) throw new HttpError(409,'append_only');
    prefix(old.events,next.events);
  }
  for(const old of before.evidence?.rules??[]) {
    const next=after.evidence?.rules?.find(item=>item.id===old.id);
    if (!next || !same({...old,disabledAt:undefined},{...next,disabledAt:undefined}) ||
      (old.disabledAt && old.disabledAt!==next.disabledAt)) throw new HttpError(409,'append_only');
  }
}
