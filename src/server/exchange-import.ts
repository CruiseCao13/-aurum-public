import type {LedgerStorage} from './ledger-storage.ts';
import {IncrementalLedger,type Move} from './incremental.ts';
import {UnifiedEvidence} from './unified-evidence.ts';
import type {OriginalFiles} from './archive.ts';
import {sha256} from './crypto.ts';
import {HttpError} from './state.ts';
import {exchangeVersion} from '../finance/exchange-schema.ts';
import {
  bankCheck,brokerObservation,classify,dateAfter,ExchangeError,exchangeAliasType,exchangeMoment,exchangePayroll,
  institution,minor,readExchange,sourceHash,type CheckedExchange
} from '../finance/exchange.ts';
import {bankOverlap} from '../finance/bank-overlap.ts';
import {validateEvidence,type BankRow,type EvidenceDocument} from '../finance/evidence.ts';
import {dayBefore,missingMonths} from '../finance/history.ts';
import {accountKey,append,exactDecimal,systemAccount,type JournalAccount,type JournalEvent} from '../finance/journal.ts';
import {confirmBatch,exceptions} from '../finance/reconciliation.ts';
import {pair} from '../finance/operations.ts';
import {singaporeDate} from '../core.ts';

const encoder=new TextEncoder();
const eligible=(account:JournalAccount,kind:'bank'|'investment',currency:string)=>
  account.role==='asset'&&!account.componentOf&&!account.profile?.archived&&account.currency===currency&&(account.profile?.kind===kind||kind==='bank'&&account.profile?.kind==='savings');

type Preview=Awaited<ReturnType<ExchangeImport['preview']>>;
export type ExchangePreview=Preview;

