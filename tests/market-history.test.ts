import assert from 'node:assert/strict';
import {test} from 'node:test';
import {datedMarketData,marketConversion,mergeMarketHistory,parseMarketHistory} from '../src/finance/market-history.ts';
import {attributeSecurity} from '../src/finance/investment-attribution.ts';
import {securityTrade} from '../src/finance/operations.ts';
import type {JournalAccount} from '../src/finance/journal.ts';

const header='kind,date,item,currency,value,source\n';
const data=[
  'fx,2026-01-02,USD,SGD,1.3000,fixture Jan',
  'fx,2026-02-01,USD,SGD,1.4,fixture Feb',
  'fx,2026-02-28,USD,SGD,1.5,fixture close',
  'price,2026-02-28,SYN,USD,11.00,fixture close'
];
test('dated manual quotes preserve decimal precision and never fill missing dates from another day',()=>{
  const records=parseMarketHistory(header+data.join('\n'));
  const market=datedMarketData(records);
  assert.equal(records[0].value,'1.3000');
  assert.equal(records[0].source,'fixture Jan');
  assert.equal(marketConversion(130n,'SGD','USD','2026-01-02',market),100n);
  assert.equal(marketConversion(130n,'SGD','USD','2026-01-03',market),null);
  assert.throws(()=>mergeMarketHistory(records,parseMarketHistory(header+'fx,2026-01-02,USD,SGD,1.4,conflict')));
  assert.throws(()=>parseMarketHistory(header+'price,2099-01-01,SYN,USD,0,invalid'));
});

test('FIFO attributes partial sale and remaining shares to price and exact-dated FX independently',()=>{
  const cash:JournalAccount={id:'account/cash',role:'asset',currency:'USD'};
  const position:JournalAccount={id:'account/security',role:'asset',currency:'USD',security:{symbol:'SYN',wallet:cash.id}};
  const head=(id:string,posted:string)=>({id,posted,sourceKeys:[],recordedAt:posted+'T12:00:00Z'});
  const buy=securityTrade(head('buy','2026-01-02'),cash,position,'buy','SYN','10','10');
  const sell=securityTrade(head('sell','2026-02-01'),cash,position,'sell','SYN','4','12',4000n);
  const events=[...buy.events,...sell.events];
  const records=parseMarketHistory(header+data.join('\n'));
  const outcome=attributeSecurity(position,events,'2026-01-01','2026-02-28','SGD',datedMarketData(records));
  assert.deepEqual(outcome?.realized,{market:'1120',fx:'400',total:'1520'});
  assert.deepEqual(outcome?.unrealized,{market:'900',fx:'1200',total:'2100'});
  assert.deepEqual(outcome?.gaps,[]);
  const missing=attributeSecurity(position,events,'2026-01-01','2026-02-28','SGD',datedMarketData(records.slice(0,2)));
  assert.equal(missing?.unrealized,null);
  assert.deepEqual(missing?.gaps,['SYN 2026-02-28']);
  assert.deepEqual(missing?.realized,outcome?.realized);
});
