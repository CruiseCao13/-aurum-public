import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {accountKey,append,balancesOn,emptyBook,reversal,systemAccount,type JournalAccount} from '../src/finance/journal.ts';
import {exchange,movement,movementEdges,pair,securityTrade,valueOn,type Batch,type Header} from '../src/finance/operations.ts';
import {migrateLegacy} from '../src/finance/migration.ts';
import {payroll,payrollTotals,recordPayroll} from '../src/finance/payroll.ts';
import {SqliteLedger} from '../src/finance/sqlite.ts';
import {initial,parseBackup} from '../src/store.ts';

const stamp = '2026-11-27T12:00:00+08:00';
const head = (id:string,posted='2026-11-27'): Header => ({id,posted,recordedAt:stamp,sourceKeys:['synthetic/'+id]});
const cash = (id:string,currency:JournalAccount['currency']='SGD'):JournalAccount => ({
  id,role:'asset',currency,ownership:{registration:['synthetic-holder'],beneficial:'personal',ppm:1000000,scope:'included',purpose:'fixture'}
});
const a = cash('salary'), b = cash('reserve'), broker = cash('broker');
const rmb = cash('wallet','CNY');
const equity = systemAccount('equity','SGD');
const noFx = {quote:() => undefined};
const baseline = () => append(emptyBook(),[a,b,broker,rmb,equity],[pair(head('opening','2026-10-01'),'opening',a,equity,300000n)]);
const combine = (book:ReturnType<typeof baseline>,batches:Batch[]) =>
  append(book,batches.flatMap(batch => batch.accounts),batches.flatMap(batch => batch.events));

test('salary to savings to broker, partial and failed broker funding, stays out of income', () => {
  const start = baseline();
  const book = combine(start,[
    movement(head('to-savings'),'send',a,'savings',20000n),
    movement(head('in-savings'),'receive',b,'savings',20000n),
    movement(head('to-broker'),'send',b,'broker',18000n),
    movement(head('broker-one','2026-11-28'),'receive',broker,'broker',6000n),
    movement(head('broker-refund','2026-11-29'),'refund',b,'broker',12000n)
  ]);
  assert.equal(valueOn(book,'2026-11-29','SGD',noFx).total,300000n);
  assert.equal(balancesOn(book,'2026-11-27').get(broker.id),0n);
  assert.equal(balancesOn(book).get(broker.id),6000n);
  assert.equal(movementEdges(book,'broker').length,3);
  assert.throws(() => combine(book,[movement(head('extra','2026-11-30'),'receive',broker,'broker',1n)]),/unfundedTransit/);
  assert.throws(() => combine(start,[movement(head('premature'),'receive',broker,'different',1n)]),/unfundedTransit/);
});

test('multiple sends can fund one credit and magnitude invariants survive arbitrary splits', () => {
  for (let index=1n; index <= 40n; index++) {
    const initial = baseline();
    const book = combine(initial,[
      movement(head('out-a'),'send',a,'multi',index),
      movement(head('out-b'),'send',a,'multi',100n-index),
      movement(head('in','2026-12-01'),'receive',b,'multi',100n)
    ]);
    assert.equal(valueOn(book,'2026-11-27','SGD',noFx).total,300000n);
    assert.equal(valueOn(book,'2026-12-01','SGD',noFx).total,300000n);
  }
});

test('cross-month SGD to CNY transfer records rates, fee and variance separately', () => {
  const start = baseline();
  const book = combine(start,[
    movement({...head('sent','2026-11-29'),dates:{activity:{date:'2026-11-29',instant:'2026-11-29T14:25:00+08:00',zone:'Asia/Singapore'}}},'send',a,'wire',10000n,250n),
    exchange(head('converted','2026-11-30'),'wire','SGD','CNY',10000n,53400n,'5.340000','synthetic execution',53600n),
    movement({...head('received','2026-12-03'),dates:{settled:{date:'2026-12-03'}}},'receive',rmb,'wire',53400n)
  ]);
  assert.equal(balancesOn(book,'2026-12-02').get(rmb.id),0n);
  assert.equal(balancesOn(book,'2026-12-03').get(rmb.id),53400n);
  assert.equal(balancesOn(book).get('system/SGD/remittance-fees'),250n);
  assert.equal(balancesOn(book).get('system/CNY/exchange-variance/loss'),200n);
  assert.equal(book.events.find(event => event.id === 'converted')?.fx?.rate,'5.340000');
  assert.equal(valueOn(book,'2026-11-28','SGD',noFx).total,300000n);
  assert.equal(valueOn(book,'2026-12-03','SGD',noFx).total,null);
  assert.equal(valueOn(book,'2026-12-03','SGD',{quote:() => ({from:'CNY',to:'SGD',asOf:'2026-12-04',ratio:'0.187',source:'later',type:'market'})}).total,null);
});

test('independent references preserve equal purchases, enforce replay, and retain the correction', () => {
  const cost = systemAccount('expense','SGD','shop');
  const first = pair({...head('purchase/1'),memo:'Synthetic shop'},'expense',cost,a,1100n);
  const second = pair({...head('purchase/2'),memo:'Synthetic shop',sourceKeys:['synthetic/posb/2']},'expense',cost,a,1100n);
  const book = append(baseline(),[cost],[first,second]);
  assert.deepEqual(append(book,[],[first]),book);
  assert.throws(() => append(book,[],[{...first,id:'duplicate'}]),/invalidEvent/);
  assert.throws(() => append(book,[],[{...second,postings:[]}]),/too_small/);
  const corrected = append(book,[],[reversal(first,'undo/1','2026-12-01',stamp),
    {...pair(head('corrected','2026-12-01'),'expense',cost,a,900n),revises:first.id}]);
  assert.equal(corrected.events.length,5);
  assert.equal(balancesOn(corrected,'2026-11-30').get(a.id),297800n);
  assert.equal(balancesOn(corrected,'2026-12-01').get(a.id),298000n);
});

