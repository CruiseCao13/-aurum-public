import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {brokeragePerformance,indicatedHoldingValue,type BrokerPerformance} from '../src/finance/broker.ts';
import {stageBatch,emptyEvidence,validateEvidence} from '../src/finance/evidence.ts';
import {emptyBook} from '../src/finance/journal.ts';
import {confirmBatch} from '../src/finance/reconciliation.ts';
import {bankStatement} from '../src/finance/documents/bank.ts';

test('both synthetic PDF variants preserve fills and use statement-date holdings for exact FIFO',async()=>{
  const files=['tiger','moomoo'].map(name=>new File([readFileSync(new URL('./fixtures/round8/'+name+'-sample.pdf',import.meta.url))],name+'.pdf'));
  const at='2026-11-27T12:00:00.000Z';
  const pending=await stageBatch(emptyEvidence(),files,'broker-fixture',at,()=>{});
  assert.equal(pending.documents.length,2);
  assert.equal(pending.documents[0].brokerage?.fills[0].reference,'T-QA-001');
  assert.deepEqual(pending.documents[1].brokerage?.fills[0].activity,{date:'2026-11-05',instant:'2026-11-05T12:30:09-05:00',zone:'America/New_York'});
  assert.equal(brokeragePerformance(pending,'2026-11-01','2026-11-27').length,0);
  const {book,evidence}=confirmBatch(emptyBook(),pending,'broker-fixture',at);
  assert.equal(book.events.length,0);
  assert.equal(validateEvidence(evidence,book).documents.length,2);
  const result=brokeragePerformance(evidence,'2026-11-01','2026-11-27');
  assert.deepEqual(result.map(({broker,cost,realized,unrealized})=>[broker,cost,realized,unrealized]),
    [['Tiger','60120','9820','20880'],['Moomoo','4100','0','400']]);
  assert.equal(brokeragePerformance(evidence,'2026-11-01','2026-11-28')[0].unrealized,null);
  assert.equal(brokeragePerformance(evidence,'2026-10-01','2026-11-27')[0].realized,null);
  const proof=evidence.documents[0].brokerage!;
  proof.positions[0].opening='2';
  assert.equal(brokeragePerformance(evidence,'2026-11-01','2026-11-27')[0].realized,null);
});

test('bank tables preserve explicit activity and booking times and leave date-only cells unchanged',()=>{
  const values=['2026-10-31 23:58:02+08:00','2026-11-01 12:03:11+08:00','2026/11/02','B-QA-1',
    'INTERNAL TRANSFER TO reserve REF qa-1','1.25','','8.75'];
  const line=(cells:string[],y:number)=>({page:1,y,cells:cells.map((text,index)=>({x:24+index*170,text}))});
  const lines=[
    'POSB Statement of Account','Account ID: fake','Time Zone: Asia/Singapore','Currency: SGD',
    'Statement Period: 01 Nov 2026 to 30 Nov 2026','Balance Brought Forward: 10.00',
  ].map((item,index)=>line([item],500-index*10));
  lines.push(line(['Transaction Date','Posting Date','Value Date','Transaction Reference','Description',
    'Withdrawal','Deposit','Balance'],390),line(values,375),line(['Balance Carried Forward: 8.75'],360));
  const extracted=bankStatement(lines);
  assert.deepEqual(extracted.rows?.[0].activity,{date:'2026-10-31',instant:'2026-10-31T23:58:02+08:00',zone:'Asia/Singapore'});
  assert.equal(extracted.rows?.[0].booking?.date,'2026-11-01');
  assert.equal(extracted.rows?.[0].value,'2026-11-02');
  assert.equal(extracted.rows?.[0].type,'transfer');
  assert.equal(extracted.rows?.[0].transferRef,'qa-1');
  assert.deepEqual(extracted.statementCheck,{discrepancy:'0',mismatch:[]});
  values[0]='2026-10-31 23:58:02+09:00';
  lines[7]=line(values,375);
  assert.throws(()=>bankStatement(lines),/inconsistentDocumentTimeZone/);
});

test('indicative valuations use exact quantities and exclude stale, mismatched and contradictory sources',()=>{
  const holding:BrokerPerformance={broker:'Tiger',account:'synthetic',symbol:'US.AAPL',currency:'USD',asOf:'2026-11-25',quantity:'1.005',
    status:'verified',source:'synthetic',marketValue:'101',cost:'95',realized:'0',unrealized:'6'};
  const time='2026-11-26T15:35:00Z';
  const quote={symbol:'US.AAPL',currency:'USD',price:'1',date:'2026-11-26',time,freshness:'delayed'};
  const now=Date.parse(time)+900_000;
  assert.equal(indicatedHoldingValue(holding,quote,now),101n);
  assert.equal(indicatedHoldingValue(holding,{...quote,price:'1.99999999999999'},now),201n);
  assert.equal(indicatedHoldingValue(holding,quote,now+900_001),null);
  assert.equal(indicatedHoldingValue(holding,{...quote,freshness:'stale'},now),null);
  assert.equal(indicatedHoldingValue(holding,{...quote,currency:'HKD'},now),null);
  assert.equal(indicatedHoldingValue(holding,{...quote,symbol:'US.MSFT'},now),null);
  assert.equal(indicatedHoldingValue(holding,{...quote,date:holding.asOf},now),null);
  assert.equal(indicatedHoldingValue({...holding,status:'conflicting_statements'},quote,now),null);
  assert.equal(indicatedHoldingValue({...holding,quantity:'0'},quote,now),null);
});

