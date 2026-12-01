import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {exportJWK,generateKeyPair,SignJWT} from 'jose';
import {IncrementalLedger} from '../src/server/incremental.ts';
import {SegmentedArchives} from '../src/server/segments.ts';
import {Encryption,sha256} from '../src/server/crypto.ts';
import {bankHeader,emptyEvidence,stageBatch} from '../src/finance/evidence.ts';
import {pageLimit} from '../src/finance/incremental.ts';

const count=Number(process.env.AURUM_SCALE??100000);
const sql='00000000-0000-4000-8000-000000000001';
const origin='http://127.0.0.1:3196';
const issuer='https://aurum-test-0.cloudflareaccess.com';
const clock='2026-11-27T12:00:00.000Z';
const month='2026-11';
const cash={id:'cash',currency:'SGD',role:'asset'};
const reserve={id:'reserve',currency:'SGD',role:'asset'};
const income={id:'income',currency:'SGD',role:'income'};
const expense={id:'expense',currency:'SGD',role:'expense'};
const accounts=[cash,reserve,income,expense];
const text=new TextEncoder();
function event(index) {
  const day=index%24+1;
  const amount=1000n+BigInt(index%121);
  const kind=['income','expense','transfer'][index%3];
  const pair=kind==='income'?[cash,income]:kind==='expense'?[expense,cash]:[reserve,cash];
  return {id:'synthetic-'+index,kind,posted:month+'-'+String(day).padStart(2,'0'),
    recordedAt:clock,sourceKeys:['source/'+index],postings:pair.map((account,i)=>({account:account.id,units:String(i?-amount:amount)}))};
}
function timing(samples,value) {samples.push(Math.round(value*100)/100);}
function summary(samples) {
  const sorted=[...samples].sort((a,b)=>a-b);
  return {count:sorted.length,p50:sorted[Math.ceil(.5*sorted.length)-1],p95:sorted[Math.ceil(.95*sorted.length)-1],max:sorted.at(-1)};
}

