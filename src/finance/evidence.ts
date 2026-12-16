import {assertMapping,manualParser,mappingProof} from './manual-mapping.ts';
import {csvStructure,pdfStructure,type ImportTrace} from './import-diagnostics.ts';
import {bankAudit} from './bank-corrections.ts';
import {watchlistSchema} from './security-search.ts';
import {marketHistorySchema} from './market-history.ts';
import Papa from 'papaparse';
import {z} from 'zod';
import {currencies, isDate, parseAmount} from '../core.ts';
import {decimal,exactDecimal,moment,type Book} from './journal.ts';
import {brokerCashParser,brokerageSchema,brokerCorrections,brokerMappings,brokerRules,brokerStatements} from './broker.ts';
import {exchangeDocument} from './exchange-schema.ts';
import {payroll,payrollTotals} from './payroll.ts';
import type {ScanSummary} from './documents/ocr.ts';

const identifier = z.string().min(1).max(100);
const date = z.string().refine(isDate);
const timestamp = z.iso.datetime({offset:true});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const minor = z.string().regex(/^-?(0|[1-9]\d{0,23})$/);
const accountCurrency = z.enum(currencies);
const row = z.strictObject({
  institution:identifier, account:identifier, sourceAccount:identifier.optional(), reference:identifier, activity:moment.optional(),
  posted:date, booking:moment.optional(), settled:moment.optional(), value:date.optional(), currency:accountCurrency, amount:minor.refine(value => BigInt(value) !== 0n),
  type:z.enum(['salary','interest','income','expense','transfer','unknown','refund','dividend','fee','tax']),
  referenceKind:z.literal('observed').optional(),balance:minor.optional(),observedBalance:minor.optional(),category:identifier.optional(),review:z.literal('overlap').optional(),
  fx:z.strictObject({rate:decimal.refine(value => exactDecimal(value).coefficient > 0n),source:identifier}).optional(),
  location:z.strictObject({page:z.number().int().positive().max(1024),row:z.number().int().positive().max(10000),y:z.number().int()}).optional(),
  description:z.string().max(180), counterparty:identifier.optional(), transferRef:identifier.optional()
}).refine(item => (!item.fx || (item.type === 'transfer' && BigInt(item.amount) < 0n)) && (['salary','interest','income','refund','dividend'].includes(item.type) ? BigInt(item.amount) > 0n :
  ['expense','fee','tax'].includes(item.type) ? BigInt(item.amount) < 0n : true));
const payrollForm = z.strictObject({format:z.literal('aurum-payroll-v1'),institution:identifier,account:identifier,slip:payroll});
const reportForm = z.strictObject({
  format:z.literal('aurum-balance-v1'),institution:identifier,account:identifier,currency:accountCurrency,
  from:date,to:date,opening:minor,closing:minor
}).refine(report => report.from <= report.to);
const observation = z.strictObject({institution:identifier,account:identifier,reference:identifier,
  currency:accountCurrency,posted:date,amount:minor,locator:z.literal('I1')});
const imageExtract=z.strictObject({format:z.literal('aurum-image-observation-v1'),engine:identifier,imageHash:hash,
  observations:z.array(observation).length(1)});
