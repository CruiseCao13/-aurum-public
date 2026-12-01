import {isDate,parseAmount} from '../../core.ts';
import {moment,type Moment} from '../journal.ts';
import type {TextLine} from './pdf-text.ts';

export const lineText = (line:TextLine) => line.cells.map(cell => cell.text).join(' ');
const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

export function calendar(value:string) {
  if (isDate(value)) return value;
  const numeric=/^(\d{4})\/(\d{2})\/(\d{2})$/.exec(value);
  if(numeric) {
    const day=numeric.slice(1).join('-');
    if(isDate(day)) return day;
  }
  const match = /^(\d{1,2})[- ]([a-z]{3})[- ](\d{4})$/i.exec(value);
  if (!match) throw new Error('invalidDocumentDate');
  const month = months.indexOf(match[2].toUpperCase())+1;
  const day = `${match[3]}-${String(month).padStart(2,'0')}-${match[1].padStart(2,'0')}`;
  if (!month || !isDate(day)) throw new Error('invalidDocumentDate');
  return day;
}

export function timeZone(lines:TextLine[]) {
  const zones=lines.map(lineText).filter(text=>text.startsWith('Time Zone:')).map(text=>text.slice(10).trim());
  if(new Set(zones).size>1) throw new Error('ambiguousDocumentTimeZone');
  return zones[0];
}

export function documentMoment(raw:string,zone?:string):Moment {
  const time=/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/.exec(raw);
  if(!time) return {date:calendar(raw)};
  const [,date,clock,offset]=time;
  const instant=date+'T'+clock+offset;
  if(!zone||!Number.isFinite(Date.parse(instant))) throw new Error('invalidDocumentTime');
  const zoneOffset=new Intl.DateTimeFormat('en',{timeZone:zone,timeZoneName:'longOffset'}).formatToParts(new Date(instant))
    .find(part=>part.type==='timeZoneName')?.value;
  if(zoneOffset!==(offset==='Z'||offset==='+00:00'?'GMT':'GMT'+offset)) throw new Error('inconsistentDocumentTimeZone');
  return moment.parse({date,instant,zone});
}

export function amount(value:string) {
  const raw = value.trim().replace(/^\((.+)\)$/,'-$1');
  if (!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(raw)) throw new Error('invalidDocumentAmount');
  return parseAmount(raw.replaceAll(',',''));
}

export function field(lines:TextLine[],prefix:string) {
  const values = lines.map(lineText).filter(text => text.startsWith(prefix)).map(text => text.slice(prefix.length).trim());
  if (new Set(values).size !== 1 || !values[0]) throw new Error('invalidDocumentHeader');
  return values[0];
}

export function columns(line:TextLine,header:readonly string[]) {
  if (line.cells.length !== header.length || line.cells.some((cell,index) => cell.text.toLowerCase() !== header[index].toLowerCase())) return null;
  return line.cells.map(item => item.x-3);
}

export function namedColumns(line:TextLine,header:ReadonlyArray<readonly string[]>) {
  if(line.cells.length!==header.length||line.cells.some((cell,index)=>
    !header[index].includes(cell.text.toLowerCase().normalize('NFKC').trim().replace(/\s+/g,' ')))) return null;
  return line.cells.map(cell=>cell.x-3);
}

export function cellsFor(line:TextLine,edges:number[]) {
  const result = Array<string>(edges.length).fill('');
  for (const cell of line.cells) {
    const index = edges.findLastIndex(edge => edge <= cell.x);
    if (index < 0) throw new Error('unexpectedTableCell');
    result[index] = (result[index] ? result[index]+' ' : '')+cell.text;
  }
  return result;
}

export function period(value:string) {
  const dates = value.split(/\s+to\s+/i);
  if (dates.length !== 2) throw new Error('invalidStatementPeriod');
  const [from,to] = dates.map(calendar);
  if (from > to) throw new Error('invalidStatementPeriod');
  return {from,to};
}
