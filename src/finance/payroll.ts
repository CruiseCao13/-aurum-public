import {z} from 'zod';
import {currencies} from '../core.ts';
import {decimal,moment,type JournalAccount} from './journal.ts';
import {pair,type Batch,type Header} from './operations.ts';
import {systemAccount} from './journal.ts';

export const payroll = z.strictObject({
  id:z.string().min(1).max(100), currency:z.enum(currencies), paidOn:moment, bankReference:z.string().min(1).max(100),
  gross:z.string().regex(/^\d{1,20}$/), net:z.string().regex(/^\d{1,20}$/),
  lines:z.array(z.strictObject({
    type:z.enum(['base','fixedAllowance','overtime','offDayOvertime','restDay','shift','splitShift','allowance','bonus','thirteenth','arrears','deduction']),
    workMonth:z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), worked:moment.optional(),
    hours:decimal.optional(), multiplier:decimal.optional(), rate:decimal.optional(), calculated:decimal.optional(),
    paid:z.string().regex(/^\d{1,20}$/)
  })).min(1).max(250)
});
export type Payroll = z.infer<typeof payroll>;
export function payrollTotals(slip: Payroll) {
  const workMonths = new Map<string,bigint>();
  let gross = 0n, deductions = 0n;
  for (const line of slip.lines) {
    const value = BigInt(line.paid);
    if (line.type === 'deduction') deductions += value;
    else gross += value;
    workMonths.set(line.workMonth,(workMonths.get(line.workMonth) ?? 0n)+(line.type === 'deduction' ? -value : value));
  }
  const net = gross-deductions;
  if (net <= 0n || gross !== BigInt(slip.gross) || net !== BigInt(slip.net)) throw new Error('invalidPayroll');
  return {gross,net,workMonths,paidMonth:slip.paidOn.date.slice(0,7)};
}

export function recordPayroll(header:Header,account:JournalAccount,slip:Payroll): Batch {
  const {net} = payrollTotals(slip);
  if (account.currency !== slip.currency || account.role !== 'asset') throw new Error('invalidPayroll');
  const income = systemAccount('income',account.currency,'salary');
  return {accounts:[income],events:[pair({...header,dates:{...header.dates,activity:slip.paidOn}},'income',account,income,net)]};
}
