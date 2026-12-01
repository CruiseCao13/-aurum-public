import {z} from 'zod';
import {base64} from './crypto.ts';
import {responseText,type Pending,type Quote,type MarketDataProvider} from './moomoo.ts';

const issuer='https://openapi-oauth2.tigerfintech.com';
const resource='https://mcp.tigerfintech.com/mcp';
const encode=new TextEncoder();
const url64=(bytes:Uint8Array)=>base64(bytes).replace(/=+$/,'').replaceAll('+','-').replaceAll('/','_');
const random=()=>url64(crypto.getRandomValues(new Uint8Array(32)));
const required='api.quote:read',basic='api.basic:read',accountRead='api.account:read';
const grantSchema=z.object({access_token:z.string().min(1).max(8192),token_type:z.string().regex(/^bearer$/i),
  scope:z.string().max(500),expires_in:z.number().int().positive().max(15*86_400)});
const supportedQuoteScopes=(scope:string)=>{
  const scopes=scope.trim().split(/\s+/);
  return scopes.includes(required)&&scopes.every(value=>value===required||value===basic);
};

const supportedAccountScopes=(scope:string)=>scope.trim()===accountRead;

export async function beginTigerAuthorization(config:{clientId:string;redirectUri:string},now=Date.now(),purpose?:'account') {
  const redirect=new URL(config.redirectUri);
  if(redirect.protocol!=='https:'||redirect.username||redirect.password||redirect.search||redirect.hash) throw new Error('invalid_oauth_redirect');
  const pending:Pending={...config,state:random(),verifier:random(),until:now+300_000,purpose};
  const code=url64(new Uint8Array(await crypto.subtle.digest('SHA-256',encode.encode(pending.verifier))));
  const params=new URLSearchParams({client_id:config.clientId,redirect_uri:redirect.href,response_type:'code',
    scope:purpose==='account'?accountRead:required+' '+basic,resource,state:pending.state,code_challenge:code,code_challenge_method:'S256'});
  return {url:issuer+'/oauth2/authorize?'+params,pending};
}

export async function exchangeTigerGrant(pending:Pending,code:string,state:string,transport:typeof fetch=fetch,now=Date.now()) {
  if(now>pending.until||state!==pending.state||!code||code.length>2048) throw new Error('invalid_oauth_callback');
  const response=await transport(issuer+'/oauth2/token',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
    body:new URLSearchParams({grant_type:'authorization_code',client_id:pending.clientId,code,
      redirect_uri:pending.redirectUri,code_verifier:pending.verifier,resource})});
  const grant=grantSchema.parse(JSON.parse(await responseText(response,32_768)));
  if(!(pending.purpose==='account'?supportedAccountScopes:supportedQuoteScopes)(grant.scope)) throw new Error('unsafe_broker_scope');
  return {token:grant.access_token,expires:now+grant.expires_in*1000,scope:grant.scope};
}

const quoteRow=z.object({symbol:z.string().min(1).max(20),name:z.string().max(160).optional(),
  latest_price:z.string().regex(/^\d{1,14}(?:\.\d{1,14})?$/),
  latest_time:z.number().int().positive(),quote_type:z.string().max(48).optional()});
const resultSchema=z.object({id:z.number().optional(),result:z.unknown().optional()});
const preciseFields=new Set(['latest_price','net_liquidation','cash_balance','cash','position_qty','average_cost','market_value','account','default_account']);
function precise(raw:string) {
  const parse=JSON.parse as (raw:string,replacer:(key:string,value:unknown,context?:{source?:string})=>unknown)=>unknown;
  return parse(raw,(key,value,context)=>preciseFields.has(key)&&typeof value==='number'?context?.source:value);
}
async function rpcResult(response:Response,id:number) {
  if(!response.ok) throw new Error('tiger_unavailable');
  if(!response.headers.get('content-type')?.includes('text/event-stream')) {
    const result=resultSchema.parse(precise(await responseText(response,256_000)));
    if(result.id!==id||result.result===undefined) throw new Error('tiger_unavailable');
    return result.result;
  }
  const reader=response.body?.getReader();
  if(!reader) throw new Error('tiger_unavailable');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let buffered='',size=0;
  try {
    for(;;) {
      const part=await reader.read();
      if(part.done) break;
      size+=part.value.length;
      if(size>256_000) break;
      buffered+=decoder.decode(part.value,{stream:true});
      let boundary=buffered.indexOf('\n');
      while(boundary>=0) {
        const line=buffered.slice(0,boundary).trim();
        buffered=buffered.slice(boundary+1);
        if(line.startsWith('data:')) {
          const result=resultSchema.safeParse(precise(line.slice(5)));
          if(result.success&&result.data.id===id&&result.data.result!==undefined) return result.data.result;
        }
        boundary=buffered.indexOf('\n');
      }
    }
  } finally {void reader.cancel().catch(()=>{});}
  throw new Error('tiger_unavailable');
}

const toolResponse=z.object({isError:z.boolean().optional(),structuredContent:z.unknown().optional(),
  content:z.array(z.object({type:z.literal('text'),text:z.string()})).optional()});
