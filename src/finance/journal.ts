import {z} from 'zod';
import {currencies, isDate, type Currency} from '../core.ts';

const key = z.string().min(1).max(400);
const day = z.string().refine(isDate);
const stamp = z.iso.datetime({offset:true});
const units = z.string().regex(/^-?[1-9]\d{0,29}$/);
const currency = z.enum(currencies);
export const moment = z.union([
  z.strictObject({date:day}),
  z.strictObject({date:day, instant:stamp, zone:key})
]);
export const accountKinds=['bank','cash','investment','savings','receivable','liability','other'] as const;
export const accountProfile=z.strictObject({
  kind:z.enum(accountKinds),institution:z.string().trim().min(1).max(80).optional(),archived:z.boolean().optional(),deletedAt:z.iso.datetime().optional()
});
export type AccountKind=typeof accountKinds[number];
export const chartAccount = z.strictObject({
  id:key, label:z.string().trim().min(1).max(80).optional(), currency, role:z.enum(['asset','liability','income','expense','equity','transit','exchange','suspense']),
  ownership:z.strictObject({
    registration:z.array(key), beneficial:z.enum(['personal','joint','custodial','unknown']),
    ppm:z.number().int().min(0).max(1000000).nullable(), scope:z.enum(['included','excluded']), purpose:key
  }).optional(),
  componentOf:key.optional(),profile:accountProfile.optional(),security:z.strictObject({symbol:key,wallet:key}).optional()
});
const posting = z.strictObject({account:key, units});
const kinds = ['opening','income','expense','transfer','send','receive','refund','loan','trade','exchange','adjustment','unknown','classify','reversal'] as const;
export const decimal = z.string().regex(/^(0|[1-9]\d{0,19})(\.\d{1,16})?$/);
export const eventSchema = z.strictObject({
  id:key, kind:z.enum(kinds), posted:day.nullable(), recordedAt:stamp,
  dates:z.strictObject({activity:moment.optional(),booking:moment.optional(),value:moment.optional(),settled:moment.optional()}).optional(),
  sourceKeys:z.array(key), postings:z.array(posting).min(2), flow:key.optional(),
  reverses:key.optional(), revises:key.optional(),
  memo:z.string().max(400).optional(),
  fx:z.strictObject({from:currency,to:currency,sent:units,received:units,rate:decimal,source:key,
    bookProceeds:units.optional(),rateKind:z.literal('execution')}).optional(),
  trade:z.strictObject({side:z.enum(['buy','sell']),symbol:key,quantity:decimal,unitPrice:decimal}).optional()
});
export const bookSchema = z.strictObject({version:z.literal(2), accounts:z.array(chartAccount), events:z.array(eventSchema)});
export type JournalAccount = z.infer<typeof chartAccount>;
export type JournalEvent = z.infer<typeof eventSchema>;
export type Book = z.infer<typeof bookSchema>;
export type Moment = z.infer<typeof moment>;

export function momentInstant(value?:Moment) {
  return value&&'instant' in value?value.instant:undefined;
}

export const accountKey = (id: string) => 'account/'+id;
export function systemAccount(role: JournalAccount['role'], currency: Currency, name: string = role): JournalAccount {
  return {id:`system/${currency}/${name}`,role,currency};
}
export function emptyBook(): Book {return {version:2,accounts:[],events:[]};}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([,item]) => item !== undefined)
      .sort(([a],[b]) => a < b ? -1 : a === b ? 0 : 1).map(([key,item]) => [key,stable(item)]));
  }
  return value;
}
function same(a: unknown,b: unknown) {return JSON.stringify(stable(a)) === JSON.stringify(stable(b));}

export function balancesOn(book: Book, date?: string) {
  const result = new Map(book.accounts.map(account => [account.id,0n]));
  for (const event of book.events) {
    if (date && event.posted !== null && event.posted > date) continue;
    for (const line of event.postings) result.set(line.account,(result.get(line.account) ?? 0n)+BigInt(line.units));
  }
  return result;
}

