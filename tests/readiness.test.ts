import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {test} from 'node:test';
import type {R2Bucket} from '@cloudflare/workers-types';
import {Encryption,KeyConfigurationError} from '../src/server/crypto.ts';
import {privateStorageReadiness} from '../src/server/readiness.ts';
import {backupKey} from '../src/server/worker.ts';

function credentials() {
  const file=randomBytes(32),backup=randomBytes(32);
  return {
    FILE_KEY_ID:'file-current',FILE_KEYS:JSON.stringify({'file-current':file.toString('base64')}),
    BACKUP_KEY_ID:'backup-current',BACKUP_KEYS:JSON.stringify({'backup-current':backup.toString('base64')}),
    file,backup
  };
}
type Step='head'|'put'|'get'|'delete';
function bucketWithFailure(failed?:Step|'missing'|'collision'|'mismatch') {
  const actions:Step[]=[];
  const objects=new Map<string,string>();
  const storage={
    async head() {
      actions.push('head');
      if(failed==='head') throw new Error('non-public runtime detail');
      return null;
    },
    async put(name:string,bytes:string|Uint8Array) {
      actions.push('put');
      assert.match(name,/^aurum-readiness\/[a-f0-9-]{36}$/);
      if(typeof bytes==='string') {
        assert.ok(JSON.parse(bytes).ciphertext.length>0);
        assert.doesNotMatch(bytes,/aurum-r2-readiness-v2/);
      } else assert.equal(bytes.byteLength,0);
      if(failed==='collision') return null;
      objects.set(name,typeof bytes==='string'?bytes:'');
      if(failed==='put') throw new Error('non-public runtime detail');
      return {};
    },
    async get(name:string) {
      actions.push('get');
      if(failed==='get') throw new Error('non-public runtime detail');
      if(failed==='missing'||!objects.has(name)) return null;
      return {text:async()=>failed==='mismatch'?'changed':objects.get(name)};
    },
    async delete(name:string) {
      actions.push('delete');
      if(failed==='delete') throw new Error('non-public runtime detail');
      objects.delete(name);
    }
  };
  return {bucket:storage as unknown as R2Bucket,actions,objects};
}

test('diagnostics round-trip both configured AES keys; an active R2 probe creates and removes a synthetic encrypted object',async()=>{
  const {bucket,actions,objects}=bucketWithFailure();
  const env={...credentials(),PRIVATE_FILES:bucket};
  const passive=await privateStorageReadiness(env,false);
  assert.deepEqual(actions,['head']);
  assert.equal(passive.checks.mode,'head_only');
  const active=await privateStorageReadiness(env,true);
  assert.deepEqual(active,{ledger:true,originals:true,backup:true,
    checks:{r2:[],mode:'read_write',file:'ok',backup:'ok',separation:'ok'}});
  assert.deepEqual(actions,['head','head','put','get','delete']);
  assert.equal(objects.size,0);
});

test('storage failures are independent of the key checks and omit runtime error messages',async()=>{
  const config=credentials();
  assert.deepEqual((await privateStorageReadiness(config,true)).checks.r2,['r2_binding_missing']);
  const invalid=await privateStorageReadiness({...config,PRIVATE_FILES:{} as R2Bucket},true);
  assert.deepEqual(invalid.checks.r2,['r2_binding_invalid']);
  const faults=[
    ['head','r2_head_failed'],['put','r2_put_failed'],['get','r2_get_failed'],['missing','r2_probe_missing'],
    ['collision','r2_put_failed'],['mismatch','r2_probe_mismatch'],['delete','r2_delete_failed']
  ] as const;
  for(const [step,code] of faults) {
    const {bucket,actions,objects}=bucketWithFailure(step);
    const result=await privateStorageReadiness({...config,PRIVATE_FILES:bucket},true);
    assert.deepEqual(result.checks.r2,[code]);
    assert.equal(result.checks.file,'ok');
    assert.equal(result.checks.backup,'ok');
    assert.equal(result.originals,false);
    assert.doesNotMatch(JSON.stringify(result),/non-public runtime detail/);
    if(['get','missing','mismatch','put'].includes(step)) assert.equal(actions.at(-1),'delete');
    if(step!=='delete') assert.equal(objects.size,0);
  }
});

