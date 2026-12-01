import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {bankSource,emptyEvidence,evidenceRange,stageBatch,validateEvidence,type FileResult} from '../src/finance/evidence.ts';
import {emptyBook} from '../src/finance/journal.ts';

const time = '2026-11-27T09:10:00+08:00';
const file = (path:string,name=path) => new File([readFileSync(new URL('./fixtures/round3/'+path,import.meta.url))],name);

test('stage batch with partial parse failures, retry and renamed PDF deduplication', async () => {
  const log:FileResult[] = [];
  const first = await stageBatch(emptyEvidence(),[
    file('bank.csv'), file('statement.pdf'), file('statement.pdf','different.pdf'), file('statement.png'), new File(['garbage'],'broken.csv')
  ],'batch-a',time,item => log.push(item));
  assert.deepEqual(log.map(item => item.state),['parsed','unsupported','duplicate','unsupported','failed']);
  assert.equal(first.documents.length,3);
  assert.equal(first.documents[2].format,'image');
  assert.equal(first.batches[0].status,'pending');
  const same = await stageBatch(first,[file('bank.csv','copy.csv')],'batch-b',time,() => {});
  assert.equal(same,first);
  const second = await stageBatch(first,[file('payroll.json','recovered.json'),file('balance.json')],'batch-c',time,() => {});
  assert.deepEqual(validateEvidence(JSON.parse(JSON.stringify(second)),emptyBook()),JSON.parse(JSON.stringify(second)));
  assert.deepEqual(evidenceRange(first.documents[0]),{from:'2026-10-31',to:'2026-11-07'});
  const rows = first.documents[0].rows!;
  assert.notEqual(bankSource(rows[1]),bankSource(rows[2]));
  assert.equal(rows[3].activity?.date,'2026-10-31');
  assert.equal(rows[4].posted,'2026-11-03');
  assert.throws(() => validateEvidence({...second,links:[{document:rows[0].reference,locator:'R1',event:'missing'}]},emptyBook()));
});
