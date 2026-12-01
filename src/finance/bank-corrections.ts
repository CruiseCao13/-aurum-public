import {z} from 'zod';
import {isDate} from '../core.ts';
import {rowLocator,type EvidenceDocument} from './evidence.ts';
import {cleanStatement} from './history.ts';

const units=z.string().regex(/^-?(0|[1-9]\d{0,23})$/);
export const bankEdits=z.array(z.strictObject({
  row:z.string().regex(/^P\d+:R\d+$/),date:z.string().refine(isDate),amount:units.refine(text=>BigInt(text)!==0n),balance:units
})).min(1).max(64);
export const bankAudit=z.array(bankEdits.element.extend({
  previous:z.strictObject({date:z.string().refine(isDate),amount:units,balance:units.optional()})
})).max(64);
export type BankEdits=z.infer<typeof bankEdits>;

export function correctBankRows(doc:EvidenceDocument,edits:BankEdits) {
  const changes=new Map(edits.map(edit=>[edit.row,edit]));
  if(changes.size!==edits.length||!doc.report||!doc.rows||doc.extraction||doc.brokerage||
    !['dbs-posb-text-v1','sg-bank-columns-v2'].includes(doc.parser)) throw new Error('bank_correction_invalid');
  const {opening,closing,from,to}=doc.report;
  let running=BigInt(opening);
  const audit:NonNullable<EvidenceDocument['bankCorrections']>=[];
  const mismatch:string[]=[];
  const rows=doc.rows.map((row,index)=>{
    const location=rowLocator(row,index),edit=changes.get(location);
    if(edit&&(edit.date<from||edit.date>to)) throw new Error('bank_correction_invalid');
    const delta=edit?.amount??row.amount;
    const observed=edit?.balance??row.observedBalance;
    running+=BigInt(delta);
    if(observed!==undefined&&BigInt(observed)!==running) mismatch.push(location);
    if(edit) {
      changes.delete(location);
      audit.push({...edit,previous:{date:row.posted,amount:row.amount,balance:row.observedBalance}});
      return {...row,amount:delta,observedBalance:observed,balance:String(running),posted:edit.date,
        booking:row.posted===edit.date?row.booking:{date:edit.date},
        type:(BigInt(row.amount)<0n)!==(BigInt(delta)<0n)?'unknown' as const:row.type};
    }
    return {...row,balance:String(running)};
  });
  const corrected={...doc,rows,statementCheck:{discrepancy:String(BigInt(closing)-running),mismatch},bankCorrections:audit};
  if(changes.size||!cleanStatement(corrected)||rows.some((row,index)=>index>0&&row.posted<rows[index-1].posted))
    throw new Error('bank_correction_unreconciled');
  return corrected;
}
