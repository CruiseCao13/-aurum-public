import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {LocalLedgerStorage} from '../scripts/local-ledger-storage.ts';
import {Encryption} from '../src/server/crypto.ts';
import {MarketVault} from '../src/server/market-vault.ts';

test('quote consent is one use, narrow, encrypted and disconnectable',async()=>{
  const storage=new LocalLedgerStorage(':memory:');
  try {
    storage.execute(readFileSync(new URL('../migrations/0003_market_vault.sql',import.meta.url),'utf8'));
    const key=new Encryption('market','m1',JSON.stringify({m1:randomBytes(32).toString('base64')}));
    let scope='quote:read trade:write';
    let exchanges=0;
    const transport:typeof fetch=async (input,init)=>{
      const route=new URL(String(input));
      assert.equal(route.origin,'https://webapi.moomoo.com');
      assert.equal(init?.redirect,'error');
      if(route.pathname==='/oauth2/token') {
        exchanges++;
        const body=init?.body as URLSearchParams;
        assert.equal(body.get('redirect_uri'),'https://staging.example.test/api/v2/markets/moomoo/callback');
        assert.match(body.get('code_verifier')??'',/^[A-Za-z0-9_-]{43}$/);
        return Response.json({scope,access_token:'test-market-token',token_type:'Bearer',expires_in:1800});
      }
      assert.equal(route.pathname,'/api/v1.0/quote/snapshot');
      return new Response(`{"ret_code":0,"data":{"snapshot_list":[{"code":"US.TEST","name":"Synthetic","data_date":"2026-11-27","update_time":${Date.now()},"last_price":13.0076543}]}}`);
    };
    const store=new MarketVault(storage,key,transport);
    const state=async()=>new URL((await store.begin('synthetic','https://staging.example.test')).url).searchParams.get('state')!;
    const unsafe=await state();
    await assert.rejects(store.accept(unsafe,'fake'),/quote_grant_denied/);
    await assert.rejects(store.accept(unsafe,'fake'),/invalid_callback/);
    assert.equal(await store.connected(),false);
    assert.equal(exchanges,1);
    scope='quote:read';
    const allowed=await state();
    await store.accept(allowed,'fake');
    assert.equal(await store.connected(),true);
    const sealed=await storage.withSession().prepare("SELECT sealed FROM market_vault WHERE id='moomoo/quote-grant'").first<string>('sealed');
    assert.doesNotMatch(sealed!,/test-market-token|quote:read/);
    assert.equal((await store.quotes(['US.TEST']))[0].price,'13.0076543');
    await assert.rejects(store.quotes(['SG.UNKNOWN']),/invalid_quote_symbols/);
    const outstanding=await state();
    await store.disconnect();
    await assert.rejects(store.quotes(['US.TEST']),/quote_not_connected/);
    await assert.rejects(store.accept(outstanding,'fake'),/invalid_callback/);
  } finally {storage.close();}
});
