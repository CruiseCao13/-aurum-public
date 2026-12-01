import {watchlistSchema} from '../finance/security-search.ts';
import {mergeMarketHistory,parseMarketHistory} from '../finance/market-history.ts';
import {currencies,singaporeDate,type Currency} from '../core.ts';
import {combineExchangeHoldings,exchangeSnapshots} from '../finance/exchange-portfolio.ts';
import {brokerStatementReturns,investmentAllocation} from '../finance/investment-returns.ts';
import {brokeragePerformance,brokerStatements} from '../finance/broker.ts';
import {wealthRanges,type WealthRange} from '../finance/wealth-history.ts';
import {day,decimalUnits,eventId} from '../finance/incremental.ts';
import {exchangeLimit} from '../finance/exchange-schema.ts';
import {LedgerReads} from './ledger-reads.ts';
import {fileId,UnifiedEvidence} from './unified-evidence.ts';
import {IncrementalLedger} from './incremental.ts';
import {ExchangeImport} from './exchange-import.ts';
import {sha256} from './crypto.ts';
import {HttpError} from './state.ts';
import {bounded,requireType,operation,queryNumber} from './request-body.ts';
import type {LedgerStorage} from './ledger-storage.ts';
import type {OriginalFiles} from './archive.ts';
import {z} from 'zod';
const decoder=new TextDecoder('utf-8',{fatal:true});
type ResponseFactory=(value:unknown,status?:number,headers?:HeadersInit)=>Response;

