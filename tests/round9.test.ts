import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {cpSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {packMetadata,unpackMetadata} from '../src/server/evidence-metadata.ts';
import {append,balancesOn,emptyBook,type JournalAccount} from '../src/finance/journal.ts';
import {bankHeader,emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {confirmBatch,exceptions} from '../src/finance/reconciliation.ts';
import {flowValues,summarizedReport} from '../src/finance/report.ts';

test('large multilingual metadata round-trips within bounded storage; malformed and oversized input fail',async()=>{
  const small={name:'测试'};
  assert.equal(await packMetadata(small),JSON.stringify(small));
  const proof={name:'凭证测试'.repeat(245_000)};
  assert.ok(Buffer.byteLength(JSON.stringify(proof))>1_500_000);
  const stored=await packMetadata(proof);
  assert.match(stored,/^gzip:/);
  assert.deepEqual(await unpackMetadata(stored),proof);
  await assert.rejects(packMetadata({name:'银'.repeat(1_500_000)}),/evidence_metadata_limit/);
  await assert.rejects(unpackMetadata('gzip:AAAA'));
});

test('explicit partial refund reverses the expense category and excessive refunds stay in suspense',async()=>{
  const at='2026-11-27T12:00:00Z';
  const account:JournalAccount={id:'account/refund-qa',role:'asset',currency:'SGD',
    ownership:{registration:[],beneficial:'personal',ppm:1000000,scope:'included',purpose:'cash'}};
  const rows=[
    'POSB,refund-qa,PURCHASE,2026-10-29,2026-10-30,,SGD,-42.00,expense,Synthetic purchase,,',
    'POSB,refund-qa,CREDIT-A,2026-11-01,2026-11-02,,SGD,16.00,refund,CARD REFUND REF PURCHASE,,',
    'POSB,refund-qa,CREDIT-B,2026-11-03,2026-11-04,,SGD,30.00,refund,CARD REFUND REF PURCHASE,,'
  ];
  let book=append(emptyBook(),[account],[]),evidence=emptyEvidence();
  for(const [i,row] of rows.entries()) {
    const id='refund-batch-'+i;
    evidence=await stageBatch(evidence,[new File([bankHeader+'\n'+row],id+'.csv')],id,at,()=>{});
    ({book,evidence}=confirmBatch(book,evidence,id,at));
  }
  assert.deepEqual(book.events.map(event=>event.kind),['expense','refund','unknown']);
  assert.equal(balancesOn(book).get(account.id),400n);
  assert.equal(exceptions(book,evidence)[0].row?.reference,'CREDIT-B');
  const report=summarizedReport(book.accounts,balancesOn(book),flowValues(book.accounts,book.events,[]),'2026-10-01','2026-11-27');
  assert.equal(report.currencies[0].income,'0');
  assert.equal(report.currencies[0].expenses,'2600');
  assert.equal(report.unclassified,1);
});

test('staging deploy guard pins the private build and targets; migration failure prevents upload',()=>{
  const path=mkdtempSync(join(tmpdir(),'aurum-staging-guard-'));
  const log=join(path,'calls');
  const template='wrangler.staging.template.jsonc';
  const script='scripts/staging-deploy.mjs';
  const env={WORKERS_CI:'1',WORKERS_CI_BRANCH:'codex/aurum-v0-7-staging',AURUM_ENABLE_STAGING_DEPLOY:'1'};
  function launch(flags:string[],overrides:Record<string,string>={}) {
    return spawnSync(process.execPath,[script,...flags],{cwd:path,encoding:'utf8',env:{...env,PATH:join(path,'node_modules/.bin')+':'+process.env.PATH,...overrides}});
  }
  try {
    for(const dir of ['scripts','dist','node_modules/.bin']) mkdirSync(join(path,dir),{recursive:true});
    for(const file of [script,template,'package.json']) cpSync(file,join(path,file));
    writeFileSync(join(path,'dist/index.html'),'<meta name="aurum-build" content="incremental-0.8.0-alpha.1">');
    writeFileSync(join(path,'node_modules/.bin/wrangler'),
      '#!'+process.execPath+'\nconst fs=require("fs");fs.appendFileSync("calls",process.argv.slice(2).join(" ")+"\\n");'+
      'if(process.env.FAIL_MIGRATION&&process.argv[2]==="d1")process.exit(5);',{mode:0o700});
    assert.notEqual(launch([],{WORKERS_CI_BRANCH:'main'}).status,0);
    assert.notEqual(launch([],{WORKERS_CI:''}).status,0);
    assert.notEqual(launch([],{AURUM_STAGING_D1_ID:'00000000-0000-4000-8000-000000000001'}).status,0);
    writeFileSync(join(path,'node_modules/.bin/npm'),
      '#!'+process.execPath+'\nconst fs=require("fs");fs.appendFileSync("calls","quality "+process.argv[2]+" "+process.argv[3]+"\\n");'+
      'if(process.env.CLOUDFLARE_API_TOKEN||fs.existsSync("fail-quality"))process.exit(6);',{mode:0o700});
    const guardConfig=readFileSync(join(path,template),'utf8');
    writeFileSync(join(path,template),guardConfig.replace('"aurum-staging"','"aurum"'));
    assert.notEqual(launch(['--dry-run']).status,0);
    writeFileSync(join(path,template),guardConfig);
    execFileSync(process.execPath,[script,'--dry-run'],{cwd:path,env:{},stdio:'pipe'});
    assert.equal(readFileSync(log,'utf8').trim().split('\n').length,1);
    writeFileSync(join(path,'fail-quality'),'');
    assert.notEqual(launch([]).status,0);
    assert.deepEqual(readFileSync(log,'utf8').trim().split('\n'),['deploy --config .wrangler.staging.generated.json --dry-run','quality run ci:staging']);
    rmSync(join(path,'fail-quality'));
    assert.notEqual(launch([],{FAIL_MIGRATION:'1',CLOUDFLARE_API_TOKEN:'synthetic-hidden-from-tests'}).status,0);
    assert.deepEqual(readFileSync(log,'utf8').trim().split('\n').map(row=>row.split(' ')[0]),['deploy','quality','quality','deploy','d1']);
    assert.equal(launch([]).status,0);
    assert.match(readFileSync(log,'utf8'),/d1 migrations apply LEDGER --remote[^\n]+\ndeploy --config [^\n]+\n$/);
  } finally {rmSync(path,{recursive:true,force:true});}
});
