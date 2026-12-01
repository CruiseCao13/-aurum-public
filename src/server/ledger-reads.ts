import {attributeSecurity} from '../finance/investment-attribution.ts';
import {datedMarketData,type MarketObservation} from '../finance/market-history.ts';
import {z} from 'zod';
import {currencies,singaporeDate,valuation,type Currency,type Fx} from '../core.ts';
import {eventSchema,type JournalAccount,type JournalEvent} from '../finance/journal.ts';
import {dailyWealth,wealthPointOn,type DailyPosting,type WealthHistory,type WealthRange} from '../finance/wealth-history.ts';
import {day,eventId} from '../finance/incremental.ts';
import {cashStatement,flowValues,monthlySavings,summarizedReport,type ReportFlow} from '../finance/report.ts';
import type {LedgerStorage} from './ledger-storage.ts';
import type {IncrementalLedger} from './incremental.ts';
import {dayBefore} from '../finance/history.ts';
import {dateAfter} from '../finance/exchange.ts';
import {legacySchema,UnifiedEvidence} from './unified-evidence.ts';
import {HttpError} from './state.ts';

const cursor=z.tuple([z.string().max(10),z.string().max(24),z.number().int().positive().max(100_000_000)]);
const querySchema=z.strictObject({
  through:z.number().int().min(0).max(100_000_000).optional(),cursor:z.string().max(140).optional(),
  account:eventId.optional(),currency:z.enum(currencies).optional(),kind:eventSchema.shape.kind.optional(),
  search:z.string().trim().min(1).max(100).optional()
});
type EventRow={seq:number;payload:string;day:string;instant:string};
const dateKey="coalesce(json_extract(e.payload,'$.dates.activity.date'),e.posted,'')";
const stampKey="coalesce(strftime('%Y-%m-%dT%H:%M:%fZ',json_extract(e.payload,'$.dates.activity.instant')),'')";

export class LedgerReads {
  private readonly storage:LedgerStorage;
  private readonly ledger:IncrementalLedger;
  constructor(storage:LedgerStorage,ledger:IncrementalLedger) {this.storage=storage;this.ledger=ledger;}
  async transactions(input:unknown) {
    const args=querySchema.safeParse(input);
    if(!args.success) throw new HttpError(400,'invalid_filters');
    const {search,currency,account,kind}=args.data;
    const head=await this.ledger.assertReadable(),through=args.data.through??head.sequence;
    if(through>head.sequence) throw new HttpError(400,'invalid_cursor');
    let before:[string,string,number]|undefined;
    try {if(args.data.cursor) before=cursor.parse(JSON.parse(args.data.cursor));}
    catch {throw new HttpError(400,'invalid_cursor');}
    const clauses=['e.seq<=?'];
    const params:Array<string|number>=[through];
    if(kind) {clauses.push("json_extract(e.payload,'$.kind')=?");params.push(kind);}
    if(account) {clauses.push('EXISTS(SELECT 1 FROM ledger_line l WHERE l.account=? AND l.seq=e.seq)');params.push(account);}
    if(currency) {
      clauses.push("EXISTS(SELECT 1 FROM json_each(e.payload,'$.postings') p JOIN ledger_chart c ON c.id=p.value->>'$.account' WHERE c.payload->>'$.currency'=?)");
      params.push(currency);
    }
    if(search) {
      clauses.push("instr(lower(coalesce(json_extract(e.payload,'$.memo'),'') || ' ' || json_extract(e.payload,'$.sourceKeys')),lower(?))>0");
      params.push(search);
    }
    if(before) {clauses.push(`(${dateKey},${stampKey},e.seq)<(?,?,?)`);params.push(...before);}
    const session=this.storage.withSession('first-primary');
    const result=await session.prepare(`SELECT e.seq,e.payload,${dateKey} AS day,${stampKey} AS instant FROM ledger_event e
      WHERE ${clauses.join(' AND ')} ORDER BY ${dateKey} DESC,${stampKey} DESC,e.seq DESC LIMIT 51`)
      .bind(...params).all<EventRow>();
    const rows=result.results.slice(0,50),last=rows.at(-1);
    return {through,cursor:result.results.length>50&&last?JSON.stringify([last.day,last.instant,last.seq]):null,
      events:rows.map(row=>({seq:row.seq,event:JSON.parse(row.payload) as JournalEvent}))};
  }
  async snapshots(currency:Currency) {
    await this.ledger.assertReadable();
    const raw=await this.storage.withSession('first-primary').prepare('SELECT payload FROM ledger_legacy_metadata').first<string>('payload');
    if(!raw) return [];
    return legacySchema.parse(JSON.parse(raw)).snapshots.slice().sort((a,b)=>
      b.date.localeCompare(a.date)||b.recordedAt.localeCompare(a.recordedAt)).slice(0,100).map(item=>{
      const rates:Fx=Object.fromEntries(Object.entries(item.fx).map(([key,value])=>[key,BigInt(value)]));
      const calculated=valuation(item.balances,currency,rates);
      const missing=calculated.missing.filter(code=>item.balances.some(value=>value.currency===code&&BigInt(value.opening)!==0n));
      return {id:item.id,date:item.date,currency,net:missing.length?null:String(calculated.total),missing};
    });
  }
  async wealthHistory(currency:Currency,range:WealthRange,today=singaporeDate()) {
    const before=await this.ledger.assertReadable();
    const session=this.storage.withSession('first-primary');
    const chart=(await session.prepare('SELECT payload FROM ledger_chart ORDER BY id').all<{payload:string}>()).results
      .map(row=>JSON.parse(row.payload) as JournalAccount)
      .filter(row=>!row.componentOf&&row.ownership?.scope!=='excluded'&&['asset','liability','transit','suspense'].includes(row.role));
    const history=dailyWealth(chart,currency,today,range);
    const accounts=JSON.stringify(chart.map(row=>row.id));
    let account='',day='';
    if(chart.length) for(;;) {
      const page=(await session.prepare(`SELECT account,day,units FROM ledger_day WHERE (day,account)>(?,?)
        AND day<=? AND account IN (SELECT value FROM json_each(?)) ORDER BY day,account LIMIT 1024`)
        .bind(day,account,today,accounts).all<DailyPosting>()).results;
      for(const row of page) history.add(row);
      if(page.length<1024) break;
      ({account,day}=page.at(-1)!);
    }
    const result=await this.exchangeCoverage(history.finish(),chart);
    if((await this.ledger.assertReadable()).revision!==before.revision) throw new HttpError(409,'revision_conflict');
    return result;
  }

