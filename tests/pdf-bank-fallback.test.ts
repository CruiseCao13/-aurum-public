import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bankStatement} from '../src/finance/documents/bank.ts';
import {extractDocumentLines} from '../src/finance/documents/index.ts';
import type {TextLine} from '../src/finance/documents/pdf-text.ts';

const line=(y:number,...cells:[number,string][]):TextLine=>({page:1,y,cells:cells.map(([x,text])=>({x,text}))});
function statement(balance='90.00'):TextLine[] {
  return [
    line(780,[20,'DBS Statement of Account']),
    line(760,[20,'Account No: 123456']),
    line(740,[20,'Currency: SGD']),
    line(720,[20,'Statement Period: 01 Nov 2026 to 30 Nov 2026']),
    line(700,[20,'Transaction Date'],[120,'Posting Date'],[220,'Value Date'],[320,'Transaction Reference'],
      [420,'Description'],[520,'Withdrawal'],[620,'Deposit'],[720,'Balance']),
    line(680,[420,'Opening Balance'],[720,'100.00']),
    line(660,[20,'2026-11-02'],[120,'2026-11-02'],[220,'2026-11-02'],[320,'SYN-001'],[420,'CARD PURCHASE'],[520,'10.00'],[720,balance]),
    line(640,[420,'Closing Balance'],[720,'90.00'])
  ];
}

test('legacy header mismatch falls back to independently reconciled bank geometry',async()=>{
  const lines=statement();
  assert.throws(()=>bankStatement(lines),/invalidDocumentHeader/);
  const result=await extractDocumentLines(lines);
  assert.equal(result?.parser,'sg-bank-columns-v2');
  assert.match(result?.report?.account??'',/^pdf-[a-f0-9]+$/);
  assert.deepEqual(result?.rows?.map(row=>[row.reference,row.posted,row.amount,row.observedBalance]),[
    ['SYN-001','2026-11-02','-1000','9000']
  ]);
  assert.deepEqual(result?.statementCheck,{discrepancy:'0',mismatch:[]});
});

test('fallback exposes a one-cent running balance discrepancy and refuses contradictory legacy metadata',async()=>{
  const result=await extractDocumentLines(statement('90.01'));
  assert.equal(result?.rows?.length,1);
  assert.equal(result?.statementCheck?.mismatch.length,1);
  const conflicting=statement();
  conflicting.splice(2,0,line(755,[20,'Account ID: FIRST']),line(750,[20,'Account ID: SECOND']));
  await assert.rejects(()=>extractDocumentLines(conflicting),/invalidDocumentHeader/);
});
