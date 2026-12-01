type Row=Record<string,unknown>;
export interface LedgerStatement {
  bind(...values:Array<string|number|null>):LedgerStatement;
  first<T=Row>(column?:string):Promise<T|null>;
  all<T=Row>():Promise<{results:T[]}>;
}
export interface LedgerSession {
  prepare(sql:string):LedgerStatement;
  batch<T=Row>(statements:LedgerStatement[]):Promise<Array<{results:T[]}>>;
}

/** SQL storage boundary. D1 provides a primary session and atomic batches.
 * The local adapter supplies the same contract with a SQLite transaction.
 */
export interface LedgerStorage {
  withSession(mode:'first-primary'):LedgerSession;
}