// Shared ledger routes. The caller establishes authorization and supplies the storage.
export async function ledgerApi(request:Request,path:string,storage:LedgerStorage,originals:()=>OriginalFiles,
  json:ResponseFactory,recent:()=>boolean):Promise<Response|undefined> {
  const ledger=new IncrementalLedger(storage);
  const query=new URL(request.url).searchParams;
  if(request.method==='POST'&&['/accounts/delete','/transactions/change'].includes(path)) {
    if(!recent()) throw new HttpError(403,'fresh_access_required');
    requireType(request,'application/json');
    const op=operation(request,path),body=await bounded(request,4096);
    let input:unknown;
    try {input=JSON.parse(decoder.decode(body));} catch {throw new HttpError(400,'invalid_json');}
    const move={id:op.key,revision:op.base,hash:await sha256(body)};
    if(path==='/accounts/delete') {
      const args=z.strictObject({id:eventId}).safeParse(input);
      if(!args.success) throw new HttpError(422,'invalid_account');
      return json(await ledger.deleteAccount(move,args.data.id));
    }
    const args=z.discriminatedUnion('action',[
      z.strictObject({action:z.literal('delete'),id:eventId}),
      z.strictObject({action:z.literal('correct'),id:eventId,posted:day,amount:z.string().regex(/^[1-9]\d{0,28}$/),memo:z.string().max(400)})
    ]).safeParse(input);
    if(!args.success) throw new HttpError(422,'invalid_posting');
    return json(await ledger.changeManualEntry(move,args.data.id,args.data.action==='correct'?args.data:{}));
  }
  if(path==='/accounts'&&request.method==='POST') {
    const op=operation(request,path);
    requireType(request,'application/json');
    const raw=await bounded(request,4096);
    let body:unknown;
    try {body=JSON.parse(decoder.decode(raw));} catch {throw new HttpError(400,'invalid_json');}
    return json(await ledger.editAccount({id:op.key,revision:op.base,hash:await sha256(raw)},body));
  }
  if(request.method==='POST'&&['/exchange/preview','/exchange/confirm'].includes(path)) {
    requireType(request,'application/json');
    const raw=await bounded(request,exchangeLimit);
    let name='Aurum Exchange.json';
    try {
      const supplied=decodeURIComponent(request.headers.get('X-Aurum-File-Name')??'');
      if(supplied.length<=200&&/^[^\u0000-\u001f\\/]+\.json$/i.test(supplied)) name=supplied;
    } catch { /* Keep the neutral display name for malformed input. */ }
    const exchange=new ExchangeImport(storage,ledger);
    if(path==='/exchange/preview') return json(await exchange.preview(raw,name));
    const op=operation(request,path);
    return json(await exchange.commit({id:op.key,revision:op.base,hash:await sha256(raw)},raw,name,originals()));
  }
  if(path==='/watchlist'&&['GET','POST'].includes(request.method)) {
    const before=await ledger.assertReadable();
    const evidence=new UnifiedEvidence(storage,ledger);
    if(request.method==='GET') {
      const current=await evidence.evidence();
      if((await ledger.assertReadable()).revision!==before.revision) throw new HttpError(409,'revision_conflict');
      return json({revision:before.revision,configured:current.watchlist!==undefined,symbols:current.watchlist??[]});
    }
    requireType(request,'application/json');
    const op=operation(request,path),raw=await bounded(request,4096);
    const move={id:op.key,revision:op.base,hash:await sha256(raw)};
    const previous=await ledger.replay(move);
    if(previous) return json(previous);
    let symbols;
    try {symbols=z.strictObject({symbols:watchlistSchema}).parse(JSON.parse(decoder.decode(raw))).symbols;}
    catch {throw new HttpError(422,'invalid_watchlist');}
    const current=await evidence.evidence();
    return json(await ledger.commit(move,{},undefined,{writes:[await evidence.metadataWrite({...current,watchlist:symbols})]}));
  }
  if(path==='/market-history'&&request.method==='POST') {
    requireType(request,'application/json');
    const op=operation(request,path),raw=await bounded(request,128*1024);
    const move={id:op.key,revision:op.base,hash:await sha256(raw)};
    const previous=await ledger.replay(move);
    if(previous) return json(previous);
    const evidence=new UnifiedEvidence(storage,ledger);
    const body=z.strictObject({csv:z.string()});
    let observations;
    try {observations=parseMarketHistory(body.parse(JSON.parse(decoder.decode(raw))).csv);}
    catch {throw new HttpError(422,'invalid_market_history');}
    const known=await evidence.evidence();
    try {
      known.marketHistory=mergeMarketHistory(known.marketHistory??[],observations);
    } catch(error) {throw new HttpError(422,error instanceof Error?error.message:'invalid_market_history');}
    return json(await ledger.commit(move,{},undefined,{writes:[await evidence.metadataWrite(known)]}));
  }
  if(path==='/portfolio'&&request.method==='GET') {
    await ledger.assertReadable();
    const evidence=await new UnifiedEvidence(storage,ledger).evidence();
    const approved=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
    const groups=new Map<string,{first:string;last:string}>();
    for(const doc of evidence.documents) {
      if(!approved.has(doc.id)) continue;
      for(const {broker,account,from,to} of brokerStatements(doc)) {
        const key=broker+'/'+account,group=groups.get(key);
        groups.set(key,{first:group&&group.first<from?group.first:from,last:group&&group.last>to?group.last:to});
      }
    }
    const holdings=[...groups.entries()].flatMap(([key,{first,last}])=>
      brokeragePerformance(evidence,first,last).filter(row=>row.broker+'/'+row.account===key));
    const snapshots=exchangeSnapshots(evidence);
    return json({holdings:combineExchangeHoldings(holdings,snapshots),snapshots});
  }
  if(path.startsWith('/evidence')) {
    const evidence=new UnifiedEvidence(storage,ledger);
    if(path==='/evidence'&&request.method==='GET') return json(await evidence.workspace());
    if(path==='/evidence/statements'&&request.method==='GET') {
      const account=eventId.safeParse(query.get('account'));
      if(!account.success) throw new HttpError(400,'invalid_account');
      return json(await evidence.statements(account.data));
    }
    if(path==='/evidence/links'&&request.method==='GET') {
      const event=eventId.safeParse(query.get('event'));
      if(!event.success) throw new HttpError(400,'invalid_event');
      return json(await evidence.links(event.data));
    }
    const original=/^\/evidence\/originals\/([^/]+)$/.exec(path);
    if(original&&request.method==='GET'&&fileId.safeParse(original[1]).success) {
      const record=await evidence.original(original[1]);
      if(!record) throw new HttpError(404,'not_found');
      return new Response(await originals().read(record),{headers:{
        'Content-Type':'application/octet-stream','Content-Disposition':'attachment'
      }});
    }
    if(request.method==='POST'&&['/evidence/stage','/evidence/action'].includes(path)) {
      const op=operation(request,path);
      requireType(request,'application/json');
      const raw=await bounded(request,path==='/evidence/stage'?6*1024*1024:96*1024);
      const move={id:op.key,revision:op.base,hash:await sha256(raw)};
      let body:unknown;
      try {body=JSON.parse(decoder.decode(raw));} catch {throw new HttpError(400,'invalid_json');}
      if(path==='/evidence/action'&&body&&typeof body==='object'&&'action' in body&&body.action==='delete'&&
         !recent()) throw new HttpError(403,'fresh_access_required');
      return json(path==='/evidence/stage'?await evidence.stage(move,body,originals()):await evidence.action(move,body));
    }
    throw new HttpError(404,'not_found');
  }
  if(request.method==='GET'&&path==='/overview') {
    const view=await ledger.overview(query.get('month')??'');
    return json({api:2,...view},200,{ETag:`"${view.revision}"`});
  }
  if(request.method==='GET'&&path==='/transactions') {
    return json(await new LedgerReads(storage,ledger).transactions({
      through:queryNumber(query.get('through')),cursor:query.get('cursor')??undefined,
      account:query.get('account')??undefined,currency:query.get('currency')??undefined,
      kind:query.get('kind')??undefined,search:query.get('search')??undefined
    }));
  }
  if(request.method==='GET'&&(path==='/snapshots'||path==='/wealth-history')) {
    const currency=query.get('currency') as Currency;
    if(!currencies.includes(currency)) throw new HttpError(400,'invalid_currency');
    const reads=new LedgerReads(storage,ledger);
    if(path==='/snapshots') return json(await reads.snapshots(currency));
    const period=(query.get('range')??'1M') as WealthRange;
    if(!wealthRanges.includes(period)) throw new HttpError(400,'invalid_range');
    const history=await reads.wealthHistory(currency,period);
    return json(query.has('range')?history:history.points);
  }
  if(request.method==='GET'&&path==='/reports') {
    const annual=query.get('year')==='2026';
    const today=singaporeDate();
    const base=query.get('currency') as Currency|null;
    if(base&&!currencies.includes(base)) throw new HttpError(400,'invalid_currency');
    const reads=new LedgerReads(storage,ledger);
    const result=await reads.report(annual?'2026-01-01':query.get('from')??'',
      annual?today<'2026-12-31'?today:'2026-12-31':query.get('to')??'');
    const evidence=await new UnifiedEvidence(storage,ledger).evidence();
    const snapshots=exchangeSnapshots(evidence,result.to);
    const brokerage=combineExchangeHoldings(brokeragePerformance(evidence,result.from,result.to),snapshots);
    const allocation=investmentAllocation(brokerage.map(row=>({...row,
      marketValue:row.status==='conflicting_statements'?null:row.marketValue})),result.to);
    const returns=brokerStatementReturns(evidence,result.from,result.to);
    const attribution=base?await reads.investmentAttribution(result.from,result.to,base,evidence.marketHistory??[]):[];
    if((await ledger.assertReadable()).revision!==result.revision) throw new HttpError(409,'revision_conflict');
    return json({...result,brokerage,...(annual?{year:2026}:{}),...(attribution.length?{attribution}:{}),
      ...(allocation.length?{allocation}:{}),...(returns.length?{investmentReturns:returns}:{}),
      ...(snapshots.length?{brokerageSnapshots:snapshots}:undefined)});
  }
  if(request.method==='GET'&&path==='/events') {
    const raw=query.get('account');
    if(raw!==null&&!eventId.safeParse(raw).success) throw new HttpError(400,'invalid_account');
    return json(await ledger.activity({account:raw??undefined,before:queryNumber(query.get('before')),
      through:queryNumber(query.get('through')),limit:queryNumber(query.get('limit'))}));
  }
  if(request.method==='GET'&&path==='/reconciliation') {
    const account=eventId.safeParse(query.get('account')),from=day.safeParse(query.get('from')),to=day.safeParse(query.get('to'));
    if(!account.success||!from.success||!to.success||from.data>to.data) throw new HttpError(400,'invalid_range');
    const result=await ledger.reconciliation(account.data,from.data,to.data);
    const statement=query.get('closing');
    if(statement===null) return json(result);
    const closing=decimalUnits.safeParse(statement);
    if(!closing.success) throw new HttpError(400,'invalid_statement_balance');
    const difference=BigInt(result.closing)-BigInt(closing.data);
    return json({...result,statementClosing:closing.data,difference:String(difference),matched:difference===0n});
  }
  if(request.method==='POST'&&path==='/commands') {
    requireType(request,'application/json');
    const op=operation(request,path);
    const body=await bounded(request,256*1024);
    let input:unknown;
    try {input=JSON.parse(decoder.decode(body));} catch {throw new HttpError(400,'invalid_json');}
    return json(await ledger.commit({id:op.key,revision:op.base,hash:await sha256(body)},input));
  }
}
