import {geometryBankStatement,protectBankAccount} from './bank-layout.ts';
import {brokerStatement} from './broker.ts';
import {bankStatement,type ExtractedDocument} from './bank.ts';
import {ocbcWealth,smrtPayslip} from './wealth-payroll.ts';
import {pdfLines,pdfWorker,UnsupportedLayout} from './pdf-text.ts';

export async function extractPdf(bytes:ArrayBuffer,workerUrl?:string,ready?:()=>void,
  textLayer?:(present:boolean)=>void,layout?:(lines:import('./pdf-text.ts').TextLine[])=>void,pages?:(count:number)=>void):Promise<ExtractedDocument | null> {
  if (workerUrl) pdfWorker(workerUrl);
  let pageCount=0;
  const lines = await pdfLines(bytes,ready,count=>{pageCount=count;pages?.(count);});
  textLayer?.(lines.length>0);
  const covered=new Set(lines.map(line=>line.page));
  if(lines.length&&covered.size!==pageCount) throw new Error('incompletePdfText');
  layout?.(lines);
  return extractDocumentLines(lines);
}

export async function extractDocumentLines(lines:import('./pdf-text.ts').TextLine[]):Promise<ExtractedDocument | null> {
  if(!lines.length) return null;
  try {return await protectBankAccount(bankStatement(lines));}
  catch(error) {
    if(!(error instanceof UnsupportedLayout)) {
      const text=lines.map(line=>line.cells.map(cell=>cell.text).join(' '));
      const fields=['Account ID:','Currency:','Statement Period:','Balance Brought Forward:','Balance Carried Forward:']
        .map(prefix=>text.filter(line=>line.startsWith(prefix)).map(line=>line.slice(prefix.length).trim()));
      if(!(error instanceof Error)||error.message!=='invalidDocumentHeader'||
        !fields.some(values=>!values.length)||fields.some(values=>new Set(values).size>1||values.some(value=>!value))) throw error;
      try {
        const candidate=geometryBankStatement(lines);
        if(candidate.rows?.length&&candidate.report&&candidate.statementCheck&&
          candidate.rows.every(row=>row.observedBalance!==undefined)) return await protectBankAccount(candidate);
      } catch { /* Preserve the original failure code when geometry cannot establish the table. */ }
      throw error;
    }
  }
  for(const parser of [geometryBankStatement,ocbcWealth,smrtPayslip,brokerStatement]) {
    try {return await protectBankAccount(parser(lines));}
    catch(error) {if(!(error instanceof UnsupportedLayout)) throw error;}
  }
  return null;
}

export async function extractScan(lines:import('./pdf-text.ts').TextLine[]) {
  if(!lines.length||lines.some(line=>line.cells.some(cell=>/\d/.test(cell.text)&&(cell.confidence??0)<70))) return null;
  try {
    const extracted=await protectBankAccount(geometryBankStatement(lines));
    if(!extracted.rows?.length||!extracted.report||extracted.statementCheck?.discrepancy!=='0'||
       extracted.statementCheck.mismatch.length||extracted.rows.some(row=>row.observedBalance===undefined)) return null;
    return extracted;
  } catch {return null;}
}
