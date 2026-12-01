import {bankSource,type BankRow,type EvidenceDocument} from './evidence.ts';

const movementId=(row:BankRow)=>JSON.stringify([row.account,row.posted,row.currency,row.amount]);
const details=(row:BankRow)=>row.description.trim().normalize('NFKC').replace(/\s+/g,' ').toLowerCase();
const signature=(row:BankRow)=>movementId(row)+'/'+details(row);
type Candidate={row:BankRow;observed?:string};

// Actual Budget's MIT-licensed strictIdChecking rule: a fingerprint match
// cannot merge two different explicit imported IDs on the same account.
function compatibleIdentity(first:BankRow,second:BankRow) {
  return first.referenceKind==='observed'||second.referenceKind==='observed'||first.reference===second.reference;
}

function actualBalance(document:EvidenceDocument,row:BankRow) {
  return row.observedBalance??(document.parser==='dbs-posb-text-v1'?row.balance:undefined);
}
function matchesBalance(row:BankRow,candidate:Candidate) {
  return row.observedBalance!==undefined&&row.observedBalance===candidate.observed;
}
function adopt(row:BankRow,prior:BankRow) {
  row.institution=prior.institution;
  row.sourceAccount=prior.sourceAccount;
  row.reference=prior.reference;
  row.referenceKind=prior.referenceKind;
}

/** Compare independent source observations. Within a document, row occurrences stay distinct. */
export function bankOverlap(previous:EvidenceDocument[]) {
  const movements=new Map<string,Candidate[]>();
  const businessKeys=new Map<string,Candidate>();
  function index(document:EvidenceDocument) {
    if(document.statementCheck?.mismatch.length||document.statementCheck&&document.statementCheck.discrepancy!=='0') return;
    for(const row of document.rows??[]) {
      if(row.review) continue;
      const key=movementId(row);
      const candidates=movements.get(key)??[];
      const item={row,observed:actualBalance(document,row)};
      candidates.push(item);
      movements.set(key,candidates);
      businessKeys.set(bankSource(row),item);
    }
  }
  for(const document of previous) index(document);
  return (document:EvidenceDocument,indexForFollowing=true)=>{
    if(!document.rows?.length||document.statementCheck?.mismatch.length) return 0;
    const occurrences=new Map<string,number>();
    const consumed=new Set<string>();
    for(const row of document.rows) {
      const key=signature(row)+'/'+actualBalance(document,row);
      occurrences.set(key,(occurrences.get(key)??0)+1);
    }
    let duplicates=0;
    for(const row of document.rows) {
      if(row.review) continue;
      const key=signature(row),sourceKey=bankSource(row);
      const comparable={...row,observedBalance:actualBalance(document,row)};
      const exact=businessKeys.get(sourceKey);
      const candidates=(movements.get(movementId(row))??[]).filter(item=>compatibleIdentity(row,item.row));
      const explicit=exact&&!row.referenceKind&&!exact.row.referenceKind;
      if(explicit&&signature(exact.row)!==key) {row.review='overlap';continue;}
      const direct=candidates.filter(item=>row.reference===item.row.reference&&!row.referenceKind&&!item.row.referenceKind&&signature(item.row)===key);
      if(explicit||direct.length&&direct.every(item=>bankSource(item.row)===bankSource(direct[0].row))) {
        const prior=explicit?exact:direct[0];
        if(prior.observed!==undefined&&comparable.observedBalance!==undefined&&!matchesBalance(comparable,prior)) row.review='overlap';
        else {adopt(row,prior.row);duplicates++;}
        continue;
      }
      if(!candidates.length) continue;
      const matched=candidates.filter(item=>matchesBalance(comparable,item));
      if(comparable.observedBalance!==undefined&&candidates.every(item=>item.observed!==undefined)&&!matched.length) continue;
      const target=matched[0];
      if(target&&signature(target.row)===key&&matched.every(item=>bankSource(item.row)===bankSource(target.row))&&
        occurrences.get(key+'/'+comparable.observedBalance)===1&&!consumed.has(bankSource(target.row))) {
        consumed.add(bankSource(target.row));adopt(row,target.row);duplicates++;
      } else row.review='overlap';
    }
    if(indexForFollowing) index(document);
    return duplicates;
  };
}
