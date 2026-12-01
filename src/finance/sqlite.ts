import {DatabaseSync} from 'node:sqlite';
import {append, restoreBook, type JournalAccount, type JournalEvent} from './journal.ts';
import type {LedgerRepository} from './repository.ts';

export class SqliteLedger implements LedgerRepository {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
    const version = this.db.prepare('PRAGMA user_version').get()?.user_version;
    if (version === 0) this.db.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, posted TEXT,
        reverses TEXT UNIQUE REFERENCES events(id), payload TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS postings (
        event TEXT NOT NULL REFERENCES events(id), account TEXT NOT NULL REFERENCES accounts(id),
        units TEXT NOT NULL, PRIMARY KEY(event,account)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS sources (id TEXT PRIMARY KEY, event TEXT NOT NULL REFERENCES events(id)) STRICT;
      CREATE INDEX IF NOT EXISTS events_posted ON events(posted);
      PRAGMA user_version=1;
      COMMIT;
    `);
    else if (version !== 1) {
      this.db.close();
      throw new Error('unsupportedDatabaseVersion');
    }
  }

  private readRows() {
    return restoreBook({version:2,
      accounts:this.db.prepare('SELECT payload FROM accounts ORDER BY rowid').all().map(row => JSON.parse(String(row.payload))),
      events:this.db.prepare('SELECT payload FROM events ORDER BY seq').all().map(row => JSON.parse(String(row.payload)))
    });
  }

  read() {
    this.db.exec('BEGIN');
    try {
      const book = this.readRows();
      this.db.exec('COMMIT');
      return book;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  post(accounts: JournalAccount[],events: JournalEvent[]) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const prior = this.readRows();
      const next = append(prior,accounts,events);
      const insertAccount = this.db.prepare('INSERT INTO accounts(id,payload) VALUES(?,?)');
      const insertEvent = this.db.prepare('INSERT INTO events(id,posted,reverses,payload) VALUES(?,?,?,?)');
      const insertLine = this.db.prepare('INSERT INTO postings(event,account,units) VALUES(?,?,?)');
      const insertSource = this.db.prepare('INSERT INTO sources(id,event) VALUES(?,?)');
      for (const account of next.accounts.slice(prior.accounts.length)) insertAccount.run(account.id,JSON.stringify(account));
      for (const event of next.events.slice(prior.events.length)) {
        insertEvent.run(event.id,event.posted,event.reverses ?? null,JSON.stringify(event));
        for (const line of event.postings) insertLine.run(event.id,line.account,line.units);
        for (const source of event.sourceKeys) insertSource.run(source,event.id);
      }
      this.db.exec('COMMIT');
      return next;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  close() {this.db.close();}
}
