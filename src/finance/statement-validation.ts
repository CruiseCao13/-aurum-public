import {brokerStatements,reconcileBrokerCash} from './broker.ts';
import {bankSource,rowLocator,ruleDescription,type BankRow,type EvidenceDocument} from './evidence.ts';

export type StatementCheck={name:string;digest?:string;document?:EvidenceDocument;problem?:string};
type Candidate={document:string;location:string;reason:'reference'|'reference_conflict'|'same_fields'};
type Row={row:BankRow;document:string;location:string};
function rows(document:EvidenceDocument) {
  return document.rows?.map((row,index):Row=>({row,document:document.name,location:rowLocator(row,index)}))??[];
}
const economicFields=(row:BankRow)=>JSON.stringify([row.institution,row.sourceAccount??row.account,row.posted,
  row.currency,row.amount,ruleDescription(row.description)]);

export function localStatementReport(files:StatementCheck[],prior:EvidenceDocument[]) {
  const identities=new Map<string,Row[]>(),fields=new Map<string,Row[]>(),seen=new Set(prior.map(doc=>doc.id));
  const index=(item:Row)=>{
    for(const [map,key] of [[identities,bankSource(item.row)],[fields,economicFields(item.row)]] as const) {
      const matches=map.get(key)??[];
      if(matches.length<8) matches.push(item);
      map.set(key,matches);
    }
  };
  for(const document of prior) for(const item of rows(document)) index(item);
  return files.map(file=>{
    const doc=file.document,alreadyPresent=Boolean(file.digest&&seen.has(file.digest));
    const duplicates:Array<{location:string;candidates:Candidate[]}>=[];
    if(doc&&!alreadyPresent) for(const item of rows(doc)) {
      const key=bankSource(item.row),field=economicFields(item.row);
      const sameRef=identities.get(key)??[];
      const candidates:Array<Candidate>=sameRef.map(candidate=>({document:candidate.document,location:candidate.location,
        reason:candidate.row.amount!==item.row.amount||candidate.row.currency!==item.row.currency||candidate.row.posted!==item.row.posted?
          'reference_conflict':'reference'}));
      for(const candidate of fields.get(field)??[]) if(bankSource(candidate.row)!==key) {
        candidates.push({document:candidate.document,location:candidate.location,reason:'same_fields'});
      }
      if(candidates.length) duplicates.push({location:item.location,candidates:candidates.slice(0,8)});
      index(item);
    }
    if(file.digest) seen.add(file.digest);
    const missing=new Map<string,number>();
    const miss=(field:string)=>missing.set(field,(missing.get(field)??0)+1);
    if(!doc) miss('recognized_layout');
    for(const row of doc?.rows??[]) {
      if(!row.activity) miss('activity_date');
      if(!row.booking||!('instant' in row.booking)) miss('booking_time');
      if(row.observedBalance===undefined) miss('printed_balance');
    }
    let running=doc?.report?BigInt(doc.report.opening):null;
    const rowDifferences=(doc?.report?rows(doc):[]).flatMap(({row,location})=>{
      if(running===null) return [];
      running+=BigInt(row.amount);
      if(row.observedBalance===undefined||BigInt(row.observedBalance)===running) return [];
      return [{location,currency:row.currency,printed:row.observedBalance,computed:String(running),
        difference:String(BigInt(row.observedBalance)-running)}];
    });
    return {name:file.name,recognized:Boolean(doc),problem:file.problem??null,alreadyPresent,transactionCount:doc?.rows?.length??null,rowDifferences,
      missing:[...missing].map(([field,quantity])=>({field,quantity})),duplicates,
      statement:doc?.report?{currency:doc.report.currency,opening:doc.report.opening,closing:doc.report.closing,from:doc.report.from,to:doc.report.to,
        discrepancy:doc.statementCheck?.discrepancy??null,mismatch:doc.statementCheck?.mismatch??[]}:null,
      broker:doc?brokerStatements(doc).map(item=>({institution:item.broker,from:item.from,to:item.to,positions:item.positions.length,trades:item.fills.length,
        cash:item.cash?.map(section=>({currency:section.currency,movements:section.rows.length,
          unclassified:section.rows.filter(row=>row.kind==='unknown').length,opening:section.opening,closing:section.closing,
          ...reconcileBrokerCash(section)}))??[]})):[],
      payroll:doc?.payroll?{items:doc.payroll.slip.lines.length,settlement:doc.payroll.slip.paidOn.date,
        workMonths:[...new Set(doc.payroll.slip.lines.map(line=>line.workMonth))]}:null};
  });
}