test('incremental Workerd ledger, pinned pages, exact reconciliation, sealed archive and isolated restore',async()=>{
  assert.ok(Number.isInteger(count)&&count>=128&&count<=100000);
  const root=mkdtempSync(join(tmpdir(),'aurum-round6-synthetic-'));
  const bundle=join(root,'worker.mjs');
  const instances=[];
  const identity=await generateKeyPair('RS256',{extractable:true});
  const publicKey={...await exportJWK(identity.publicKey),kid:'synthetic',alg:'RS256'};
  const key=randomBytes(32).toString('base64');
  const fileKeys=JSON.stringify({testFile:randomBytes(32).toString('base64')});
  const backupKeys=JSON.stringify({testBackup:key,nextBackup:randomBytes(32).toString('base64')});
  const jwt=await new SignJWT({sub:'owner',iss:issuer,aud:'staging'})
    .setIssuedAt().setExpirationTime('30m').setProtectedHeader({alg:'RS256',kid:'synthetic'}).sign(identity.privateKey);
  const auth={'Cf-Access-Jwt-Assertion':jwt};
  function boot(name,browser=false) {
    const path=join(root,name);
    execFileSync('./node_modules/.bin/wrangler',['d1','migrations','apply','LEDGER','--local','--config','wrangler.local.toml','--persist-to',path],{
      env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'},stdio:'pipe'
    });
    const runtime=new Miniflare(convertV4MiniflareOptions({
      resourcePersistencePath:join(path,'v3'),...(browser?{host:'127.0.0.1',port:3196}:{}),
      workers:[{
        name:'aurum-test',modules:[{type:'ESModule',path:'worker.mjs',contents:readFileSync(bundle,'utf8')}],compatibilityDate:'2026-11-01',
        d1Databases:{LEDGER:sql},r2Buckets:{PRIVATE_FILES:'synthetic'},
        bindings:{APP_ORIGIN:origin,ACCESS_ISSUER:issuer,ACCESS_AUDIENCE:'staging',ACCESS_OWNER_SUB:'owner',
          SYNTHETIC_JWKS:JSON.stringify({keys:[publicKey]}),FILE_KEY_ID:'testFile',FILE_KEYS:fileKeys,BACKUP_KEY_ID:'testBackup',BACKUP_KEYS:backupKeys},
        serviceBindings:{ASSETS:request=>{
          if(!browser) return new Response('test');
          const url=new URL(request.url);
          const file=url.pathname==='/'?'index.html':url.pathname.slice(1);
          const media={html:'text/html; charset=utf-8',js:'application/javascript',mjs:'application/javascript',css:'text/css',png:'image/png'};
          if(!/^(?:(?:assets|brand)\/)?[\w.-]+$/.test(file)) return new Response(null,{status:404});
          try {return new Response(new Uint8Array(readFileSync(join(process.env.AURUM_INCREMENTAL_DIST??'dist',file))),{headers:{'Content-Type':media[file.split('.').at(-1)]??'application/octet-stream'}});}
          catch {return new Response(null,{status:404});}
        }}
      }]
    }));
    instances.push(runtime);
    return runtime;
  }

  const req=(runtime,path,init={})=>runtime.dispatchFetch(origin+path,init);
  const post=(runtime,revision,body,id=randomUUID(),route='commands')=>req(runtime,'/api/v2/'+route,{
    method:'POST',body:JSON.stringify(body),
    headers:{...auth,'Content-Type':'application/json','X-Aurum-Intent':'write',Origin:origin,'If-Match':`"${revision}"`,'Idempotency-Key':id}
  });
  const crypt=new Encryption('backup','testBackup',backupKeys);
  try {
    execFileSync('./node_modules/.bin/esbuild',['tests/cloud-worker.ts','--bundle','--format=esm','--platform=browser','--outfile='+bundle],{stdio:'pipe'});
    const source=boot('source');
    const db=await source.getD1Database('LEDGER');
    const ledger=new IncrementalLedger(db);
    const bucket=await source.getR2Bucket('PRIVATE_FILES');
    const archive=new SegmentedArchives(ledger,bucket,crypt);
    const rotated=new SegmentedArchives(ledger,bucket,new Encryption('backup','nextBackup',backupKeys));
    assert.equal((await req(source,'/api/v2/overview?month='+month)).status,401);
    const initial=(await req(source,'/api/v2/overview?month='+month,{headers:auth}));
    assert.equal(initial.status,200);
    assert.equal((await initial.json()).sequence,0);
    const id=randomUUID();
    const create={accounts,events:[]};
    assert.equal((await post(source,0,create,id)).status,200);
    assert.equal((await (await post(source,0,create,id)).json()).replayed,true);
    assert.equal((await post(source,0,{accounts:[cash],events:[]},id)).status,409);
    assert.equal((await req(source,'/api/v1/state',{headers:auth})).status,409);
    const bad={...event(-3),postings:[{account:'cash',units:'3'},{account:'income',units:'-2'}]};
    assert.equal((await post(source,1,{accounts:[],events:[bad]})).status,422);
    assert.equal((await ledger.head()).revision,1);
    const writeSamples=[];
    let revision=1,cashTotal=0n,monthIncome=0n,monthExpense=0n,reserveTotal=0n,opening=0n,interval=0n;
    const loadedAt=performance.now();
    for(let offset=0;offset<count;offset+=pageLimit) {
      const events=Array.from({length:Math.min(pageLimit,count-offset)},(_,i)=>event(i+offset));
      for(const row of events) {
        const leg=row.postings.find(item=>item.account==='cash');
        const units=BigInt(leg.units);
        cashTotal+=units;
        if(row.kind==='income') monthIncome+=units;
        if(row.kind==='expense') monthExpense+=units;
        if(row.kind==='transfer') reserveTotal-=units;
        if(row.posted<month+'-05') opening+=units;
        else if(row.posted<=month+'-12') interval+=units;
      }
      const command={accounts:[],events};
      const now=performance.now();
      const receipt=await ledger.commit({id:'batch/'+offset,revision,hash:await sha256(text.encode(JSON.stringify(command)))},command);
      timing(writeSamples,performance.now()-now);
      revision=receipt.revision;
    }
    const loadMs=Math.round(performance.now()-loadedAt);
    const view=await ledger.overview(month);
    const reconciliationPath='/api/v2/reconciliation?account=cash&from='+month+'-05&to='+month+'-12';
    const statement=await req(source,reconciliationPath+'&closing='+String(opening+interval+1n),{headers:auth});
    assert.equal(statement.status,200);
    assert.deepEqual(await statement.json(),{revision,opening:String(opening),movement:String(interval),
      closing:String(opening+interval),statementClosing:String(opening+interval+1n),difference:'-1',matched:false});
    assert.equal(view.sequence,count);
    assert.equal(view.balances.find(item=>item.account==='cash').units,String(cashTotal));
    assert.equal(view.balances.find(item=>item.account==='reserve').units,String(reserveTotal));
    assert.deepEqual(view.monthly.map(row=>[row.kind,row.units]),[['expense',String(monthExpense)],['income',String(monthIncome)]]);
    const reportPath='/api/v2/reports?from='+month+'-01&to='+month+'-27';
    const reportAt=performance.now();
    const reportResponse=await req(source,reportPath,{headers:auth});
    assert.equal(reportResponse.status,200);
    const report=await reportResponse.json();
    const reportMs=Math.round(performance.now()-reportAt);
    const reportRow=report.currencies.find(row=>row.currency==='SGD');
    assert.equal(reportRow.income,String(monthIncome));
    assert.equal(reportRow.expenses,String(-monthExpense));
    const recSamples=[],pageSamples=[],overviewSamples=[];
    const page=await ledger.activity({account:'cash',limit:50});
    assert.equal(page.events[0].seq,count);
    for(let i=0;i<10;i++) {
      let at=performance.now();
      const actual=await ledger.reconciliation('cash',month+'-05',month+'-12');
      timing(recSamples,performance.now()-at);
      assert.deepEqual(actual,{revision,opening:String(opening),movement:String(interval),closing:String(opening+interval)});
      at=performance.now();
      assert.equal((await ledger.activity({account:'cash',limit:50,through:page.through,before:page.next})).events[0].seq,count-50);
      timing(pageSamples,performance.now()-at);
      at=performance.now();
      assert.equal((await ledger.overview(month)).sequence,count);
      timing(overviewSamples,performance.now()-at);
    }
    const archiveId=randomUUID();
    const snapshot=await archive.start(archiveId);
    assert.equal(snapshot.through,count);
    const addition={accounts:[],events:[event(count)]};
    const ordinaryAt=performance.now();
    const competing=await Promise.all([
      post(source,revision,addition), post(source,revision,addition)
    ]);
    const ordinaryMs=+(performance.now()-ordinaryAt).toFixed(2);
    assert.deepEqual(competing.map(response=>response.status).sort(),[200,409]);
    assert.equal((await ledger.activity({through:page.through})).events[0].seq,count);
    assert.equal((await ledger.activity({})).events[0].seq,count+1);

    const archiveAt=performance.now();
    let encryptedBytes=0;
    for(let part=0;part<snapshot.parts;part++) {
      if(part) await (part>1?rotated:archive).writePart(archiveId,part);
      const object=await archive.download(archiveId,part);
      encryptedBytes+=object.size;
      if(part===1) assert.doesNotMatch(await object.text(),/reserve|synthetic/);
      if(part===2) assert.equal(JSON.parse(await object.text()).kid,'nextBackup');
    }
    const encryptedMs=Math.round(performance.now()-archiveAt);

    const target=boot('independent-restore');
    const targetDb=await target.getD1Database('LEDGER');
    const targetLedger=new IncrementalLedger(targetDb);
    const targetArchive=new SegmentedArchives(targetLedger,await target.getR2Bucket('PRIVATE_FILES'),crypt);
    const restoreAt=performance.now();
    const headRaw=await (await archive.download(archiveId,0)).text();
    await targetArchive.restoreHeader(archiveId,headRaw);
    await assert.rejects(targetLedger.overview(month),/restore_in_progress/);
    const partTwo=await (await archive.download(archiveId,2)).text();
    await assert.rejects(targetArchive.restorePart(archiveId,2,partTwo,0),/restore_sequence/);
    const withoutNewKey=new SegmentedArchives(targetLedger,await target.getR2Bucket('PRIVATE_FILES'),new Encryption('backup','testBackup',JSON.stringify({testBackup:key})));
    await assert.rejects(withoutNewKey.restorePart(archiveId,2,partTwo,0),/invalid_segment/);
    const badEnvelope=JSON.parse(partTwo);
    badEnvelope.ciphertext=(badEnvelope.ciphertext[0]==='A'?'B':'A')+badEnvelope.ciphertext.slice(1);
    await assert.rejects(targetArchive.restorePart(archiveId,2,JSON.stringify(badEnvelope),0),/invalid_segment/);
    let restoreRev=0;
    for(let part=1;part<snapshot.parts;part++) {
      const raw=await (await archive.download(archiveId,part)).text();
      const receipt=await targetArchive.restorePart(archiveId,part,raw,restoreRev);
      if(part===1||part===snapshot.parts-1) {
        const retry=await targetArchive.restorePart(archiveId,part,raw,restoreRev);
        assert.equal(retry.replayed,true);
      }
      restoreRev=receipt.revision;
    }
    const restoreMs=Math.round(performance.now()-restoreAt);
    const restored=await targetLedger.overview(month);
    assert.equal(restored.sequence,count);
    assert.deepEqual(restored.balances,view.balances);
    assert.deepEqual(restored.monthly,view.monthly);
    assert.deepEqual(restored.chart,view.chart);
    assert.deepEqual((await targetLedger.activity({account:'cash'})).events,page.events);
    assert.equal(await targetDb.prepare('SELECT count(*) AS n FROM ledger_event').first('n'),count);
    assert.equal(await targetDb.prepare('SELECT count(*) AS n FROM ledger_source').first('n'),count);
    const restoredReconciliation=await targetLedger.reconciliation('cash',month+'-05',month+'-12');
    assert.equal(restoredReconciliation.closing,String(opening+interval));
    const restoredReport=await req(target,reportPath,{headers:auth});
    assert.equal(restoredReport.status,200);
    const {revision:restoredRevision,...restoredResults}=await restoredReport.json();
    const {revision:sourceRevision,...sourceResults}=report;
    assert.ok(restoredRevision>0&&sourceRevision>0);
    assert.deepEqual(restoredResults,sourceResults);


    if(process.env.AURUM_CHECK_PORTABLE) {
      const folder=join(root,'download');
      const output=join(root,'independent.sqlite');
      const keyFile=join(root,'keyring.json');
      mkdirSync(join(folder,archiveId),{recursive:true,mode:0o700});
      writeFileSync(keyFile,backupKeys,{mode:0o600});
      for(let part=0;part<snapshot.parts;part++) {
        writeFileSync(join(folder,archiveId,part+'.ae1'),await (await archive.download(archiveId,part)).text(),{mode:0o600});
      }
      const result=execFileSync(process.execPath,['scripts/restore-segments.ts',folder,archiveId,keyFile,output],{encoding:'utf8'});
      assert.deepEqual(JSON.parse(result),{verified:true,events:count,segments:snapshot.parts});
      const {DatabaseSync}=await import('node:sqlite');
      const local=new DatabaseSync(output);
      assert.equal(local.prepare("SELECT units FROM ledger_total WHERE account='cash'").get().units,String(cashTotal));
      local.close();
      console.log('Independent SQLite restore verified.');
    }
    await archive.tick('2026-11-27');
    await archive.tick('2026-11-27');
    assert.ok(await bucket.head('segmented/daily-2026-11-27/2.ae1'));
    const importAt=performance.now();
    const head=await ledger.head();
    const created=await post(source,head.revision,{accounts:[{id:'account/large-book',role:'asset',currency:'SGD',
      ownership:{registration:[],beneficial:'personal',ppm:1000000,scope:'included',purpose:'cash'}}],events:[]});
    assert.equal(created.status,200,await created.clone().text());
    const raw=Buffer.from(bankHeader+'\nPOSB,large-book,PROOF-LARGE,'+month+'-26,'+month+'-27,,SGD,24.01,interest,Synthetic interest,,');
    const parsed=await stageBatch(emptyEvidence(),[new File([raw],'large-book.csv')],'large-batch',clock,()=>{});
    assert.equal(parsed.documents.length,1);
    assert.equal((await req(source,'/api/v2/evidence',{headers:auth})).status,200);
    const staged=await post(source,(await created.json()).revision,{batch:'large-batch',mime:'text/csv',bytes:raw.toString('base64'),document:parsed.documents[0]},randomUUID(),'evidence/stage');
    assert.equal(staged.status,200,await staged.clone().text());
    const confirmed=await post(source,(await staged.json()).revision,{action:'confirm',id:'large-batch'},randomUUID(),'evidence/action');
    assert.equal(confirmed.status,200,await confirmed.clone().text());
    assert.equal((await ledger.overview(month)).balances.find(row=>row.account==='account/large-book').units,'2401');
    const importMs=Math.round(performance.now()-importAt);
    console.log(JSON.stringify({count,reportMs,importMs,batchSize:pageLimit,loadMs,writePerBatchMs:summary(writeSamples),
      competingSingleWriteHTTPMs:ordinaryMs,activity50Ms:summary(pageSamples),overviewMs:summary(overviewSamples),
      reconciliation8DaysMs:summary(recSamples),archive:{parts:snapshot.parts,bytes:encryptedBytes,ms:encryptedMs},
      restoreMs,rssMiB:Math.round(process.memoryUsage().rss/1024/1024)}));
    if(process.env.AURUM_INCREMENTAL_BROWSER) {
      const site=boot('browser',true);
      await site.ready;
      await browserCheck(origin,auth);
    }
  } finally {
    await Promise.all(instances.map(runtime=>runtime.dispose()));
    rmSync(root,{recursive:true,force:true});
  }
});

