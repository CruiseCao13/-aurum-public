import {z} from 'zod';
import {currencies,isDate,parseAmount} from '../core.ts';
import type {BankRow,EvidenceDocument} from './evidence.ts';
import {calendar} from './documents/layout.ts';

const minor=z.string().regex(/^-?(0|[1-9]\d{0,23})$/);
const count=z.number().int().min(1).max(250);
export const mappingProof=z.discriminatedUnion('grade',[
  z.strictObject({grade:z.literal('format')}),
  z.strictObject({grade:z.literal('totals'),count,debits:minor,credits:minor}),
  z.strictObject({grade:z.literal('balance'),count,opening:minor,closing:minor})
]);
const kind=z.enum(['unknown','income','expense','salary','transfer','interest','dividend','fee','tax']);
const mappedRow=z.strictObject({date:z.string().refine(isDate),amount:minor.refine(value=>value!=='0'&&value!=='-0'),
  description:z.string().max(180),reference:z.string().max(100),transferRef:z.string().max(100).optional(),
  type:kind,balance:minor.optional(),sourceLine:z.number().int().min(1).max(10000)});
export const mappingInput=z.strictObject({account:z.string().startsWith('account/').max(100),
  institution:z.enum(['DBS','POSB','OCBC','Tiger','Moomoo','Other']),currency:z.enum(currencies),
  rows:z.array(mappedRow).min(1).max(250),proof:mappingProof});
export type MappingInput=z.infer<typeof mappingInput>;
export const manualParser='manual-source-v1';

export function assertMapping(rows:Pick<BankRow,'amount'|'observedBalance'>[],proof:z.infer<typeof mappingProof>) {
  if(proof.grade==='format') {
    if(rows.some(row=>row.observedBalance!==undefined)) throw new Error('mapping_balance_required');
    return;
  }
  if(proof.count!==rows.length) throw new Error('statement_reconciliation_failed');
  if(proof.grade==='totals') {
    if(rows.some(row=>row.observedBalance!==undefined)) throw new Error('mapping_balance_required');
    const debit=rows.reduce((sum,row)=>BigInt(row.amount)<0n?sum-BigInt(row.amount):sum,0n);
    const credit=rows.reduce((sum,row)=>BigInt(row.amount)>0n?sum+BigInt(row.amount):sum,0n);
    if(debit!==BigInt(proof.debits)||credit!==BigInt(proof.credits)) throw new Error('statement_reconciliation_failed');
    return;
  }
  let running=BigInt(proof.opening);
  for(const row of rows) {
    running+=BigInt(row.amount);
    if(row.observedBalance!==undefined&&BigInt(row.observedBalance)!==running) throw new Error('statement_reconciliation_failed');
  }
  if(running!==BigInt(proof.closing)) throw new Error('statement_reconciliation_failed');
}

export function manualDocument(doc:EvidenceDocument,mapping:MappingInput):EvidenceDocument {
  if(doc.status!=='unsupported'||doc.report||doc.rows?.length) throw new Error('mapping_requires_original');
  const account=mapping.account.slice(8);
  let running=mapping.proof.grade==='balance'?BigInt(mapping.proof.opening):0n;
  const rows:BankRow[]=mapping.rows.map(row=>{
    const {amount,date,description,reference,balance,transferRef,sourceLine,type}=row;
    running+=BigInt(amount);
    if((['salary','interest','income','dividend'].includes(type)&&BigInt(amount)<0n)||
      (['expense','fee','tax'].includes(type)&&BigInt(amount)>0n)) throw new Error('mapping_invalid');
    return {account,institution:mapping.institution,currency:mapping.currency,amount,posted:date,description,type,
      reference:reference||'manual-'+doc.id.slice(0,39)+'-'+sourceLine,
      referenceKind:reference?undefined:'observed',observedBalance:balance,
      balance:mapping.proof.grade==='balance'?String(running):undefined,transferRef,
      location:{page:1,row:sourceLine,y:0}};
  });
  if(new Set(rows.map(row=>row.reference)).size!==rows.length||new Set(mapping.rows.map(row=>row.sourceLine)).size!==rows.length||
    rows.some((row,index)=>index>0&&rows[index-1].posted>row.posted)) throw new Error('mapping_invalid');
  assertMapping(rows,mapping.proof);
  const p=mapping.proof;
  return {...doc,status:'parsed',parser:manualParser,mappingProof:p,rows,
    ...(p.grade==='balance'?{report:{format:'aurum-balance-v1',institution:mapping.institution,account,currency:mapping.currency,
      from:rows[0].posted,to:rows.at(-1)!.posted,opening:p.opening,closing:p.closing},reportLocator:'manual-opening',statementCheck:{discrepancy:'0',mismatch:[]}}:{})};
}

export function mappedAmount(input:string) {
  const value=input.trim().replace(/^\((.+)\)$/,'-$1');
  if(!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(value)) throw new Error('mapping_invalid');
  return String(parseAmount(value.replace(/^\+/,'').replaceAll(',','')));
}
export function mappedSplitAmount(debit:string,credit:string) {
  const d=debit.trim()?BigInt(mappedAmount(debit)):0n;
  const c=credit.trim()?BigInt(mappedAmount(credit)):0n;
  if(d<0n||c<0n||(d>0n)===(c>0n)) throw new Error('mapping_invalid');
  return String(c-d);
}
export function mappedDate(input:string,order:'printed'|'day-first'|'month-first') {
  const text=input.trim();
  if(order!=='printed') {
    const parts=/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
    if(parts) {
      const [,first,second,year]=parts;
      return calendar(year+'-'+(order==='day-first'?second:first).padStart(2,'0')+'-'+(order==='day-first'?first:second).padStart(2,'0'));
    }
  }
  return calendar(text);
}
