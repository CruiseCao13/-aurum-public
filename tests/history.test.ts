import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {acceptAnchor,missingMonths,statementHistory} from '../src/finance/history.ts';
import {migrateLegacy} from '../src/finance/migration.ts';
import {confirmBatch, reconcileBalance,undoBatch} from '../src/finance/reconciliation.ts';

const at='2026-12-01T08:00:00+08:00';
const read=(name:string) => new File([readFileSync(new URL('./fixtures/round4/'+name,import.meta.url))],name);
const wallet=(opening='0') => ({id:'overseas',name:'Synthetic overseas',currency:'SGD' as const,kind:'bank' as const,opening});

test('a confirmed balanced PDF can explicitly set a new account opening and reconstruct only covered history',async () => {
  const initial=migrateLegacy([wallet()],[]);
  const draft=await stageBatch(emptyEvidence(),[read('posb-monthly.pdf')],'anchor',at,() => {});
  assert.throws(() => acceptAnchor(initial,draft,draft.documents[0].id,at),/invalidAnchor/);
  const posted=confirmBatch(initial,draft,'anchor',at);
  const report=draft.documents[0].report!;
  assert.equal(reconcileBalance(posted.book,report)?.openingDifference,120000n);
  const trusted=acceptAnchor(posted.book,posted.evidence,draft.documents[0].id,at);
  assert.equal(reconcileBalance(trusted.book,report)?.status,'verified');
  assert.equal(statementHistory(trusted.book,trusted.evidence,'overseas').balance('2026-11-02'),117514n);
  assert.equal(statementHistory(trusted.book,trusted.evidence,'overseas').balance('2026-10-31'),null);
  assert.equal(statementHistory(trusted.book,trusted.evidence,'overseas').balance('2026-12-01'),null);
  assert.throws(() => acceptAnchor(trusted.book,trusted.evidence,draft.documents[0].id,at),/invalidAnchor/);
  const reversed=undoBatch(trusted.book,trusted.evidence,'anchor',at);
  assert.equal(statementHistory(reversed.book,reversed.evidence,'overseas').balance('2026-11-02'),null);
});

test('statement differences and an existing opening cannot create another opening',async () => {
  const evidence=await stageBatch(emptyEvidence(),[read('dbs-difference.pdf')],'bad',at,() => {});
  const initial=migrateLegacy([wallet()],[]);
  const posted=confirmBatch(initial,evidence,'bad',at);
  assert.deepEqual(posted.book,initial);
  assert.throws(() => acceptAnchor(posted.book,posted.evidence,evidence.documents[0].id,at),/invalidAnchor/);
  const existing=migrateLegacy([wallet('99')],[]);
  const good=await stageBatch(emptyEvidence(),[read('posb-monthly.pdf')],'good',at,() => {});
  const next=confirmBatch(existing,good,'good',at);
  assert.throws(() => acceptAnchor(next.book,next.evidence,good.documents[0].id,at),/invalidAnchor/);
});

test('missing months detect gaps and combine consecutive verified intervals',() => {
  assert.deepEqual(missingMonths([{from:'2026-01-01',to:'2026-01-15'},{from:'2026-01-16',to:'2026-01-31'},
    {from:'2026-03-01',to:'2026-03-30'}],'2026-01','2026-03'),['2026-02','2026-03']);
});
