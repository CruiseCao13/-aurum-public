import type {Book,JournalAccount,JournalEvent} from './journal.ts';

export interface LedgerRepository {
  read(): Book;
  post(accounts: JournalAccount[], events: JournalEvent[]): Book;
}
