import {z} from 'zod';
import {currencies,isDate} from '../core.ts';
import {chartAccount,eventSchema,type JournalAccount,type JournalEvent} from './journal.ts';

export const commandLimit=128;
export const pageLimit=128;
export const day=z.string().refine(isDate);
export const eventId=z.string().min(1).max(400);
export const decimalUnits=z.string().regex(/^(0|-?[1-9]\d{0,47})$/);
export const commandSchema=z.strictObject({
  accounts:z.array(chartAccount).max(commandLimit),
  events:z.array(eventSchema.extend({postings:eventSchema.shape.postings.max(16),sourceKeys:eventSchema.shape.sourceKeys.max(16)})).max(commandLimit)
}).refine(command=>command.accounts.length+command.events.length>0);
export type LedgerCommand=z.infer<typeof commandSchema>;
export type FlowKind='income'|'expense'|'investment';
export type MonthlyTotal={month:string;currency:typeof currencies[number];kind:FlowKind;units:string};
export type LedgerView={revision:number;sequence:number;emptyAfterReset?:true;chart:JournalAccount[];balances:Array<{account:string;units:string}>;monthly:MonthlyTotal[]};
export type LedgerPage={through:number;next:number|null;events:Array<{seq:number;event:JournalEvent}>};

export interface LedgerPort {
  overview(month:string):Promise<LedgerView>;
  activity(input:{before?:number;through?:number;account?:string;limit?:number}):Promise<LedgerPage>;
  append(command:LedgerCommand,revision:number,idempotencyKey:string):Promise<{revision:number;replayed:boolean}>;
}
