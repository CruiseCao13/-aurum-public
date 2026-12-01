import {payroll,payrollTotals} from '../finance/payroll.ts';
import {manualDocument,manualParser,mappingInput} from '../finance/manual-mapping.ts';
import {bankEdits,correctBankRows} from '../finance/bank-corrections.ts';
import {changeTransfer,reviewableTransfers} from '../finance/transfer-review.ts';
import {packMetadata,unpackMetadata} from './evidence-metadata.ts';
import {z} from 'zod';
import type {LedgerSession,LedgerStorage} from './ledger-storage.ts';
import type {FileRecord} from './repository.ts';
import {type OriginalFiles,maxUnifiedFileBytes,supportedFile} from './archive.ts';
import {decode,sha256} from './crypto.ts';
import {HttpError} from './state.ts';
import {brokerScopes,postBrokerBatch} from '../finance/broker-posting.ts';
import {brokerCashParser,brokerCorrections,brokerMappings} from '../finance/broker.ts';
import {bankSource,bankRows,documentSchema,geometryBankParser,emptyEvidence,evidenceSchema,rowLocator,scanReviewSchema,stageBatch,validateEvidence,type Evidence,type EvidenceDocument} from '../finance/evidence.ts';
import {confirmBatch,decide,exceptions,pendingBankOverlaps,resolveOverlap,undoBatch,undoDecision} from '../finance/reconciliation.ts';
import {applyRule,disableRule,rememberRule,ruleBatchLimit,undoRuleRun} from '../finance/review.ts';
import {bankOverlap} from '../finance/bank-overlap.ts';
import {acceptAnchor,canAnchor,cleanStatement} from '../finance/history.ts';
import type {Book,JournalEvent} from '../finance/journal.ts';
import {singaporeDate} from '../core.ts';
import {stateSchema,type State} from '../store.ts';
import {IncrementalLedger,type Move} from './incremental.ts';

const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
const id=z.string().min(1).max(400);
export const fileId=z.string().regex(/^[a-f0-9]{64}$/);
const mime=z.enum(['application/pdf','image/png','image/jpeg','text/csv','application/json']);
export const originalRecord=z.strictObject({
  id:fileId,mime,size:z.number().int().min(1).max(maxUnifiedFileBytes),stored_at:z.iso.datetime()
});
export const legacySchema=stateSchema.omit({journal:true,evidence:true});
export const stageSchema=z.strictObject({document:documentSchema,batch:z.string().min(1).max(100),
  mime,account:z.string().min(1).max(100).optional(),scanReview:scanReviewSchema.optional(),bytes:z.string().max(Math.ceil(maxUnifiedFileBytes/3)*4)});
const overlaps=z.array(z.strictObject({id,choice:z.enum(['match','keep']),target:id.optional()})).max(100).optional();
const actionSchema=z.discriminatedUnion('action',[
  z.strictObject({action:z.literal('confirm-payroll'),id,account:z.string().startsWith('account/').max(100),slip:payroll}),
  z.strictObject({action:z.literal('confirm-mapped'),id,mapping:mappingInput}),
  z.strictObject({action:z.literal('disable-broker-rule'),document:fileId,locator:id}),
  z.strictObject({action:z.literal('confirm-bank'),id,edits:bankEdits,overlaps}),
  z.strictObject({action:z.literal('confirm-broker'),id,mappings:brokerMappings,edits:brokerCorrections.optional()}),
  z.strictObject({action:z.literal('apply-rule'),id,items:z.array(id).min(1).max(ruleBatchLimit)}),
  z.strictObject({action:z.literal('undo-rule-run'),id}),
  z.strictObject({action:z.literal('unmatch-transfer'),flow:id}),
  z.strictObject({action:z.literal('rematch-transfer'),keys:z.array(id).min(2).max(12)}),
  z.strictObject({action:z.literal('confirm'),id,overlaps}),
  z.strictObject({action:z.enum(['reverse','anchor','undo','delete','disable-rule']),id}),
  z.strictObject({action:z.enum(['match-overlap','keep-overlap']),id,target:id.optional()}),
  z.strictObject({action:z.literal('resolve'),id,choice:z.enum(['expense','income','transfer','loan','defer']),counter:id.optional(),
    remember:z.boolean().optional()})
]);
const maxMetadata=1_500_000;