  private async exchangeCoverage(history:WealthHistory,chart:JournalAccount[]) {
    if(!history.points.length) return history;
    const evidence=await new UnifiedEvidence(this.storage,this.ledger).evidence();
    const confirmed=new Set(evidence.batches.filter(batch=>batch.status==='confirmed').flatMap(batch=>batch.documents));
    const accounts=new Set(chart.map(row=>row.id));
    const sources=evidence.documents.filter(doc=>(doc.exchange||doc.parser==='sg-bank-columns-v2')&&doc.report&&accounts.has('account/'+doc.report.account)&&confirmed.has(doc.id));
    if(!sources.length) return history;
    const checked=await this.ledger.evidenceBalances(sources);
    const spans=new Map<string,Array<{from:string;to:string}>>();
    for(const doc of sources) {
      const report=doc.report!;
      const checks=checked.get(doc.id);
      const intervals=spans.get(report.account)??[];
      if(checks?.available&&!doc.statementCheck?.mismatch.length&&checks.opening===BigInt(report.opening)&&
        checks.movement===BigInt(report.closing)-BigInt(report.opening)) {
        intervals.push({from:report.from,to:report.to});
      }
      spans.set(report.account,intervals);
    }
    const dates=new Set(history.points.map(point=>point.date));
    for(const items of spans.values()) {
      items.sort((a,b)=>a.from.localeCompare(b.from));
      if(items.length) items[0]={...items[0],from:dayBefore(items[0].from)};
      for(const item of items) for(const date of [item.from,dateAfter(item.to)]) {
        if(date>=history.from&&date<=history.to) dates.add(date);
      }
    }
    return {...history,points:[...dates].sort().map(date=>({
      date,net:[...spans.values()].every(intervals=>intervals.some(item=>item.from<=date&&date<=item.to))?
        wealthPointOn(history.points,date)?.net??null:null
    }))};
  }

  async investmentAttribution(from:string,to:string,base:Currency,quotes:MarketObservation[]) {
    const session=this.storage.withSession('first-primary');
    const market=datedMarketData(quotes);
    const chart=(await session.prepare("SELECT payload FROM ledger_chart WHERE json_type(payload,'$.security')='object'")
      .all<{payload:string}>()).results.map(row=>JSON.parse(row.payload) as JournalAccount);
    const accounts=new Map(chart.map(account=>[account.id,[] as JournalEvent[]]));
    let seq=0;
    while(chart.length) {
      const page=(await session.prepare(`SELECT e.seq,e.payload FROM ledger_event e
        WHERE e.seq>? AND e.posted<=? AND EXISTS (SELECT 1 FROM ledger_line l
          WHERE l.seq=e.seq AND l.account IN (SELECT value FROM json_each(?)))
        ORDER BY e.seq LIMIT 256`).bind(seq,to,JSON.stringify([...accounts.keys()]))
        .all<{seq:number;payload:string}>()).results;
      for(const {payload} of page) {
        const event=JSON.parse(payload) as JournalEvent;
        for(const line of event.postings) accounts.get(line.account)?.push(event);
      }
      if(page.length<256) break;
      seq=page.at(-1)!.seq;
    }
    return chart.flatMap(account=>{
      const attribution=attributeSecurity(account,accounts.get(account.id)!,from,to,base,market);
      return attribution?[{account:account.id,...attribution}]:[];
    });
  }

