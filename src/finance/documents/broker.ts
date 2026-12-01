import {amount,cellsFor,namedColumns,documentMoment,field,lineText,period,timeZone} from './layout.ts';
import {UnsupportedLayout,type TextLine} from './pdf-text.ts';
import {brokerBankType,brokerCashParser,brokerageSchema,reconcileBrokerCash,type BrokerageStatement} from '../broker.ts';
import type {BankRow} from '../evidence.ts';
import type {ExtractedDocument} from './bank.ts';
import type {Currency} from '../../core.ts';

const fillsHeader=[
  ['trade date','transaction date','trade time'],['symbol','stock code','ticker'],['side','direction','action'],
  ['quantity','filled quantity','executed quantity'],['price','trade price','execution price'],
  ['fees','commission','total fees'],['currency','settlement currency'],['trade id','deal id','execution id']
] as const;
const holdings=[
  ['symbol','stock code'],['currency'],['opening quantity','beginning quantity'],
  ['closing quantity','ending quantity'],['market value','closing market value']
] as const;

const cashHeader=[
  ['posting date','book date','date'],['activity','transaction type','description'],['amount','net amount'],
  ['cash balance','running balance','balance'],['reference','transaction id','reference id'],['related reference','transfer reference']
] as const;
const labels=new Map<string,NonNullable<BrokerageStatement['cash']>[number]['rows'][number]['kind']>([
  ['cash deposit','deposit'],['deposit','deposit'],['cash withdrawal','withdrawal'],['withdrawal','withdrawal'],
  ['cash dividend','dividend'],['dividend','dividend'],['credit interest','interest'],['interest','interest'],
  ['fee','fee'],['commission','fee'],['withholding tax','tax'],['tax','tax'],['buy','buy'],['sell','sell'],
  ['buy settlement','buy'],['sell settlement','sell'],['fx conversion','fx'],['currency exchange','fx']
]);
type Cash=NonNullable<BrokerageStatement['cash']>[number];
type LocatedText=TextLine&{locator:string};

function measured<T>(read:()=>T):T|null {
  try {return read();} catch {return null;}
}

function brokingAccount(lines:LocatedText[],broker:BrokerageStatement['broker'],range:{from:string;to:string},zone?:string) {
  const fills:BrokerageStatement['fills']=[],positions:BrokerageStatement['positions']=[],cash:Cash[]=[];
  let table:null|{kind:'fills'|'positions'|'cash';edges:number[]}=null;
  let section:Partial<Cash>|undefined;
  let currentPage=0;
  const closeCash=()=>{
    if(!section) return;
    if(!section.currency||section.opening===undefined||section.closing===undefined||!section.rows?.length) throw new Error('invalidBrokerCashSection');
    cash.push({...section,currency:section.currency,opening:section.opening,closing:section.closing,rows:section.rows});
    section=undefined;
  };
  for(const line of lines) {
    if(currentPage!==line.page) {currentPage=line.page;table=null;}
    const text=lineText(line);
    if(/^Cash Currency:/i.test(text)) {
      closeCash();table=null;
      section={currency:text.split(':').at(-1)!.trim() as Currency,rows:[]};continue;
    }
    const balance=/^(Opening|Closing) Cash Balance:\s*(.+)$/i.exec(text);
    if(section&&balance) {
      const key=balance[1].toLowerCase()==='opening'?'opening':'closing';
      if(section[key]!==undefined) throw new Error('invalidBrokerCashSection');
      section[key]=String(amount(balance[2]));table=null;continue;
    }
    const order=namedColumns(line,fillsHeader),marks=namedColumns(line,holdings);
    const movement=namedColumns(line,cashHeader)??namedColumns(line,cashHeader.slice(0,-1));
    if(order) {closeCash();table={kind:'fills',edges:order};continue;}
    if(marks) {closeCash();table={kind:'positions',edges:marks};continue;}
    if(movement) {
      if(!section||section.opening===undefined) throw new Error('invalidBrokerCashSection');
      table={kind:'cash',edges:movement};continue;
    }
    if(/^(?:Page \d|End of|Totals|Holdings|Transactions|Cash Activity)\b/i.test(text)) {table=null;continue;}
    if(!table) continue;
    const fields=cellsFor(line,table.edges),locator=line.locator;
    if(table.kind==='fills') {
      const [date,symbol,direction,quantity,price,fee,currency,reference]=fields;
      const side=direction.toLowerCase();
      if(side!=='buy'&&side!=='sell') throw new Error('unsupportedBrokerAction');
      fills.push({reference,symbol,side,quantity,price,fee:String(amount(fee)),currency:currency as Currency,activity:documentMoment(date,zone),locator});
    } else if(table.kind==='positions') {
      const [symbol,currency,opening,closing,value]=fields;
      positions.push({symbol,currency:currency as Currency,opening,closing,marketValue:String(amount(value)),locator});
    } else {
      const [date,label,value,cashBalance,reference,related]=fields;
      section!.rows!.push({date:measured(()=>documentMoment(date,zone)),kind:labels.get(label.toLowerCase())??'unknown',
        label:label||'—',amount:measured(()=>String(amount(value))),balance:measured(()=>String(amount(cashBalance))),
        reference:/^[A-Za-z0-9_.:-]{1,80}$/.test(reference)?reference:null,related:related||undefined,locator});
    }
  }
  closeCash();
  if(!positions.length&&!cash.length&&!fills.length) throw new UnsupportedLayout();
  return brokerageSchema.parse({broker,account:field(lines,'Account ID:'),...range,fills,positions,cash:cash.length?cash:undefined});
}