export class ExchangeImport {
  private readonly ledger:IncrementalLedger;
  private readonly evidence:UnifiedEvidence;
  constructor(storage:LedgerStorage,ledger:IncrementalLedger) {
    this.ledger=ledger;this.evidence=new UnifiedEvidence(storage,ledger);
  }
  async preview(bytes:Uint8Array<ArrayBuffer>,name:string) {
    return (await this.plan(bytes,name)).preview;
  }
  async commit(move:Move,bytes:Uint8Array<ArrayBuffer>,name:string,files:OriginalFiles) {
    const repeat=await this.ledger.replay(move);
    if(repeat) return repeat;
    const plan=await this.plan(bytes,name);
    if(plan.preview.revision!==move.revision) throw new HttpError(409,'revision_conflict');
    if(!plan.change) return {revision:move.revision,replayed:true,duplicate:true};
    const {accounts,events,evidence,original,batchId}=plan.change;
    try {await this.evidence.verifyBalancePosting(evidence,batchId,events,new Set(accounts.map(account=>account.id)));}
    catch(error) {
      if(error instanceof Error&&error.message==='statement_reconciliation_failed') throw new HttpError(422,error.message);
      throw error;
    }
    const metadata=await this.evidence.metadataWrite(evidence);
    await files.save(original,bytes);
    return this.ledger.commit(move,{},undefined,{
      legacy:{accounts,events},writes:[metadata,this.evidence.fileWrite(original,move.revision+1)]
    });
  }
  private async plan(bytes:Uint8Array<ArrayBuffer>,name:string) {
    let input:CheckedExchange;
    try {input=readExchange(bytes);}
    catch(error) {
      throw new HttpError(422,error instanceof ExchangeError?error.message:'invalid_json');
    }
    const digest=await sha256(bytes),at=new Date().toISOString(),today=singaporeDate(new Date(at));
    const initial=await this.ledger.assertReadable(),stored=await this.evidence.evidence();
    const chart=(await this.ledger.overview(today.slice(0,7))).chart;
    const {data,sources}=input;
    const dateClaims=data.sources.some(source=>source.period_end>today)||
      data.payroll.some(item=>item.credit_date&&item.credit_date>today);
    if(dateClaims) throw new HttpError(422,'exchange_future_dates');
    const priorDocs=stored.documents.filter(doc=>stored.batches.some(batch=>batch.status==='confirmed'&&batch.documents.includes(doc.id)));
    const imported=new Set(priorDocs.flatMap(doc=>doc.exchange?.sourceHash&&doc.exchange.sourceDataHash?
      [doc.exchange.sourceHash+'/'+doc.exchange.sourceDataHash]:[]));
    const dataHashes=await Promise.all(data.sources.map(async source=>{
      const records=[data.bank_statements,data.bank_transactions,data.payroll,data.broker_statements].map(items=>items
        .filter(item=>item.source_id===source.id)
        .map(({source_id,...record})=>{void source_id;return stableJson(record);}).sort());
      return [source.id,await sha256(encoder.encode(JSON.stringify(records)))] as const;
    }));
    const bySourceData=new Map(dataHashes);
    const skip=new Set(data.sources.filter(source=>imported.has(sourceHash(source)+'/'+bySourceData.get(source.id))).map(source=>source.id));
    const mappings=resolveAccounts(input,stored.documents,chart);
    const preview={
      revision:initial.revision,version:exchangeVersion,baseCurrency:data.base_currency,zone:data.timezone,status:data.status,
      sources:data.sources.map(source=>({name:source.filename,from:source.period_start,to:source.period_end,duplicate:skip.has(source.id)})),
      accounts:[...mappings.values()].map(({account,created,suffix})=>({
        id:account.id,name:account.label??account.id,institution:account.profile?.institution,currency:account.currency,
        created,ownership:account.ownership?.beneficial??'unknown',ppm:account.ownership?.ppm??null,suffix
      })),
      bankRows:data.bank_transactions.length,payroll:data.payroll.length,holdings:data.broker_statements.reduce((sum,row)=>sum+row.positions.length,0),
      openingCount:0,posted:0,duplicates:0,unresolved:0,transferCandidates:0,matchedTransfers:0,
      statements:[] as Array<{account:string;from:string;to:string;issue:string[];closing:string|null;difference:string|null}>,
      gaps:[] as Array<{account:string;months:string[]}>,
      transfers:[] as Array<{account:string;date:string;description:string;amount:string;currency:BankRow['currency']}>,
      otherIssues:[] as Array<{name:string;issues:string[]}>,
      reviewNotes:data.review_notes,duplicate:!data.sources.some(source=>!skip.has(source.id))
    };
    if(preview.duplicate||stored.documents.some(doc=>doc.id===digest)) {
      if((await this.ledger.assertReadable()).revision!==initial.revision) throw new HttpError(409,'revision_conflict');
      return {preview:{...preview,duplicate:true}};
    }
    const newAccounts=[...new Map([...mappings.values()].filter(map=>map.created).map(map=>[map.account.id,map.account])).values()];
    const pendingDocs:EvidenceDocument[]=[];
    const used=new Set<string>();
    const existingIds=new Set(stored.documents.map(doc=>doc.id));
    const document=async(sourceId:string,key:string,detail:Partial<EvidenceDocument>):Promise<EvidenceDocument>=>{
      const source=sources.get(sourceId)!;
      const sha=sourceHash(source);
      const sourceDataHash=bySourceData.get(sourceId)!;
      const id=used.has(sha)||existingIds.has(sha)?await sha256(encoder.encode(sha+'/'+sourceDataHash+'/'+key)):sha;
      used.add(sha);
      return {id,name:source.filename,importedAt:at,format:'exchange',status:'parsed',parser:exchangeVersion,
        ...detail,exchange:{sourceHash:sha,sourceDataHash,packageId:digest,start:source.period_start,end:source.period_end,...detail.exchange}};
    };

    const bankDocs=priorDocs.filter(doc=>doc.report);
    const compare=bankOverlap(bankDocs);
    const mapped=(alias:string)=>mappings.get(alias)!.account;
    const allBank=data.bank_statements.slice().sort((a,b)=>a.period_start.localeCompare(b.period_start)||a.period_end.localeCompare(b.period_end));
    for(const report of allBank) {
      if(skip.has(report.source_id)) continue;
      const account=mapped(report.account_id),accountId=account.id.slice('account/'.length);
      const rows=(input.rows.get(report)??[]).slice().sort((a,b)=>a.page-b.page||a.source_row-b.source_row);
      const check=bankCheck(report,rows);
      const source=sources.get(report.source_id)!;
      const id=currentInstitution(account,source.institution);
      const referenceCounts=new Map<string,number>();
      for(const item of rows) {
        const reference=classify(item).reference;
        referenceCounts.set(reference,(referenceCounts.get(reference)??0)+1);
      }
      const bankRows:BankRow[]=rows.flatMap(item=>{
        if(!item.posted_date||minor(item.amount)===0n) return [];
        const category=classify(item);
        const target=category.counterparty?mapped(category.counterparty):undefined;
        const row:BankRow={
          institution:id,account:accountId,reference:referenceCounts.get(category.reference)!>1?category.reference+'.'+item.page+'.'+item.source_row:category.reference,
          referenceKind:referenceCounts.get(category.reference)!>1?'observed':category.referenceKind,
          activity:item.activity_date?exchangeMoment(item.activity_date,item.activity_time,data.timezone):undefined,posted:item.posted_date,
          booking:{date:item.posted_date},value:item.value_date??undefined,currency:item.currency,amount:String(minor(item.amount)),
          type:category.type,category:category.category,description:item.description,
          observedBalance:item.reported_balance===null?undefined:String(minor(item.reported_balance)),balance:check.running.get(item.id),
          location:{page:item.page,row:item.source_row,y:0},
          counterparty:target?.id.slice('account/'.length),transferRef:category.transferRef,
          fx:category.type==='transfer'&&minor(item.amount)<0n&&category.fx?{rate:category.fx,source:sourceHash(source)}:undefined
        };
        return [row];
      });
      const doc=await document(report.source_id,[accountId,report.period_start,report.period_end].join('/'),{
        format:check.opening===null||check.closing===null?'exchange':'csv',rows:bankRows,
        report:check.opening===null||check.closing===null?undefined:{format:'aurum-balance-v1',institution:id,account:accountId,currency:account.currency,
          from:report.period_start,to:report.period_end,opening:String(check.opening),closing:String(check.closing)},
        reportLocator:'OPEN',exchange:{issue:[...check.issue]},
        statementCheck:check.opening===null||check.closing===null?undefined:
          {discrepancy:String(check.discrepancy??0n),mismatch:check.issue}
      });
      // Incomplete balance-only evidence remains visible without entering the ledger.
      if(check.opening===null||check.closing===null) doc.rows=undefined;
      preview.duplicates+=compare(doc);
      pendingDocs.push(doc);bankDocs.push(doc);
      preview.statements.push({account:account.label??account.id,from:report.period_start,to:report.period_end,
        closing:report.closing,difference:check.discrepancy?.toString()??null,issue:doc.exchange!.issue!});
    }

    const possible=[...priorDocs,...pendingDocs].flatMap(doc=>doc.statementCheck?.mismatch.length?[]:doc.rows??[]);
    for(const slip of data.payroll) {
      if(skip.has(slip.source_id)) continue;
      const account=mapped(slip.deposit_account_id),appAccount=account.id.slice('account/'.length);
      const matches=new Set(possible.filter(row=>!row.review&&row.account===appAccount&&row.type==='salary'&&row.currency===slip.currency&&
        slip.net!==null&&String(minor(slip.net))===row.amount&&slip.credit_date&&Math.abs(Date.parse(slip.credit_date)-Date.parse(row.posted))<=7*86400000)
        .map(row=>row.reference));
      const payroll=exchangePayroll(slip,matches.size===1?[...matches][0]:'unmatched/'+sourceHash(sources.get(slip.source_id)!));
      pendingDocs.push(await document(slip.source_id,'payroll',{
        format:payroll?'payroll':'exchange',payroll:payroll?{format:'aurum-payroll-v1',institution:'SMRT',account:appAccount,slip:payroll}:undefined,
        exchange:{payrollDetail:slip,issue:payroll?(matches.size===1?[]:['payroll_unmatched']):['payroll_unreconciled']}
      }));
    }
    for(const report of data.broker_statements) {
      if(skip.has(report.source_id)) continue;
      const account=mapped(report.account_id);
      const broker=brokerObservation(report,account.id);
      const issue:string[]=[];
      if(broker.difference===null) issue.push('broker_incomplete');
      else if(minor(broker.difference)!==0n) issue.push('broker_difference');
      pendingDocs.push(await document(report.source_id,account.id+'/'+report.as_of,{exchange:{broker,issue}}));
    }
    for(const source of data.sources) {
      const sha=sourceHash(source);
      if(!used.has(sha)&&!skip.has(source.id)) pendingDocs.push(await document(source.id,'source',{exchange:{issue:['source_only']}}));
    }
    for(const account of mappings.values()) {
      const occurrences=bankDocs.filter(doc=>doc.report?.account===account.account.id.slice('account/'.length)&&!doc.statementCheck?.mismatch.length);
      const intervals=occurrences.map(doc=>doc.report!).sort((a,b)=>a.from.localeCompare(b.from));
      if(intervals.length>1) {
        for(const doc of pendingDocs.filter(item=>item.report?.account===account.account.id.slice('account/'.length))) {
          const report=doc.report!;
          if(intervals.some(prior=>dateAfter(prior.to)===report.from&&prior.closing!==report.opening)) {
            doc.exchange?.issue?.push('continuity');
            doc.statementCheck?.mismatch.push('continuity');
          }
        }
        const months=missingMonths(intervals,intervals[0].from.slice(0,7),intervals.at(-1)!.to.slice(0,7));
        if(months.length) preview.gaps.push({account:account.account.label??account.account.id,months});
      }
    }

    const packet:EvidenceDocument={id:digest,name,importedAt:at,format:'exchange',status:'parsed',parser:exchangeVersion,exchange:{
      packageVersion:exchangeVersion,accounts:[...mappings].map(([alias,{account,suffix,kind,provider}])=>({
        alias,account:account.id,suffix,type:kind,institution:provider,currency:account.currency
      }))
    }};
    const batchId='exchange/'+digest;
    const docs=[...pendingDocs,packet];
    const pending={...stored,documents:[...stored.documents,...docs],batches:[...stored.batches,
      {id:batchId,at,documents:docs.map(doc=>doc.id),status:'pending' as const,events:[]}]};
    const starting=await this.ledger.matchingBook(pending);
    const occupied=await this.ledger.occupiedAccounts([...mappings.values()].map(({account})=>account.id));
    const anchors:JournalEvent[]=[],equity=new Map<string,JournalAccount>();
    for(const {account} of mappings.values()) {
      if(occupied.has(account.id)||anchors.some(event=>event.postings.some(line=>line.account===account.id))) continue;
      const available=bankDocs.filter(doc=>doc.report?.account===account.id.slice('account/'.length));
      const earliest=available.sort((a,b)=>a.report!.from.localeCompare(b.report!.from))[0];
      if(!earliest||!pendingDocs.includes(earliest)||earliest.statementCheck?.mismatch.length||
        earliest.rows?.some(row=>row.review)||earliest.exchange?.issue?.includes('continuity')) continue;
      const {from,opening}=earliest.report!;
      const value=BigInt(opening);
      if(!value) continue;
      const offset=systemAccount('equity',account.currency,'statement-opening');
      const date=dayBefore(from);
      const event=pair({id:'anchor/'+account.id+'/'+date,posted:date,recordedAt:at,sourceKeys:['opening/'+account.id+'/'+date],
        memo:'Statement opening'},'opening',value>0n?account:offset,value>0n?offset:account,value>0n?value:-value);
      equity.set(offset.id,offset);
      anchors.push(event);
      pending.links=[...pending.links,{document:earliest.id,locator:'OPEN',event:event.id}];
    }
    const opened=append(starting,[...newAccounts,...equity.values()],anchors,false);
    const result=confirmBatch(opened,pending,batchId,at,false);
    const batch=result.evidence.batches.find(item=>item.id===batchId)!;
    batch.events=[...anchors.map(event=>event.id),...batch.events];
    const events=result.book.events.slice(starting.events.length);
    const original={id:digest,mime:'application/json',size:bytes.byteLength,stored_at:at};
    const currentIds=new Set(starting.accounts.map(account=>account.id));
    const accounts=result.book.accounts.filter(account=>!currentIds.has(account.id));
    const docIds=new Set(pendingDocs.map(doc=>doc.id));
    const held=exceptions(result.book,result.evidence).filter(item=>docIds.has(item.document));
    const overlapIssues=pendingDocs.flatMap(doc=>(doc.rows??[]).filter(row=>row.review)).length;
    preview.openingCount=anchors.length;
    preview.posted=events.filter(event=>event.kind!=='opening').length;
    preview.matchedTransfers=new Set(events.filter(event=>event.kind==='send'||event.kind==='receive').flatMap(event=>event.flow?[event.flow]:[])).size;
    const transfers=held.flatMap(item=>item.reason==='transfer'&&item.row?[item.row]:[]);
    preview.transferCandidates=transfers.length;
    preview.transfers=transfers.slice(0,30).map(row=>({
      account:result.book.accounts.find(account=>account.id===accountKey(row.account))?.label??row.account,
      date:row.posted,description:row.description,amount:row.amount,currency:row.currency
    }));
    const sourceIssues=pendingDocs.filter(doc=>doc.exchange?.issue?.some(issue=>issue!=='payroll_unmatched')).length;
    preview.otherIssues=pendingDocs.flatMap(doc=>!doc.report&&doc.exchange?.issue?.length?[{name:doc.name,issues:doc.exchange.issue}]:[]);
    preview.unresolved=held.filter(item=>!item.row?.review).length+overlapIssues+sourceIssues;
    if(encoder.encode(JSON.stringify(events)).length>850_000||result.book.accounts.length>512) throw new HttpError(413,'exchange_ledger_limit');
    if((await this.ledger.assertReadable()).revision!==initial.revision) throw new HttpError(409,'revision_conflict');
    return {preview,change:{accounts,events,evidence:validateEvidence(result.evidence,result.book),original,batchId}};
  }
}

