import {test} from 'node:test';
import assert from 'node:assert/strict';
import {asDecimal,balance,convert,duplicate,parseAmount,singaporeDate,transfer,valuation} from '../src/core.ts';
import {accounts,entries,snapshots} from '../src/fixtures.ts';

test('money parses exactly and rejects ambiguous or invalid decimal strings', () => {
  assert.equal(parseAmount(' 0.29 '),29n);
  assert.equal(asDecimal(parseAmount('-9999999999.99')),'-9999999999.99');
  for (const value of ['1,000','1.001','1e2','Infinity','-','']) assert.throws(() => parseAmount(value));
});
test('FX triangulates using fixture rates and rounds ties away from zero', () => {
  assert.equal(convert(10000n,'USD','SGD'),13400n);
  assert.equal(convert(1000n,'CNY','USD'),138n);
  assert.equal(convert(-1n,'USD','SGD',{USD:1n,SGD:2n}),-1n);
  assert.equal(convert(100n,'USD','CNY',{USD:1n}),null);
  assert.equal(convert(100n,'USD','USD',{}),100n);
});
test('net worth subtracts liabilities, includes receivables, and counts broker equity once', () => {
  const valued = accounts.map(account => ({...account,opening:String(balance(account,entries))}));
  assert.deepEqual(valuation(valued,'SGD'),{total:13246000n,missing:[]});
  assert.deepEqual(valuation(valued,'SGD',{SGD:1000000n}).missing,['USD']);
  const liquid = valued.filter(account => account.kind === 'bank' || account.kind === 'cash');
  assert.equal(valuation(liquid,'SGD').total,7247000n);
});
test('same-currency transfers preserve aggregate equity and reject unsupported pairs', () => {
  const legs = transfer('t',accounts[0],accounts[1],12345n,'2026-11-26','Savings');
  assert.deepEqual(legs.map(row => row.link),['t','t']);
  assert.equal(balance(accounts[0],legs)+balance(accounts[1],legs),6875000n);
  assert.throws(() => transfer('t',accounts[0],accounts[3],12345n,'2026-11-26','Savings'));
});
test('duplicate candidates match canonical date, amount, account, type, and trimmed note', () => {
  const entry = {...entries[0],id:'new',note:' SALARY ',source:'manual'} as const;
  assert.equal(duplicate(entries,entry),true);
  assert.equal(duplicate(entries,{...entry,amount:'123'}),false);
});
test('historical valuations use snapshot FX instead of today’s quote', () => {
  const balances = [{currency:'USD',kind:'investment',opening:'10000'}] as const;
  assert.equal(valuation([...balances],'SGD',{USD:1200000n,SGD:1000000n}).total,12000n);
  assert.equal(valuation(snapshots[0].balances,'SGD',snapshots[0].fx).total,8984000n);
});
test('default transaction date rolls over in Singapore', () => {
  assert.equal(singaporeDate(new Date('2026-11-26T17:00:00Z')),'2026-11-27');
});