export type Observation = z.infer<typeof observation>;
const fileName = z.string().min(1).max(200);
export const scanReviewSchema=z.strictObject({count:z.number().int().positive().max(1000),opening:minor,closing:minor});
export const documentSchema = z.strictObject({
  id:hash, name:fileName, importedAt:timestamp,
  format:z.enum(['csv','payroll','balance','pdf','image','image-note','unsupported','exchange']),
  brokerage:brokerageSchema.optional(),brokerMappings:brokerMappings.optional(),brokerCorrections:brokerCorrections.optional(),brokerageSections:z.array(brokerageSchema).min(1).max(20).optional(),exchange:exchangeDocument.optional(),
  parser:identifier, status:z.enum(['parsed','unsupported']), extraction:z.literal('ocr').optional(),
  scanReview:scanReviewSchema.extend({at:timestamp}).optional(),
  wealth:z.strictObject({asOf:date,positions:z.array(z.strictObject({
    account:identifier,product:identifier,currency:accountCurrency,balance:minor,locator:identifier})).min(1).max(250)}).optional(),
  bankCorrections:bankAudit.optional(),mappingProof:mappingProof.optional(),
  statementCheck:z.strictObject({discrepancy:minor,mismatch:z.array(identifier)}).optional(),
  reportLocator:identifier.optional(),
  imageExtract:imageExtract.optional(),
  rows:z.array(row).max(1000).optional(), payroll:payrollForm.optional(), report:reportForm.optional()
});
const location = z.string().min(1).max(80);
const relationId = z.string().min(1).max(400);
const rule=z.strictObject({id:relationId,decision:relationId,at:timestamp,disabledAt:timestamp.optional(),
  institution:identifier,account:identifier,currency:accountCurrency,description:z.string().min(1).max(180),
  action:z.enum(['income','expense'])});
export type VerifiedRule = z.infer<typeof rule>;
export const evidenceSchema = z.strictObject({
  version:z.literal(1),
  marketHistory:marketHistorySchema.optional(),
  watchlist:watchlistSchema.optional(),
  documents:z.array(documentSchema),
  batches:z.array(z.strictObject({
    id:identifier, at:timestamp, documents:z.array(hash).min(1),
    status:z.enum(['pending','confirmed','reversed']), events:z.array(relationId), reversedAt:timestamp.optional()
  })),
  links:z.array(z.strictObject({document:hash,locator:location,event:relationId})),
  rules:z.array(rule).optional(),
  brokerRules:brokerRules.optional(),
  ruleRuns:z.array(z.strictObject({id:relationId,rule:relationId,at:timestamp,undoneAt:timestamp.optional(),
    decisions:z.array(relationId).min(1).max(8)})).optional(),
  transferReviews:z.array(z.strictObject({id:relationId,at:timestamp,flow:relationId,
    action:z.enum(['unmatch-transfer','rematch-transfer']),
    legs:z.array(z.strictObject({key:relationId,event:relationId})).min(2).max(128),
    events:z.array(relationId).min(1).max(260)})).optional(),
  decisions:z.array(z.strictObject({
    id:relationId, item:relationId, at:timestamp, action:z.enum(['expense','income','transfer','loan','defer','match','keep','undo']),
    event:relationId.optional(), reverses:relationId.optional()
  }))
});
export type BankRow = z.infer<typeof row>;
export type EvidenceDocument = z.infer<typeof documentSchema>;
export type Evidence = z.infer<typeof evidenceSchema>;
export type EvidenceBatch = Evidence['batches'][number];

export const emptyEvidence = (): Evidence => ({version:1,documents:[],batches:[],links:[],decisions:[]});
export const geometryBankParser='sg-bank-columns-v2';
export const maxEvidenceFile = 4*1024*1024;
export const maxBatchFiles = 10;
export const bankHeader = 'institution,account_id,reference,activity_date,posted_date,value_date,currency,amount,type,description,counterparty,transfer_ref';
export const bankSource = (item:Pick<BankRow,'institution'|'account'|'sourceAccount'|'reference'>) => 'bank/'+JSON.stringify([item.institution,item.sourceAccount??item.account,item.reference]);

