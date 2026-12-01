import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {emptyEvidence,rowLocator,stageBatch} from '../src/finance/evidence.ts';
import {payrollTotals} from '../src/finance/payroll.ts';

export const at = '2026-12-01T08:00:00+08:00';
export const file = (name:string,alias=name) => new File([readFileSync(new URL('./fixtures/round4/'+name,import.meta.url))],alias);

test('born-digital POSB PDF keeps exact rows, original references, banking dates, balances and page locators', async () => {
  const evidence = await stageBatch(emptyEvidence(),[file('posb-monthly.pdf'),file('posb-monthly.pdf','renamed.pdf')],'pdf',at,() => {});
  assert.equal(evidence.documents.length,1);
  const doc = evidence.documents[0];
  assert.equal(doc.status,'parsed');
  assert.deepEqual(doc.rows?.map((row,index) => [row.reference,row.amount,row.balance,rowLocator(row,index)]),[
    ['SYN-PUR-1','-1243','118757','P1:R1'],['SYN-PUR-2','-1243','117514','P1:R2'],
    ['SYN-SMRT-7','37421','154935','P1:R3'],['SYN-INT-01','219','155154','P2:R1']
  ]);
  assert.deepEqual(doc.rows?.map(row => [row.activity?.date,row.posted,row.value ?? null,row.currency,row.description]),[
    ['2026-10-30','2026-11-02','2026-11-02','SGD','CARD PURCHASE Depot'],
    ['2026-10-30','2026-11-02','2026-11-02','SGD','CARD PURCHASE Depot'],
    ['2026-11-03','2026-11-03',null,'SGD','SALARY Synthetic'],
    ['2026-11-27','2026-11-27',null,'SGD','INTEREST']
  ]);
  assert.ok(doc.rows?.every(row => row.location && row.location.y > 0));
  assert.deepEqual(doc.statementCheck,{discrepancy:'0',mismatch:[]});
});

test('DBS preserves an unexplained statement difference and running balance anomaly', async () => {
  const evidence = await stageBatch(emptyEvidence(),[file('dbs-difference.pdf')],'dbs',at,() => {});
  assert.deepEqual(evidence.documents[0]?.statementCheck,{discrepancy:'1',mismatch:['P2:R1','closing']});
  assert.equal(evidence.documents[0]?.report?.institution,'DBS');
});

test('OCBC reports original balances independently and SMRT preserves arrears and work months', async () => {
  const state = await stageBatch(emptyEvidence(),[file('ocbc-wealth.pdf'),file('smrt-payslip.pdf')],'providers',at,() => {});
  assert.deepEqual(state.documents[0]?.wealth?.positions.map(item => [item.currency,item.balance,item.locator]),[
    ['SGD','82011','P1:R1'],['SGD','852234','P1:R2'],['USD','19002','P1:R3']
  ]);
  const slip=state.documents[1]?.payroll?.slip;
  assert.ok(slip);
  assert.deepEqual(slip.lines.map(line => line.type),['base','overtime','arrears','deduction']);
  assert.equal(payrollTotals(slip).net,37421n);
  assert.deepEqual([...payrollTotals(slip).workMonths],[['2026-10',28200n],['2026-08',4875n],['2026-09',4346n]]);
});

test('a normalized overlap and actual OCR observation attach PDF, CSV and image to one event',async () => {
  const {migrateLegacy}=await import('../src/finance/migration.ts');
  const {confirmBatch}=await import('../src/finance/reconciliation.ts');
  const {balancesOn}=await import('../src/finance/journal.ts');
  const book=migrateLegacy([{id:'overseas',name:'Synthetic',currency:'SGD',kind:'bank',opening:'0'}],[]);
  const evidence=await stageBatch(emptyEvidence(),[
    file('posb-monthly.pdf'),file('overlap.csv'),file('receipt.png'),file('receipt-ocr.json'),file('smrt-payslip.pdf')
  ],'mixed',at,() => {});
  const result=confirmBatch(book,evidence,'mixed',at);
  assert.equal(result.book.events.length,4);
  const one=result.book.events.find(item => item.sourceKeys.some(key => key.includes('SYN-PUR-1')))!;
  assert.deepEqual(result.evidence.links.filter(item => item.event === one.id).map(item => item.locator),['P1:R1','R1','I1']);
  const salary=result.book.events.find(item => item.sourceKeys.some(key => key.includes('SYN-SMRT-7')))!;
  assert.equal(result.evidence.links.filter(item => item.event === salary.id).length,2);
  assert.equal(balancesOn(result.book).get('account/overseas'),35154n);
});

test('OCR alone, wrong amount and wrong image SHA never create a posting or false link',async () => {
  const {migrateLegacy}=await import('../src/finance/migration.ts');
  const {confirmBatch}=await import('../src/finance/reconciliation.ts');
  const book=migrateLegacy([{id:'overseas',name:'Synthetic',currency:'SGD',kind:'bank',opening:'0'}],[]);
  const original=readFileSync(new URL('./fixtures/round4/receipt-ocr.json',import.meta.url),'utf8');
  const variants=[original.replace('"-1243"','"-1244"'),original.replace(/"imageHash": "[a-f0-9]+"/,'"imageHash": "'+'a'.repeat(64)+'"')];
  for (const [index,value] of variants.entries()) {
    const evidence=await stageBatch(emptyEvidence(),[file('posb-monthly.pdf'),file('receipt.png'),new File([value],'ocr.json')],
      'bad-ocr-'+index,at,() => {});
    const result=confirmBatch(book,evidence,'bad-ocr-'+index,at);
    assert.equal(result.book.events.length,4);
    assert.equal(result.evidence.links.filter(item => item.locator === 'I1').length,0);
  }
  const evidence=await stageBatch(emptyEvidence(),[file('receipt.png'),file('receipt-ocr.json')],'only-ocr',at,() => {});
  assert.deepEqual(confirmBatch(book,evidence,'only-ocr',at).book,book);
});

test('OCR reconstructs neighboring words and keeps financial columns separate',async()=>{
  const {ocrLines}=await import('../src/finance/documents/ocr-layout.ts');
  const word=(text:string,x0:number,x1:number,y0:number,confidence=96)=>({text,confidence,bbox:{x0,x1,y0,y1:y0+10}});
  const lines=ocrLines([
    word('100.00',460,495,55),word('Opening',70,105,54),word('Balance',108,143,55,91),
    word('Description',75,122,32),word('Deposit',350,385,31),word('Date',15,42,32),word('Balance',470,502,31)
  ],2,612);
  assert.deepEqual(lines.map(line=>[line.page,line.cells.map(cell=>[cell.text,cell.confidence])]),[
    [2,[['Date',96],['Description',96],['Deposit',96],['Balance',96]]],
    [2,[['Opening Balance',91],['100.00',96]]]
  ]);
});
