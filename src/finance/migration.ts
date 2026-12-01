import {fixtureFx,convert,type Account,type Entry} from '../core.ts';
import {accountKey, append, balancesOn, emptyBook, reversal, systemAccount, type Book, type JournalAccount, type JournalEvent} from './journal.ts';

const migrationTime = '2026-11-27T00:00:00Z';
export const legacyEventKey = (entry: Entry) => 'legacy/event/'+(entry.link ?? entry.id);
function chart(account: Account): JournalAccount {
  return {id:accountKey(account.id),role:account.kind === 'liability' ? 'liability' : 'asset',currency:account.currency,
    ownership:{registration:[],beneficial:'unknown',ppm:1000000,scope:'included',purpose:'synthetic legacy scope'}};
}
export function importLegacy(book: Book, accounts: Account[], entries: Entry[], recordedAt = migrationTime): Book {
  const chartAccounts = accounts.map(chart);
  const known = new Set(book.accounts.map(item => item.id));
  const legacyAccounts = new Map(accounts.map(item => [item.id,item]));
  const events = new Map(book.events.map(event => [event.id,event]));
  const additions: JournalEvent[] = [];
  const system = new Map<string,JournalAccount>();
  const signed = (account: Account,value: string) => BigInt(value)*(account.kind === 'liability' ? -1n : 1n);
  for (const account of accounts) {
    if (!known.has(accountKey(account.id)) && BigInt(account.opening)) {
      const equity = systemAccount('equity',account.currency,'opening');
      system.set(equity.id,equity);
      const value = signed(account,account.opening);
      additions.push({id:'legacy/opening/'+account.id,kind:'opening',posted:null,recordedAt,sourceKeys:[],
        postings:[{account:accountKey(account.id),units:String(value)},{account:equity.id,units:String(-value)}]});
    }
  }
  const groups = new Map<string,Entry[]>();
  const byEntry = new Map(entries.map(entry => [entry.id,entry]));
  for (const entry of entries) {
    const id = legacyEventKey(entry);
    if (events.has(id)) continue;
    const group = groups.get(id) ?? [];
    group.push(entry);
    groups.set(id,group);
  }
  for (const [id,group] of groups) {
    const [first] = group;
    const account = legacyAccounts.get(first.account)!;
    let event: JournalEvent;
    if (first.reverses) {
      const source = byEntry.get(first.reverses);
      const original = source && events.get(legacyEventKey(source));
      if (!original) throw new Error('invalidReversal');
      event = reversal(original,id,first.date,recordedAt);
    } else {
      const postings = group.map(entry => ({
        account:accountKey(entry.account),units:String(signed(legacyAccounts.get(entry.account)!,entry.amount))
      }));
      const kind = first.kind === 'transfer' && group.some(item => ['receivable','liability'].includes(legacyAccounts.get(item.account)!.kind))
        ? 'loan' : first.kind;
      if (kind !== 'transfer' && kind !== 'loan') {
        const role = kind === 'adjustment' ? 'equity' : kind;
        const category = first.category ?? (role === 'equity' ? 'legacy-balance-update' : 'uncategorized');
        const counterpart = systemAccount(role,account.currency,role+'/'+category);
        system.set(counterpart.id,counterpart);
        postings.push({account:counterpart.id,units:String(-BigInt(postings[0].units))});
      }
      event = {id,kind,posted:first.date,recordedAt,sourceKeys:[],postings,flow:first.link,memo:first.note};
    }
    additions.push(event);
    events.set(id,event);
  }
  return append(book,[...chartAccounts,...system.values()],additions);
}

export function migrateLegacy(accounts: Account[],entries: Entry[]) {
  return importLegacy(emptyBook(),accounts,entries);
}

export function accountBalance(book: Book,account: Account,date?: string) {
  const value = balancesOn(book,date).get(accountKey(account.id)) ?? 0n;
  return account.kind === 'liability' ? -value : value;
}

/** Amount projection used by the legacy manual workflow while its form migrates. */
export function extraDeltas(book:Book, accounts:Account[]): Entry[] {
  const indexed = new Map(accounts.map(account => [accountKey(account.id),account]));
  return book.events.filter(event => !event.id.startsWith('legacy/') && event.posted !== null).flatMap(event =>
    event.postings.flatMap((item,i) => {
      const account = indexed.get(item.account);
      if (!account) return [];
      return [{id:event.id+'/'+i,account:account.id,amount:String(BigInt(item.units)*(account.kind === 'liability' ? -1n : 1n)),
        date:event.posted!,note:event.memo ?? '',kind:'adjustment' as const,source:'manual' as const}];
    }));
}

export function journalMonthlyFlows(book:Book,accounts:Account[],month:string,currency:Account['currency'],fx=fixtureFx) {
  const chart = new Map(book.accounts.map(account => [account.id,account]));
  const investments = new Set(accounts.filter(account => account.kind === 'investment').map(account => accountKey(account.id)));
  const byId = new Map(book.events.map(event => [event.id,event]));
  let income = 0n, expense = 0n, investment = 0n;
  const missing=new Set<Account['currency']>();
  for (const event of book.events) {
    if (!event.posted?.startsWith(month)) continue;
    const original = event.reverses ? byId.get(event.reverses) : event;
    if (original?.kind === 'exchange' || original?.kind === 'trade') continue;
    const invested = event.postings.some(line => investments.has(line.account));
    for (const line of event.postings) {
      const account = chart.get(line.account)!;
      if (account.role !== 'income' && account.role !== 'expense') continue;
      const value = convert(-BigInt(line.units),account.currency,currency,fx);
      if (value === null) {missing.add(account.currency);continue;}
      if (invested || line.account.endsWith('/income/dividend')) investment += value;
      else if (account.role === 'income') income += value;
      else expense += value;
    }
  }
  return {income,expense,investment,missing:[...missing]};
}
