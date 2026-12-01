import {currencies,isDate,type Currency} from '../../core.ts';
import {geometryBankParser,type BankRow} from '../evidence.ts';
import type {ExtractedDocument} from './bank.ts';
import {amount,calendar,lineText} from './layout.ts';
import {UnsupportedLayout,type TextLine} from './pdf-text.ts';

type Role='date'|'activity'|'value'|'description'|'reference'|'debit'|'credit'|'balance';
type Heading={x:number;role:Role;text:string};
type Range={from:string;to:string};
const dateToken='(?:\\d{4}[-/]\\d{2}[-/]\\d{2}|\\d{1,2}[-/]\\d{1,2}[-/]\\d{4}|\\d{1,2}[- ](?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[- ]\\d{4})';
const accountPattern=/\b(?:account|a\/c)\s*(?:no\.?|number|id)\s*[:.\-]?\s*([A-Z0-9*x•][A-Z0-9*x•-]{2,39})(?=\s|$)/i;
const openingLabel=/\b(?:balance brought forward|brought forward balance|opening balance|beginning balance|balance b\/?f)\b/i;
const closingLabel=/\b(?:(?:total )?balance carried fo(?:r)?ward|closing balance|ending balance|balance c\/?f)\b/i;
const footer=/^(?:messages? for|end of (?:statement|transactions?)|page \d+(?: of \d+)?|please (?:note|check)|total (?:withdrawal|debit|deposit|credit))\b/i;

// Ported from Seah Ying Cong's MIT-licensed bank_statement_parser: a continuation
// ends at a non-transaction marker. Preserve dates and balance cells separately.
const descriptionBoundary=/^(?:sub-total|subtotal|total|new transactions)\b/i;
function statementDescription(value:string) {
  return value.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().replace(/\s+/g,' ')
    .replace(/\b(?:\d[ -]?){12,19}\b/g,'[redacted]').slice(0,180);
}

function headingRole(label:string):Role|undefined {
  const cleaned=label.normalize('NFKC').toLowerCase().replace(/\p{Script=Han}/gu,'').replace(/\([^)]*\)/g,'').replace(/[：:.]/g,'').trim();
  if(/^(?:transaction|transac\w*)(?: ?date)?$/.test(cleaned)) return 'activity';
  if(/^(?:(?:posting|posted|booking) ?)?date$/.test(cleaned)||cleaned==='posting') return 'date';
  if(/^value(?: date)?$/.test(cleaned)) return 'value';
  if(/^(?:description|particulars|transaction description|details|transactions? details)$/.test(cleaned)) return 'description';
  if(/^(?:cheque|check|ref(?:erence)?|cheque no|transaction reference|reference no)$/.test(cleaned)) return 'reference';
  if(/^(?:withdrawals?|debits?|money out|amount debited)(?:\s*-)?$/.test(cleaned)) return 'debit';
  if(/^(?:deposits?|credits?|money in|amount credited)(?:\s*\+)?$/.test(cleaned)) return 'credit';
  if(/^(?:running )?balance(?: [a-z]{3})?$/.test(cleaned)) return 'balance';
}

function tableHeading(page:TextLine[],index:number) {
  const current=page[index],headings:Heading[]=[];
  const next=page[index+1];
  for(const cell of current.cells) {
    const adjacent=next&&next.page===current.page&&current.y-next.y<=15?
      next.cells.find(item=>Math.abs(item.x-cell.x)<=12&&/^date$/i.test(item.text)):undefined;
    const text=adjacent&&/^(?:transaction|posting|value)$/i.test(cell.text)?cell.text+' '+adjacent.text:cell.text;
    const role=headingRole(text);
    if(role) headings.push({x:cell.x,role,text});
  }
  // Some statements use one Date column, others print activity and posting.
  if(!headings.some(item=>item.role==='date')) {
    const onlyDate=headings.find(item=>item.role==='activity');
    if(onlyDate) onlyDate.role='date';
  }
  if(!['date','description','debit','credit','balance'].every(role=>headings.some(item=>item.role===role))) return null;
  if(new Set(headings.map(item=>item.role)).size!==headings.length) return null;
  const mandatory=headings.filter(item=>['date','description','debit','credit','balance'].includes(item.role));
  if(mandatory.map(item=>item.role).join('/')!=='date/description/debit/credit/balance') return null;
  return headings;
}

function adjacentRange(range:Range):Range {
  const from=new Date(range.from+'T00:00:00Z');
  from.setUTCDate(from.getUTCDate()-45);
  return {from:from.toISOString().slice(0,10),to:range.to};
}