export class UnifiedEvidence {
  private readonly db:LedgerSession;
  private readonly ledger:IncrementalLedger;
  constructor(storage:LedgerStorage,ledger:IncrementalLedger) {
    this.db=storage.withSession('first-primary');this.ledger=ledger;
  }
  async evidence():Promise<Evidence> {
    return evidenceSchema.parse(await unpackMetadata((await this.db.prepare('SELECT payload FROM ledger_evidence').first<string>('payload'))!));
  }
  private async originalIds() {
    return (await this.db.prepare('SELECT id FROM ledger_original').all<{id:string}>()).results.map(row=>row.id);
  }
  async workspace() {
    const evidence=await this.evidence();
    const book=await this.ledger.matchingBook(evidence);
    const verified=await this.ledger.evidenceBalances(evidence.documents);
    const reports=evidence.documents.flatMap(doc=>{
      if(!doc.report) return [];
      const balance=verified.get(doc.id);
      const difference=balance?.available?BigInt(doc.report.closing)-BigInt(doc.report.opening)-balance.movement:null;
      const openingDifference=balance?.available?BigInt(doc.report.opening)-balance.opening:null;
      return [{id:doc.id,canAnchor:!!balance&&!balance.hasEarlier&&canAnchor(book,evidence,doc,singaporeDate()),
        result:difference===null||openingDifference===null?null:{
          status:!difference&&!openingDifference&&(!doc.statementCheck||cleanStatement(doc))?'verified':'unresolved',
          difference:String(difference),openingDifference:String(openingDifference)
        }}];
    });
    return {evidence,exceptions:exceptions(book,evidence),pendingOverlaps:pendingBankOverlaps(book,evidence),reports,
      transfers:reviewableTransfers(book,evidence),originals:await this.originalIds()};
  }
  async statements(account:string) {
    await this.ledger.assertReadable();
    const evidence=await this.evidence();
    const documents=evidence.documents.filter(doc=>doc.report&&'account/'+doc.report.account===account).slice(-12).reverse();
    const [balances,originals]=await Promise.all([this.ledger.evidenceBalances(documents),this.originalIds()]);
    const confirmed=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
    return documents.map(doc=>{
      const report=doc.report!,book=balances.get(doc.id);
      const balanced=book?.available&&book.opening===BigInt(report.opening)&&book.movement===BigInt(report.closing)-BigInt(report.opening);
      return {id:doc.id,name:doc.name,from:report.from,to:report.to,closing:report.closing,original:originals.includes(doc.id),
        status:!confirmed.has(doc.id)?null:balanced&&(!doc.statementCheck||cleanStatement(doc))?'verified':'unresolved'};
    });
  }

