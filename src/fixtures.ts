import {fixtureFx, type Account, type Entry, type Snapshot} from './core.ts';

export const accounts: Account[] = [
  {id: 'everyday', name: 'Everyday account', kind: 'bank', currency: 'SGD', opening: '2360000'},
  {id: 'reserve', name: 'Savings reserve', kind: 'bank', currency: 'SGD', opening: '4515000'},
  {id: 'wallet', name: 'Cash wallet', kind: 'cash', currency: 'SGD', opening: '85000'},
  {id: 'moomoo', name: 'Moomoo', kind: 'investment', currency: 'USD', opening: '2842000'},
  {id: 'tiger', name: 'Tiger', kind: 'investment', currency: 'USD', opening: '1668000'},
  {id: 'receivable', name: 'Shared trip reimbursement', kind: 'receivable', currency: 'SGD', opening: '182000', due:'2026-12-15'},
  {id: 'card', name: 'Card balance', kind: 'liability', currency: 'SGD', opening: '226400'},
  {id:'overseas',name:'Statement sandbox',kind:'bank',currency:'SGD',opening:'0'}
];
export const accountNames: Record<string, string> = {
  overseas:'账单演示账户', everyday: '日常账户', reserve: '储蓄账户', wallet: '现金钱包', receivable: '旅行费用待收款', card: '信用卡待还'
};
export const entries: Entry[] = [
  {id:'salary', account:'everyday', amount:'540000', note:'Salary', date:'2026-11-24', kind:'income', source:'fixture', category:'salary'},
  {id:'rent', account:'everyday', amount:'-185000', note:'Rent', date:'2026-11-03', kind:'expense', source:'fixture', category:'housing'},
  {id:'living', account:'everyday', amount:'-68000', note:'Living expenses', date:'2026-11-18', kind:'expense', source:'fixture', category:'living'}
];
const values = [89840, 92700, 91900, 96300, 97700, 96800, 102300, 101100, 105500, 108000, 106250, 111400, 110250, 115500, 116800, 115400, 120720, 119600, 125200, 123300];
export const snapshots: Snapshot[] = values.map((value, i) => {
  const begin = Date.UTC(2025, 0, 1);
  const end = Date.UTC(2026, 10, 20);
  return {
    date: new Date(begin + (end - begin) * i / (values.length - 1)).toISOString().slice(0, 10),
    balances: [{currency:'SGD', kind:'bank', opening:String(value * 100)}],
    fx: fixtureFx, contributions: String(i * 125000), market: String((value - values[0]) * 100 - i * 125000)
  };
});
export const holdings = [
  {symbol:'VTI', title:'Vanguard Total Stock Market ETF', venue:'Moomoo', amount:1860000n, cost:1625000n},
  {symbol:'VXUS', title:'Vanguard Total International Stock ETF', venue:'Tiger', amount:1108000n, cost:1050000n},
  {symbol:'BND', title:'Vanguard Total Bond Market ETF', venue:'Moomoo / Tiger', amount:1042000n, cost:1075000n}
];

export const indexFixtures = [
  {symbol:'S&P 500',title:'US large cap',change:'+0.42%'},
  {symbol:'MSCI World',title:'Developed markets',change:'+0.27%'},
  {symbol:'STI',title:'Singapore',change:'−0.15%'}
];
