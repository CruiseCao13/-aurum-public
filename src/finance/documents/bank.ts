import type {BankRow,EvidenceDocument} from '../evidence.ts';
import {amount,calendar,cellsFor,columns,documentMoment,field,lineText,period,timeZone} from './layout.ts';
import {UnsupportedLayout,type TextLine} from './pdf-text.ts';
import {currencies, type Currency} from '../../core.ts';

const header = ['Transaction Date','Posting Date','Value Date','Transaction Reference','Description','Withdrawal','Deposit','Balance'];
const accountId = /^[a-zA-Z0-9_.:-]{1,80}$/;

export type ExtractedDocument = Pick<EvidenceDocument,'parser'|'rows'|'report'|'payroll'|'wealth'|'statementCheck'|'reportLocator'|'brokerage'|'brokerageSections'>;

export function bankStatement(lines:TextLine[]):ExtractedDocument {
  const posb = lines.some(line => /^POSB (?:Bank )?Statement of Account$/i.test(lineText(line)));
  const dbs = lines.some(line => /^DBS (?:Bank )?Statement of Account$/i.test(lineText(line)));
  if ((!posb && !dbs)||!lines.some(line=>columns(line,header))) throw new UnsupportedLayout();
  if (posb && dbs) throw new Error('ambiguousStatementIssuer');
  const institution = posb ? 'POSB' : 'DBS';
  const account = field(lines,'Account ID:');
  const currency = field(lines,'Currency:') as Currency;
  if (!accountId.test(account) || !currencies.includes(currency)) throw new Error('invalidStatementAccount');
  const range = period(field(lines,'Statement Period:'));
  const zone = timeZone(lines);
  const opening = amount(field(lines,'Balance Brought Forward:'));
  const closing = amount(field(lines,'Balance Carried Forward:'));
  const report = {format:'aurum-balance-v1' as const,institution,account,currency,...range,opening:String(opening),closing:String(closing)};
  const rows:BankRow[] = [];
  const mismatch:string[] = [];
  let previous = opening;
  let page = 0;
  let row = 0;
  let edges:number[] | null = null;
  let headers = 0;
  let lastDay = range.from;
  for (const line of lines) {
    if (page !== line.page) {page=line.page;row=0;edges=null;}
    const found = columns(line,header);
    if (found) {edges=found;headers++;continue;}
    const text = lineText(line);
    if (/^(?:Balance Carried Forward:|Page \d+ of \d+|End of Statement)/.test(text)) {edges=null;continue;}
    if (!edges) continue;
    const [trade,posted,value,reference,description,withdrawal,deposit,balance] = cellsFor(line,edges);
    if (!trade && !posted && !value && !reference && !withdrawal && !deposit && !balance && description && rows.at(-1)?.location?.page === page) {
      rows.at(-1)!.description += ' '+description;
      continue;
    }
    if (!accountId.test(reference) || Boolean(withdrawal) === Boolean(deposit)) throw new Error('malformedStatementRow');
    const activity = documentMoment(trade,zone);
    const booked = documentMoment(posted,zone);
    const booking = booked.date;
    if (booking < range.from || booking > range.to || booking < lastDay) throw new Error('invalidStatementBookingDate');
    lastDay = booking;
    const delta = amount(withdrawal || deposit);
    if (delta <= 0n) throw new Error('invalidStatementDirection');
    const signed = withdrawal ? -delta : delta;
    const running = amount(balance);
    const locator = `P${page}:R${++row}`;
    if (previous+signed !== running) mismatch.push(locator);
    previous = running;
    const explicit=/^INTERNAL TRANSFER (TO|FROM) ([A-Za-z0-9_.:-]+) REF ([A-Za-z0-9_.:-]+)$/i.exec(description);
    const transfer=explicit&&((explicit[1].toUpperCase()==='TO')===(signed<0n));
    const type = transfer?'transfer':/^(?:GIRO )?SALARY\b/i.test(description) && signed > 0n ? 'salary' :
      /^INTEREST\b/i.test(description) && signed > 0n ? 'interest' :
      /^CARD REFUND\b/i.test(description) && signed > 0n ? 'refund' :
      /^(?:CARD PURCHASE|DEBIT CARD PURCHASE)\b/i.test(description) && signed < 0n ? 'expense' : 'unknown';
    rows.push({institution,account,reference,activity,posted:booking,booking:'instant' in booked?booked:undefined,value:value ? calendar(value) : undefined,
      currency,amount:String(signed),balance:String(running),type,description,
      counterparty:transfer?explicit[2]:undefined,transferRef:transfer?explicit[3]:undefined,location:{page,row,y:Math.round(line.y)}});
  }
  if (!headers || rows.length > 250 || new Set(rows.map(row => row.reference)).size !== rows.length) throw new Error('invalidStatementTable');
  const discrepancy = closing-opening-rows.reduce((sum,row) => sum+BigInt(row.amount),0n);
  if (previous !== closing) mismatch.push('closing');
  return {parser:'dbs-posb-text-v1',rows,report,reportLocator:'P'+lines.find(line => lineText(line).startsWith('Balance Brought Forward:'))!.page,
    statementCheck:{discrepancy:String(discrepancy),mismatch}};
}
