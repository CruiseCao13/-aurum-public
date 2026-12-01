import assert from 'node:assert/strict';
import {test} from 'node:test';
import {beginTigerAuthorization,exchangeTigerGrant,tigerQuoteProvider,tigerAccountSnapshot} from '../src/server/tiger.ts';

test('Tiger consent requests PKCE and admits only an explicit read-only quote grant',async()=>{
  const time=Date.now();
  const {url,pending}=await beginTigerAuthorization({clientId:'synthetic-app',redirectUri:'https://aurum.example.test/callback'},time);
  const link=new URL(url);
  assert.equal(link.origin,'https://openapi-oauth2.tigerfintech.com');
  assert.equal(link.searchParams.get('scope'),'api.quote:read api.basic:read');
  assert.equal(link.searchParams.get('code_challenge_method'),'S256');
  const exchange=(scope:string)=>exchangeTigerGrant(pending,'synthetic-code',pending.state,async(input,options)=>{
    assert.equal(String(input),'https://openapi-oauth2.tigerfintech.com/oauth2/token');
    assert.equal((options?.body as URLSearchParams).get('code_verifier'),pending.verifier);
    return Response.json({token_type:'Bearer',scope,expires_in:600,access_token:'synthetic'});
  },time);
  assert.equal((await exchange('api.quote:read')).scope,'api.quote:read');
  await assert.rejects(exchange('api.quote:read api.trade:write'),/unsafe_broker_scope/);
  await assert.rejects(exchange('api.basic:read'),/unsafe_broker_scope/);
  await assert.rejects(exchange('api.quote:read api.account:read'),/unsafe_broker_scope/);
});

test('Tiger uses only the fixed quote operation and reads the source timing and exact price from a stream',async()=>{
  const observed=Date.now()-15*60*1000,seen:string[]=[];
  const adapter=tigerQuoteProvider({token:'synthetic',scope:'api.quote:read api.basic:read',expires:Date.now()+5000},async(input,options)=>{
    assert.equal(String(input),'https://mcp.tigerfintech.com/mcp');
    const {method,params}=JSON.parse(String(options?.body));
    const headers=new Headers(options?.headers);
    assert.equal(headers.get('authorization'),'Bearer synthetic');
    seen.push(method);
    if(method==='initialize') return Response.json({id:1,result:{protocolVersion:'2025-03-26'}},{headers:{'Mcp-Session-Id':'synthetic-session'}});
    assert.equal(headers.get('Mcp-Session-Id'),'synthetic-session');
    if(method==='notifications/initialized') return new Response(null,{status:202});
    assert.equal(params.name,'get_quote');
    assert.deepEqual(params.arguments,{symbols:'AAPL',sec_type:'STK',include_hour_trading:false,limit:1});
    return new Response('data: {"id":2,"result":{"structuredContent":{"data":[{"symbol":"AAPL","latest_price":201.12345678901234,'+
      '"latest_time":'+observed+',"quote_type":"DELAYED"}]}}}\n\n',{headers:{'Content-Type':'text/event-stream'}});
  });
  const quotes=await adapter.quotes(['US.AAPL']);
  assert.deepEqual(seen,['initialize','notifications/initialized','tools/call']);
  assert.equal(quotes[0].freshness,'delayed');
  assert.equal(quotes[0].price,'201.12345678901234');
  assert.equal(quotes[0].time,new Date(observed).toISOString());
});

test('Tiger account consent is isolated and the only calls are scoped asset and stock reads',async()=>{
  const now=Date.now();
  const {url,pending}=await beginTigerAuthorization({clientId:'synthetic-app',redirectUri:'https://aurum.example.test/tiger-account'},now,'account');
  assert.equal(new URL(url).searchParams.get('scope'),'api.account:read');
  const exchange=(scope:string)=>exchangeTigerGrant(pending,'synthetic-code',pending.state,async()=>Response.json({
    token_type:'Bearer',scope,expires_in:600,access_token:'synthetic'
  }),now);
  const readGrant=await exchange('api.account:read');
  for(const scope of ['api.trade:read','api.account:read api.trade:write','api.quote:read api.account:read']) {
    await assert.rejects(exchange(scope),/unsafe_broker_scope/);
  }
  const seen:string[]=[];
  let grants:unknown={default_account:'SyntheticA',accounts:[{account:'SyntheticA'}]};
  const synthetic:typeof fetch=async(url,options)=>{
    assert.equal(String(url),'https://mcp.tigerfintech.com/mcp');
    const {id,method,params}=JSON.parse(String(options?.body));
    if(method==='initialize') return Response.json({id,result:{protocolVersion:'2025-11-25'}});
    if(method==='notifications/initialized') return new Response(null,{status:202});
    seen.push(params.name);
    if(params.name==='get_accounts') {
      assert.deepEqual(params.arguments,{});
      return Response.json({id,result:{structuredContent:grants}});
    }
    assert.equal(params.arguments.account,'SyntheticA');
    if(params.name==='get_assets') return Response.json({id,result:{structuredContent:[{account:'SyntheticA',
      summary:{currency:'USD',cash:'12.34',net_liquidation:'945.1234567890123456'}}]}});
    assert.equal(params.name,'get_positions');
    return Response.json({id,result:{content:[{type:'text',text:'[{"account":"SyntheticA","contract":{"symbol":"TEST",'+
      '"market":"US","currency":"USD"},"position_qty":0.0123456789012345,"average_cost":"120.58","market_value":"1.56"}]'}]}});
  };
  const value=await tigerAccountSnapshot(readGrant,synthetic);
  assert.deepEqual(seen,['get_accounts','get_assets','get_positions']);
  assert.equal(value.funds.total_assets,'945.1234567890123456');
  assert.equal(value.currency,'USD');
  assert.equal(value.positions[0].quantity,'0.0123456789012345');
  assert.equal(value.positions[0].symbol,'US.TEST');
  assert.equal(JSON.stringify(value).includes('SyntheticA'),false);
  grants={default_account:'SyntheticA',accounts:[{account:'SyntheticA'},{account:'SyntheticB'}]};
  seen.length=0;
  await assert.rejects(tigerAccountSnapshot(readGrant,synthetic));
  assert.deepEqual(seen,['get_accounts']);
  await assert.rejects(tigerAccountSnapshot({...readGrant,scope:'api.account:read api.trade:read'},synthetic),/unsafe_broker_scope/);
});
