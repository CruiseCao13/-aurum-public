import {test} from 'node:test';
import assert from 'node:assert/strict';
import {eligibleBrokerCashWallets} from '../src/finance/broker-wallets.ts';
import type {JournalAccount} from '../src/finance/journal.ts';

test('broker cash choices exclude accounts that posting would reject and prevent wallet reuse',()=>{
  const wallet:JournalAccount={id:'account/valid',currency:'USD',role:'asset',profile:{kind:'investment'},
    ownership:{registration:['owner'],beneficial:'personal',ppm:1_000_000,scope:'included',purpose:'investment'}};
  const ownership=wallet.ownership!;
  const chart:JournalAccount[]=[
    wallet,
    {...wallet,id:'account/other'},
    {...wallet,id:'account/partial',ownership:{...ownership,ppm:500_000}},
    {...wallet,id:'account/excluded',ownership:{...ownership,scope:'excluded'}},
    {...wallet,id:'account/wrong-currency',currency:'SGD'},
    {...wallet,id:'account/liability',role:'liability'},
    {...wallet,id:'account/archived',profile:{kind:'investment',archived:true}},
    {...wallet,id:'account/position',security:{symbol:'US.AAPL',wallet:wallet.id}},
    {...wallet,id:'account/parent'},
    {...wallet,id:'account/component',componentOf:'account/parent'},
    {...wallet,id:'system/USD/invalid'},
    {...wallet,id:'account/no-ownership',ownership:undefined}
  ];
  assert.deepEqual(eligibleBrokerCashWallets(chart,'USD').map(item=>item.id),['account/valid','account/other']);
  assert.deepEqual(eligibleBrokerCashWallets(chart,'USD',new Set(['account/valid'])).map(item=>item.id),['account/other']);
  assert.deepEqual(eligibleBrokerCashWallets(chart,'USD',new Set(['account/valid','account/other'])),[]);
});
