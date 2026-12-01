import {accountKey,exactDecimal,roundRatio,type Book} from './journal.ts';
import type {BankRow} from './evidence.ts';

export interface TransferPlan<T> {
  sent:T[];
  received:T[];
  from:BankRow['currency'];
  to:BankRow['currency'];
  sentAmount:bigint;
  receivedAmount:bigint;
  lastSend:string;
  fx?:NonNullable<BankRow['fx']>;
}

export function planTransfers<T extends {row:BankRow}>(rows:T[],book:Book):TransferPlan<T>[] {
  const chart=new Map(book.accounts.map(account => [account.id,account]));
  const groups=new Map<string,T[]>();
  for (const item of rows) {
    if (item.row.type !== 'transfer' || !item.row.transferRef) continue;
    const members=groups.get(item.row.transferRef) ?? [];
    members.push(item);
    groups.set(item.row.transferRef,members);
  }
  const plans:TransferPlan<T>[]=[];
  for (const members of groups.values()) {
    const sent=members.filter(item => BigInt(item.row.amount) < 0n);
    const received=members.filter(item => BigInt(item.row.amount) > 0n);
    if (!sent.length || !received.length || (sent.length > 1 && received.length > 1)) continue;
    const out=sent[0].row;
    const incoming=received[0].row;
    if (out.account === incoming.account) continue;
    const legOk = (leg:BankRow,base:BankRow,other:BankRow) =>
      leg.account === base.account && leg.currency === base.currency &&
      (leg.counterparty === other.account||!leg.counterparty&&sent.length===1&&received.length===1&&!!leg.transferRef&&leg.transferRef.length>=6&&/\d/.test(leg.transferRef));
    if (!sent.every(item => legOk(item.row,out,incoming)) || !received.every(item => legOk(item.row,incoming,out))) continue;
    if (!members.every(({row}) => {
      const account=chart.get(accountKey(row.account));
      return account?.role === 'asset' && account.currency === row.currency && account.ownership?.scope === 'included' &&
        account.ownership.ppm === 1000000 && account.ownership.beneficial !== 'custodial';
    })) continue;
    const sends=sent.map(item => item.row.posted).sort();
    const receipts=received.map(item => item.row.posted).sort();
    const lastSend=sends.at(-1)!;
    if (lastSend > receipts[0] || Date.parse(receipts.at(-1)!)-Date.parse(sends[0]) > 10*86400000) continue;
    const sentAmount=sent.reduce((total,item) => total-BigInt(item.row.amount),0n);
    const receivedAmount=received.reduce((total,item) => total+BigInt(item.row.amount),0n);
    const fx=out.fx;
    if (out.currency === incoming.currency) {
      if (sentAmount !== receivedAmount || members.some(item => item.row.fx)) continue;
    } else {
      if (!fx || sent.length !== 1 || received.some(item => item.row.fx)) continue;
      const ratio=exactDecimal(fx.rate);
      if (roundRatio(sentAmount*ratio.coefficient,ratio.scale) !== receivedAmount) continue;
    }
    plans.push({sent,received,from:out.currency,to:incoming.currency,sentAmount,receivedAmount,lastSend,fx});
  }
  return plans;
}
