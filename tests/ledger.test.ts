import {test} from 'node:test';
import assert from 'node:assert/strict';
import {balance, valuation, type Entry} from '../src/core.ts';
import {accounts,entries} from '../src/fixtures.ts';
import {assertPosting,balanceAt,draftEntries,monthlyFlows,reversePosting,takeSnapshot,type CaptureInput} from '../src/ledger.ts';
import {parseStatement} from '../src/import.ts';
import {initial,parseBackup} from '../src/store.ts';

const day = '2026-11-26';
const draft = (options: Partial<CaptureInput>) => draftEntries(accounts,entries,{
  id:'new-post',type:'income',account:'everyday',amount:10000n,date:day,note:'Synthetic record',...options
},day);
const worth = (activity: Entry[]) => valuation(accounts.map(account => ({...account,opening:String(balance(account,activity))})),'SGD').total;

test('linked loans and repayments preserve net worth while changing available cash', () => {
  const loan = draft({type:'loan',destination:'receivable'});
  const repay = draft({id:'repay',type:'repayment',account:'card',destination:'everyday'});
  const proposed = [...loan,...repay];
  assertPosting(accounts,entries,proposed);
  assert.equal(worth([...entries,...proposed]),worth(entries));
  assert.equal(balance(accounts[0],[...entries,...proposed]),2647000n-20000n);
  assert.throws(() => draft({type:'repayment',account:'card',destination:'everyday',amount:226401n}),/invalidAccount/);
});

test('balance update calculates a dated adjustment and can be reversed exactly', () => {
  const date = '2026-11-18';
  const proposal = draft({type:'adjustment',amount:2200000n,date});
  assert.equal(balanceAt(accounts[0],[...entries,...proposal],date),2200000n);
  assert.equal(balance(accounts[0],[...entries,...proposal]),2740000n);
  const posted = [...entries,...proposal];
  const reversal = reversePosting(posted,proposal,'reversal');
  assert.equal(worth([...posted,...reversal]),worth(entries));
  assert.throws(() => reversePosting([...posted,...reversal],proposal,'another'),/duplicate/);
  assert.throws(() => draft({date:'2026-02-30'}),/invalidAccount/);
});

test('categorized cash flows exclude investment income from cash savings', () => {
  const dividend = draft({type:'dividend',account:'moomoo'});
  const fee = draft({id:'fee',type:'investmentFee',account:'moomoo',amount:3000n});
  assert.deepEqual(monthlyFlows(accounts,[...entries,...dividend,...fee],'2026-11','SGD'),{
    income:540000n,expense:-253000n,investment:9380n
  });
});

test('CSV accepts quoted notes and validates duplicates, structure and foreign accounts before posting', () => {
  const header = 'date,account_id,type,amount,note,category\n';
  const row = '2026-11-25,everyday,income,25.60,"Bonus, synthetic",bonus';
  let id = 0;
  const parse = (rows: string, existing = entries) => parseStatement(header+rows,accounts,existing,day,() => 'csv-'+id++);
  const [item] = parse(row);
  assert.equal(item.note,'Bonus, synthetic');
  assert.equal(item.amount,'2560');
  assert.equal(item.source,'csv');
  assert.throws(() => parse(row+'\n'+row),/duplicate/);
  assert.throws(() => parse(row,[...entries,item]),/duplicate/);
  assert.throws(() => parse(row.replace('everyday','missing')),/invalidAccount/);
  assert.throws(() => parse(row.replace('25.60','2e8')),/invalidAmount/);
  const posted = [...entries,item];
  assert.equal(parse(row,[...posted,...reversePosting(posted,[item],'undo')]).length,1);
});

test('original V0.1 data migrates and malformed records or incomplete transfers never restore', () => {
  const {snapshots: saved, ...legacy} = initial();
  assert.deepEqual(saved,[]);
  assert.deepEqual(parseBackup(JSON.stringify(legacy)).snapshots,[]);
  const transfer = draft({type:'transfer',destination:'reserve'});
  const snapshot = takeSnapshot('point',day,'2026-11-26T12:12:00.000Z',accounts,[...entries,...transfer]);
  const state = {...initial(),entries:[...entries,...transfer],snapshots:[snapshot]};
  assert.deepEqual(parseBackup(JSON.stringify(state)),state);
  assert.throws(() => parseBackup(JSON.stringify({...state,entries:state.entries.slice(0,-1)})),/unreadable/);
  assert.throws(() => parseBackup(JSON.stringify({...state,accounts:[...accounts,accounts[0]]})),/unreadable/);
  assert.throws(() => parseBackup(JSON.stringify({...state,entries:[...entries,{...transfer[0],amount:'NaN'}]})),/unreadable/);
  assert.equal(snapshot.fx.USD,'1340000');
});