export function bankRows(csv:string): BankRow[] {
  const {data,errors} = Papa.parse<string[]>(csv,{delimiter:',',skipEmptyLines:'greedy'});
  const header=data.shift()?.join(',');
  const fxHeader=bankHeader+',fx_rate,fx_source';
  const timeFields=',activity_time,activity_zone,posted_time,posted_zone,settled_date,settled_time,settled_zone';
  const extended=header===fxHeader||header===fxHeader+timeFields;
  const timed=header===bankHeader+timeFields||header===fxHeader+timeFields;
  if(errors.length||(header!==bankHeader&&!extended&&!timed)||!data.length||data.length>250) throw new Error('invalidEvidence');
  function at(day:string,instant?:string,zone?:string) {
    if(!instant&&!zone) return {date:day};
    if(!instant||!zone||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(instant)) throw new Error('invalidEvidence');
    if(new Intl.DateTimeFormat('sv-SE',{timeZone:zone,dateStyle:'short'}).format(new Date(instant))!==day) throw new Error('invalidEvidence');
    return {date:day,instant,zone};
  }
  const rows=data.map(item=>{
    if(item.length!==12+(extended?2:0)+(timed?7:0)) throw new Error('invalidEvidence');
    const [institution,account,reference,activity,posted,value,currency,amount,type,description,counterparty,transferRef]=item;
    if(!reference.trim()||reference!==reference.trim()) throw new Error('invalidEvidence');
    const [rate,source]=extended?item.slice(12,14):[];
    const [activityTime,activityZone,postedTime,postedZone,settledDay,settledTime,settledZone]=timed?item.slice(extended?14:12):[];
    return row.parse({institution,account,reference,activity:at(activity,activityTime,activityZone),posted,value:value||undefined,
      booking:postedTime||postedZone?at(posted,postedTime,postedZone):undefined,
      settled:settledDay||settledTime||settledZone?at(settledDay,settledTime,settledZone):undefined,
      currency,amount:String(parseAmount(amount)),type,description,fx:rate||source?{rate,source}:undefined,
      counterparty:counterparty||undefined,transferRef:transferRef||undefined});
  });
  if (new Set(rows.map(bankSource)).size !== rows.length) throw new Error('invalidEvidence');
  return rows;
}

export async function fileDigest(bytes:ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(digest, value => value.toString(16).padStart(2,'0')).join('');
}

export interface EvidenceFile {name:string;size:number;arrayBuffer():Promise<ArrayBuffer>}
export type FileResult = {name:string;state:'parsed'|'unsupported'|'duplicate'|'failed';document?:string;scan?:ScanPreview};
let workerUrl: string | undefined;
export function configurePdf(url:string) {workerUrl=url;}

export const rowLocator = (row:BankRow,index:number) => row.location
  ? `P${row.location.page}:R${row.location.row}` : 'R'+(index+1);

export class EvidenceReadError extends Error {}
export type EvidenceReadStep='read'|'pdf'|'parse'|'ocr';
export type ScanPreview={status:'read';summary:ScanSummary}|{status:'failed';code:'ocr_limit'|'ocr_timeout'|'ocr_unavailable'};
export type EvidenceScan=(format:'pdf'|'image',bytes:ArrayBuffer)=>Promise<ScanSummary>;

async function beforeDeadline<T>(work:Promise<T>,ms:number,code:string) {
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {return await Promise.race([work,new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new EvidenceReadError(code)),ms);
  })]);} finally {clearTimeout(timer);}
}

