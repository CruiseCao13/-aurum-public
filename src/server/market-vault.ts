import type {LedgerSession,LedgerStorage} from './ledger-storage.ts';
import {beginQuoteAuthorization,exchangeQuoteGrant,moomooAccountSnapshot,quoteProvider,type Pending} from './moomoo.ts';
import {beginTigerAuthorization,exchangeTigerGrant,tigerQuoteProvider,tigerAccountSnapshot} from './tiger.ts';
import {Encryption,sha256} from './crypto.ts';
import {HttpError} from './state.ts';

const utf8=new TextEncoder();
const text=new TextDecoder('utf-8',{fatal:true});
type Grant={token:string;expires:number;scope:string};
export type Broker='moomoo'|'tiger';

export class MarketVault {
  private readonly db:LedgerSession;
  private readonly key:Encryption;
  private readonly transport:typeof fetch;
  private readonly broker:Broker;
  private readonly control:string;
  private readonly grantId:string;
  private readonly namespace:string;
  private readonly purpose:'quotes'|'account';
  constructor(database:LedgerStorage,key:Encryption,transport:typeof fetch=fetch,broker:Broker='moomoo',purpose:'quotes'|'account'='quotes') {
    this.db=database.withSession('first-primary');this.key=key;this.transport=transport;this.broker=broker;
    this.control=purpose==='account'?(broker==='tiger'?'tiger_account_control':'moomoo_account_control'):
      broker==='tiger'?'tiger_market_control':'market_control';
    this.purpose=purpose;this.namespace=purpose==='account'?broker+'-account':broker;
    this.grantId=this.namespace+'/quote-grant';
  }
  async begin(clientId:string,host:string) {
    const generation=await this.db.prepare('SELECT generation FROM '+this.control).first<number>('generation');
    const result=await (this.broker==='tiger'?beginTigerAuthorization:beginQuoteAuthorization)({clientId,
      redirectUri:new URL('/api/v2/markets/'+this.namespace+'/callback',host).href},Date.now(),this.purpose==='account'?'account':undefined);
    const id=this.namespace+'/pending/'+await sha256(utf8.encode(result.pending.state));
    const sealed=await this.key.seal(utf8.encode(JSON.stringify({...result.pending,generation})),id);
    await this.db.batch([
      this.db.prepare('DELETE FROM market_vault WHERE expires<=?').bind(Date.now()),
      this.db.prepare('INSERT INTO market_vault SELECT ?,?,? FROM '+this.control+' WHERE generation=?').bind(id,result.pending.until,sealed,generation)
    ]);
    return {url:result.url};
  }
  async accept(state:string,code:string) {
    if(!/^[A-Za-z0-9_-]{43}$/.test(state)||!code||code.length>2048) throw new HttpError(400,'invalid_callback');
    const id=this.namespace+'/pending/'+await sha256(utf8.encode(state));
    const row=await this.db.prepare('DELETE FROM market_vault WHERE id=? AND expires>? RETURNING sealed')
      .bind(id,Date.now()).first<{sealed:string}>();
    if(!row) throw new HttpError(400,'invalid_callback');
    const pending=JSON.parse(text.decode(await this.key.open(row.sealed,id))) as Pending&{generation:number};
    const grant=await (this.broker==='tiger'?exchangeTigerGrant:exchangeQuoteGrant)(pending,code,state,this.transport).catch(()=>{throw new HttpError(403,'quote_grant_denied');});
    const sealed=await this.key.seal(utf8.encode(JSON.stringify(grant)),this.grantId);
    const saved=await this.db.prepare('INSERT INTO market_vault SELECT ?,?,? FROM '+this.control+' WHERE generation=? ON CONFLICT(id) DO UPDATE SET expires=excluded.expires,sealed=excluded.sealed RETURNING id')
      .bind(this.grantId,grant.expires,sealed,pending.generation).first();
    if(!saved) throw new HttpError(409,'quote_disconnected');
  }
  async connected() {
    const record=await this.db.prepare('SELECT id FROM market_vault WHERE id=? AND expires>?').bind(this.grantId,Date.now()).first();
    return Boolean(record);
  }
  async quotes(symbols:string[]) {
    if(symbols.length<1||symbols.length>12||symbols.some(symbol=>!/^(US|HK)\.[A-Z0-9.-]{1,20}$/.test(symbol))) {
      throw new HttpError(400,'invalid_quote_symbols');
    }
    const grant=await this.readGrant();
    try {return await (this.broker==='tiger'?tigerQuoteProvider:quoteProvider)(grant,this.transport).quotes(symbols);}
    catch {throw new HttpError(502,'quote_unavailable');}
  }
  private async readGrant() {
    const record=await this.db.prepare('SELECT sealed FROM market_vault WHERE id=? AND expires>?')
      .bind(this.grantId,Date.now()).first<{sealed:string}>();
    if(!record) throw new HttpError(409,'quote_not_connected');
    const grant=JSON.parse(text.decode(await this.key.open(record.sealed,this.grantId))) as Grant;
    return grant;
  }
  async accountSnapshot() {
    if(this.purpose!=='account') throw new HttpError(404,'not_found');
    const grant=await this.readGrant();
    try {return await (this.broker==='tiger'?tigerAccountSnapshot:moomooAccountSnapshot)(grant,this.transport);}
    catch {throw new HttpError(502,'broker_account_unavailable');}
  }
  async disconnect() {
    // Remove outstanding authorization attempts as well as the current grant.
    await this.db.batch([
      this.db.prepare('UPDATE '+this.control+' SET generation=generation+1'),
      this.db.prepare("DELETE FROM market_vault WHERE id LIKE ?").bind(this.namespace+"/%")
    ]);
  }
}
