import {z} from 'zod';
import {accounts, entries} from './fixtures.ts';
import {currencies, expenseCategories, incomeCategories, isDate, kinds} from './core.ts';
import type {Account, Entry} from './core.ts';
import {bookSchema,emptyBook,restoreBook} from './finance/journal.ts';
import {evidenceSchema,validateEvidence} from './finance/evidence.ts';
import {migrateLegacy} from './finance/migration.ts';
import type {SavedSnapshot} from './ledger.ts';

export const storageKey = 'aurum.v1';
export const maxBackupSize = 2 * 1024 * 1024;
export type Theme = 'system' | 'light' | 'dark' | 'aurum';
export type Language = 'system' | 'en' | 'zh';

const id = z.string().min(1).max(100);
const minor = z.string().regex(/^-?(0|[1-9]\d{0,23})$/);
const rate = z.string().regex(/^[1-9]\d{0,17}$/);
const day = z.string().refine(isDate);
const currency = z.enum(currencies);
const kind = z.enum(kinds);
const account = z.strictObject({
  id,name:z.string().trim().min(1).max(48),kind,currency,opening:minor,due:day.optional(),archived:z.boolean().optional()
}) satisfies z.ZodType<Account>;
const entry = z.strictObject({
  id,account:id,amount:minor,note:z.string().max(120),date:day,
  kind:z.enum(['income','expense','transfer','adjustment']),source:z.enum(['manual','fixture','csv']),
  category:z.enum([...incomeCategories,...expenseCategories]).optional(),link:id.optional(),reverses:id.optional()
}) satisfies z.ZodType<Entry>;
const snapshot = z.strictObject({
  id,date:day,recordedAt:z.iso.datetime(),source:z.enum(['local-demo','private-ledger']),
  balances:z.array(z.strictObject({account:id,currency,kind,opening:minor})),
  fx:z.strictObject({SGD:rate.optional(),USD:rate.optional(),CNY:rate.optional()})
}) satisfies z.ZodType<SavedSnapshot>;
export const stateSchema = z.strictObject({
  schema:z.literal(1),
  journal:bookSchema.optional(),
  evidence:evidenceSchema.optional(),
  prefs:z.strictObject({
    theme:z.enum(['system','light','dark','aurum']),language:z.enum(['system','en','zh']),currency,privacy:z.boolean()
  }),
  accounts:z.array(account),
  entries:z.array(entry),
  history:z.array(z.strictObject({
    at:z.iso.datetime(),action:z.enum(['save','archive','post','undo','snapshot']),id,
    before:z.union([account,z.array(entry)]).optional()
  })),
  feedback:z.array(z.string().max(500)),
  snapshots:z.array(snapshot).default([])
});

export type State = z.infer<typeof stateSchema>;
export type StoragePort = Pick<Storage, 'getItem' | 'setItem'>;
export function emptyState():State {
  return {schema:1,prefs:{theme:'system',language:'system',currency:'SGD',privacy:false},
    accounts:[],entries:[],journal:emptyBook(),history:[],feedback:[],snapshots:[]};
}
export function initial(): State {
  return {schema:1,prefs:{theme:'system',language:'system',currency:'SGD',privacy:false},accounts,entries,history:[],feedback:[],snapshots:[]};
}
export function parseBackup(raw: string): State {
  if (raw.length > maxBackupSize || new TextEncoder().encode(raw).byteLength > maxBackupSize) throw new Error('unreadable');
  try {
    const data = stateSchema.parse(JSON.parse(raw));
    const accountsById = new Map(data.accounts.map(item => [item.id,item]));
    const posted = new Map<string,Entry>();
    const reversed = new Set<string>();
    const links = new Map<string,Entry[]>();
    const balances = new Map(data.accounts.map(item => [item.id,BigInt(item.opening)]));
    if (accountsById.size !== data.accounts.length || new Set(data.snapshots.map(item => item.id)).size !== data.snapshots.length) throw new Error();
    for (const item of data.entries) {
      const prior = item.reverses && posted.get(item.reverses);
      if (posted.has(item.id) || !accountsById.has(item.account) || BigInt(item.amount) === 0n ||
        (item.kind === 'transfer') !== Boolean(item.link) ||
        (item.reverses && (!prior || prior.reverses || reversed.has(prior.id) || prior.account !== item.account ||
          prior.kind !== item.kind || prior.date !== item.date || BigInt(prior.amount) !== -BigInt(item.amount)))) throw new Error();
      if (prior) reversed.add(prior.id);
      posted.set(item.id,item);
      if (item.link) {
        const legs = links.get(item.link) ?? [];
        legs.push(item);
        links.set(item.link,legs);
      }
      balances.set(item.account,balances.get(item.account)! + BigInt(item.amount));
    }
    for (const legs of links.values()) {
      const equity = (leg: Entry) => BigInt(leg.amount)*(accountsById.get(leg.account)!.kind === 'liability' ? -1n : 1n);
      if (legs.length !== 2 || legs[0].account === legs[1].account || legs[0].date !== legs[1].date ||
        accountsById.get(legs[0].account)!.currency !== accountsById.get(legs[1].account)!.currency ||
        equity(legs[0])+equity(legs[1]) !== 0n) throw new Error();
    }
    if (data.accounts.some(item => ['receivable','liability'].includes(item.kind) && balances.get(item.id)! < 0n)) throw new Error();
    for (const record of data.snapshots) {
      if (new Set(record.balances.map(item => item.account)).size !== record.balances.length ||
        record.balances.some(item => !accountsById.has(item.account))) throw new Error();
    }
    if (data.journal) {
      const restored = restoreBook(data.journal);
      const expected = migrateLegacy(data.accounts,data.entries);
      const current = new Map(restored.events.filter(event => event.id.startsWith('legacy/')).map(event => [event.id,event]));
      if (current.size !== expected.events.length || expected.events.some(event => {
        const actual = current.get(event.id);
        return !actual || actual.kind !== event.kind || actual.posted !== event.posted ||
          actual.reverses !== event.reverses || JSON.stringify(actual.postings) !== JSON.stringify(event.postings);
      })) throw new Error();
      data.journal = restored;
      if (data.evidence) data.evidence = validateEvidence(data.evidence,restored);
    }
    if (data.evidence && !data.journal) throw new Error();
    return data;
  } catch {
    throw new Error('unreadable');
  }
}
export function load(storage: StoragePort): State {
  const raw = storage.getItem(storageKey);
  return raw === null ? initial() : parseBackup(raw);
}
export function save(storage: StoragePort, state: State) {
  const raw = JSON.stringify(state);
  if (raw.length > maxBackupSize || new TextEncoder().encode(raw).byteLength > maxBackupSize) throw new Error('unreadable');
  storage.setItem(storageKey,raw);
  return raw;
}