export async function prepareEvidenceFile(file:EvidenceFile,at:string,step:(step:EvidenceReadStep)=>void=()=>{},
  known:ReadonlySet<string>=new Set(),ocr?:EvidenceScan,trace?:ImportTrace,capture?:(rows:string[][])=>void):Promise<{bytes:ArrayBuffer;digest:string;document:EvidenceDocument|null;scan?:ScanPreview}> {
  if (!file.size || file.size > maxEvidenceFile) throw new EvidenceReadError('file_size');
  step('read');
  let bytes:ArrayBuffer;
  try {bytes=await beforeDeadline(file.arrayBuffer(),12000,'file_read_timeout');}
  catch(error) {throw error instanceof EvidenceReadError?error:new EvidenceReadError('file_read_failed');}
  if (bytes.byteLength !== file.size) throw new EvidenceReadError('file_read_failed');
  if(trace) trace.bytesRead=true;
  const digest=await fileDigest(bytes);
  if (known.has(digest)) return {bytes,digest,document:null};
  try {
    const prefix = new TextDecoder().decode(bytes.slice(0,12));
    const base = {id:digest,name:file.name.slice(0,200),importedAt:at};
    let document:EvidenceDocument;
    let scan:ScanPreview|undefined;
    const tryScan=async (run:()=>Promise<ScanSummary>)=>{
      step('ocr');
      try {
        scan={status:'read',summary:await run()};
        if(trace) {trace.layout=pdfStructure(scan.summary.lines);trace.extractionRows=scan.summary.lines.length;}
        capture?.(scan.summary.lines.map(line=>line.cells.map(cell=>cell.text)));
      }
      catch(error) {
        const code=error instanceof Error?error.message:'';
        scan={status:'failed',code:code==='ocr_limit'||code==='ocr_timeout'?code:'ocr_unavailable'};
      }
    };
    if (prefix.startsWith('%PDF-') || /^\.?(png|jpeg|jpg|webp)$/i.test(file.name.split('.').at(-1) ?? '')) {
      const format = prefix.startsWith('%PDF-') ? 'pdf' : 'image';
      if(trace) trace.fileType=format;
      document = {...base,format,parser:'none',status:'unsupported'};
      if (format === 'pdf') {
        step('pdf');
        const {extractPdf} = await beforeDeadline(import('./documents/index.ts'),8000,'pdf_start_failed')
          .catch(()=>{throw new EvidenceReadError('pdf_start_failed');});
        let textLayer=true;
        let readable=false;
        const extracted = await extractPdf(bytes.slice(0),workerUrl,()=>step('parse'),present=>{textLayer=present;readable=true;if(trace) trace.textLayer=present;},trace||capture?lines=>{
          if(trace) {trace.layout=pdfStructure(lines);trace.extractionRows=lines.length;}
          capture?.(lines.map(line=>line.cells.map(cell=>cell.text)));
        }:undefined,trace?count=>{trace.pages=count;}:undefined).catch(error=>{
          const code=error instanceof Error?error.message:'';
          if(code==='incompletePdfText') throw new EvidenceReadError('pdf_bank_layout');
          if(capture&&(readable||error?.name==='PasswordException')) return null;
          throw new EvidenceReadError(code==='pdfWorkerFailed'?'pdf_start_failed':code==='documentTimeout'?'pdf_timeout':
            code==='documentTooLong'?'pdf_limit':error?.name==='PasswordException'?'pdf_password':
            /(?:Statement|DocumentDate|DocumentAmount|DocumentHeader|DocumentTime|BankSections|TableCell)/.test(code)?'pdf_bank_layout':'pdf_invalid');
        });
        if (extracted) document = {...base,...extracted,format,status:'parsed'};
        else if(ocr&&!textLayer) await tryScan(()=>ocr('pdf',bytes.slice(0)));
      } else if(ocr) await tryScan(()=>ocr('image',bytes));
    } else {
      step('parse');
      const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes);
      if((trace||capture)&&/\.csv$/i.test(file.name)) {
        const parsed=Papa.parse<string[]>(text,{skipEmptyLines:'greedy'});
        if(trace) {trace.fileType='csv';trace.extractionRows=parsed.data.length;trace.layout=csvStructure(parsed.data);}
        if(!parsed.errors.some(error=>error.type==='Quotes')) capture?.(parsed.data);
      }
      if (text.trimStart().startsWith('{')) {
        const raw:unknown = JSON.parse(text);
        const slip = payrollForm.safeParse(raw);
        const screenshot=imageExtract.safeParse(raw);
        if (screenshot.success) {
          document={...base,format:'image-note',parser:screenshot.data.engine,status:'parsed',imageExtract:screenshot.data};
        } else if (slip.success) {
          payrollTotals(slip.data.slip);
          document = {...base,format:'payroll',parser:'aurum-payroll-v1',status:'parsed',payroll:slip.data};
        } else {
          document = {...base,format:'balance',parser:'aurum-balance-v1',status:'parsed',report:reportForm.parse(raw)};
        }
      } else if (text.startsWith(bankHeader)) {
        document = {...base,format:'csv',parser:'aurum-bank-v1',status:'parsed',rows:bankRows(text)};
      } else if (/\.csv$/i.test(file.name)) {
        if(!capture) throw new Error('invalidEvidence');
        document={...base,format:'csv',parser:'none',status:'unsupported'};
      } else document = {...base,format:'unsupported',parser:'none',status:'unsupported'};
    }
    if(scan?.status==='read'&&document.status==='unsupported') {
      const {extractScan}=await import('./documents/index.ts');
      const parsed=await extractScan(scan.summary.lines);
      if(parsed) document={...document,...parsed,extraction:'ocr',status:'parsed'};
    }
    return {bytes,digest,document:documentSchema.parse(document),scan};
  } catch(error) {
    throw error instanceof EvidenceReadError?error:new EvidenceReadError('file_layout_invalid');
  }
}

