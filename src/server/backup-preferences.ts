import type {LedgerStorage} from './ledger-storage.ts';
import type {SegmentedArchives} from './segments.ts';
import {HttpError} from './state.ts';

export class BackupPreferences {
  private readonly db;
  private readonly archives;
  constructor(db:LedgerStorage,archives:SegmentedArchives) {
    this.db=db.withSession('first-primary');this.archives=archives;
  }
  async preference(fallback:boolean) {
    const automatic=await this.db.prepare('SELECT automatic FROM ledger_backup_preferences WHERE singleton=1').first<number>('automatic');
    return {automatic:automatic===null?fallback:Boolean(automatic)};
  }
  async setAutomatic(automatic:boolean) {
    await this.db.prepare('INSERT INTO ledger_backup_preferences (singleton,automatic) VALUES (1,?) ON CONFLICT(singleton) DO UPDATE SET automatic=excluded.automatic')
      .bind(Number(automatic)).all();
    return {automatic};
  }
  async history(cursor?:string) {
    const page=await this.archives.history(cursor);
    const hidden=await this.db.prepare('SELECT id FROM ledger_hidden_backup WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(page.entries.map(entry=>entry.id))).all<{id:string}>();
    const excluded=new Set(hidden.results.map(row=>row.id));
    return {...page,entries:page.entries.map(entry=>({...entry,hidden:excluded.has(entry.id)}))};
  }
  async hide(id:string,hidden:boolean) {
    if(!(await this.archives.status(id)).complete) throw new HttpError(409,'backup_in_progress');
    await (hidden?this.db.prepare('INSERT INTO ledger_hidden_backup (id) VALUES (?) ON CONFLICT(id) DO NOTHING'):
      this.db.prepare('DELETE FROM ledger_hidden_backup WHERE id=?')).bind(id).all();
    return {hidden};
  }
  async scheduled(day:string,fallback:boolean) {
    if(!(await this.preference(fallback)).automatic) return;
    const active=await this.db.prepare('SELECT active_archive FROM ledger_backup_preferences WHERE singleton=1').first<string>('active_archive');
    const today='daily-'+day;
    let id=active??today;
    // A reset can supersede an unfinished snapshot. Leave the partial copy inaccessible
    // to restore and let the next scheduled day create a complete backup of the new data.
    if(active&&active!==today&&(await this.archives.status(active)).complete) id=today;
    try {
      await this.archives.tick(id.slice('daily-'.length));
    } catch(error) {
      if(!(error instanceof HttpError)||error.code!=='backup_source_changed') throw error;
      await this.db.prepare('UPDATE ledger_backup_preferences SET active_archive=NULL WHERE active_archive=?').bind(id).all();
      return;
    }
    const archive=await this.archives.status(id).catch(error=>{
      if(error instanceof HttpError&&error.status===404) return null;
      throw error;
    });
    if(archive&&!archive.complete) {
      await this.db.prepare('INSERT INTO ledger_backup_preferences VALUES(1,1,?) ON CONFLICT(singleton) DO UPDATE SET active_archive=excluded.active_archive')
        .bind(id).all();
    } else if(active) await this.db.prepare('UPDATE ledger_backup_preferences SET active_archive=NULL WHERE active_archive=?').bind(active).all();
  }
}
