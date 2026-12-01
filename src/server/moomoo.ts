import {z} from 'zod';
import {isDate} from '../core.ts';
import {base64} from './crypto.ts';

const endpoint='https://webapi.moomoo.com';
const utf8=new TextEncoder();
const fromBytes=(bytes:Uint8Array)=>base64(bytes).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
const random=()=>fromBytes(crypto.getRandomValues(new Uint8Array(32)));
const symbolCode=z.string().regex(/^(US|HK)\.[A-Z0-9.-]{1,20}$/);
const grant=z.object({scope:z.string().max(500),access_token:z.string().min(1).max(8192),
  token_type:z.literal('Bearer'),expires_in:z.number().int().positive().max(86400)});
const snapshots=z.object({ret_code:z.literal(0),data:z.object({snapshot_list:z.array(z.object({
  code:symbolCode,name:z.string().min(1).max(160),data_date:z.string().refine(isDate),
  update_time:z.number().int().positive(),last_price:z.string().regex(/^\d{1,14}(?:\.\d{1,14})?$/)
})).max(50)})});
export type Quote={symbol:string;name:string;date:string;time:string;price:string;currency:'USD'|'HKD';freshness:'unverified'|'stale'|'delayed'|'real-time'};
export interface MarketDataProvider {quotes(symbols:string[]):Promise<Quote[]>}
export interface BrokerConnector {
  positions():Promise<ReadonlyArray<{symbol:string;quantity:string;unitCost:string;currency:string}>>;
  cash():Promise<ReadonlyArray<{currency:string;minor:string}>>;
}
type Transport=typeof fetch;
type OAuth={clientId:string;redirectUri:string};
export type Pending=OAuth&{state:string;verifier:string;until:number;purpose?:'account'};
function redirectUri(value:string) {
  const uri=new URL(value);
  if(uri.protocol!=='https:' || uri.username || uri.password || uri.hash || uri.search) throw new Error('invalid_oauth_redirect');
  return uri.href;
}
export async function beginQuoteAuthorization(oauth:OAuth,now=Date.now(),purpose?:'account') {
  const pending:Pending={clientId:oauth.clientId,redirectUri:redirectUri(oauth.redirectUri),state:random(),verifier:random(),until:now+300_000,purpose};
  const challenge=fromBytes(new Uint8Array(await crypto.subtle.digest('SHA-256',utf8.encode(pending.verifier))));
  const url=new URL('/oauth2/authorize/confirm',endpoint);
  url.search=new URLSearchParams({client_id:pending.clientId,redirect_uri:pending.redirectUri,response_type:'code',
    scope:purpose==='account'?'trade:read':'quote:read',state:pending.state,code_challenge:challenge,code_challenge_method:'S256'}).toString();
  return {url:url.href,pending};
}
export async function responseText(response:Response,max:number) {
  if(!response.ok || !response.body || Number(response.headers.get('content-length'))>max) throw new Error('market_unavailable');
  const stream=response.body.getReader();
  const decoder=new TextDecoder('utf8',{fatal:true});
  let size=0,text='';
  while(true) {
    const part=await stream.read();
    if(part.done) return text+decoder.decode();
    size+=part.value.length;
    if(size>max) {await stream.cancel();throw new Error('market_unavailable');}
    text+=decoder.decode(part.value,{stream:true});
  }
}
// Caller consumes the server-side, owner-bound pending record before this exchange.
export async function exchangeQuoteGrant(pending:Pending,code:string,state:string,transport:Transport=fetch,now=Date.now()) {
  if(now>pending.until || state!==pending.state || !code || code.length>2048) throw new Error('invalid_oauth_callback');
  const response=await transport(new URL('/oauth2/token',endpoint),{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    body:new URLSearchParams({grant_type:'authorization_code',code,client_id:pending.clientId,redirect_uri:pending.redirectUri,code_verifier:pending.verifier})});
  const token=grant.parse(JSON.parse(await responseText(response,32_768)));
  const scope=token.scope.trim();
  if(pending.purpose==='account') {
    if(!accountScope(scope)) throw new Error('unsafe_broker_scope');
  } else if(scope!=='quote:read') throw new Error('unsafe_broker_scope');
  return {token:token.access_token,expires:now+token.expires_in*1000,scope};
}
export async function exchangeQuoteAuthorization(pending:Pending,code:string,state:string,transport:Transport=fetch,now=Date.now()) {
  return quoteProvider(await exchangeQuoteGrant(pending,code,state,transport,now),transport);
}
export function quoteProvider(session:{token:string;expires:number;scope:string},transport:Transport=fetch):MarketDataProvider {
  if(session.scope!=='quote:read'||typeof session.token!=='string'||!Number.isSafeInteger(session.expires)) throw new Error('unsafe_broker_scope');
  return new MoomooQuoteProvider(session.token,session.expires,transport);
}
class MoomooQuoteProvider implements MarketDataProvider {
  private readonly token:string;
  private readonly expiresAt:number;
  private readonly transport:Transport;
  constructor(token:string,expiresAt:number,transport:Transport) {
    this.token=token;this.expiresAt=expiresAt;this.transport=transport;
  }
  async quotes(symbols:string[]) {
    if(Date.now()>=this.expiresAt) throw new Error('market_session_expired');
    const codes=z.array(symbolCode).min(1).max(50).parse([...new Set(symbols)]);
    const response=await this.transport(new URL('/api/v1.0/quote/snapshot',endpoint),{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+this.token,'Content-Type':'application/json'},body:JSON.stringify({code_list:codes})
    });
    // Preserve the numeric token before binary rounding. Older runtimes fail validation safely.
    const parse=JSON.parse as (raw:string,reviver:(key:string,value:unknown,context?:{source?:string})=>unknown)=>unknown;
    const data=snapshots.parse(parse(await responseText(response,512_000),(key,value,context)=>
      key==='last_price' && typeof value==='number' ? context?.source : value));
    const seen=new Set<string>();
    return data.data.snapshot_list.flatMap((item):Quote[]=>{
      if(!codes.includes(item.code) || seen.has(item.code) || item.update_time>Date.now()+60_000 || /^0+(?:\.0+)?$/.test(item.last_price)) return [];
      seen.add(item.code);
      return [{symbol:item.code,name:item.name,date:item.data_date,time:new Date(item.update_time).toISOString(),
        currency:item.code.startsWith('US.')?'USD':'HKD',price:item.last_price,
        freshness:Date.now()-item.update_time>900_000?'stale':'unverified'}];
    });
  }
}