test('broker cash and holdings sections retain activity by statement account and currency',async()=>{
  const {brokerStatement}=await import('../src/finance/documents/broker.ts');
  const {cleanStatement}=await import('../src/finance/history.ts');
  const {reconcileBrokerCash}=await import('../src/finance/broker.ts');
  const make=(values:string[][],page=1)=>values.map((cells,index)=>({page,y:780-index*12,
    cells:cells.map((text,column)=>({x:24+column*120,text}))}));
  const headers=[
    ['Tiger Brokers Monthly Statement'],['Statement Period: 01 Nov 2026 to 30 Nov 2026'],['Time Zone: Asia/Singapore'],
    ['Account ID: synthetic-main'],['Cash Currency: USD'],['Opening Cash Balance: 100.00']
  ];
  const fields=['Posting Date','Activity','Amount','Cash Balance','Reference','Related Reference'];
  const movements=[
    fields,['2026-11-08 19:09:32+08:00','Cash Deposit','71.00','171.00','D1','LINK-1'],
    ['2026-11-09','Cash Dividend','4.25','175.25','D2','DIV-1'],
    ['2026-11-09','Withholding Tax','(0.75)','174.50','D3','DIV-1'],
  ];
  const continuation=[fields,['2026-11-10','Fee','-1.00','173.50','D4',''],['Closing Cash Balance: 173.50']];
  const single=brokerStatement([...make([...headers,...movements]),...make(continuation,2)]);
  assert.equal(single.rows?.length,4);
  assert.deepEqual(single.rows?.[0].booking,{date:'2026-11-08',instant:'2026-11-08T19:09:32+08:00',zone:'Asia/Singapore'});
  assert.deepEqual(single.rows?.map(row=>[row.type,row.currency,row.amount,row.location?.page]),[
    ['transfer','USD','7100',1],['dividend','USD','425',1],['tax','USD','-75',1],['fee','USD','-100',2]
  ]);
  const document={...single,format:'pdf' as const,status:'parsed' as const,id:'a'.repeat(64),importedAt:'2026-11-28T00:00:00Z',name:'proof.pdf'};
  assert.ok(cleanStatement(document));
  const pending=emptyEvidence();
  pending.documents.push(document);
  pending.batches.push({id:'broker-cash',status:'pending',at:document.importedAt,documents:[document.id],events:[]});
  assert.equal(validateEvidence(pending,emptyBook()).documents[0].rows?.length,4);

  const extra=[['Account ID: synthetic-second'],['Cash Currency: SGD'],['Opening Cash Balance: 50.00'],fields,
    ['2026-11-10','Buy Settlement','-20.00','30.00','T1','ORDER-1'],
    ['2026-11-11','FX Conversion','10.00','40.00','F1','FX-1'],['Closing Cash Balance: 40.00'],
    ['Cash Currency: CNY'],['Opening Cash Balance: 900.00'],fields,
    ['2026-11-10','Cash Withdrawal','-600.00','300.00','W1','REF-2'],['Closing Cash Balance: 300.00']];
  const multiple=brokerStatement([...make([...headers,...movements]),...make([...continuation,...extra],2)]);
  assert.deepEqual(multiple.brokerageSections?.[0].cash?.map(section=>[section.currency,...section.rows.map(row=>row.kind)]),
    [['SGD','buy','fx'],['CNY','withdrawal']]);
  assert.equal(multiple.rows,undefined);

  const erroneous=movements.map(row=>row[4]==='D2'?[...row.slice(0,3),'175.26',...row.slice(4)]:row);
  const wrong=brokerStatement([...make([...headers,...erroneous]),...make(continuation,2)]);
  const checked=reconcileBrokerCash(wrong.brokerage!.cash![0]);
  assert.equal(checked.discrepancy,'0');
  assert.deepEqual(checked.mismatch,['P1:R9']);
  assert.equal(wrong.rows,undefined);
});

test('moving average and FIFO preserve different fractional lot costs without counting proceeds as return',()=>{
  const evidence=emptyEvidence(),id='a'.repeat(64),at='2026-12-01T01:00:00Z';
  evidence.documents.push({id,name:'synthetic.pdf',format:'pdf',parser:'sample',status:'parsed',importedAt:at,
    brokerage:{broker:'Tiger',account:'example',from:'2026-11-01',to:'2026-11-30',
      positions:[{symbol:'SYNX',currency:'USD',opening:'0',closing:'1.5',marketValue:'6750',locator:'P1:R10'}],
      fills:[
        {reference:'1',side:'buy',symbol:'SYNX',activity:{date:'2026-11-01'},currency:'USD',quantity:'2',price:'10',fee:'0',locator:'P1:R3'},
        {reference:'2',side:'buy',symbol:'SYNX',activity:{date:'2026-11-02'},currency:'USD',quantity:'1',price:'40',fee:'0',locator:'P1:R4'},
        {reference:'3',side:'sell',symbol:'SYNX',activity:{date:'2026-11-04'},currency:'USD',quantity:'1.5',price:'50',fee:'25',locator:'P1:R5'}
      ]}});
  evidence.batches.push({id:'test',at,documents:[id],status:'confirmed',events:[]});
  const [item]=brokeragePerformance(evidence,'2026-11-01','2026-11-30');
  assert.deepEqual([item.cost,item.realized,item.unrealized],['4500','5975','2250']);
  assert.deepEqual(item.average,{cost:'3000',realized:'4475',unrealized:'3750'});
});
