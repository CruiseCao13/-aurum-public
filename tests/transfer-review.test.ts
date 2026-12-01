import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyEvidence,type BankRow} from '../src/finance/evidence.ts';
import {accountKey,append,balancesOn,emptyBook,systemAccount,type JournalAccount} from '../src/finance/journal.ts';
import {pair} from '../src/finance/operations.ts';
import {confirmBatch} from '../src/finance/reconciliation.ts';
import {changeTransfer,reviewableTransfers} from '../src/finance/transfer-review.ts';

test('correcting a cross-year FX match rewinds its original dates and validates explicit rates on rematch',()=>{
  const at='2026-01-31T02:00:00Z';
  const wallet=(id:string,currency:JournalAccount['currency']):JournalAccount=>({id:accountKey(id),role:'asset',currency,
    ownership:{registration:[],beneficial:'personal',ppm:1_000_000,scope:'included',purpose:'cash'}});
  const cash=wallet('cash','SGD'),right=wallet('right','CNY'),wrong=wallet('wrong','CNY'),different=wallet('different','CNY');
  const equity=systemAccount('equity','SGD');
  let book=append(emptyBook(),[cash,right,wrong,different,equity],[
    pair({id:'prior-savings',posted:'2025-12-01',recordedAt:at,sourceKeys:[]},'opening',cash,equity,20000n)
  ]);
  let evidence=emptyEvidence();
  const rows:BankRow[]=[
    {institution:'POSB',account:'cash',reference:'send',posted:'2025-12-31',currency:'SGD',amount:'-10000',type:'transfer',
      description:'Synthetic transfer',transferRef:'MATCH-001',counterparty:'wrong',fx:{rate:'5.2',source:'synthetic instruction'}},
    {institution:'OCBC',account:'wrong',reference:'receipt-a',posted:'2026-01-02',currency:'CNY',amount:'52000',type:'transfer',
      description:'Observed wrong receipt',transferRef:'MATCH-001',counterparty:'cash'},
    {institution:'OCBC',account:'right',reference:'receipt-b',posted:'2026-01-03',currency:'CNY',amount:'52000',type:'transfer',
      description:'Observed right receipt'},
    {institution:'OCBC',account:'different',reference:'receipt-c',posted:'2026-01-03',currency:'CNY',amount:'52500',type:'transfer',
      description:'Different converted amount'}
  ];
  for(const [index,row] of rows.entries()) {
    const id=String(index+1).repeat(64),batch='synthetic-'+index;
    evidence={...evidence,documents:[...evidence.documents,{id,name:batch+'.csv',format:'csv',parser:'aurum-bank-v1',status:'parsed',
      importedAt:at,rows:[row]}],batches:[...evidence.batches,{id:batch,at,documents:[id],status:'pending',events:[]}]};
    ({book,evidence}=confirmBatch(book,evidence,batch,at));
  }
  const movementBalances=(input:typeof book,date:string)=>[cash,right,wrong,different].map(wallet=>balancesOn(input,date).get(wallet.id));
  const dates=['2025-12-31','2026-01-02','2026-01-03'];
  const baseline=dates.map(date=>movementBalances(book,date));
  const flow=reviewableTransfers(book,evidence).matched[0];
  const historicalExchange=book.events.find(event=>event.flow===flow.id&&event.kind==='exchange')!;
  ({book,evidence}=changeTransfer(book,evidence,{action:'unmatch-transfer',flow:flow.id},'correction',at));
  assert.ok(book.events.some(event=>event.reverses===historicalExchange.id&&event.posted==='2025-12-31'));
  assert.deepEqual(dates.map(date=>movementBalances(book,date)),baseline);
  const pending=reviewableTransfers(book,evidence).pending;
  const key=(account:string)=>pending.find(row=>row.account===account)!.key;
  assert.throws(()=>changeTransfer(book,evidence,{action:'rematch-transfer',keys:[key('cash'),key('different')]},'rejected',at));
  ({book,evidence}=changeTransfer(book,evidence,{action:'rematch-transfer',keys:[key('cash'),key('right')]},'verified-rematch',at));
  assert.ok(book.events.some(event=>event.flow==='verified-rematch'&&event.kind==='exchange'&&event.posted==='2025-12-31'));
  assert.deepEqual(dates.map(date=>movementBalances(book,date)),baseline);
  assert.deepEqual(reviewableTransfers(book,evidence).matched[0].rows.map(row=>row.account),['cash','right']);
  assert.deepEqual(append(emptyBook(),book.accounts,book.events).events,book.events);
});