function tableCells(line:TextLine,headings:Heading[]) {
  const result:Partial<Record<Role,string>>={};
  const leftMoney=headings.find(item=>item.role==='debit')!.x;
  const rightMoney=headings.find(item=>item.role==='credit')!.x;
  for(const cell of line.cells) {
    const column=headings.findLast(item=>cell.x>=item.x-(item.role==='debit'?Math.min(32,(rightMoney-leftMoney)/2):7));
    if(!column) continue;
    result[column.role]=[result[column.role],cell.text].filter(Boolean).join(' ');
  }
  return result;
}

function printedAmount(raw:string) {
  const value=raw.trim().replace(/^(?:SGD|USD|CNY|S\$)\s*/i,'');
  return amount(/^[\d,.]+-$/.test(value)?'-'+value.slice(0,-1):value);
}

function printedDate(value:string,range?:Range):string {
  const numeric=/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(value.trim());
  if(numeric) {
    const day=numeric[3]+'-'+numeric[2].padStart(2,'0')+'-'+numeric[1].padStart(2,'0');
    if(isDate(day)) return day;
    throw new Error('invalidDocumentDate');
  }
  try {return calendar(value.trim());}
  catch(error) {
    if(!range||!/^\d{1,2}[- /](?:[A-Za-z]{3}|\d{1,2})$/.test(value.trim())) throw error;
    const possible=[];
    for(const year of new Set([range.from.slice(0,4),range.to.slice(0,4)])) {
      try {
        const date=/[A-Za-z]/.test(value)?calendar(value.replace(/[-/]/g,' ')+' '+year):printedDate(value.replace(/ /g,'/')+'/'+year);
        if(date>=range.from&&date<=range.to) possible.push(date);
      } catch { /* Invalid occurrences cannot establish a booking date. */ }
    }
    if(possible.length!==1) throw new Error('invalidDocumentDate');
    return possible[0];
  }
}

function statementRange(lines:TextLine[]):Range {
  const content=lines.map(line=>lineText(line).replace(/\s+/g,' '));
  const explicit=content.flatMap(line=>{
    const match=new RegExp('('+dateToken+')\\s*(?:to|through|[–—])\\s*('+dateToken+')','i').exec(line);
    return match?[{from:printedDate(match[1]),to:printedDate(match[2])}]:[];
  });
  if(explicit.length) {
    const first=explicit[0];
    if(first.from>first.to||explicit.some(item=>item.from!==first.from||item.to!==first.to)) throw new Error('ambiguousStatementPeriod');
    return first;
  }
  const dates=content.flatMap(line=>{
    const match=new RegExp('(?:statement (?:as of|as at|date)|account summary as (?:of|at))\\s*:?\\s*('+dateToken+')','i').exec(line);
    return match?[printedDate(match[1])]:[];
  });
  if(new Set(dates).size!==1) throw new Error('missingStatementPeriod');
  const to=dates[0],end=new Date(to+'T00:00:00Z');
  end.setUTCDate(end.getUTCDate()+1);
  if(end.getUTCDate()!==1) throw new Error('missingStatementPeriod');
  return {from:to.slice(0,7)+'-01',to};
}

function classify(description:string,signed:bigint):BankRow['type'] {
  if(signed>0n&&/^(?:GIRO[ :/-]+)?(?:SALARY|PAYROLL|WAGES)\b/i.test(description)) return 'salary';
  if(signed>0n&&/^INTEREST(?: EARNED| CREDIT)?\b/i.test(description)) return 'interest';
  if(signed>0n&&/^(?:DEBIT )?CARD REFUND\b/i.test(description)) return 'refund';
  if(signed<0n&&/^(?:POINT[ -]OF[ -]SALE|POS PURCHASE|(?:DEBIT )?CARD PURCHASE|NETS PURCHASE)\b/i.test(description)) return 'expense';
  if(signed<0n&&/^(?:MONTHLY )?(?:ACCOUNT FEE|SERVICE CHARGE|BANK CHARGE)\b/i.test(description)) return 'fee';
  if(/^(?:INTERNAL TRANSFER|TRANSFER(?: TO| FROM)?|FAST TRANSFER|FUNDS TRANSFER|INTERBANK TRANSFER)\b/i.test(description)) return 'transfer';
  return 'unknown';
}

