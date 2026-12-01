import type {Currency} from '../core.ts';
import {balancesOn, exactDecimal, roundRatio, systemAccount, type Book, type JournalAccount, type JournalEvent} from './journal.ts';

export interface Batch {accounts: JournalAccount[]; events: JournalEvent[]}
export type Header = Pick<JournalEvent,'id'|'recordedAt'|'sourceKeys'|'dates'|'memo'> & {posted:string};
type Movement = 'send' | 'receive' | 'refund';

export function pair(header: Header,kind: JournalEvent['kind'],debit: JournalAccount,credit: JournalAccount,amount: bigint): JournalEvent {
  if (debit.currency !== credit.currency || amount <= 0n) throw new Error('invalidAmount');
  return {...header,kind,postings:[{account:debit.id,units:String(amount)},{account:credit.id,units:String(-amount)}]};
}

export function movement(header: Header, kind: Movement, account: JournalAccount, flow: string, amount: bigint, fee = 0n): Batch {
  if (account.role !== 'asset' || fee < 0n || (fee && kind !== 'send')) throw new Error('invalidTransfer');
  const transit = systemAccount('transit',account.currency,'transit/'+flow);
  const event = {...pair(header,kind,kind === 'send' ? transit : account,kind === 'send' ? account : transit,amount),flow};
  if (!fee) return {accounts:[transit],events:[event]};
  const expense = systemAccount('expense',account.currency,'remittance-fees');
  return {accounts:[transit,expense],events:[event,pair({...header,id:header.id+'/fee',sourceKeys:[]},'expense',expense,account,fee)]};
}

export function exchange(header: Header, flow: string, from: Currency, to: Currency, sent: bigint, received: bigint,
  rate: string, source: string, bookProceeds?: bigint): Batch {
  const ratio = exactDecimal(rate);
  if (from === to || sent <= 0n || received <= 0n ||
    (bookProceeds !== undefined && bookProceeds <= 0n) ||
    roundRatio(sent*ratio.coefficient,ratio.scale) !== received) throw new Error('invalidRate');
  const debit = systemAccount('transit',to,'transit/'+flow);
  const credit = systemAccount('transit',from,'transit/'+flow);
  const fromClearing = systemAccount('exchange',from);
  const toClearing = systemAccount('exchange',to);
  const difference = received-(bookProceeds ?? received);
  const accounts = [debit,credit,fromClearing,toClearing];
  const postings = [
    {account:credit.id,units:String(-sent)}, {account:fromClearing.id,units:String(sent)},
    {account:debit.id,units:String(received)}, {account:toClearing.id,units:String(-(bookProceeds ?? received))}
  ];
  if (difference) {
    const variance = systemAccount(difference > 0n ? 'income' : 'expense',to,'exchange-variance/'+(difference > 0n ? 'gain' : 'loss'));
    accounts.push(variance);
    postings.push({account:variance.id,units:String(-difference)});
  }
  return {accounts,events:[{...header,kind:'exchange',flow,postings,
    fx:{from,to,sent:String(sent),received:String(received),rate,source,rateKind:'execution',bookProceeds:bookProceeds?.toString()}}]};
}

export function securityTrade(header: Header,cash: JournalAccount,position: JournalAccount,side:'buy'|'sell',
  symbol: string,quantity: string,unitPrice: string,costBasis?: bigint): Batch {
  const size = exactDecimal(quantity);
  const price = exactDecimal(unitPrice);
  const proceeds = roundRatio(size.coefficient*price.coefficient*100n,size.scale*price.scale);
  if (cash.id === position.id || cash.role !== 'asset' || position.role !== 'asset' || proceeds <= 0n ||
    (side === 'sell' && (costBasis === undefined || costBasis <= 0n))) throw new Error('invalidTrade');
  const amount = side === 'buy' ? proceeds : costBasis!;
  const event = {...pair(header,'trade',side === 'buy' ? position : cash,side === 'buy' ? cash : position,amount),
    trade:{side,symbol,quantity,unitPrice}};
  if (side === 'buy' || amount === proceeds) return {accounts:[],events:[event]};
  const delta = proceeds-amount;
  const gain = systemAccount(delta > 0n ? 'income' : 'expense',cash.currency,delta > 0n ? 'trade-gain' : 'trade-loss');
  return {accounts:[gain],events:[{...event,postings:[
    {account:cash.id,units:String(proceeds)}, {account:position.id,units:String(-amount)}, {account:gain.id,units:String(-delta)}
  ]}]};
}

export function movementEdges(book: Book,flow: string) {
  return book.events.filter(event => event.flow === flow).map(event => ({
    id:event.id, kind:event.kind,posted:event.posted,legs:event.postings,fx:event.fx,reverses:event.reverses
  }));
}

export type RateQuote = {from:Currency;to:Currency;asOf:string;source:string;type:'historical'|'market'|'confirmed'} &
  ({ratio:string} | {numerator:bigint;denominator:bigint});
export interface RateProvider {quote(from:Currency,to:Currency,date:string):RateQuote | undefined;}
export function valueOn(book: Book,date:string,currency:Currency,fx:RateProvider,balances = balancesOn(book,date)) {
  const issues = new Set<string>();
  let known = 0n;
  for (const account of book.accounts) {
    if (account.ownership?.scope === 'excluded' || account.componentOf) continue;
    const original = balances.get(account.id)!;
    if (!original) continue;
    if (account.role === 'suspense') {issues.add('suspense:'+account.id);continue;}
    if (!['asset','liability','transit'].includes(account.role)) continue;
    const share = account.ownership ? account.ownership.ppm : null;
    if (share === null && account.role !== 'transit') {issues.add('ownership:'+account.id);continue;}
    const amount = roundRatio(original*BigInt(share ?? 1000000),1000000n);
    if (account.currency === currency) {known += amount;continue;}
    const quote = fx.quote(account.currency,currency,date);
    if (!quote || quote.from !== account.currency || quote.to !== currency || quote.asOf !== date) {
      issues.add('fx:'+account.currency);continue;
    }
    const ratio = 'ratio' in quote ? exactDecimal(quote.ratio) : {coefficient:quote.numerator,scale:quote.denominator};
    if (ratio.coefficient <= 0n || ratio.scale <= 0n) {issues.add('fx:'+account.currency);continue;}
    known += roundRatio(amount*ratio.coefficient,ratio.scale);
  }
  return {known,total:issues.size ? null : known,issues:[...issues]};
}
