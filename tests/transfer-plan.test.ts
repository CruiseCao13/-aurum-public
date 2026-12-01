import {test} from 'node:test';
import assert from 'node:assert/strict';
import {bankHeader,bankRows,emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {planTransfers} from '../src/finance/transfer-plan.ts';
import {migrateLegacy} from '../src/finance/migration.ts';
import {confirmBatch,exceptions} from '../src/finance/reconciliation.ts';
import {balancesOn} from '../src/finance/journal.ts';

const book=migrateLegacy([
  {id:'send',name:'Synthetic sender',kind:'bank',currency:'SGD',opening:'50000'},
  {id:'recv',name:'Synthetic receiver',kind:'bank',currency:'SGD',opening:'0'},
  {id:'cny',name:'Synthetic yuan',kind:'bank',currency:'CNY',opening:'0'}
],[]);
const at='2026-12-15T11:00:00+08:00';
const header=bankHeader+',fx_rate,fx_source';
const line=(account:string,id:string,date:string,amount:string,counter:string,ref='T',rate='',source='') =>
  ['POSB',account,id,date,date,'',account === 'cny' ? 'CNY':'SGD',amount,'transfer','Synthetic transfer',counter,ref,rate,source].join(',');
const debit=line('send','OUT','2026-11-29','-100.00','recv');
const credit=line('recv','IN','2026-12-04','100.00','send');
const split=[debit,line('recv','IN-1','2026-12-04','30.00','send'),line('recv','IN-2','2026-12-08','70.00','send')];
const merged=[line('send','OUT-1','2026-11-29','-40.00','recv'),line('send','OUT-2','2026-12-02','-60.00','recv'),credit];
const converted=[line('send','FX-OUT','2026-11-29','-100.00','cny','FX','5.340000','Synthetic bank quote'),
  line('cny','FX-IN-1','2026-12-03','234.00','send','FX'),line('cny','FX-IN-2','2026-12-05','300.00','send','FX')];

test('benchmark matches simple, split, merged and explicit FX and rejects six ambiguous/mismatched groups', () => {
  const benchmark=[
    {group:[debit,credit],expected:true},{group:split,expected:true},{group:merged,expected:true},{group:converted,expected:true},
    {group:[debit,credit.replace('100.00','99.99')],expected:false},
    {group:[debit,credit.replaceAll('2026-12-04','2026-12-11')],expected:false},
    {group:[debit,credit.replace(',send,T',',unknown,T')],expected:false},
    {group:[debit,credit,line('recv','IN-DUP','2026-12-04','100.00','send')],expected:false},
    {group:converted.map(line=>line.replace('5.340000,Synthetic bank quote',',')),expected:false},
    {group:converted.map(line=>line.replace('5.340000','5.330000')),expected:false}
  ];
  const measured=benchmark.map(({group})=>planTransfers(bankRows([header,...group].join('\n')).map(row=>({row})),book).length === 1);
  const tp=measured.filter((yes,i)=>yes && benchmark[i].expected).length;
  const fp=measured.filter((yes,i)=>yes && !benchmark[i].expected).length;
  assert.deepEqual({tp,fp,actual:measured.filter(Boolean).length,eligible:benchmark.filter(item=>item.expected).length},{tp:4,fp:0,actual:4,eligible:4});
  assert.deepEqual(measured,benchmark.map(item=>item.expected));
});

test('confirmed batches post exact split, merged and cross-currency movements with no suspense',async () => {
  for (const [index,lines] of [split,merged,converted].entries()) {
    const evidence=await stageBatch(emptyEvidence(),[new File([[header,...lines].join('\n')],'flow.csv')],'flow-'+index,at,()=>{});
    const result=confirmBatch(book,evidence,'flow-'+index,at);
    assert.equal(balancesOn(result.book).get('account/send'),40000n);
    assert.equal(balancesOn(result.book).get(index===2?'account/cny':'account/recv'),index===2?53400n:10000n);
    assert.equal(exceptions(result.book,result.evidence).length,0);
    assert.equal(result.book.events.filter(event=>event.kind === 'exchange').length,index===2?1:0);
  }
});