export function geometryBankStatement(lines:TextLine[]):ExtractedDocument {
  const whole=lines.map(lineText);
  const imprint=lines.filter(line=>line.page===1).slice(0,26).flatMap(line=>line.cells.map(item=>item.text));
  const ocbc=imprint.some(text=>/^(?:OCBC(?: Bank)?\b|Oversea.Chinese Banking)/i.test(text));
  const dbs=imprint.some(text=>/^(?:DBS|POSB)(?:\/POSB|\b)/i.test(text));
  if(ocbc===dbs) throw new UnsupportedLayout();
  const headerIndices=lines.flatMap((line,index)=>tableHeading(lines,index)&&line.cells.length?[index]:[]);
  if(!headerIndices.length) throw new UnsupportedLayout();
  const range=statementRange(lines);
  const activityRange=adjacentRange(range);
  const firstHeader=headerIndices[0];
  const accountBrand=lines.slice(Math.max(0,firstHeader-8),firstHeader)
    .filter(line=>line.page===lines[firstHeader].page&&accountPattern.test(lineText(line)))
    .map(line=>/^(DBS|POSB)\s/i.exec(lineText(line))?.[1].toUpperCase()).filter(Boolean).at(-1);
  const institution=ocbc?'OCBC':accountBrand??(imprint.some(text=>/^POSB(?:$|[ \u2013\u2014-])/i.test(text))?'POSB':'DBS');
  const accountCodes=new Set<string>();
  const rows:BankRow[]=[];
  const mismatch:string[]=[];
  const occurrence=new Map<string,number>();
  let previous:bigint|undefined,opening:bigint|undefined,closing:bigint|undefined,reportLocator:string|undefined;
  let account='',currency:Currency|undefined,edges:Heading[]|null=null,entered=false,closed=false;
  let page=0,rowNumber=0,withdrawals=0n,deposits=0n,pageDebits=0n,pageCredits=0n,carryPage=0;
  const headers=new Set(headerIndices);
  const explicitCurrencies=new Set(whole.flatMap(text=>{
    const match=/\b(?:account )?currency(?: code)?\s*:?\s*(SGD|USD|CNY)\b/i.exec(text);
    if(match) return [match[1].toUpperCase() as Currency];
    return /^(?:currency\s*:?\s*)?singapore dollars?$/i.test(text)?['SGD' as const]:[];
  }));
  for(const [index,line] of lines.entries()) {
    if(line.page!==page) {page=line.page;rowNumber=0;edges=null;entered=false;pageDebits=0n;pageCredits=0n;}
    const text=lineText(line);
    const headingAccount=accountPattern.exec(text);
    if(headingAccount) {
      const next=headingAccount[1].toUpperCase();
      if(account!==next) {edges=null;entered=false;}
      account=next;
    }
    if(headers.has(index)) {
      if(!account) throw new Error('missingStatementAccount');
      const printed=/\bbalance\s*\(?\s*([A-Z]{3}|S\$)\s*\)?\s*$/i.exec(text)?.[1].toUpperCase().replace(/^S\$$/,'SGD');
      const headingCurrency=printed??(explicitCurrencies.size===1?[...explicitCurrencies][0]:undefined);
      if(!headingCurrency||!currencies.includes(headingCurrency as Currency)) throw new Error('unknownStatementCurrency');
      if(currency&&headingCurrency!==currency) throw new Error('multipleBankSections');
      currency=headingCurrency as Currency;
      edges=tableHeading(lines,index);
      entered=Boolean(opening!==undefined&&!closed&&accountCodes.has(account));
      continue;
    }
    if(!edges||!currency) continue;
    if(footer.test(text)) {edges=null;continue;}
    if(!entered&&!openingLabel.test(text)&&whole[index-1]&&headers.has(index-1)&&/^date(?:\s+date)?(?:\s+(?:SGD|USD|CNY))?$/i.test(text)) continue;
    const cells=tableCells(line,edges);
    if(openingLabel.test(text)&&cells.balance&&!cells.date) {
      const reported=printedAmount(cells.balance);
      accountCodes.add(account);
      if(accountCodes.size!==1||closed&&(!carryPage||carryPage>=page)) throw new Error('multipleBankSections');
      closed=false;
      if(opening===undefined) {opening=reported;reportLocator='P'+page;}
      else if(previous!==reported) mismatch.push('page-opening-P'+page);
      previous=reported;entered=true;
      continue;
    }
    if(!entered) {
      if(cells.date&&(cells.credit||cells.debit)) throw new Error('missingStatementOpening');
      continue;
    }
    if(closingLabel.test(text)&&cells.balance&&!cells.date) {
      const reported=printedAmount(cells.balance);
      const debit=cells.debit?printedAmount(cells.debit):undefined,credit=cells.credit?printedAmount(cells.credit):undefined;
      const totalOk=(debit===undefined||debit===withdrawals)&&(credit===undefined||credit===deposits);
      const pageOk=(debit===undefined||debit===pageDebits)&&(credit===undefined||credit===pageCredits);
      if(!totalOk&&!pageOk) mismatch.push('printed-totals-P'+page);
      if(previous!==reported) mismatch.push('closing');
      closing=reported;closed=true;carryPage=/carried fo(?:r)?ward|balance c\/?f/i.test(text)?page:0;edges=null;continue;
    }
    if(!cells.date) {
      if(cells.activity||cells.value) throw new Error('missingStatementRowDate');
      if(cells.description&&!cells.debit&&!cells.credit&&!cells.balance&&rows.at(-1)?.location?.page===page) {
        if(!descriptionBoundary.test(cells.description)) {
          rows.at(-1)!.description=statementDescription(rows.at(-1)!.description+' '+cells.description);
        }
      } else if(cells.debit||cells.credit||cells.balance) throw new Error('missingStatementRowDate');
      continue;
    }
    const posted=printedDate(cells.date,range);
    if(posted<range.from||posted>range.to||rows.at(-1)&&rows.at(-1)!.posted>posted) throw new Error('invalidStatementBookingDate');
    const debit=cells.debit?printedAmount(cells.debit):0n,credit=cells.credit?printedAmount(cells.credit):0n;
    if(debit<0n||credit<0n||Boolean(debit)===Boolean(credit)) throw new Error('invalidStatementDirection');
    withdrawals+=debit;deposits+=credit;pageDebits+=debit;pageCredits+=credit;
    const signed=credit-debit,running=previous!+signed;
    const observed=cells.balance?printedAmount(cells.balance):undefined;
    const location={page,row:++rowNumber,y:Math.round(line.y)};
    if(observed!==undefined&&running!==observed) mismatch.push(`P${page}:R${rowNumber}`);
    previous=running;
    const description=statementDescription(cells.description??'');
    if(!description) throw new Error('malformedStatementRow');
    const signature=posted+'/'+String(signed)+'/'+String(running);
    const n=(occurrence.get(signature)??0)+1;
    occurrence.set(signature,n);
    const type=classify(description,signed);
    const evidenceRef=/\b(?:transfer\s+)?ref(?:erence)?\s*[:#]\s*([A-Z0-9_.:-]{3,50})(?=\s|$)/i.exec(description)?.[1];
    const referenceLabel=edges.find(item=>item.role==='reference')?.text??'';
    const bankReference=/ref/i.test(referenceLabel)&&/^[A-Z0-9][A-Z0-9_.:/-]{2,49}$/i.test(cells.reference??'')?cells.reference:undefined;
    rows.push({institution,account,reference:bankReference??'observed/'+signature+'/'+n,referenceKind:bankReference?undefined:'observed',
      posted,activity:cells.activity?{date:printedDate(cells.activity,activityRange)}:
        edges.find(edge=>edge.role==='date')?.text.toLowerCase().includes('transaction')?{date:posted}:undefined,
      value:cells.value?printedDate(cells.value,activityRange):undefined,currency,amount:String(signed),balance:String(running),
      observedBalance:observed===undefined?undefined:String(observed),type,description,location,
      transferRef:type==='transfer'?evidenceRef:undefined});
  }
  if(opening===undefined||closing===undefined||!currency||!reportLocator||accountCodes.size!==1||rows.length>1000) {
    throw new Error('incompleteStatementTable');
  }
  const id=[...accountCodes][0];
  if(rows.some(row=>row.account!==id)) throw new Error('multipleBankSections');
  const discrepancy=closing-opening-deposits+withdrawals;
  return {parser:geometryBankParser,rows,reportLocator,statementCheck:{discrepancy:String(discrepancy),mismatch},
    report:{format:'aurum-balance-v1',institution,account:id,currency,...range,opening:String(opening),closing:String(closing)}};
}

export async function protectBankAccount(result:ExtractedDocument) {
  if(result.parser!==geometryBankParser||!result.report) return result;
  const {account,institution}=result.report;
  const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(institution.replace(/^POSB$/,'DBS')+':'+account)));
  const alias='pdf-'+Array.from(hash.slice(0,12),part=>part.toString(16).padStart(2,'0')).join('');
  return {...result,report:{...result.report,account:alias},rows:result.rows?.map(row=>({...row,account:alias}))};
}