async function browserCheck(origin,auth) {
  const {chromium,webkit}=await import('@playwright/test');
  const browser=process.env.AURUM_WEBKIT
    ? await webkit.launch({executablePath:process.env.WEBKIT_PATH})
    : await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {
    const output=process.env.EVIDENCE_DIR??'test-results/incremental';
    mkdirSync(output,{recursive:true});
    const page=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
      extraHTTPHeaders:auth,locale:'en-SG',colorScheme:'light',reducedMotion:'reduce'});
    page.setDefaultTimeout(10000);
    const endpoints=[],writes=[];
    page.on('request',request=>{
      const path=new URL(request.url()).pathname;
      if(path.startsWith('/api/')) endpoints.push(path);
      if(path==='/api/v2/commands') writes.push(request.postData()?.length??0);
    });
    await page.goto(origin);
    await page.getByRole('button',{name:'Open workspace'}).click();
    await page.locator('.net-number').waitFor();
    await page.screenshot({path:join(output,'01-empty.png')});
    await page.locator('nav a[href="#assets"]').click();
    for(const name of ['Synthetic Primary','Synthetic Reserve']){
      await page.getByLabel('Account name',{exact:true}).fill(name);
      await page.getByRole('button',{name:'Review entry'}).click();
      await page.getByRole('button',{name:'Confirm and post'}).click();
      await page.getByRole('button',{name:new RegExp(name)}).waitFor();
    }
    await page.locator('nav a[href="#capture"]').click();
    const timings=[];
    for(const [type,amount] of [['Income','120.00'],['Expenses','20.05'],['Transfer','32.00']]) {
      await page.getByRole('button',{name:type,exact:true}).click();
      await page.getByLabel('Account',{exact:true}).selectOption({label:'Synthetic Primary'});
      if(type==='Transfer') await page.getByLabel('Destination account').selectOption({label:'Synthetic Reserve'});
      await page.getByLabel('Amount',{exact:true}).fill(amount);
      await page.getByRole('button',{name:'Review entry'}).click();
      let release;
      const hold=new Promise(resolve=>{release=resolve;});
      await page.route('**/api/v2/commands',async route=>{await hold;await route.continue();});
      await page.getByRole('button',{name:'Confirm and post'}).click();
      await page.getByRole('dialog').getByRole('status').filter({hasText:'Waiting'}).waitFor();
      await page.screenshot({path:join(output,'02-pending-'+type.toLowerCase()+'.png')});
      const at=performance.now();
      release();
      await page.getByRole('dialog').waitFor({state:'hidden'});
      await page.getByRole('button',{name:'Review entry'}).waitFor();
      timings.push({type,ackMs:+(performance.now()-at).toFixed(2)});
      await page.unroute('**/api/v2/commands');
    }
    await page.locator('nav a[href="#overview"]').click();
    await page.getByText('SGD 99.95',{exact:true}).waitFor();
    await page.screenshot({path:join(output,'03-overview.png')});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
    await page.locator('nav a[href="#assets"]').click();
    await page.getByRole('button',{name:/Synthetic Primary/}).click();
    await page.getByText('SGD 67.95',{exact:true}).waitFor();
    await page.getByRole('heading',{name:'Activity',exact:true}).waitFor();
    await page.screenshot({path:join(output,'04-activity.png')});
    await page.locator('nav a[href="#markets"]').click();
    await page.getByText('Quote access is not configured',{exact:true}).waitFor();
    assert.ok(writes.length===5&&writes.every(size=>size<1024));
    assert.ok(endpoints.every(path=>path.startsWith('/api/v2/')));
    console.log(JSON.stringify({browser:browser.version(),privateApi:'v2-only',requestBytes:writes,timings}));
  } finally {await browser.close();}
}