function postableCash(statement:BrokerageStatement):Pick<ExtractedDocument,'rows'|'report'|'statementCheck'> {
  if(statement.cash?.length!==1) return {};
  const section=statement.cash[0],check=reconcileBrokerCash(section);
  if(check.mismatch.length||check.discrepancy!=='0') return {};
  const rows:BankRow[]=[];
  for(const [index,item] of section.rows.entries()) {
    if(!item.date||!item.reference||item.amount===null||item.balance===null||
      index&&item.date.date<section.rows[index-1].date!.date) return {};
    const type=brokerBankType(item);
    if(!type) return {};
    const [,page,row]=/^P(\d+):R(\d+)$/.exec(item.locator)!;
    rows.push({institution:statement.broker,account:statement.account,reference:item.reference,
      referenceKind:'observed',posted:item.date.date,booking:item.date,currency:section.currency,amount:item.amount,
      balance:item.balance,observedBalance:item.balance,type,
      description:item.label,location:{page:Number(page),row:Number(row),y:0},transferRef:item.related});
  }
  return {rows,statementCheck:{...check,discrepancy:check.discrepancy},report:{format:'aurum-balance-v1',institution:statement.broker,
    account:statement.account,currency:section.currency,from:statement.from,to:statement.to,opening:section.opening,closing:section.closing}};
}

export function brokerStatement(lines:TextLine[]):ExtractedDocument {
  const imprint=lines.filter(line=>line.page===1).slice(0,32).map(lineText);
  const tiger=imprint.some(text=>/^Tiger(?: Brokers)?\b/i.test(text));
  const moomoo=imprint.some(text=>/^Moomoo\b/i.test(text));
  if(tiger===moomoo||!imprint.some(text=>/\b(?:statement|trade confirmation|monthly report)\b/i.test(text))||
    !lines.some(line=>namedColumns(line,fillsHeader)||namedColumns(line,holdings)||
      namedColumns(line,cashHeader)||namedColumns(line,cashHeader.slice(0,-1)))) throw new UnsupportedLayout();
  const broker=tiger?'Tiger':'Moomoo',range=period(field(lines,'Statement Period:')),zone=timeZone(lines);
  const groups=new Map<string,LocatedText[]>();
  let account='',page=0,position=0;
  for(const line of lines) {
    if(page!==line.page) {page=line.page;position=0;}
    position++;
    const heading=/^Account ID:\s*(.+)$/.exec(lineText(line));
    if(heading) account=heading[1];
    if(!account) continue;
    const previous=groups.get(account)??[];
    previous.push({...line,locator:`P${page}:R${position}`});groups.set(account,previous);
  }
  if(!groups.size||groups.size>21) throw new UnsupportedLayout();
  const [brokerage,...brokerageSections]=[...groups.values()].map(group=>brokingAccount(group,broker,range,zone));
  const available=brokerageSections.length?{}:postableCash(brokerage);
  return {parser:available.report?brokerCashParser:broker.toLowerCase()+'-statement-text-v1',brokerage,
    brokerageSections:brokerageSections.length?brokerageSections:undefined,...available};
}