test('unknown classifications and ownership uncertainty block the total; broker components cannot double count', () => {
  const unknown = systemAccount('suspense','SGD','pending/123');
  const component = {...cash('broker-USD','USD'),componentOf:broker.id};
  const uncertain = {...cash('joint'),ownership:{...cash('joint').ownership!,registration:['holder-a','holder-b'],beneficial:'joint' as const,ppm:null}};
  const fxEquity = systemAccount('equity','USD');
  const book = append(baseline(),[unknown,component,uncertain,fxEquity],[
    pair(head('fundBroker'),'transfer',broker,a,5000n),
    pair(head('component'),'opening',component,fxEquity,400n),
    pair(head('mystery'),'unknown',unknown,a,900n),
    pair(head('joint opening'),'opening',uncertain,equity,200n)
  ]);
  assert.deepEqual(valueOn(book,'2026-11-27','SGD',noFx),{known:299100n,total:null,issues:['suspense:'+unknown.id,'ownership:joint']});
});

test('payroll retains historical work periods, OT precision and net bank income', () => {
  const slip = payroll.parse({
    id:'SYN-PAY-24',currency:'SGD',paidOn:{date:'2026-11-27'},bankReference:'SYN-SAL',
    gross:'92000',net:'89000',lines:[
      {type:'base',workMonth:'2026-11',paid:'80000'},
      {type:'offDayOvertime',workMonth:'2026-09',worked:{date:'2026-09-12'},hours:'5.250',multiplier:'1.5',rate:'8.5000',calculated:'66.9375',paid:'7000'},
      {type:'overtime',workMonth:'2026-10',hours:'3.125',paid:'5000'},
      {type:'deduction',workMonth:'2026-11',paid:'3000'}
    ]
  });
  const totals = payrollTotals(slip);
  assert.equal(totals.net,89000n);
  assert.deepEqual([...totals.workMonths],[['2026-11',77000n],['2026-09',7000n],['2026-10',5000n]]);
  assert.equal(totals.paidMonth,'2026-11');
  const book = combine(baseline(),[recordPayroll(head(slip.bankReference),a,slip)]);
  assert.equal(balancesOn(book).get(a.id),389000n);
});

test('buy and sell use exact fractional quantities; only realized difference changes equity', () => {
  const position = cash('position');
  const start = append(baseline(),[position],[]);
  const buy = securityTrade(head('buy'),a,position,'buy','SYNX','1.250','4.123456');
  const sell = securityTrade(head('sell','2026-12-01'),a,position,'sell','SYNX','1.250','4.7912',515n);
  const book = combine(start,[buy,sell]);
  assert.equal(balancesOn(book).get(position.id),0n);
  assert.equal(valueOn(book,'2026-12-01','SGD',noFx).total,300084n);
});

test('SQLite batch rollback, replay, reopen and legacy backup preserve durable balances', () => {
  const path = mkdtempSync(join(tmpdir(),'aurum-journal-'));
  try {
    const first = new SqliteLedger(join(path,'journal.sqlite'));
    const legacy = initial();
    const migrated = migrateLegacy(legacy.accounts,legacy.entries);
    assert.equal(balancesOn(migrated).get(accountKey('everyday')),2647000n);
    assert.deepEqual(parseBackup(JSON.stringify({...legacy,journal:migrated})).journal,migrated);
    first.post(migrated.accounts,migrated.events);
    const expense = systemAccount('expense','SGD','test');
    const bank = migrated.accounts.find(item => item.id === accountKey('everyday'))!;
    const valid = pair(head('valid'),'expense',expense,bank,31n);
    const invalid = {...pair(head('invalid'),'expense',expense,bank,32n),postings:[{account:expense.id,units:'32'},{account:bank.id,units:'-1'}]};
    assert.throws(() => first.post([expense],[valid,invalid]),/unbalancedJournal/);
    assert.deepEqual(first.read(),migrated);
    first.post([expense],[valid]);
    first.close();
    const second = new SqliteLedger(join(path,'journal.sqlite'));
    const restored = second.read();
    assert.deepEqual(second.post([expense],[valid]),restored);
    assert.equal(balancesOn(restored).get(bank.id),2646969n);
    second.close();
  } finally {rmSync(path,{recursive:true,force:true});}
});

test('lending and borrowing principal can be partially repaid and fully closed without profit', () => {
  const debtor = cash('synthetic-receivable');
  const debt = {...cash('synthetic-liability'),role:'liability' as const};
  const book = append(baseline(),[debtor,debt],[
    pair(head('lend'),'loan',debtor,a,6000n),
    pair(head('borrow'),'loan',a,debt,4500n),
    pair(head('collection','2026-11-28'),'loan',a,debtor,2500n),
    pair(head('finish','2026-11-29'),'loan',a,debtor,3500n),
    pair(head('repay','2026-11-29'),'loan',debt,a,4500n)
  ]);
  assert.equal(balancesOn(book,'2026-11-28').get(debtor.id),3500n);
  assert.equal(balancesOn(book).get(debtor.id),0n);
  assert.equal(balancesOn(book).get(debt.id),0n);
  assert.equal(valueOn(book,'2026-11-29','SGD',noFx).total,300000n);
});
