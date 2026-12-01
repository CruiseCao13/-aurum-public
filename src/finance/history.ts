import {manualParser} from './manual-mapping.ts';
import {brokerBankType,brokerCashParser} from './broker.ts';
import {isDate,singaporeDate} from '../core.ts';
import {rowLocator, validateEvidence,type Evidence,type EvidenceDocument} from './evidence.ts';
import {accountKey,append,balancesOn,systemAccount,type Book} from './journal.ts';
import {pair} from './operations.ts';

const canonicalBank=(value:string)=>/^(DBS|POSB|DBS\s*\/\s*POSB)$/i.test(value)?'DBS/POSB':value.toUpperCase();

export function cleanStatement(document:EvidenceDocument) {
  const {report,rows,statementCheck} = document;
  if (!['dbs-posb-text-v1','sg-bank-columns-v2','aurum-exchange-draft-0.1',brokerCashParser,manualParser].includes(document.parser) || !report || !rows || !statementCheck ||
    statementCheck.discrepancy !== '0' || statementCheck.mismatch.length) return false;
  if(document.parser===brokerCashParser) {
    const statement=document.brokerage,section=statement?.cash?.[0];
    if(!section||statement.cash?.length!==1||statement.broker!==report.institution||statement.from!==report.from||
      statement.to!==report.to||section.currency!==report.currency||section.opening!==report.opening||
      section.closing!==report.closing||section.rows.length!==rows.length||rows.some((row,index)=>{
        const item=section.rows[index];
        return brokerBankType(item)!==row.type||item.date?.date!==row.posted||item.amount!==row.amount||
          item.balance!==row.observedBalance||item.reference!==row.reference||item.related!==row.transferRef||
          item.locator!==rowLocator(row,index)||(row.sourceAccount??row.account)!==statement.account||
          (index>0&&rows[index-1].posted>row.posted);
      })) return false;
  }
  let balance=BigInt(report.opening);
  for (const row of rows) {
    if (canonicalBank(row.institution) !== canonicalBank(report.institution) || row.account !== report.account || row.currency !== report.currency ||
      row.posted < report.from || row.posted > report.to || !row.location) return false;
    balance+=BigInt(row.amount);
    if (String(balance) !== row.balance || row.observedBalance!==undefined && row.balance!==row.observedBalance) return false;
  }
  return balance === BigInt(report.closing);
}

export function dayBefore(date:string) {
  return new Date(Date.parse(date)-86400000).toISOString().slice(0,10);
}

function anchorPlan(book:Book,evidence:Evidence,document:EvidenceDocument) {
  const report=document.report;
  if (!report || !document.reportLocator || !cleanStatement(document) || !BigInt(report.opening)) return null;
  const date=dayBefore(report.from);
  if (!isDate(date)) return null;
  const batch=evidence.batches.find(batch => batch.status === 'confirmed' && batch.documents.includes(document.id));
  const account=book.accounts.find(account => account.id === accountKey(report.account) && account.role === 'asset' && account.currency === report.currency);
  if (!batch || !account) return null;
  const events=book.events.filter(event => event.postings.some(line => line.account === account.id));
  if (events.some(event => !event.posted || event.posted < report.from)) return null;
  const matched=events.filter(event => event.posted! <= report.to);
  const linked=new Map(evidence.links.filter(link => link.document === document.id).map(link => [link.locator,link.event]));
  if (matched.length !== document.rows!.length || document.rows!.some((row,index) => !matched.some(event =>
    event.id === linked.get(rowLocator(row,index)) && event.posted === row.posted &&
    event.postings.some(line => line.account === account.id && line.units === row.amount)))) return null;
  return {account,batch,date,report};
}

export function canAnchor(book:Book,evidence:Evidence,document:EvidenceDocument,today:string) {
  return Boolean(document.report && document.report.to <= today && anchorPlan(book,evidence,document));
}

export function acceptAnchor(book:Book,evidence:Evidence,documentId:string,at:string) {
  const document=evidence.documents.find(item => item.id === documentId);
  const plan=document && anchorPlan(book,evidence,document);
  if (!document || !plan || plan.report.to > singaporeDate(new Date(at))) throw new Error('invalidAnchor');
  const {account,batch,date,report}=plan;
  const equity=systemAccount('equity',account.currency,'statement-opening');
  const amount=BigInt(report.opening);
  const event=pair({id:'anchor/'+account.id+'/'+date,posted:date,recordedAt:at,
    sourceKeys:['opening/'+account.id+'/'+date],memo:'Statement opening'},'opening',
    amount > 0n ? account : equity,amount > 0n ? equity : account,amount > 0n ? amount : -amount);
  const next=append(book,[equity],[event]);
  return {book:next,evidence:validateEvidence({...evidence,
    batches:evidence.batches.map(item => item.id === batch.id ? {...item,events:[...item.events,event.id]}:item),
    links:[...evidence.links,{document:documentId,locator:document.reportLocator!,event:event.id}]},next)};
}

export function statementHistory(book:Book,evidence:Evidence,account:string) {
  const confirmed=new Set(evidence.batches.filter(batch => batch.status === 'confirmed').flatMap(batch => batch.documents));
  const statements=evidence.documents.filter(document => confirmed.has(document.id) &&
    document.report?.account === account && cleanStatement(document));
  const references=statements.flatMap(document => {
    const report=document.report!;
    const id=accountKey(report.account);
    const opening=balancesOn(book,dayBefore(report.from)).get(id);
    const closing=balancesOn(book,report.to).get(id);
    if (opening !== BigInt(report.opening) || closing !== BigInt(report.closing)) return [];
    const links=new Map(evidence.links.filter(link => link.document === document.id).map(link => [link.locator,link.event]));
    const period=book.events.filter(event => event.posted && event.posted >= report.from && event.posted <= report.to &&
      event.postings.some(line => line.account === id));
    if (period.length !== document.rows!.length || document.rows!.some((row,index) => !period.some(event =>
      event.id === links.get(rowLocator(row,index)) && event.posted === row.posted &&
      event.postings.some(line => line.account === id && line.units === row.amount)))) return [];
    return [report];
  });
  const balance=(date:string) => references.some(item => item.from <= date && date <= item.to)
    ? balancesOn(book,date).get(accountKey(account)) ?? null : null;
  return {references,balance};
}

export function missingMonths(reports:{from:string;to:string}[],first:string,last:string) {
  if (!isDate(first+'-01') || !isDate(last+'-01') || first > last) throw new Error('invalidCoverageRange');
  const sorted=[...reports].sort((a,b) => a.from.localeCompare(b.from));
  const missing:string[]=[];
  const month=new Date(first+'-01T00:00:00Z');
  const until=Date.parse(last+'-01');
  while (month.getTime() <= until) {
    let covered=month.getTime()-86400000;
    const label=month.toISOString().slice(0,7);
    month.setUTCMonth(month.getUTCMonth()+1);
    const end=month.getTime()-86400000;
    for (const interval of sorted) {
      if (Date.parse(interval.from) > covered+86400000) break;
      covered=Math.max(covered,Date.parse(interval.to));
    }
    if (covered < end) missing.push(label);
  }
  return missing;
}