const accountId=z.string().regex(/^[1-9]\d{0,19}$/);
function accountScope(scope:string) {
  const items=scope.split(/\s+/),allowed=items.find(item=>item.startsWith('accid:'));
  return items.length===2&&items.includes('trade:read')&&allowed&&accountId.safeParse(allowed.slice(6)).success?allowed.slice(6):null;
}
const financialDecimal=z.string().regex(/^-?\d{1,24}(?:\.\d{1,16})?$/);
const accountPayload=z.object({s:z.literal('ok'),d:z.object({accounts:z.array(z.object({account_id:accountId,
  security_firm:z.string().max(80),acc_type:z.string().max(80)})).max(64)})});
const fundsPayload=z.object({s:z.literal('ok'),d:z.object({currency:z.literal('SGD'),cash:financialDecimal,total_assets:financialDecimal})});
const positionsPayload=z.object({s:z.literal('ok'),d:z.array(z.object({
  code:z.string().min(1).max(36),stock_name:z.string().max(160),qty:financialDecimal,currency:z.string().regex(/^[A-Z]{3}$/),
  cost_price:financialDecimal.optional(),cost_price_valid:z.boolean().optional(),market_val:financialDecimal.optional()
})).max(500)});

export async function moomooAccountSnapshot(session:{token:string;scope:string;expires:number},transport:Transport=fetch) {
  const account=accountScope(session.scope);
  if(!account||session.expires<=Date.now()) throw new Error('unsafe_broker_scope');
  async function read(path:string) {
    const response=await transport(new URL(path,endpoint),{method:'GET',redirect:'error',signal:AbortSignal.timeout(5000),
      headers:{Authorization:'Bearer '+session.token}});
    const parse=JSON.parse as (raw:string,reviver:(key:string,value:unknown,context?:{source?:string})=>unknown)=>unknown;
    return parse(await responseText(response,512_000),(key,value,context)=>key==='account_id'&&typeof value==='number'?context?.source:value);
  }
  const authorized=accountPayload.parse(await read('/api/v1.0/accounts/authorized_trd_accs'));
  const match=authorized.d.accounts.find(row=>row.account_id===account);
  if(!match) throw new Error('unsafe_broker_scope');
  const base='/api/v1.0/accounts/'+account;
  const [funds,positions]=await Promise.all([read(base+'/funds?currency=SGD'),read(base+'/positions')]);
  return {observedAt:new Date().toISOString(),broker:match.security_firm,funds:fundsPayload.parse(funds).d,
    positions:positionsPayload.parse(positions).d.map(row=>({symbol:row.code,name:row.stock_name,quantity:row.qty,currency:row.currency,
      cost:row.cost_price_valid?row.cost_price??null:null,marketValue:row.market_val??null}))};
}
