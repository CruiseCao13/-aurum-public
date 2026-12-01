import type {EvidenceDocument,EvidenceReadStep} from './evidence.ts';
import type {TextLine} from './documents/pdf-text.ts';
import {brokerStatements,reconcileBrokerCash} from './broker.ts';
import {cleanStatement} from './history.ts';

const errors=new Set(['file_size','file_read_timeout','file_read_failed','pdf_start_failed','pdf_timeout','pdf_limit',
  'pdf_password','pdf_invalid','pdf_bank_layout','file_layout_invalid','unsupported_layout','ocr_limit','ocr_timeout','ocr_unavailable']);
const marker=(text:string)=>{
  if(/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T].*)?$/.test(text)) return 'date-year-first';
  if(/^\d{1,2}[-/ ]\d{1,2}([-/ ]\d{2,4})?$/.test(text)) return 'date-day-month';
  if(/^\d{1,2}[-/ ][a-z]{3}(?:[-/ ]\d{2,4})?$/i.test(text)) return 'date-month-word';
  if(/^(?:[A-Z]{3}\s*)?[-+(]?[\d.,]+(?:[.,]\d{2})\s*\)?(?:\s*[A-Z]{2,3})?$/.test(text)) {
    return (/[.,]\d{2}(?:\D*)$/.test(text)&&/,\d{2}(?:\D*)$/.test(text)?'decimal-comma':'decimal-point')+
      (/[(]/.test(text)?'-parenthesized':/-/.test(text)?'-minus':/[A-Z]{2,3}$/.test(text)?'-suffix':'');
  }
  return /^\d+$/.test(text)?'digits':'text';
};
const coordinate=(value:number)=>Math.max(-2048,Math.min(2048,Math.round(value/4)*4));
const safeLocator=(value:string)=>/^(?:P[1-9]\d{0,2}:R[1-9]\d{0,4}|R[1-9]\d{0,4}|opening|closing)$/.test(value);

export type ImportTrace={
  bytesRead?:true;fileType?:'pdf'|'csv'|'image'|'other';pages?:number;textLayer?:boolean;
  extractionRows?:number;layout?:ReturnType<typeof pdfStructure>|ReturnType<typeof csvStructure>;
};
export function pdfStructure(lines:TextLine[]) {
  return lines.slice(0,400).map(line=>[line.page,coordinate(line.y),line.cells.slice(0,24).map(cell=>[
    coordinate(cell.x),marker(cell.text.trim())
  ])]);
}
export function csvStructure(rows:string[][]) {
  return rows.slice(0,100).map((line,index)=>[index+1,line.slice(0,32).map(cell=>marker(cell.trim()))]);
}
export function diagnosticSteps(stages:EvidenceReadStep[]) {
  return stages.filter(stage=>['read','pdf','parse','ocr'].includes(stage));
}

export async function redactImport(trace:ImportTrace,stages:EvidenceReadStep[],document?:EvidenceDocument,error?:string) {
  const layout=trace.layout??[];
  const encoded=new TextEncoder().encode(JSON.stringify(layout));
  const digest=await crypto.subtle.digest('SHA-256',encoded);
  const fingerprint=encoded.length>2?Array.from(new Uint8Array(digest).slice(0,16),byte=>byte.toString(16).padStart(2,'0')).join(''):null;
  const broker=document?brokerStatements(document):[];
  const balancedSections=broker.flatMap(item=>(item.cash??[]).map(section=>{
    const result=reconcileBrokerCash(section);
    return {grade:'balance',result:result.discrepancy===null?'missing':result.discrepancy==='0'&&!result.mismatch.length?'passed':'failed',
      failures:result.mismatch.filter(safeLocator)};
  }));
  const checks=document?.statementCheck?[{grade:'balance',result:cleanStatement(document)?'passed':'failed',
    failures:document.statementCheck.mismatch.filter(safeLocator)}]:
    balancedSections.length?balancedSections:document?.payroll?[{grade:'totals',result:'passed',failures:[]}]:
    document?.rows?.length||broker.length?[{grade:'format',result:'passed',failures:[]}]:[];
  return {
    bytesRead:trace.bytesRead===true,fileType:trace.fileType??'other',pages:trace.pages??null,textLayer:trace.textLayer??null,
    extractionRows:trace.extractionRows??null,stages:diagnosticSteps(stages),layout,fingerprint,
    entries:{bank:document?.rows?.length??0,payroll:document?.payroll?.slip.lines.length??0,
      brokerCash:broker.reduce((total,item)=>total+(item.cash??[]).reduce((sum,section)=>sum+section.rows.length,0),0),
      brokerTrades:broker.reduce((total,item)=>total+item.fills.length,0)},
    checks,error:error&&errors.has(error)?error:document?.status==='parsed'?null:trace.bytesRead?'unsupported_layout':'file_read_failed'
  };
}