function currentInstitution(account:JournalAccount,fallback:string) {return institution(account.profile?.institution??fallback);}
function stableJson(value:unknown):string {
  if(Array.isArray(value)) return '['+value.map(stableJson).join(',')+']';
  if(value&&typeof value==='object') return '{'+Object.entries(value).sort(([a],[b])=>a.localeCompare(b))
    .map(([key,item])=>JSON.stringify(key)+':'+stableJson(item)).join(',')+'}';
  return JSON.stringify(value);
}

function resolveAccounts(input:CheckedExchange,docs:EvidenceDocument[],chart:JournalAccount[]) {
  const prior=new Map(docs.flatMap(doc=>(doc.exchange?.accounts??[]).map(item=>[item.alias,item] as const)));
  const current=new Map(chart.map(account=>[account.id,account]));
  const result=new Map<string,{account:JournalAccount;created:boolean;kind:'bank'|'broker';suffix:string|null;provider:string}>();
  for(const row of input.accounts.values()) {
    const provider=institution(row.institution),known=prior.get(row.id),kind=exchangeAliasType(row);
    if(known&&(known.currency!==row.currency||known.institution!==provider||known.type!==row.type||
        known.suffix&&row.masked_suffix&&known.suffix.replace(/\D/g,'')!==row.masked_suffix.replace(/\D/g,''))) throw new HttpError(409,'exchange_account_conflict');
    let account=known?current.get(known.account):current.get(accountKey('exchange/'+row.id))??current.get(accountKey(row.id));
    if(account&&(!eligible(account,kind,row.currency)||currentInstitution(account,provider)!==provider)||known&&!account) throw new HttpError(409,'exchange_account_conflict');
    if(!account) {
      const matching=chart.filter(item=>eligible(item,kind,row.currency)&&
        currentInstitution(item,'')===provider&&item.label?.toLowerCase()===row.name.toLowerCase());
      if(matching.length>1||matching.some(item=>[...prior.values()].some(alias=>alias.account===item.id&&alias.suffix&&row.masked_suffix&&
        alias.suffix.replace(/\D/g,'')!==row.masked_suffix.replace(/\D/g,'')))) throw new HttpError(409,'exchange_account_ambiguous');
      account=matching[0];
    }
    const created=!account;
    const share=row.ownership_share==null?null:exactDecimal(String(row.ownership_share));
    account??={id:accountKey('exchange/'+row.id),label:row.name,role:'asset',currency:row.currency,profile:{kind,institution:provider},
      ownership:{registration:[],beneficial:row.ownership??'unknown',purpose:kind==='investment'?'investment':'cash',
        scope:row.ownership==='custodial'?'excluded':'included',
        ppm:share?Number(share.coefficient*1000000n/share.scale):row.ownership==='personal'&&row.ownership_share!==null?1000000:null}};
    if([...result.values()].some(item=>item.account.id===account.id)) throw new HttpError(409,'exchange_account_ambiguous');
    result.set(row.id,{account,created,kind:row.type,suffix:row.masked_suffix,provider});
  }
  return result;
}
