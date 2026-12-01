import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {bankOverlap} from '../src/finance/bank-overlap.ts';
import {emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {acceptAnchor,cleanStatement} from '../src/finance/history.ts';
import {accountKey,balancesOn,type Book} from '../src/finance/journal.ts';
import {confirmBatch,exceptions,reconcileBalance} from '../src/finance/reconciliation.ts';

const at='2026-11-27T08:00:00+08:00';
const file=(name:string)=>new File([readFileSync('tests/fixtures/bank-layout/'+name+'.pdf')],name+'.pdf');
const names=['posb-2026-09','posb-2026-10','ocbc-2026-09','ocbc-2026-10'];

test('independent synthetic months exercise institution geometry, split headings and page continuity',async()=>{
  const data=await stageBatch(emptyEvidence(),names.map(file),'all',at,()=>{});
  assert.deepEqual(data.documents.map(doc=>[doc.report?.institution,doc.report?.from,doc.report?.opening,doc.report?.closing,doc.rows?.length,
    doc.statementCheck?.discrepancy,cleanStatement(doc)]),[
    ['POSB','2026-09-01','10000','8400',4,'0',true],['POSB','2026-10-01','8400','10100',2,'0',true],
    ['OCBC','2026-09-01','1000','1750',2,'0',true],['OCBC','2026-10-01','1750','3000',1,'0',true]
  ]);
  const [posb,,ocbc]=data.documents;
  assert.match(posb.report!.account,/^pdf-[a-f0-9]+$/);
  assert.notEqual(posb.report!.account,ocbc.report!.account);
  assert.deepEqual(posb.rows?.map(row=>[row.location?.page,row.amount,row.observedBalance,row.type]),[
    [1,'-500','9500','expense'],[1,'-500','9000','expense'],[2,'400',undefined,'interest'],[2,'-1000','8400','transfer']
  ]);
  assert.notEqual(posb.rows?.[0].reference,posb.rows?.[1].reference);
  assert.deepEqual(ocbc.rows?.map(row=>row.value),['2026-09-05','2026-09-19']);
  assert.equal(posb.rows?.[0].activity,undefined);
});

test('posting different months matches one explicit cross-account transfer and keeps payroll as evidence',async()=>{
  const seed=await stageBatch(emptyEvidence(),[file(names[0]),file(names[2])],'pair-sample',at,()=>{});
  const [posb,ocbc]=seed.documents.map(item=>item.report!.account);
  let book:Book={version:2,accounts:[posb,ocbc].map(account=>({
    id:accountKey(account),role:'asset',currency:'SGD',
    ownership:{registration:[],beneficial:'personal',ppm:1_000_000,scope:'included',purpose:'cash'}
  })),events:[]};
  let evidence=await stageBatch(emptyEvidence(),[file(names[0])],'posb-sep',at,()=>{});
  ({book,evidence}=confirmBatch(book,evidence,'posb-sep',at));
  assert.equal(exceptions(book,evidence).filter(item=>item.reason==='transfer').length,1);
  ({book,evidence}=acceptAnchor(book,evidence,evidence.documents[0].id,at));
  evidence=await stageBatch(evidence,[file(names[2])],'ocbc-sep',at,()=>{});
  ({book,evidence}=confirmBatch(book,evidence,'ocbc-sep',at));
  ({book,evidence}=acceptAnchor(book,evidence,evidence.documents[1].id,at));
  assert.equal(exceptions(book,evidence).filter(item=>item.reason==='transfer').length,0);
  assert.equal(book.events.filter(event=>event.kind==='classify'&&event.flow).length,1);
  assert.equal([...balancesOn(book,'2026-09-30')].filter(([id])=>id.startsWith('account/')).reduce((n,[,units])=>n+units,0n),10150n);
  const payroll=new File([JSON.stringify({format:'aurum-payroll-v1',institution:'SMRT',account:posb,slip:{
    id:'synthetic-payroll',currency:'SGD',paidOn:{date:'2026-10-02'},bankReference:'synthetic-paper-reference',
    gross:'2000',net:'2000',lines:[{type:'base',workMonth:'2026-09',paid:'2000'}]
  }})],'synthetic-payroll.json');
  evidence=await stageBatch(evidence,[file(names[1]),file(names[3]),payroll],'oct',at,()=>{});
  ({book,evidence}=confirmBatch(book,evidence,'oct',at));
  const next=await stageBatch(evidence,[file(names[1]),file(names[3])],'repeat',at,()=>{});
  assert.equal(next,evidence);
  assert.equal(book.events.filter(event=>event.kind==='income'&&event.memo==='GIRO Salary').length,1);
  assert.equal(evidence.links.filter(link=>link.document===evidence.documents[4].id).length,1);
  assert.deepEqual(evidence.documents.filter(doc=>doc.report).map(doc=>reconcileBalance(book,doc.report!)?.openingDifference),[0n,0n,0n,0n]);
  assert.equal(balancesOn(book).get(accountKey(posb)),10100n);
  assert.equal(balancesOn(book).get(accountKey(ocbc)),3000n);
});

test('an overlapping render merges printed balance matches and holds a missing observation',async()=>{
  const evidence=await stageBatch(emptyEvidence(),[file(names[0])],'one',at,()=>{});
  const original=evidence.documents[0],copy=structuredClone(original);
  copy.id='f'.repeat(64);
  for(const [index,row] of copy.rows!.entries()) row.reference='rerendered/'+index;
  assert.equal(bankOverlap([original])(copy),3);
  assert.deepEqual(copy.rows!.map(row=>row.review??null),[null,null,'overlap',null]);
  assert.equal(copy.rows![0].reference,original.rows![0].reference);
  assert.notEqual(copy.rows![0].reference,copy.rows![1].reference);
});
