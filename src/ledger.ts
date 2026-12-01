import {balance, convert, effectiveEntries, expenseCategories, fixtureFx, incomeCategories, isDate, sameEntry, transfer, type Account, type Category, type Currency, type Entry, type Snapshot} from './core.ts';

export const captureTypes = ['income','expense','transfer','loan','repayment','adjustment','investmentMove','dividend','investmentFee'] as const;
export type CaptureType = typeof captureTypes[number];
const isCash = (account: Account) => account.kind === 'bank' || account.kind === 'cash';
const isDebt = (account: Account) => account.kind === 'receivable' || account.kind === 'liability';
export function captureAccounts(accounts: Account[], type: CaptureType) {
  return accounts.filter(account => !account.archived && (
    type === 'repayment' ? isDebt(account) :
    type === 'adjustment' ? true :
    ['dividend','investmentFee','investmentMove'].includes(type) ? account.kind === 'investment' : isCash(account)
  ));
}
export function captureDestinations(accounts: Account[], type: CaptureType) {
  if (type === 'loan') return accounts.filter(account => !account.archived && account.kind === 'receivable');
  return accounts.filter(account => !account.archived && isCash(account));
}
export interface CaptureInput {
  id: string;
  type: CaptureType;
  account: string;
  destination?: string;
  amount: bigint;
  date: string;
  note: string;
  category?: string;
  direction?: string;
  source?: Entry['source'];
}
export function balanceAt(account: Account, entries: Entry[], date: string) {
  return balance(account,entries.filter(entry => entry.date <= date));
}
export function draftEntries(accounts: Account[], entries: Entry[], input: CaptureInput, today: string): Entry[] {
  const {id,type,date,amount} = input;
  const note = input.note.trim();
  const account = captureAccounts(accounts,type).find(item => item.id === input.account);
  if (!account || !isDate(date) || date > today || note.length > 120 || (type !== 'adjustment' && amount <= 0n)) {
    throw new Error('invalidAccount');
  }
  const source = input.source ?? 'manual';
  const base = {date,note,source};
  if (type === 'adjustment') {
    if (isDebt(account) && amount < 0n) throw new Error('invalidAmount');
    const delta = amount - balanceAt(account,entries,date);
    if (delta === 0n) throw new Error('noBalanceChange');
    return [{...base,id,account:account.id,amount:String(delta),kind:'adjustment'}];
  }
  if (type === 'income' || type === 'expense' || type === 'dividend' || type === 'investmentFee') {
    const kind = type === 'income' || type === 'dividend' ? 'income' : 'expense';
    const category = type === 'dividend' || type === 'investmentFee' ? type : input.category || undefined;
    const allowed = kind === 'income' ? incomeCategories : expenseCategories;
    if (category && !allowed.some(item => item === category)) throw new Error('invalidAccount');
    return [{...base,id,account:account.id,amount:String(kind === 'expense' ? -amount : amount),kind,category:category as Category | undefined}];
  }
  const other = captureDestinations(accounts,type).find(item => item.id === input.destination);
  if (!other || other.id === account.id || other.currency !== account.currency) throw new Error('invalidTransfer');
  if (type === 'transfer') return transfer(id,account,other,amount,date,note);
  if (type === 'repayment' && amount > balanceAt(account,entries,date)) throw new Error('invalidAccount');
  const fromInvestment = type === 'investmentMove' && input.direction === 'out';
  const mainDelta = type === 'investmentMove' && !fromInvestment ? amount : -amount;
  const otherDelta = type === 'repayment' && account.kind === 'liability' ? -amount : -mainDelta;
  return [
    {...base,id:id+'-0',account:account.id,amount:String(mainDelta),kind:'transfer',link:id},
    {...base,id:id+'-1',account:other.id,amount:String(otherDelta),kind:'transfer',link:id}
  ];
}

function linkedGroups(entries: Entry[]) {
  const groups = new Map<string,Entry[]>();
  for (const entry of entries) {
    if (!entry.link) continue;
    const pair = groups.get(entry.link) ?? [];
    pair.push(entry);
    groups.set(entry.link,pair);
  }
  return groups;
}

export function assertPosting(accounts: Account[], existing: Entry[], proposed: Entry[], checkDuplicates = true) {
  const seen = new Set(existing.map(entry => entry.id));
  const checked = [...existing];
  const effective = effectiveEntries(existing);
  const byLink = linkedGroups(effective);
  const proposedLinks = linkedGroups(proposed);
  for (const [link,pair] of proposedLinks) {
    if (pair.length !== 2 || pair[0].account === pair[1].account || pair[0].date !== pair[1].date) throw new Error('invalidTransfer');
    const first = accounts.find(account => account.id === pair[0].account);
    const second = accounts.find(account => account.id === pair[1].account);
    if (!first || !second || first.currency !== second.currency) throw new Error('invalidTransfer');
    const equity = (account: Account, leg: Entry) => BigInt(leg.amount)*(account.kind === 'liability' ? -1n : 1n);
    if (equity(first,pair[0])+equity(second,pair[1]) !== 0n) throw new Error('invalidTransfer');
    if (checkDuplicates && [...byLink.values()].some(prior => pair.every(leg => prior.some(previous => sameEntry(previous,leg))))) {
      throw new Error('duplicate');
    }
    byLink.set(link,pair);
  }
  for (const entry of proposed) {
    if (seen.has(entry.id) || (checkDuplicates && !entry.link && entry.kind !== 'adjustment' && effective.some(item => sameEntry(item,entry)))) throw new Error('duplicate');
    const account = accounts.find(item => item.id === entry.account && !item.archived);
    if (!account) throw new Error('invalidAccount');
    checked.push(entry);
    effective.push(entry);
    seen.add(entry.id);
    if (isDebt(account) && balance(account,checked) < 0n) throw new Error('invalidAccount');
  }
}

export function reversePosting(existing: Entry[], posting: Entry[], id: string): Entry[] {
  if (posting.some(entry => entry.reverses || existing.some(current => current.reverses === entry.id))) throw new Error('duplicate');
  return posting.map((entry,index) => ({
    ...entry,id:id+'-'+index,amount:String(-BigInt(entry.amount)),link:entry.link ? id : undefined,reverses:entry.id
  }));
}

export function monthlyFlows(accounts: Account[], entries: Entry[], month: string, currency: Currency) {
  let income = 0n;
  let expense = 0n;
  let investment = 0n;
  for (const entry of entries) {
    if (!entry.date.startsWith(month) || !['income','expense'].includes(entry.kind)) continue;
    const account = accounts.find(item => item.id === entry.account);
    if (!account) continue;
    const value = convert(BigInt(entry.amount),account.currency,currency);
    if (value === null) continue;
    if (account.kind === 'investment') investment += value;
    else if (entry.kind === 'income') income += value;
    else expense += value;
  }
  return {income,expense,investment};
}

export interface SavedSnapshot {
  id: string;
  date: string;
  recordedAt: string;
  balances: Array<Snapshot['balances'][number] & {account: string}>;
  fx: Partial<Record<Currency,string>>;
  source: 'local-demo' | 'private-ledger';
}
export function takeSnapshot(id: string, date: string, recordedAt: string, accounts: Account[], entries: Entry[]): SavedSnapshot {
  const balances = accounts.filter(account => !account.archived).map(account => ({
    account:account.id,currency:account.currency,kind:account.kind,
    opening:String(balanceAt(account,entries,date))
  }));
  return {id,date,recordedAt,balances,fx:Object.fromEntries(Object.entries(fixtureFx).map(([currency,rate]) => [currency,String(rate)])),source:'local-demo'};
}
