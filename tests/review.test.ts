import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bankHeader,emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {confirmBatch,exceptions,undoDecision} from '../src/finance/reconciliation.ts';
import {decideMany,disableRule,rememberRule,suggestRule} from '../src/finance/review.ts';
import {initial,parseBackup} from '../src/store.ts';
import {migrateLegacy} from '../src/finance/migration.ts';

const at='2026-11-27T11:00:00+08:00';
const unknown=(id:string)=>`POSB,everyday,${id},2026-11-11,2026-11-12,,SGD,-1.29,unknown,Synthetic merchant,,`;
async function stage(ids:string[]) {
  const state=initial();
  const book=migrateLegacy(state.accounts,state.entries);
  const file=new File([[bankHeader,...ids.map(unknown)].join('\n')],'test.csv');
  const draft=await stageBatch(emptyEvidence(),[file],'batch',at,()=>{});
  return {...confirmBatch(book,draft,'batch',at),state};
}

test('bulk decisions publish all or none and verified rules only suggest exact-scope future classifications',async () => {
  const source=await stage(['U1','U2','U3']);
  const queue=exceptions(source.book,source.evidence);
  assert.throws(() => decideMany(source.book,source.evidence,[{id:queue[0].id,action:'expense'},{id:queue[1].id,action:'income'}],'bad',at));
  assert.equal(exceptions(source.book,source.evidence).length,3);
  const reviewed=decideMany(source.book,source.evidence,queue.slice(0,2).map(item=>({id:item.id,action:'expense'})),'good',at);
  const saved=rememberRule(reviewed.book,reviewed.evidence,'good/0','rule',at);
  const future=exceptions(saved.book,saved.evidence)[0].row!;
  assert.equal(suggestRule(saved.evidence,future)?.action,'expense');
  assert.equal(suggestRule(saved.evidence,{...future,account:'reserve'}),undefined);
  assert.equal(suggestRule(saved.evidence,{...future,amount:'129'}),undefined);
  assert.equal(suggestRule(saved.evidence,{...future,type:'transfer'}),undefined);
  assert.equal(exceptions(saved.book,saved.evidence).length,1);
  const restored=parseBackup(JSON.stringify({...source.state,journal:saved.book,evidence:saved.evidence}));
  assert.equal(suggestRule(restored.evidence!,future)?.id,'rule');
  assert.equal(suggestRule(disableRule(saved.book,saved.evidence,'rule',at).evidence,future),undefined);
  assert.equal(suggestRule(undoDecision(saved.book,saved.evidence,queue[0].id,'undo-first',at).evidence,future),undefined);
});

test('bulk defer records individual decisions without affecting balances',async () => {
  const source=await stage(['U1','U2']);
  const queue=exceptions(source.book,source.evidence);
  const deferred=decideMany(source.book,source.evidence,queue.map(item=>({id:item.id,action:'defer'})),'deferred',at);
  assert.deepEqual(deferred.book,source.book);
  assert.deepEqual(deferred.evidence.decisions.map(item=>item.action),['defer','defer']);
});
