import Papa from 'papaparse';
import {parseAmount,type Account,type Entry} from './core.ts';
import {assertPosting,draftEntries} from './ledger.ts';

const columns = ['date','account_id','type','amount','note','category'];
export const maxCsvSize = 256 * 1024;
export function parseStatement(text: string, accounts: Account[], existing: Entry[], today: string, newId: () => string): Entry[] {
  const {data,errors} = Papa.parse<string[]>(text,{delimiter:',',skipEmptyLines:'greedy'});
  const header = data.shift();
  if (errors.length || !header || header.length !== columns.length || header.some((name,index) => name !== columns[index]) || data.length < 1 || data.length > 250) {
    throw new Error('invalidCsv');
  }
  const entries = data.flatMap(row => {
    const [date,account,type,raw,note,category] = row;
    if (row.length !== columns.length || (type !== 'income' && type !== 'expense')) throw new Error('invalidCsv');
    return draftEntries(accounts,existing,{id:newId(),type,account,amount:parseAmount(raw),note,date,category,source:'csv'},today);
  });
  assertPosting(accounts,existing,entries);
  return entries;
}