  async report(from:string,to:string) {
    if(!day.safeParse(from).success||!day.safeParse(to).success||from>to) throw new HttpError(400,'invalid_range');
    const session=this.storage.withSession('first-primary');
    const before=await this.ledger.assertReadable();
    const [chart,baseline]=await session.batch<Record<string,unknown>>([
      session.prepare('SELECT payload FROM ledger_chart ORDER BY id'),
      session.prepare('SELECT through FROM ledger_report_baseline')
    ]);
    const accounts=chart.results.map(row=>JSON.parse(String(row.payload)) as JournalAccount);
    const balances=new Map<string,bigint>(),opening=new Map<string,bigint>();
    // Walk aggregates by key. Never use SQLite REAL or floating-point SUM for money.
    let account='',date='';
    for(;;) {
      const page=(await session.prepare(`SELECT account,day,units FROM ledger_day WHERE (account,day)>(?,?)
        AND day<=? ORDER BY account,day LIMIT 1000`).bind(account,date,to)
        .all<{account:string;day:string;units:string}>()).results;
      for(const row of page) {
        const units=BigInt(row.units);
        balances.set(row.account,(balances.get(row.account)??0n)+units);
        if(row.day<from) opening.set(row.account,(opening.get(row.account)??0n)+units);
      }
      if(page.length<1000) break;
      ({account,day:date}=page.at(-1)!);
    }
    const flows:ReportFlow[]=[];
    let flowKey:[string,string,string,string]=['','','',''];
    for(;;) {
      const page=(await session.prepare(`SELECT day,currency,kind,category,units FROM ledger_report_day
        WHERE day BETWEEN ? AND ? AND (day,currency,kind,category)>(?,?,?,?) ORDER BY day,currency,kind,category LIMIT 1000`)
        .bind(from,to,...flowKey).all<ReportFlow>()).results;
      flows.push(...page);
      if(page.length<1000) break;
      const last=page.at(-1)!;flowKey=[last.day,last.currency,last.kind,last.category];
    }
    // The bounded pages below apply only to the pre-upgrade immutable prefix.
    const oldThrough=Number(baseline.results[0].through);
    let posted=from,seq=0;
    while(oldThrough>0) {
      const page=(await session.prepare(`SELECT e.seq,e.posted,e.payload,src.payload AS original FROM ledger_event e
        LEFT JOIN ledger_event src ON src.id=e.reverses WHERE e.seq<=? AND e.posted BETWEEN ? AND ?
        AND (e.posted,e.seq)>(?,?) ORDER BY e.posted,e.seq LIMIT 512`)
        .bind(oldThrough,from,to,posted,seq).all<{seq:number;posted:string;payload:string;original:string|null}>()).results;
      flows.push(...flowValues(accounts,page.map(row=>JSON.parse(row.payload) as JournalEvent),
        page.flatMap(row=>row.original?[JSON.parse(row.original) as JournalEvent]:[])));
      if(page.length<512) break;
      ({seq,posted}=page.at(-1)!);
    }
    if((await this.ledger.assertReadable()).revision!==before.revision) throw new HttpError(409,'revision_conflict');
    const previous=summarizedReport(accounts,opening,[],from,from);
    const current=summarizedReport(accounts,balances,flows,from,to,previous.currencies.map(row=>row.currency));
    const byCurrency=new Map(previous.currencies.map(row=>[row.currency,row.net]));
    return {revision:before.revision,...current,cashFlow:cashStatement(accounts,opening,balances),monthlySavings:monthlySavings(flows),wealth:current.currencies.map(row=>{
      const opening=byCurrency.get(row.currency)??'0';
      const change=BigInt(row.net)-BigInt(opening);
      const uncertain=Boolean(current.unclassified||previous.unclassified);
      return {currency:row.currency,opening,change:uncertain?null:String(change),
        other:uncertain?null:String(change-BigInt(row.savings)-BigInt(row.realized)-BigInt(row.investmentCash))};
    })};
  }
}
