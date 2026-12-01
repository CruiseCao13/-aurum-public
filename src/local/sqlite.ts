import type {Database,SqlJsStatic} from 'sql.js';
import type {LedgerSession,LedgerStatement,LedgerStorage} from '../server/ledger-storage.ts';

type Value=string|number|null;
class SqlStatement implements LedgerStatement {
  readonly connection:Database;
  private readonly sql:string;
  private readonly values:Value[];
  constructor(connection:Database,sql:string,values:Value[]=[]) {
    this.connection=connection;this.sql=sql;this.values=values;
  }
  bind(...values:Value[]) {return new SqlStatement(this.connection,this.sql,values);}
  rows<T>() {
    const statement=this.connection.prepare(this.sql);
    const results:T[]=[];
    try {
      statement.bind(this.values);
      while(statement.step()) results.push(statement.getAsObject() as T);
      return results;
    } finally {statement.free();}
  }
  async all<T>() {return {results:this.rows<T>()};}
  async first<T>(column?:string) {
    const row=this.rows<Record<string,T>>()[0];
    return row?(column===undefined?row as T:row[column]??null):null;
  }
}

export class BrowserLedgerStorage implements LedgerStorage {
  readonly connection:Database;
  migrated=false;
  constructor(sql:SqlJsStatic,migrations:readonly string[],data?:Uint8Array) {
    this.connection=new sql.Database(data);
    try {
      this.connection.exec('PRAGMA foreign_keys=ON; PRAGMA trusted_schema=OFF;');
      const version=this.scalar('PRAGMA user_version');
      if(!Number.isSafeInteger(version)||version<0||version>migrations.length) throw new Error('local_schema_version');
      if(version!==migrations.length) {
        this.atomic(()=>migrations.slice(version).forEach((migration,index)=>
          this.connection.exec(migration+'\nPRAGMA user_version='+String(version+index+1)+';')));
        this.migrated=true;
      }
    } catch(error) {this.connection.close();throw error;}
  }
  scalar(sql:string) {return Number(this.connection.exec(sql)[0]?.values[0]?.[0]);}
  changes() {return this.scalar('SELECT total_changes()');}
  snapshot() {return Uint8Array.from(this.connection.export());}
  close() {this.connection.close();}
  private atomic<T>(run:()=>T) {
    this.connection.run('BEGIN IMMEDIATE');
    try {const result=run();this.connection.run('COMMIT');return result;}
    catch(error) {this.connection.run('ROLLBACK');throw error;}
  }
  withSession():LedgerSession {
    return {prepare:sql=>new SqlStatement(this.connection,sql),
      batch:async <T>(statements:LedgerStatement[])=>this.atomic(()=>statements.map(statement=>{
        if(!(statement instanceof SqlStatement)||statement.connection!==this.connection) throw new Error('foreign_statement');
        return {results:statement.rows<T>()};
      }))};
  }
}