test('diagnostics distinguish malformed keyring text, non-secret binding types, active IDs and invalid key bytes',async()=>{
  const config=credentials();
  const conditions=[
    [{FILE_KEY_ID:undefined},'key_id_missing'],
    [{FILE_KEY_ID:'wrong id'},'key_id_invalid'],
    [{FILE_KEY_ID:42},'key_id_binding_type_invalid'],
    [{FILE_KEY_ID:'not-in-ring'},'key_id_not_found'],
    [{FILE_KEYS:undefined},'keyring_missing'],
    [{FILE_KEYS:{'file-current':config.file.toString('base64')}},'keyring_binding_type_invalid'],
    [{FILE_KEYS:'{not-json'},'keyring_json_invalid'],
    [{FILE_KEYS:'[]'},'keyring_shape_invalid'],
    [{FILE_KEYS:'{"file-current":3}'},'keyring_entry_invalid'],
    [{FILE_KEYS:'{"file-current":"AAAA?"}'},'key_material_encoding_invalid'],
    [{FILE_KEYS:'{"file-current":"YWJj"}'},'key_material_size_invalid']
  ] as const;
  for(const [override,code] of conditions) {
    const {bucket}=bucketWithFailure();
    const env={...config,PRIVATE_FILES:bucket,...override};
    const result=await privateStorageReadiness(env as Parameters<typeof privateStorageReadiness>[0],true);
    assert.equal(result.checks.file,code);
    assert.equal(result.checks.backup,'ok');
    assert.equal(result.checks.separation,'key_separation_not_tested');
    assert.equal(result.backup,false);
    assert.deepEqual(result.checks.r2,[]);
    const response=JSON.stringify(result);
    assert.ok(!response.includes(config.file.toString('base64'))&&!response.includes(config.backup.toString('base64')));
  }
});

test('URL-safe and unpadded keys retain prior ciphertext and are compared by decoded material',async()=>{
  const config=credentials();
  const previous=new Encryption('file',config.FILE_KEY_ID,config.FILE_KEYS);
  const bytes=new Uint8Array([7,8,9]);
  const encrypted=await previous.seal(bytes,'fixture');
  const modern=new Encryption('file',' file-current\n',JSON.stringify({'file-current':config.file.toString('base64url')}));
  assert.deepEqual(await modern.open(encrypted,'fixture'),bytes);
  assert.deepEqual(await previous.open(await modern.seal(bytes,'fixture'),'fixture'),bytes);
  const {bucket}=bucketWithFailure();
  const env={...config,PRIVATE_FILES:bucket,BACKUP_KEYS:JSON.stringify({'backup-current':config.file.toString('base64url')})};
  const result=await privateStorageReadiness(env,true);
  assert.equal(result.originals,true);
  assert.equal(result.backup,false);
  assert.equal(result.checks.backup,'ok');
  assert.equal(result.checks.separation,'key_material_reused');
  assert.throws(()=>backupKey(env),/backup_unavailable/);
  const sameId={...config,PRIVATE_FILES:bucket,BACKUP_KEY_ID:' file-current ',BACKUP_KEYS:JSON.stringify({'file-current':config.backup.toString('base64')})};
  assert.equal((await privateStorageReadiness(sameId,true)).checks.separation,'key_id_reused');
  assert.throws(()=>new Encryption('file','file-current',JSON.stringify({'file-current':config.file.toString('base64')+'='})),
    (error:unknown)=>error instanceof KeyConfigurationError&&error.reason==='key_material_encoding_invalid');
});

test('Web Crypto initialization, encryption and decryption errors have distinct safe codes',async t=>{
  for(const [method,code] of [
    ['importKey','crypto_key_import_failed'],['encrypt','crypto_encrypt_failed'],['decrypt','crypto_decrypt_failed']
  ] as const) {
    const failure=t.mock.method(crypto.subtle,method,async()=>{throw new Error('non-public cryptography error');});
    try {
      const result=await privateStorageReadiness(credentials(),false);
      assert.equal(result.checks.file,code);
      assert.equal(result.checks.backup,code);
      assert.doesNotMatch(JSON.stringify(result),/non-public/);
    } finally {failure.mock.restore();}
  }
});
