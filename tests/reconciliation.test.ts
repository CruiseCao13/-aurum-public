import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {initial,parseBackup} from '../src/store.ts';
import {accountKey,balancesOn} from '../src/finance/journal.ts';
import {migrateLegacy} from '../src/finance/migration.ts';
import {bankHeader,bankSource,emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {confirmBatch,decide,exceptions,reconcileBalance,undoBatch,undoDecision,uncoveredMonths} from '../src/finance/reconciliation.ts';

const at = '2026-11-27T10:30:00+08:00';
const fixture = (path:string) => new URL('./fixtures/round3/'+path,import.meta.url);
const file = (path:string) => new File([readFileSync(fixture(path))],path);
const base = () => {
  const state = initial();
  return {state,book:migrateLegacy(state.accounts,state.entries)};
};

test('confirmed bank and payroll share income, transfers settle next month and interest stays separate', async () => {
  const {book,state} = base();
  const pending = await stageBatch(emptyEvidence(),['bank.csv','payroll.json','balance.json'].map(file),'first',at,() => {});
  assert.equal(book.events.length,10);
  const next = confirmBatch(book,pending,'first',at);
  const events = next.book.events.slice(book.events.length);
  assert.equal(events.length,7);
  const salary = events.filter(event => event.postings.some(posting => posting.account === 'system/SGD/income/salary'));
  assert.equal(salary.length,1);
  assert.equal(next.evidence.links.filter(link => link.event === salary[0].id).length,2);
  assert.equal(events.filter(event => event.memo === 'Synthetic depot').length,2);
  assert.equal(balancesOn(next.book,'2026-10-31').get(accountKey('reserve')),4515000n);
  assert.equal(balancesOn(next.book,'2026-11-03').get(accountKey('reserve')),4522500n);
  assert.equal(balancesOn(next.book).get('system/SGD/income/interest'),-219n);
  assert.deepEqual(exceptions(next.book,next.evidence).map(item => item.reason),['unknown']);
  const report = next.evidence.documents.find(doc => doc.report)?.report;
  const result = reconcileBalance(next.book,report!);
  assert.deepEqual(result,{reported:4522719n,ledgerOpening:4515000n,ledgerClosing:4522719n,movement:7719n,calculated:4522719n,difference:0n,openingDifference:0n,status:'verified'});
  const mismatch = reconcileBalance(next.book,{...report!,closing:'4522720'});
  assert.equal(mismatch?.difference,1n);
  assert.equal(mismatch?.status,'unresolved');
  assert.deepEqual(uncoveredMonths([{...report!,from:'2026-11-01',to:'2026-11-30'}],'2026-10','2026-12'),['2026-10','2026-12']);
  assert.deepEqual(confirmBatch(next.book,next.evidence,'first',at),next);
  const restored = parseBackup(JSON.stringify({...state,journal:next.book,evidence:next.evidence}));
  assert.equal(restored.journal?.events.length,next.book.events.length);
  assert.deepEqual(restored.evidence,JSON.parse(JSON.stringify(next.evidence)));

  const debit = exceptions(next.book,next.evidence)[0];
  const decided = decide(next.book,next.evidence,debit.id,'expense','resolution',at);
  assert.equal(exceptions(decided.book,decided.evidence).length,0);
  const restoredDecision = parseBackup(JSON.stringify({...state,journal:decided.book,evidence:decided.evidence}));
  assert.deepEqual(restoredDecision.evidence?.decisions,decided.evidence.decisions);
  assert.equal(exceptions(restoredDecision.journal!,restoredDecision.evidence!).length,0);
  assert.equal(balancesOn(decided.book).get(accountKey('everyday')),balancesOn(next.book).get(accountKey('everyday')));
  assert.throws(() => undoBatch(decided.book,decided.evidence,'first',at),/undoClassificationFirst/);
  const undone = undoDecision(decided.book,decided.evidence,debit.id,'decision-reversal',at);
  assert.deepEqual(exceptions(undone.book,undone.evidence).map(item => item.reason),['unknown']);
  const reversed = undoBatch(undone.book,undone.evidence,'first',at);
  for (const [id,amount] of balancesOn(book)) assert.equal(balancesOn(reversed.book).get(id),amount);
  assert.equal(reversed.evidence.batches[0].status,'reversed');
  assert.equal(reversed.evidence.links.length,decided.evidence.links.length);
});

test('separate imports later link exact transfer counterparties and payroll receipts without duplication', async () => {
  const {book} = base();
  const [,salary,,,send,receive] = readFileSync(fixture('bank.csv'),'utf-8').trim().split('\n');
  const csv = (line:string,name:string) => new File([bankHeader+'\n'+line],name);
  const pending = await stageBatch(emptyEvidence(),[csv(send,'out.csv'),file('payroll.json')],'out',at,() => {});
  const prior = confirmBatch(book,pending,'out',at);
  assert.deepEqual(exceptions(prior.book,prior.evidence).map(item => item.reason),['transfer','payroll']);
  const candidate = await stageBatch(prior.evidence,[csv(receive,'in.csv'),csv(salary,'salary.csv')],'in',at,() => {});
  const next = confirmBatch(prior.book,candidate,'in',at);
  assert.equal(exceptions(next.book,next.evidence).length,0);
  assert.equal(next.book.events.filter(event => event.sourceKeys.includes(bankSource(candidate.documents[0].rows![0]))).length,1);
  const salaryEvent = next.book.events.find(event => event.memo === 'Synthetic payroll')!;
  assert.equal(next.evidence.links.filter(item => item.event === salaryEvent.id).length,2);
  assert.equal(balancesOn(next.book).get(accountKey('everyday')),2676921n);
  const repeated = await stageBatch(next.evidence,[csv(receive+'\n','overlap.csv')],'overlap',at,() => {});
  const replay = confirmBatch(next.book,repeated,'overlap',at);
  assert.deepEqual(replay.book,next.book);
  assert.equal(replay.evidence.links.length,next.evidence.links.length+1);
});

test('ambiguous overlap or unknown account never blocks independently verified interest', async () => {
  const {book} = base();
  const [header,salary,,,,,interest] = readFileSync(fixture('bank.csv'),'utf-8').trim().split('\n');
  const source = (rows:string[],name:string) => new File([[header,...rows].join('\n')],name);
  const pending = await stageBatch(emptyEvidence(),[
    source([salary,interest],'first.csv'),source([salary.replace('374.21','374.22'),interest.replace('reserve','absent')],'second.csv')
  ],'conflicting',at,() => {});
  const next = confirmBatch(book,pending,'conflicting',at);
  assert.deepEqual(exceptions(next.book,next.evidence).map(item => item.reason),['duplicate','account']);
  assert.equal(next.book.events.length,book.events.length+1);
  assert.equal(balancesOn(next.book).get(accountKey('reserve')),4515219n);
});
