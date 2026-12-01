import {test} from 'node:test';
import assert from 'node:assert/strict';
import {investmentAllocation,investmentReturns,type InvestmentSeries} from '../src/finance/investment-returns.ts';

test('TWR excludes new capital and XIRR prices external cash flows at their actual dates',()=>{
  const input:InvestmentSeries={currency:'SGD',complete:true,
    values:[{date:'2025-01-01',value:10000n},{date:'2025-07-02',value:21500n},{date:'2026-01-01',value:22500n}],
    external:[{date:'2025-07-02',id:'verified deposit',amount:10000n,timing:'close'}]};
  const result=investmentReturns(input);
  assert.equal(result.status,'calculated');
  assert.equal(result.netInvestmentChange,'2500');
  assert.equal(result.twr,'0.203488372093');
  assert.ok(Math.abs(Number(result.mwr)-0.1690903)<0.001);
  assert.equal(investmentReturns({...input,values:[input.values[0],input.values[2]]}).status,'incomplete_flow_valuation');
  assert.equal(investmentReturns({...input,external:[...input.external,...input.external]}).mwr,null);
  assert.equal(investmentReturns({...input,complete:false}).twr,null);

  const year=investmentReturns({...input,values:[{date:'2025-01-01',value:10000n},{date:'2026-01-01',value:11000n}],external:[]});
  assert.equal(year.mwr,'0.100000000000');
  assert.equal(year.twr,year.mwr);
});

test('allocation uses one date and currency and withholds an incomplete currency group',()=>{
  const date='2025-01-01';
  const rows=investmentAllocation([
    {currency:'SGD',asOf:date,symbol:'A',marketValue:'2000'},
    {currency:'SGD',asOf:date,symbol:'A',marketValue:'1000'},
    {currency:'SGD',asOf:date,symbol:'B',marketValue:'1000'},
    {currency:'USD',asOf:date,symbol:'A',marketValue:'3000'},
    {currency:'USD',asOf:'2024-12-31',symbol:'C',marketValue:'10'}
  ],date);
  assert.deepEqual(rows.map(item=>[item.currency,item.symbol,item.fraction]),[['SGD','A','0.750000000000'],['SGD','B','0.250000000000']]);
});

test('statement returns require matching opening cash and quantities and never use incomplete funding periods',async()=>{
  const {brokerStatementReturns}=await import('../src/finance/investment-returns.ts');
  const {emptyEvidence}=await import('../src/finance/evidence.ts');
  const old='1'.repeat(64),current='2'.repeat(64),at='2025-01-01T00:00:00Z';
  const evidence=emptyEvidence();
  for(const [id,from,to,marketValue,opening,kind,amount,closing] of [
    [old,'2024-12-01','2024-12-31','1000','1000','interest','100','1100'],
    [current,'2025-01-01','2025-01-31','1010','1100','deposit','5000','6100']
  ] as const) {
    evidence.documents.push({id,name:'synthetic.pdf',format:'pdf',status:'parsed',parser:'synthetic',importedAt:at,
      brokerage:{broker:'Tiger',account:'synthetic',from,to,fills:[],positions:[
        {symbol:'SYNX',currency:'SGD',opening:'1',closing:'1',marketValue,locator:'P1:R2'}],
        cash:[{currency:'SGD',opening,closing,rows:[
          {date:{date:to},kind,label:kind,amount,balance:closing,reference:id.slice(0,3),locator:'P1:R5'}
        ]}]}});
    evidence.batches.push({id:id.slice(0,3),at,documents:[id],status:'confirmed',events:[]});
  }
  const [result]=brokerStatementReturns(evidence,'2025-01-01','2025-01-31');
  assert.equal(result.netInvestmentChange,'10');
  assert.equal(result.twr,'0.001408450704');
  assert.deepEqual(brokerStatementReturns(evidence,'2025-01-01','2025-02-01'),[]);
  evidence.documents[1].brokerage!.cash![0].rows[0].date!.date='2025-01-21';
  assert.deepEqual(brokerStatementReturns(evidence,'2025-01-01','2025-01-31'),[]);
});
