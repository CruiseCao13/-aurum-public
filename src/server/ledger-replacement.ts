import type {LedgerSession,LedgerStatement} from './ledger-storage.ts';
import type {verifyBackupZip} from './segments.ts';
import {ledgerProjection} from './incremental.ts';
import {packMetadata} from './evidence-metadata.ts';
import {HttpError} from './state.ts';

type Recovered=Awaited<ReturnType<typeof verifyBackupZip>>;
type Change={nonce:string;action:'reset'|'restore';revision:number;recovery:string};
const text=new TextEncoder();

export async function replacement(db:LedgerSession,change:Change,recovered?:Recovered) {
  const statements=[db.prepare('INSERT INTO ledger_data_change (id,previous_revision,action,recovery_id,source_id) VALUES (?,?,?,?,?)')
    .bind(change.nonce,change.revision,change.action,change.recovery,recovered?.id??null)];
  function rows(sql:string,input:unknown[]) {
    let size=2, values:string[]=[];
    function flush() {
      if(values.length) statements.push(db.prepare(sql).bind('['+values.join(',')+']'));
      values=[];size=2;
    }
    for(const value of input) {
      const payload=JSON.stringify(value),length=text.encode(payload).length+1;
      if(length>900_000) throw new HttpError(413,'replacement_limit');
      if(size+length>900_000) flush();
      size+=length;values.push(payload);
    }
    flush();
  }
  if(recovered) {
    const {book,snapshot}=recovered;
    rows("INSERT INTO ledger_chart SELECT value->>'$.id',value FROM json_each(?)",book.accounts);
    rows("INSERT INTO ledger_event SELECT value->>0,value->1->>'$.id',value->1->>'$.posted',value->1->>'$.reverses',value->1 FROM json_each(?) ORDER BY key",
      book.events.map((event,index)=>[index+1,event]));
    if(book.events.length) statements.push(
      db.prepare("INSERT INTO ledger_source SELECT s.value,e.id FROM ledger_event e,json_each(e.payload,'$.sourceKeys') s"),
      db.prepare("INSERT INTO ledger_line SELECT e.seq,p.value->>'$.account' FROM ledger_event e,json_each(e.payload,'$.postings') p")
    );
    const {totals,days,months,financial}=ledgerProjection(book,book.events);
    rows('INSERT INTO ledger_total SELECT value->>0,value->>1 FROM json_each(?)',[...totals].map(([account,units])=>[account,String(units)]));
    rows('INSERT INTO ledger_day SELECT value->>0,value->>1,value->>2 FROM json_each(?)',
      [...days].map(([key,units])=>[...JSON.parse(key),String(units)]));
    rows('INSERT INTO ledger_month SELECT value->>0,value->>1,value->>2,value->>3 FROM json_each(?)',
      [...months].map(([key,units])=>[...JSON.parse(key),String(units)]));
    rows('INSERT INTO ledger_report_day SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?)',
      financial.map(row=>[row.day,row.currency,row.kind,row.category,row.units]));
    rows('INSERT INTO ledger_original SELECT value->>0,value->>1,value->>2,value->>3,value->>4 FROM json_each(?)',
      recovered.originals.map(({expected})=>[expected.id,expected.mime,expected.size,expected.stored_at,change.revision+1]));
    if(snapshot.evidence) statements.push(db.prepare('UPDATE ledger_evidence SET payload=?').bind(await packMetadata(snapshot.evidence)));
    if(snapshot.legacy) statements.push(db.prepare('INSERT INTO ledger_legacy_metadata VALUES(1,?)').bind(JSON.stringify(snapshot.legacy)));
  }
  const mode=recovered&&(recovered.book.accounts.length||recovered.book.events.length||recovered.snapshot.evidence?.documents.length)?'active':'empty';
  statements.push(db.prepare("UPDATE ledger_head SET revision=revision+1,sequence=?,mode=?,restore_id=NULL,restore_part=0,restore_hash=NULL,restore_through=NULL,restore_chart_parts=NULL,restore_metadata='{}'")
    .bind(recovered?.book.events.length??0,mode));
  if(statements.length>24) throw new HttpError(413,'replacement_limit');
  return statements as LedgerStatement[];
}