export function append(book: Book, accounts: JournalAccount[], events: JournalEvent[], checkTransit = true): Book {
  const chart = new Map(book.accounts.map(account => [account.id,account]));
  for (const raw of accounts) {
    const account = chartAccount.parse(raw);
    const prior = chart.get(account.id);
    if (prior && !same(prior,account)) throw new Error('accountConflict');
    if (!prior) chart.set(account.id,account);
  }
  for (const account of chart.values()) {
    if (account.componentOf) {
      const parent = chart.get(account.componentOf);
      if (!parent || parent.role !== 'asset' || parent.componentOf || account.role !== 'asset') throw new Error('invalidComponent');
    }
  }
  const next = [...book.events];
  const byId = new Map(next.map(event => [event.id,event]));
  const sources = new Set(next.flatMap(event => event.sourceKeys));
  const reversed = new Set(next.flatMap(event => event.reverses ? [event.reverses] : []));
  for (const raw of events) {
    const event = eventSchema.parse(stable(raw));
    const prior = byId.get(event.id);
    if (prior) {
      if (!same(prior,event)) throw new Error('eventConflict');
      continue;
    }
    if ((event.posted === null && event.kind !== 'opening') ||
      (event.kind === 'reversal') !== Boolean(event.reverses) ||
      new Set(event.sourceKeys).size !== event.sourceKeys.length ||
      event.sourceKeys.some(source => sources.has(source))) throw new Error('invalidEvent');
    if (event.revises && (!byId.has(event.revises) || !reversed.has(event.revises))) throw new Error('invalidCorrection');
    if (event.reverses) {
      const original = byId.get(event.reverses);
      if (!original || original.reverses || reversed.has(original.id) ||
        (original.posted && event.posted! < original.posted) ||
        !same(event.postings,original.postings.map(line => ({...line,units:String(-BigInt(line.units))})))) {
        throw new Error('invalidReversal');
      }
      reversed.add(original.id);
    }
    const totals = new Map<Currency,bigint>();
    const roles = new Set<JournalAccount['role']>();
    const lineAccounts = new Set<string>();
    for (const line of event.postings) {
      const account = chart.get(line.account);
      if (!account) throw new Error('missingAccount');
      const value = BigInt(line.units);
      if (lineAccounts.has(line.account)) throw new Error('duplicatePosting');
      lineAccounts.add(line.account);
      roles.add(account.role);
      totals.set(account.currency,(totals.get(account.currency) ?? 0n)+value);
    }
    if ([...totals.values()].some(total => total !== 0n)) throw new Error('unbalancedJournal');
    if (event.kind === 'unknown' && (!roles.has('suspense') || roles.has('income') || roles.has('expense'))) throw new Error('invalidSuspense');
    if (event.kind === 'opening' && !roles.has('equity')) throw new Error('invalidOpening');
    if ((event.kind === 'income' && !roles.has('income')) || (event.kind === 'expense' && !roles.has('expense'))) throw new Error('invalidClassification');
    if (event.kind === 'transfer' && (totals.size !== 1 || [...roles].some(role => role !== 'asset' && role !== 'liability'))) throw new Error('invalidTransfer');
    if (event.kind === 'exchange') {
      const fx = event.fx;
      if (!fx || !event.flow || fx.from === fx.to || BigInt(fx.sent) <= 0n || BigInt(fx.received) <= 0n ||
        exactDecimal(fx.rate).coefficient <= 0n || totals.size !== 2 || !totals.has(fx.from) || !totals.has(fx.to) ||
        !roles.has('exchange') || !roles.has('transit')) throw new Error('invalidExchange');
    }
    for (const source of event.sourceKeys) sources.add(source);
    byId.set(event.id,event);
    next.push(event);
  }
  const result = {version:2 as const,accounts:[...chart.values()],events:next};
  if (!checkTransit) return result;
  const transit = new Set(result.accounts.filter(account => account.role === 'transit').map(account => account.id));
  const movements = new Map<string,Map<string,bigint>>();
  for (const event of next) {
    for (const line of event.postings) {
      if (!transit.has(line.account)) continue;
      const byDate = movements.get(line.account) ?? new Map<string,bigint>();
      const date = event.posted ?? '';
      byDate.set(date,(byDate.get(date) ?? 0n)+BigInt(line.units));
      movements.set(line.account,byDate);
    }
  }
  for (const byDate of movements.values()) {
    let balance = 0n;
    for (const date of [...byDate.keys()].sort()) {
      balance += byDate.get(date)!;
      if (balance < 0n) throw new Error('unfundedTransit');
    }
  }
  return result;
}

export function restoreBook(raw: unknown): Book {
  const parsed = bookSchema.parse(raw);
  if (new Set(parsed.accounts.map(account => account.id)).size !== parsed.accounts.length ||
    new Set(parsed.events.map(event => event.id)).size !== parsed.events.length) throw new Error('duplicateJournalRecord');
  return append(emptyBook(),parsed.accounts,parsed.events);
}

export function reversal(original: JournalEvent,id: string,posted: string,recordedAt: string): JournalEvent {
  return {id,kind:'reversal',posted,recordedAt,sourceKeys:[],flow:original.flow,reverses:original.id,
    postings:original.postings.map(line => ({...line,units:String(-BigInt(line.units))}))};
}

export function exactDecimal(value: string) {
  const [integer, fraction = ''] = decimal.parse(value).split('.');
  return {coefficient:BigInt(integer+fraction), scale:10n ** BigInt(fraction.length)};
}

export function roundRatio(numerator: bigint, denominator: bigint) {
  if (denominator <= 0n) throw new Error('invalidRate');
  const abs = numerator < 0n ? -numerator : numerator;
  return (numerator < 0n ? -1n : 1n)*((abs*2n+denominator)/(denominator*2n));
}
