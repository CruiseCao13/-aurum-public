export const currencies = ['SGD', 'USD', 'CNY'] as const;
export type Currency = typeof currencies[number];
export const kinds = ['bank', 'cash', 'investment', 'receivable', 'liability'] as const;
export type Kind = typeof kinds[number];
export interface Account {
  id: string;
  name: string;
  kind: Kind;
  currency: Currency;
  opening: string;
  due?: string;
  archived?: boolean;
}
export const incomeCategories = ['salary','overtime','allowance','bonus','dividend','otherIncome'] as const;
export const expenseCategories = ['housing','living','transport','investmentFee','otherExpense'] as const;
export type Category = typeof incomeCategories[number] | typeof expenseCategories[number];
export interface Entry {
  id: string;
  account: string;
  amount: string;
  note: string;
  date: string;
  kind: 'income' | 'expense' | 'transfer' | 'adjustment';
  source: 'manual' | 'fixture' | 'csv';
  category?: Category;
  reverses?: string;
  link?: string;
}
export interface Snapshot {
  date: string;
  balances: Array<Pick<Account, 'currency' | 'kind' | 'opening'>>;
  fx: Fx;
  contributions: string;
  market: string;
}
export type Fx = Partial<Record<Currency, bigint>>;
export const fixtureFx: Fx = { SGD: 1000000n, USD: 1340000n, CNY: 185000n };
export const asOf = '2026-11-26';
export function singaporeDate(now = new Date()) {
  return new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Singapore', dateStyle: 'short'}).format(now);
}

export function parseAmount(input: string): bigint {
  const value = input.trim();
  if (!/^-?\d{1,10}(\.\d{1,2})?$/.test(value)) throw new Error('invalidAmount');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  return (value.startsWith('-') ? -1n : 1n) * (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0')));
}
export function asDecimal(minor: bigint): string {
  const abs = minor < 0n ? -minor : minor;
  return (minor < 0n ? '-' : '') + abs / 100n + '.' + String(abs % 100n).padStart(2, '0');
}
export function convert(minor: bigint, from: Currency, to: Currency, fx = fixtureFx): bigint | null {
  if (from === to) return minor;
  const a = fx[from];
  const b = fx[to];
  if (!a || !b || a < 0n || b < 0n) return null;
  const numerator = minor * a;
  const abs = numerator < 0n ? -numerator : numerator;
  return (numerator < 0n ? -1n : 1n) * ((abs * 2n + b) / (b * 2n));
}
export function balance(account: Account, entries: Entry[]): bigint {
  return entries.reduce((total, entry) => entry.account === account.id ? total + BigInt(entry.amount) : total, BigInt(account.opening));
}
export function valuation(accounts: Snapshot['balances'], currency: Currency, fx = fixtureFx) {
  let total = 0n;
  const missing = new Set<Currency>();
  for (const account of accounts) {
    const value = convert(BigInt(account.opening), account.currency, currency, fx);
    if (value === null) missing.add(account.currency);
    else total += account.kind === 'liability' ? -value : value;
  }
  return {total, missing: [...missing]};
}
export function transfer(id: string, from: Account, to: Account, amount: bigint, date: string, note: string): Entry[] {
  if (from.id === to.id || from.currency !== to.currency || amount <= 0n ||
    [from, to].some(account => account.archived || !['bank', 'cash'].includes(account.kind))) {
    throw new Error('invalidTransfer');
  }
  const legs = [[from.id, -amount], [to.id, amount]] as const;
  return legs.map(([account, value], index) => ({
    id: id + '-' + index, account, amount: String(value), date, note,
    source: 'manual', kind: 'transfer', link: id
  }));
}
export function effectiveEntries(entries: Entry[]) {
  const reversed = new Set(entries.flatMap(existing => existing.reverses ?? []));
  return entries.filter(existing => !existing.reverses && !reversed.has(existing.id));
}
export function sameEntry(first: Entry, second: Entry) {
  return first.account === second.account && first.date === second.date &&
    first.amount === second.amount && first.kind === second.kind &&
    (first.category === second.category || !first.category || !second.category) &&
    first.note.trim().toLowerCase() === second.note.trim().toLowerCase();
}
export function duplicate(entries: Entry[], entry: Entry) {
  return effectiveEntries(entries).some(existing => sameEntry(existing,entry));
}

export function isDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0,10) === value;
}