const protocol='2025-03-26';
type TigerRead='get_quote'|'get_accounts'|'get_assets'|'get_positions';
async function openTigerTools(token:string,transport:typeof fetch) {
  const headers=new Headers({Authorization:'Bearer '+token,'Content-Type':'application/json',
    Accept:'application/json, text/event-stream','MCP-Protocol-Version':protocol});
  const call=(method:string,params?:unknown,id?:number)=>transport(resource,{method:'POST',headers,redirect:'error',
    signal:AbortSignal.timeout(5000),body:JSON.stringify({jsonrpc:'2.0',method,params,id})});
  const initial=await call('initialize',{protocolVersion:protocol,capabilities:{},clientInfo:{name:'Aurum',version:'0.8'}},1);
  const agreed=z.object({protocolVersion:z.enum([protocol,'2025-06-18','2025-11-25'])}).parse(await rpcResult(initial,1));
  headers.set('MCP-Protocol-Version',agreed.protocolVersion);
  const channel=initial.headers.get('MCP-Session-Id');
  if(channel) headers.set('MCP-Session-Id',channel);
  if(!(await call('notifications/initialized')).ok) throw new Error('tiger_unavailable');
  let next=2;
  return async (name:TigerRead,args:object)=>{
    const id=next++;
    const result=toolResponse.parse(await rpcResult(await call('tools/call',{name,arguments:args},id),id));
    if(result.isError) throw new Error('tiger_unavailable');
    return result.structuredContent??(result.content?.[0]?precise(result.content[0].text):null);
  };
}

const tradingCalendar={
  US:new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}),
  HK:new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Hong_Kong',year:'numeric',month:'2-digit',day:'2-digit'})
};
export function tigerQuoteProvider(session:{token:string;expires:number;scope:string},transport:typeof fetch=fetch):MarketDataProvider {
  if(!supportedQuoteScopes(session.scope)) throw new Error('unsafe_broker_scope');
  return {async quotes(symbols:string[]) {
    if(session.expires<=Date.now()) throw new Error('market_session_expired');
    const codes=z.array(z.string().regex(/^(US|HK)\.[A-Z0-9.-]{1,20}$/)).min(1).max(12).parse([...new Set(symbols)]);
    const tool=await openTigerTools(session.token,transport);
    const results:Quote[]=[];
    for(const market of ['US','HK'] as const) {
      const selected=codes.filter(code=>code.startsWith(market+'.'));
      if(!selected.length) continue;
      const data=await tool('get_quote',{
        symbols:selected.map(code=>code.slice(3)).join(','),sec_type:'STK',include_hour_trading:false,limit:selected.length
      });
      const wrap=z.object({data:z.array(z.unknown())}).safeParse(data);
      const rows=z.array(quoteRow).max(12).parse(wrap.success?wrap.data.data:data);
      for(const row of rows) {
        const symbol=market+'.'+row.symbol;
        if(!selected.includes(symbol)||results.some(quote=>quote.symbol===symbol)||
           row.latest_time>Date.now()+60_000||/^0+(?:\.0+)?$/.test(row.latest_price)) continue;
        const time=new Date(row.latest_time).toISOString();
        const type=row.quote_type?.toLowerCase();
        results.push({symbol,name:row.name??row.symbol,date:tradingCalendar[market].format(row.latest_time),time,price:row.latest_price,currency:market==='US'?'USD':'HKD',
          freshness:Date.now()-row.latest_time>30*60_000?'stale':type==='delayed'?'delayed':type==='real_time'||type==='realtime'?'real-time':'unverified'});
      }
    }
    return results;
  }};
}

const accountNumber=z.string().regex(/^[A-Za-z0-9]{1,40}$/);
const money=z.string().regex(/^-?\d{1,20}(?:\.\d{1,18})?$/);
const currency=z.string().regex(/^[A-Z]{3}$/);
const assets=z.object({account:accountNumber,summary:z.object({currency,net_liquidation:money,cash:money})});
const aggregate=z.object({account:accountNumber,currency,net_liquidation:money,cash_balance:money});
const position=z.object({account:accountNumber,
  contract:z.object({symbol:z.string().regex(/^[A-Za-z0-9.-]{1,20}$/),name:z.string().max(160).optional(),currency,market:z.enum(['US','HK','CN'])}),
  position_qty:money,average_cost:money.optional(),market_value:money.optional()});
function unwrap(data:unknown) {
  const wrapped=z.object({data:z.unknown()}).safeParse(data);
  return wrapped.success&&wrapped.data.data!==undefined?wrapped.data.data:data;
}

export async function tigerAccountSnapshot(session:{token:string;scope:string;expires:number},transport:typeof fetch=fetch) {
  if(!supportedAccountScopes(session.scope)||session.expires<=Date.now()) throw new Error('unsafe_broker_scope');
  const tool=await openTigerTools(session.token,transport);
  // Tiger only reports a default account when the user granted one account.
  const list=z.object({default_account:accountNumber,accounts:z.array(z.object({account:accountNumber})).length(1).optional()})
    .parse(unwrap(await tool('get_accounts',{})));
  const account=list.default_account;
  if(list.accounts&&list.accounts[0].account!==account) throw new Error('unsafe_broker_scope');
  const [rawAssets,rawPositions]=await Promise.all([
    tool('get_assets',{account,consolidated:true}),tool('get_positions',{account,sec_type:'STK',limit:200})
  ]);
  const raw=unwrap(rawAssets);
  const item=Array.isArray(raw)&&raw.length===1?raw[0]:raw;
  const fund=z.union([assets,aggregate]).parse(item);
  const records=z.array(position).max(200).parse(unwrap(rawPositions));
  if(fund.account!==account||records.some(row=>row.account!==account)) throw new Error('unsafe_broker_scope');
  const cash='summary' in fund?fund.summary.cash:fund.cash_balance;
  const base='summary' in fund?fund.summary:fund;
  return {observedAt:new Date().toISOString(),broker:'Tiger',currency:base.currency,
    funds:{total_assets:base.net_liquidation,cash},positions:records.map(row=>({
      symbol:row.contract.market+'.'+row.contract.symbol,name:row.contract.name??row.contract.symbol,
      currency:row.contract.currency,quantity:row.position_qty,cost:row.average_cost??null,marketValue:row.market_value??null
    })),partial:records.length===200};
}
