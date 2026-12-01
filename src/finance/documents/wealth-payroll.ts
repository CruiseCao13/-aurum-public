import {currencies,type Currency} from '../../core.ts';
import {payroll,payrollTotals} from '../payroll.ts';
import type {ExtractedDocument} from './bank.ts';
import {amount,calendar,cellsFor,columns,field,lineText,namedColumns} from './layout.ts';
import {UnsupportedLayout,type TextLine} from './pdf-text.ts';

function matchingField(lines:TextLine[],labels:string[]) {
  for(const label of labels) {
    if(lines.some(line=>lineText(line).startsWith(label))) return field(lines,label);
  }
  throw new Error('invalidDocumentHeader');
}

export function ocbcWealth(lines:TextLine[]):ExtractedDocument {
  const imprint=lines.filter(line=>line.page===1).slice(0,30).map(lineText);
  if(!imprint.some(line=>/^OCBC\b/i.test(line))||!lines.some(line=>
    columns(line,['Account ID','Product','Currency','Reported Balance'])||
    columns(line,['Account Number','Product','Currency','Balance']))) throw new UnsupportedLayout();
  const asOf=calendar(matchingField(lines,['Report Date:','Statement Date:','As at:']));
  const positions:NonNullable<ExtractedDocument['wealth']>['positions'] = [];
  let edges:number[] | null = null;
  let page = 0;
  let row = 0;
  for (const line of lines) {
    if (line.page !== page) {page=line.page;row=0;edges=null;}
    const found=columns(line,['Account ID','Product','Currency','Reported Balance'])??columns(line,['Account Number','Product','Currency','Balance']);
    if (found) {edges=found;continue;}
    if (/^(?:End of Wealth Report|Page \d+)/.test(lineText(line))) {edges=null;continue;}
    if (!edges) continue;
    const [account,product,currency,value] = cellsFor(line,edges);
    if (!account || !product || !currencies.includes(currency as Currency)) throw new Error('invalidWealthRow');
    positions.push({account,product,currency:currency as Currency,balance:String(amount(value)),locator:`P${page}:R${++row}`});
  }
  if (!positions.length || positions.length > 250) throw new Error('invalidWealthReport');
  return {parser:'ocbc-wealth-text-v1',wealth:{asOf,positions}};
}

const payTypes = {
  'basic pay':'base','fixed allowance':'fixedAllowance','overtime':'overtime','off day overtime':'offDayOvertime',
  'rest day':'restDay','shift':'shift','split shift':'splitShift','allowance':'allowance','bonus':'bonus',
  'thirteenth month':'thirteenth','salary arrears':'arrears','deduction':'deduction'
} as const;
export function smrtPayslip(lines:TextLine[]):ExtractedDocument {
  const imprint=lines.filter(line=>line.page===1).slice(0,30).map(lineText);
  if(!imprint.some(line=>/^SMRT\b/i.test(line))||!imprint.some(line=>/\b(?:pay ?slip|salary statement|payroll statement)\b/i.test(line))) throw new UnsupportedLayout();
  if (lines.some(line => line.page !== 1)) throw new Error('unsupportedPayslipPages');
  const payLines = [];
  let edges:number[] | null = null;
  for (const line of lines) {
    const found=namedColumns(line,[['description','pay item','earnings description'],['work month','work period'],
      ['hours','hours worked'],['multiplier','rate factor'],['rate','unit rate'],['amount','paid amount']]);
    if (found) {edges=found;continue;}
    if (/^(?:Gross Pay:|Gross Earnings:|Deductions:|Net Pay:|Net Salary:|Page \d+)/.test(lineText(line))) {edges=null;continue;}
    if (!edges) continue;
    const [description,workMonth,hours,multiplier,rate,value] = cellsFor(line,edges);
    const type = payTypes[description.toLowerCase() as keyof typeof payTypes];
    const paid = amount(value);
    if (!type || paid < 0n) throw new Error('invalidPayslipLine');
    payLines.push({type,workMonth,hours:hours || undefined,multiplier:multiplier || undefined,rate:rate || undefined,paid:String(paid)});
  }
  const slip = payroll.parse({
    id:field(lines,'Payroll ID:'),currency:field(lines,'Currency:'),paidOn:{date:calendar(matchingField(lines,['Paid On:','Payment Date:','Pay Date:']))},
    bankReference:field(lines,'Bank Reference:'),gross:String(amount(matchingField(lines,['Gross Pay:','Gross Earnings:']))),
    net:String(amount(matchingField(lines,['Net Pay:','Net Salary:']))),lines:payLines
  });
  const totals=payrollTotals(slip);
  if (totals.gross-totals.net !== amount(field(lines,'Deductions:'))) throw new Error('invalidPayslipDeductions');
  return {parser:'smrt-payroll-text-v1',payroll:{format:'aurum-payroll-v1',institution:'SMRT',account:field(lines,'Account ID:'),slip}};
}
