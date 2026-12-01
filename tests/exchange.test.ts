import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {z} from 'zod';
import {exchangeSchema,type Exchange} from '../src/finance/exchange-schema.ts';
import {bankCheck,brokerObservation,exchangeMoment,exchangePayroll,minor,readExchange} from '../src/finance/exchange.ts';

const path='tests/fixtures/exchange/synthetic-aurum-draft-0.1.json';
const raw=()=>JSON.parse(readFileSync(path,'utf8')) as Exchange;
const parse=(input:unknown)=>readExchange(new TextEncoder().encode(JSON.stringify(input)));

test('exchange contract is versioned and the published JSON Schema matches structural validation',()=>{
  const schema=JSON.parse(readFileSync('schemas/aurum-exchange-draft-0.1.schema.json','utf8'));
  assert.deepEqual(schema,z.toJSONSchema(exchangeSchema));
  assert.equal(parse(raw()).data.accounts.length,3);
  assert.throws(()=>parse({...raw(),schema_version:'unsupported'}),/exchange_version/);
  assert.throws(()=>parse({...raw(),extra:true}),/exchange_schema_package/);
  const invalid=raw();
  invalid.bank_transactions[0].amount=250 as unknown as string;
  assert.throws(()=>parse(invalid),/exchange_schema_bank_transactions/);
});

test('exchange rejects duplicate identities, unknown locations, mismatched money and dangling references',()=>{
  const invalid=raw();
  invalid.bank_transactions[1].id=invalid.bank_transactions[0].id;
  assert.throws(()=>parse(invalid),/exchange_duplicate_transaction/);
  const wrong=raw();
  wrong.bank_transactions[0].currency='CNY';
  assert.throws(()=>parse(wrong),/exchange_currency/);
  const page=raw();
  page.bank_transactions[0].page=3;
  assert.throws(()=>parse(page),/exchange_location/);
  const source=raw();
  source.bank_transactions[0].source_id='missing';
  assert.throws(()=>parse(source),/exchange_account_reference/);
  const counter=raw();
  counter.bank_transactions[3].classification={type:'transfer',counterparty_account_id:'missing'};
  assert.throws(()=>parse(counter),/exchange_account_reference/);
});

test('reconciliation is exact and keeps source differences and unknown fields',()=>{
  const {data,rows}=parse(raw());
  const statement=data.bank_statements[0];
  const checked=bankCheck(statement,rows.get(statement)!);
  assert.equal(checked.discrepancy,0n);
  assert.deepEqual(checked.issue,[]);
  statement.closing='215.16';
  assert.equal(bankCheck(statement,rows.get(statement)!).discrepancy,1n);
  statement.opening=null;
  assert.ok(bankCheck(statement,rows.get(statement)!).issue.includes('missing_balances'));
  assert.equal(minor('9999999999999999.99'),999999999999999999n);
  assert.deepEqual(exchangeMoment('2026-09-03',null,'Asia/Singapore'),{date:'2026-09-03'});
  assert.equal('instant' in exchangeMoment('2026-09-03','08:07:22','Asia/Singapore')&&
    (exchangeMoment('2026-09-03','08:07:22','Asia/Singapore') as {instant:string}).instant,'2026-09-03T00:07:22.000Z');
  assert.throws(()=>exchangeMoment('2026-11-01','01:30:00','America/New_York'),/activity_time/);
  assert.throws(()=>exchangeMoment('2026-03-08','02:30:00','America/New_York'),/activity_time/);
});

test('salary periods and Tiger valuation components remain distinct and preserve one-cent NAV difference',()=>{
  const input=raw();
  const slip=exchangePayroll(input.payroll[0],'qa-salary');
  assert.equal(slip?.net,'25000');
  assert.equal(slip?.lines[1].workMonth,'2026-08');
  assert.equal(slip?.lines[1].hours,'4.5');
  assert.equal(exchangePayroll({...input.payroll[0],deductions_signed:'30'},'qa-salary'),null);
  const snapshot=brokerObservation(input.broker_statements[0],'account/exchange/qa-tiger');
  assert.equal(snapshot.observedEquity,'122.12');
  assert.equal(snapshot.difference,'0.01');
  assert.equal(snapshot.positions[0].cost,'17.81');
  assert.equal(snapshot.positions[0].symbol,'US.TEST');
  assert.equal(brokerObservation({...input.broker_statements[0],accrued_dividend_base:null},'qa-tiger').observedEquity,null);
});