export async function stageBatch(previous:Evidence,files:EvidenceFile[],id:string,at:string,progress:(item:FileResult) => void,ocr?:EvidenceScan): Promise<Evidence> {
  if (!files.length || files.length > maxBatchFiles || previous.batches.some(batch => batch.id === id)) throw new Error('invalidEvidence');
  const documents: EvidenceDocument[] = [];
  const known = new Set(previous.documents.map(document => document.id));
  for (const file of files) {
    try {
      const prepared=await prepareEvidenceFile(file,at,undefined,known,ocr);
      if(prepared.document) {
        const result=prepared.document;
        documents.push(result.extraction==='ocr'?{id:result.id,name:result.name,importedAt:result.importedAt,format:result.format,
          parser:'none',status:'unsupported'}:result);
        known.add(prepared.digest);
      }
      progress({name:file.name,state:prepared.document?.extraction==='ocr'?'unsupported':prepared.document?.status??'duplicate',
        document:prepared.digest,scan:prepared.scan});
    } catch {progress({name:file.name,state:'failed'});}
  }
  if (!documents.length) return previous;
  return {...previous,documents:[...previous.documents,...documents],
    batches:[...previous.batches,{id,at,documents:documents.map(document => document.id),status:'pending',events:[]}]};
}

export function validateEvidence(raw:unknown,book:Book): Evidence {
  const data = evidenceSchema.parse(raw);
  const documents = new Map(data.documents.map(item => [item.id,item]));
  const events = new Map(book.events.map(event => [event.id,event]));
  const sourceAccounts=new Map(data.documents.flatMap(doc=>doc.rows?.map(row=>[bankSource(row),row.account] as const)??[]));
  const decisionIds = new Set<string>();
  const batchDocuments = data.batches.flatMap(batch => batch.documents);
  if (documents.size !== data.documents.length || new Set(data.batches.map(batch => batch.id)).size !== data.batches.length ||
    new Set(batchDocuments).size !== batchDocuments.length || batchDocuments.length !== documents.size ||
    data.batches.some(batch => batch.documents.some(item => !documents.has(item)) || batch.events.some(item => !events.has(item)) ||
      (batch.status === 'pending' && batch.events.length > 0) || (batch.status === 'reversed') !== Boolean(batch.reversedAt))) {
    throw new Error('invalidEvidence');
  }
  const batchByDocument=new Map(data.batches.flatMap(batch=>batch.documents.map(id=>[id,batch.id] as const)));
  for (const document of data.documents) {
    const packet=document.exchange?.packageId;
    if(packet&&(!documents.get(packet)?.exchange?.packageVersion||batchByDocument.get(packet)!==batchByDocument.get(document.id))) {
      throw new Error('invalidEvidence');
    }
    if(document.bankCorrections?.length) {
      const audit=document.bankCorrections;
      const index=new Map(document.rows?.map((row,i)=>[rowLocator(row,i),row]));
      if(!document.report||!document.statementCheck||document.extraction||new Set(audit.map(item=>item.row)).size!==audit.length||
        audit.some(item=>{const row=index.get(item.row);return !row||row.posted!==item.date||row.amount!==item.amount||
          row.observedBalance!==item.balance;})) throw new Error('invalidEvidence');
    }
    const brokers=brokerStatements(document);
    if(document.brokerCorrections?.some(edit=>!brokers.some(item=>item.cash?.some(section=>section.rows.some(row=>row.locator===edit.locator)))||
      !document.brokerMappings)||Boolean(document.brokerMappings)!==(document.parser==='broker-booked-v1')) throw new Error('invalidEvidence');
    if(new Set(brokers.map(item=>item.broker+'/'+item.account)).size!==brokers.length||
      brokers.length&&document.format!=='pdf'||document.brokerageSections&&!document.brokerage||
      document.parser===brokerCashParser&&(!document.brokerage?.cash?.length||document.brokerageSections)) throw new Error('invalidEvidence');
    if((document.parser===manualParser)!==Boolean(document.mappingProof)) throw new Error('invalidEvidence');
    if(document.mappingProof) {
      if(!document.rows?.length||!['pdf','csv','image'].includes(document.format)||
        (document.mappingProof.grade==='balance')!==Boolean(document.report&&document.statementCheck)) throw new Error('invalidEvidence');
      assertMapping(document.rows,document.mappingProof);
    }
    const matched = document.mappingProof?true:document.format === 'pdf' ? Boolean(document.report || document.payroll || document.wealth || document.brokerage) :
      document.format === 'csv' ? Boolean(document.rows?.length||document.exchange&&document.report) :
      document.format === 'payroll' ? Boolean(document.payroll) :
      document.format === 'balance' ? Boolean(document.report) :
      document.format === 'exchange' ? Boolean(document.exchange) :
      document.format === 'image' && document.extraction==='ocr'?Boolean(document.report&&document.rows):
      document.format === 'image-note' && Boolean(document.imageExtract);
    if ((document.extraction&&(!['image','pdf'].includes(document.format)||document.parser!==geometryBankParser||!document.report||
      !document.rows?.length||!document.scanReview||document.scanReview.count!==document.rows.length||
      document.scanReview.opening!==document.report.opening||document.scanReview.closing!==document.report.closing||
      document.rows.some(row=>row.observedBalance===undefined))) || (!document.extraction&&document.scanReview) || (document.statementCheck && (!['dbs-posb-text-v1','sg-bank-columns-v2','aurum-exchange-draft-0.1',brokerCashParser,manualParser].includes(document.parser) || !document.report || !document.rows)) ||
      (['dbs-posb-text-v1','sg-bank-columns-v2',brokerCashParser].includes(document.parser) && (!document.statementCheck || !document.rows)) ||
      (document.status === 'parsed') !== matched) throw new Error('invalidEvidence');
  }
  for (const link of data.links) {
    const doc = documents.get(link.document);
    const valid = Boolean(doc?.rows?.some((row,index) => rowLocator(row,index) === link.locator) ||
      (doc?.parser==='broker-booked-v1'&&brokerStatements(doc).some(statement=>
        statement.fills.some(fill=>fill.locator===link.locator)||statement.cash?.some(section=>section.rows.some(row=>row.locator===link.locator))))||
      (doc?.payroll && link.locator === 'P1') || (doc?.reportLocator && doc.reportLocator === link.locator) ||
      (doc?.format === 'image' && data.documents.some(note => note.imageExtract?.imageHash === doc.id &&
        note.imageExtract.observations.some(item => item.locator === link.locator &&
          events.get(link.event)?.sourceKeys.includes(bankSource(item)) &&
          events.get(link.event)?.posted === item.posted &&
          events.get(link.event)?.postings.some(line => line.account === 'account/'+(sourceAccounts.get(bankSource(item))??item.account) && line.units === item.amount)))));
    if (!valid || !events.has(link.event)) throw new Error('invalidEvidence');
  }
  const rowsByLocator=new Map(data.documents.flatMap(doc=>doc.rows?.map((row,index)=>[doc.id+'/'+rowLocator(row,index),row] as const)??[]));
  for (const decision of data.decisions) {
    if (decisionIds.has(decision.id) || (decision.event && !events.has(decision.event)) ||
      (decision.reverses && !decisionIds.has(decision.reverses))) throw new Error('invalidEvidence');
    if(decision.action==='match'||decision.action==='keep') {
      const row=rowsByLocator.get(decision.item),event=decision.event?events.get(decision.event):undefined;
      if(!row||!event||event.posted!==row.posted||!event.postings.some(line=>line.account==='account/'+row.account&&line.units===row.amount)||
         !event.sourceKeys[0]?.startsWith(decision.action==='match'?'manual/':'review/')) throw new Error('invalidEvidence');
    }
    decisionIds.add(decision.id);
  }
  const transferRows=new Map(data.documents.flatMap(doc=>doc.rows?.filter(row=>row.type==='transfer').map(row=>[bankSource(row),row] as const)??[]));
  const transferIds=new Set<string>();
  for(const review of data.transferReviews??[]) {
    if(transferIds.has(review.id)||new Set(review.legs.map(leg=>leg.key)).size!==review.legs.length||
      new Set(review.events).size!==review.events.length||review.events.some(id=>!events.has(id))) throw new Error('invalidEvidence');
    transferIds.add(review.id);
    for(const leg of review.legs) {
      const event=events.get(leg.event),row=transferRows.get(leg.key);
      if(!row||event?.kind!=='unknown'||event.posted!==row.posted||
         !event.postings.some(posting=>posting.account==='account/'+row.account&&posting.units===row.amount)) throw new Error('invalidEvidence');
    }
  }
  for(const rule of data.brokerRules??[]) {
    const doc=documents.get(rule.document);
    if(!doc?.brokerCorrections?.some(item=>item.locator===rule.locator&&item.kind===rule.kind)||
       !brokerStatements(doc).some(item=>item.broker===rule.broker&&item.cash?.some(section=>
         section.rows.some(row=>row.locator===rule.locator&&ruleDescription(row.label)===rule.label)))) throw new Error('invalidEvidence');
  }
  const rules=data.rules ?? [];
  if (new Set(rules.map(item => item.id)).size !== rules.length || rules.some(item => {
    const decision=data.decisions.find(decision => decision.id === item.decision);
    return !decision || decision.action !== item.action || !decision.event || events.get(decision.event)?.kind !== 'classify' ||
      !data.documents.some(doc => doc.rows?.some(row => bankSource(row) === decision.item &&
        row.institution === item.institution && row.account === item.account && row.currency === item.currency &&
        ruleDescription(row.description) === item.description && (BigInt(row.amount) < 0n) === (item.action === 'expense')));
  })) throw new Error('invalidEvidence');
  const runs=data.ruleRuns??[];
  const used=new Set<string>(),ruleIds=new Set(rules.map(item=>item.id));
  const decisions=new Map(data.decisions.map(item=>[item.id,item]));
  const reversed=new Set(data.decisions.flatMap(item=>item.reverses?[item.reverses]:[]));
  if(new Set(runs.map(item=>item.id)).size!==runs.length) throw new Error('invalidEvidence');
  for(const run of runs) {
    if(!ruleIds.has(run.rule)) throw new Error('invalidEvidence');
    for(const id of run.decisions) {
      const decision=decisions.get(id);
      if(used.has(id)||!decision?.event||decision.action!==rules.find(item=>item.id===run.rule)?.action||
         run.undoneAt&&!reversed.has(id)) throw new Error('invalidEvidence');
      used.add(id);
    }
  }
  return data;
}

export function evidenceRange(document:EvidenceDocument) {
  const days = document.rows?.map(item => item.posted).sort() ?? [];
  const paid = document.payroll?.slip.paidOn.date;
  return {from:document.report?.from ?? paid ?? document.wealth?.asOf ?? days[0],to:document.report?.to ?? paid ?? document.wealth?.asOf ?? days.at(-1)};
}

export function ruleDescription(value:string) {return value.trim().replace(/\s+/g,' ').toLowerCase();}