  async links(id:string) {
    await this.ledger.assertReadable();
    const evidence=await this.evidence();
    const available=new Set(await this.originalIds());
    const documents=new Map(evidence.documents.map(doc=>[doc.id,doc]));
    return evidence.links.filter(link=>link.event===id).map(link=>{
      const doc=documents.get(link.document);
      const row=doc?.rows?.find((row,index)=>rowLocator(row,index)===link.locator);
      return {...link,name:doc?.name??'Evidence',available:available.has(link.document),source:row?{
        reference:row.reference,counterparty:row.counterparty,activity:row.activity,booking:row.booking,settled:row.settled
      }:undefined};
    });
  }
  async original(id:string) {
    await this.ledger.assertReadable();
    return this.db.prepare('SELECT id,mime,size,stored_at FROM ledger_original WHERE id=?').bind(id).first<FileRecord>();
  }
  async metadataWrite(evidence:Evidence) {
    return this.db.prepare('UPDATE ledger_evidence SET payload=?').bind(await packMetadata(evidence));
  }
  fileWrite(record:FileRecord,revision:number) {
    return this.db.prepare('INSERT INTO ledger_original (id,mime,size,stored_at,revision) VALUES (?,?,?,?,?)')
      .bind(record.id,record.mime,record.size,record.stored_at,revision);
  }
  legacyWrite(legacy:unknown) {
    const raw=JSON.stringify(legacySchema.parse(legacy));
    if(encoder.encode(raw).length>maxMetadata) throw new HttpError(413,'evidence_metadata_limit');
    return this.db.prepare('INSERT INTO ledger_legacy_metadata VALUES (1,?)').bind(raw);
  }
  async stage(move:Move,raw:unknown,files:OriginalFiles) {
    const prior=await this.ledger.replay(move);
    if(prior) return prior;
    const input=stageSchema.safeParse(raw);
    if(!input.success) throw new HttpError(422,'invalid_evidence');
    const {batch,mime,account,scanReview}=input.data;
    const draft=input.data.document;
    if(draft.exchange||draft.mappingProof||draft.parser===manualParser||draft.bankCorrections||draft.brokerMappings||draft.brokerCorrections||draft.parser==='broker-booked-v1'||draft.scanReview||draft.rows?.some(row=>row.review||row.category||
      ![geometryBankParser,brokerCashParser].includes(draft.parser)&&(row.observedBalance!==undefined||row.referenceKind))) throw new HttpError(422,'invalid_evidence');
    if(draft.extraction==='ocr'&&(!scanReview||!['application/pdf','image/png','image/jpeg'].includes(mime)||
      scanReview.count!==draft.rows?.length||scanReview.opening!==draft.report?.opening||scanReview.closing!==draft.report?.closing||
      !draft.rows||draft.rows.some(row=>row.observedBalance===undefined)||!cleanStatement(draft))) throw new HttpError(422,'scan_review_required');
    let bytes:Uint8Array<ArrayBuffer>;
    try {bytes=decode(input.data.bytes);} catch {throw new HttpError(422,'invalid_original');}
    if(!supportedFile(bytes,mime,maxUnifiedFileBytes)||await sha256(bytes)!==draft.id) throw new HttpError(422,'invalid_original');
    if((mime==='application/pdf'&&draft.format!=='pdf')||
       (['image/png','image/jpeg'].includes(mime)&&draft.format!=='image')||
       (mime==='text/csv'&&draft.format!=='csv')||
       (mime==='application/json'&&!['payroll','balance','image-note'].includes(draft.format))) throw new HttpError(422,'original_type_mismatch');
    const known=await this.evidence();
    const exchangeSource=known.documents.find(doc=>doc.id===draft.id&&doc.exchange?.sourceHash===draft.id);
    if(exchangeSource) {
      if(await this.original(draft.id)) throw new HttpError(409,'duplicate_original');
      const record={id:draft.id,mime,size:bytes.length,stored_at:new Date().toISOString()};
      await files.save(record,bytes);
      return {...await this.ledger.commit(move,{},undefined,{writes:[this.fileWrite(record,move.revision+1)]}),attached:true};
    }
    const at=new Date().toISOString();
    let document:EvidenceDocument={...draft,importedAt:at,scanReview:draft.extraction&&scanReview?{...scanReview,at}:undefined};
    try {
      if(mime==='text/csv') {
        // The authoritative rows for normalized CSV come from the original bytes.
        const text=decoder.decode(bytes);
        document=draft.status==='unsupported'?{id:draft.id,name:draft.name,importedAt:at,format:'csv',status:'unsupported',parser:'none'}:
          {id:draft.id,name:draft.name,importedAt:at,format:'csv',status:'parsed',parser:'aurum-bank-v1',rows:bankRows(text)};
      } else if(mime==='application/json') {
        const reparsed=await stageBatch(emptyEvidence(),[new File([bytes],'evidence.json')],batch,at,()=>{});
        if(!reparsed.documents.length||reparsed.documents[0].id!==draft.id) throw new Error('invalid_evidence');
        document={...reparsed.documents[0],name:draft.name};
      } else if(mime.startsWith('image/')&&draft.extraction!=='ocr') {
        document={id:draft.id,name:draft.name,importedAt:at,format:'image',status:'unsupported',parser:'none'};
      }
    } catch {throw new HttpError(422,'invalid_evidence');}
    if(account) {
      const wallet=await this.ledger.account(account);
      const sourceAliases=new Set(document.rows?.map(row=>row.account));
      if(!wallet||wallet.role!=='asset'||wallet.componentOf||wallet.security||wallet.profile?.archived||!account.startsWith('account/')||
         !document.rows?.length||sourceAliases.size!==1||
         document.rows.some(row=>row.currency!==wallet.currency)||
         (document.report&&document.report.account!==document.rows[0].account)) throw new HttpError(422,'statement_account_mismatch');
      const target=account.slice('account/'.length);
      document={...document,rows:document.rows.map(row=>({...row,sourceAccount:row.account===target?undefined:row.account,account:target})),
        report:document.report?{...document.report,account:target}:undefined};
    }
    const evidence=known;
    const existing=evidence.documents.find(doc=>doc.id===document.id);
    const existingBatch=existing&&evidence.batches.find(item=>item.documents.includes(existing.id));
    const upgrade=Boolean(existing&&existingBatch&&!existingBatch.events.length&&existingBatch.status!=='reversed'&&
      document.status==='parsed'&&cleanStatement(document)&&
      (existing.status==='unsupported'||existing.statementCheck?.mismatch.length)&&
      !evidence.links.some(link=>link.document===document.id));
    const original=await this.original(document.id);
    if(original&&!upgrade) throw new HttpError(409,'duplicate_original');
    if((!existing||upgrade)&&evidence.batches.some(item=>item.id===batch)) throw new HttpError(409,'duplicate_batch');
    if(document.report&&[geometryBankParser,brokerCashParser].includes(document.parser)) {
      const active=new Set(evidence.batches.filter(item=>item.status==='confirmed').flatMap(item=>item.documents));
      bankOverlap(evidence.documents.filter(doc=>active.has(doc.id)&&doc.id!==document.id))(document);
    }
    const next:Evidence=existing&&!upgrade?evidence:{...evidence,
      documents:[...evidence.documents.filter(doc=>doc.id!==document.id),document],
      batches:[...evidence.batches.flatMap(item=>{
        if(!upgrade||!item.documents.includes(document.id)) return [item];
        const documents=item.documents.filter(id=>id!==document.id);
        return documents.length?[{...item,documents}]:[];
      }),{id:batch,at,documents:[document.id],status:'pending',events:[]}]};
    const validated=this.checked(next,await this.ledger.matchingBook(next));
    const record={id:document.id,mime,size:bytes.length,stored_at:at};
    const writes=[await this.metadataWrite(validated)];
    if(!original) {
      await files.save(record,bytes);
      writes.push(this.fileWrite(record,move.revision+1));
    }
    const result=await this.ledger.commit(move,{},undefined,{writes});
    return {...result,document:document.id,batch};
  }
  async action(move:Move,raw:unknown) {
    const replay=await this.ledger.replay(move);
    if(replay) return replay;
    const input=actionSchema.safeParse(raw);
    if(!input.success) throw new HttpError(422,'invalid_evidence_action');
    const evidence=await this.evidence();
    const at=new Date().toISOString(),item=input.data;
    let book=await this.ledger.matchingBook(evidence,item.action==='anchor'?evidence.documents.find(doc=>doc.id===item.id):undefined);
    const batch=item.action==='delete'||item.action==='reverse'?evidence.batches.find(entry=>entry.id===item.id):undefined;
    if(batch) {
      const brokered=evidence.documents.find(doc=>batch.documents.includes(doc.id)&&doc.brokerMappings);
      if(brokered) {
        const wallets=new Set(brokered.brokerMappings!.map(item=>item.wallet));
        const claimed=new Set(batch.events);
        const positions=new Set(book.accounts.filter(account=>account.security&&wallets.has(account.security.wallet)).map(account=>account.id));
        const oldest=book.events.findIndex(event=>claimed.has(event.id));
        if(book.events.some((event,index)=>index>oldest&&!claimed.has(event.id)&&event.trade&&
          event.postings.some(line=>positions.has(line.account)))) throw new HttpError(409,'statement_has_shared_entries');
      }
      const amended=new Set((evidence.transferReviews??[]).flatMap(review=>review.legs.map(leg=>leg.key)));
      if(evidence.documents.some(doc=>batch.documents.includes(doc.id)&&doc.rows?.some(row=>amended.has(bankSource(row)))))
        throw new HttpError(409,'statement_has_shared_entries');
    }
    if(item.action==='delete') {
      if(!batch||batch.status==='reversed') throw new HttpError(409,'statement_already_deleted');
      const liveDocuments=new Set(evidence.batches.filter(entry=>entry.id!==batch.id&&entry.status==='confirmed').flatMap(entry=>entry.documents));
      if(evidence.links.some(link=>batch.events.includes(link.event)&&liveDocuments.has(link.document))) {
        throw new HttpError(409,'statement_has_shared_entries');
      }
    }
    let result:{book:Book;evidence:Evidence};
    let verifyBalanceBatch:string|undefined;
    try {
      if(item.action==='resolve'&&item.choice==='loan') {
        const row=exceptions(book,evidence).find(candidate=>candidate.id===item.id)?.row;
        const account=book.accounts.find(candidate=>candidate.id===item.counter);
        if(!row||!account||(BigInt(row.amount)<0n?account.ownership?.purpose!=='receivable':account.role!=='liability')) {
          throw new Error('invalid_loan_account');
        }
      }
      if(item.action==='resolve') {
        const decisionId='review/'+crypto.randomUUID();
        result=decide(book,evidence,item.id,item.choice,decisionId,at,item.counter,false);
        if(item.remember) result=rememberRule(result.book,result.evidence,decisionId,'rule/'+crypto.randomUUID(),at);
      }
      else if(item.action==='match-overlap'||item.action==='keep-overlap') result=resolveOverlap(
        book,evidence,item.id,item.action==='match-overlap'?'match':'keep','review/'+crypto.randomUUID(),at,item.target);
      else if(item.action==='unmatch-transfer'||item.action==='rematch-transfer') result=changeTransfer(book,evidence,item,
        'transfer-review/'+crypto.randomUUID(),at);
      else if(item.action==='disable-broker-rule') {
        const rule=evidence.brokerRules?.find(row=>row.document===item.document&&row.locator===item.locator&&!row.disabledAt);
        if(!rule) throw new Error('invalid_rule_preview');
        result={book,evidence:validateEvidence({...evidence,brokerRules:evidence.brokerRules!.map(row=>row===rule?{...row,disabledAt:at}:row)},book)};
      }
      else if(item.action==='confirm-broker') {
        const pending=evidence.batches.find(batch=>batch.id===item.id&&batch.status==='pending'&&batch.documents.length===1);
        const doc=evidence.documents.find(item=>item.id===pending?.documents[0]);
        if(!doc) throw new Error('invalid_evidence_action');
        const scopes=brokerScopes(doc,item.mappings,book,item.edits);
        const balances=await this.ledger.rangeBalances(scopes.map(scope=>({id:scope.id,account:scope.wallet.id,currency:scope.cash.currency,
          from:scope.statement.from,to:scope.statement.to})));
        result=await postBrokerBatch(book,evidence,item.id,doc,scopes,at,balances,item.edits);
      }
      else if(item.action==='confirm-payroll'||item.action==='confirm-mapped') {
        const pending=evidence.batches.find(batch=>batch.id===item.id&&batch.status!=='reversed'&&!batch.events.length&&batch.documents.length===1);
        const doc=evidence.documents.find(entry=>entry.id===pending?.documents[0]);
        const wallet=book.accounts.find(account=>account.id===(item.action==='confirm-payroll'?item.account:item.mapping.account));
        if(!doc||doc.status!=='unsupported'||!await this.original(doc.id)||evidence.links.some(link=>link.document===doc.id)||
          !wallet||wallet.role!=='asset'||wallet.componentOf||wallet.security||wallet.profile?.archived||
          wallet.currency!==(item.action==='confirm-payroll'?item.slip.currency:item.mapping.currency))
          throw new Error('mapping_requires_original');
        let updated:EvidenceDocument;
        if(item.action==='confirm-payroll') {
          if(doc.format!=='pdf'||item.slip.id!=='mapped/'+doc.id) throw new Error('mapping_invalid');
          payrollTotals(item.slip);
          updated={...doc,status:'parsed',parser:'manual-payroll-v1',payroll:{
            format:'aurum-payroll-v1',institution:'SMRT',account:wallet.id.slice(8),slip:item.slip
          }};
        } else updated=manualDocument(doc,item.mapping);
        const amended={...evidence,documents:evidence.documents.map(entry=>entry.id===doc.id?updated:entry),
          batches:evidence.batches.map(batch=>batch.id===item.id?{...batch,status:'pending' as const}:batch)};
        book=await this.ledger.matchingBook(amended);
        result=confirmBatch(book,amended,item.id,at,false);
        verifyBalanceBatch=item.id;
      }
      else if(item.action==='confirm-bank') {
        const pending=evidence.batches.find(batch=>batch.id===item.id&&batch.status==='pending'&&batch.documents.length===1);
        const doc=evidence.documents.find(entry=>entry.id===pending?.documents[0]);
        if(!doc) throw new Error('bank_correction_invalid');
        const corrected=correctBankRows(doc,item.edits);
        const amended={...evidence,documents:evidence.documents.map(entry=>entry.id===doc.id?corrected:entry)};
        book=await this.ledger.matchingBook(amended);
        result=confirmBatch(book,amended,item.id,at,false);
        verifyBalanceBatch=item.id;
      }
      else if(item.action==='confirm') {
        const batch=evidence.batches.find(batch=>batch.id===item.id);
        if(batch?.status==='pending'&&evidence.documents.some(doc=>batch.documents.includes(doc.id)&&doc.statementCheck&&!cleanStatement(doc)))
          throw new Error('statement_reconciliation_failed');
        result=confirmBatch(book,evidence,item.id,at,false);
        if(batch?.status==='pending') verifyBalanceBatch=item.id;
      }
      else if(item.action==='anchor') result=acceptAnchor(book,evidence,item.id,at);
      else if(item.action==='disable-rule') result=disableRule(book,evidence,item.id,at);
      else if(item.action==='apply-rule') result=applyRule(book,evidence,item.id,item.items,'rule-run/'+crypto.randomUUID(),at);
      else if(item.action==='undo-rule-run') result=undoRuleRun(book,evidence,item.id,at);
      else if(item.action==='delete'&&batch?.status==='pending') result={book,evidence:{...evidence,
        batches:evidence.batches.map(entry=>entry.id===item.id?{...entry,status:'reversed',reversedAt:at}:entry)}};
      else if(item.action==='reverse'||item.action==='delete') result=undoBatch(book,evidence,item.id,at,false);
      else result=undoDecision(book,evidence,item.id,'undo-review/'+crypto.randomUUID(),at,false);
      if(verifyBalanceBatch) {
        if((item.action==='confirm'||item.action==='confirm-bank')&&item.overlaps?.length) {
          const documents=evidence.batches.find(entry=>entry.id===verifyBalanceBatch)?.documents??[];
          for(const choice of item.overlaps) {
            if(!documents.includes(choice.id.split('/')[0])) throw new Error('invalid_overlap_review');
            result=resolveOverlap(result.book,result.evidence,choice.id,choice.choice,'review/'+crypto.randomUUID(),at,choice.target);
          }
        }
        await this.verifyBalancePosting(result.evidence,verifyBalanceBatch,result.book.events.slice(book.events.length));
      }
    } catch(error) {
      if(error instanceof Error&&(['statement_reconciliation_failed','invalid_overlap_review','invalid_transfer_review','invalid_rule_preview'].includes(error.message)||error.message.startsWith('broker_')||error.message.startsWith('bank_correction_')||error.message.startsWith('mapping_'))) throw new HttpError(422,error.message);
      if(item.action==='delete'&&error instanceof Error&&error.message==='undoClassificationFirst') {
        throw new HttpError(409,'statement_has_classification');
      }
      throw new HttpError(422,'invalid_evidence_action');
    }
    return this.ledger.commit(move,{},undefined,{
      writes:[await this.metadataWrite(result.evidence)],
      legacy:{accounts:result.book.accounts.slice(book.accounts.length),events:result.book.events.slice(book.events.length)}
    });
  }
  async verifyBalancePosting(evidence:Evidence,id:string,entries:JournalEvent[],newAccounts:ReadonlySet<string>=new Set()) {
    const batch=evidence.batches.find(item=>item.id===id);
    const docs=evidence.documents.filter(doc=>batch?.documents.includes(doc.id)&&doc.rows?.length&&cleanStatement(doc));
    const scoped=await this.ledger.evidenceBalances(docs);
    const linked=new Set(evidence.links.map(link=>link.document+'/'+link.locator));
    for(const doc of docs) {
      const prior=scoped.get(doc.id),report=doc.report!;
      const account='account/'+report.account;
      // Unknown initial cash requires the existing source-supplied opening anchor.
      // No posting is permitted against a known inconsistent opening or uncovered movements.
      if(!prior||!prior.available&&!newAccounts.has(account)||prior.hasEarlier&&prior.opening!==BigInt(report.opening)||doc.rows?.some((row,index)=>
        !linked.has(doc.id+'/'+rowLocator(row,index)))) throw new Error('statement_reconciliation_failed');
      const appended=entries.filter(event=>event.posted&&event.posted>=report.from&&event.posted<=report.to)
        .flatMap(event=>event.postings).filter(line=>line.account===account)
        .reduce((sum,line)=>sum+BigInt(line.units),0n);
      if(prior.movement+appended!==BigInt(report.closing)-BigInt(report.opening)) throw new Error('statement_reconciliation_failed');
    }
  }
  async migrate(move:Move,state:State,originals:Array<{file:FileRecord;bytes:Uint8Array<ArrayBuffer>}>,files:OriginalFiles) {
    const replay=await this.ledger.replay(move);
    if(replay) return replay;
    if((await this.ledger.head()).mode!=='empty'||await this.ledger.isLegacy()) throw new HttpError(409,'migration_requires_empty_workspace');
    const {journal,evidence,...legacy}=state;
    if(!journal) throw new HttpError(422,'invalid_archive');
    const byId=new Map(state.accounts.map(account=>['account/'+account.id,account]));
    const accounts=journal.accounts.map(item=>{
      const record=byId.get(item.id);
      if(!record) return item;
      const purpose=record.kind==='bank'?'cash':record.kind;
      return {...item,label:item.label??record.name,ownership:item.ownership?{...item.ownership,purpose}:item.ownership};
    });
    const writes=[this.legacyWrite(legacy)];
    if(evidence) writes.push(await this.metadataWrite(evidence));
    for(const item of originals) await files.save(item.file,item.bytes);
    if(originals.length) writes.push(this.db.prepare("INSERT INTO ledger_original SELECT value->>'$.id',value->>'$.mime',value->>'$.size',value->>'$.stored_at',? FROM json_each(?)")
      .bind(move.revision+1,JSON.stringify(originals.map(item=>item.file))));
    return this.ledger.commit(move,{},undefined,{empty:true,writes,legacy:{accounts,events:journal.events}});
  }
  private checked(evidence:Evidence,book:Book) {
    try {return validateEvidence(evidence,book);}
    catch {throw new HttpError(422,'invalid_evidence');}
  }
}
