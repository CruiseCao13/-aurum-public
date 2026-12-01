import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {readdirSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
import fc from 'fast-check';
import initSqlJs from 'sql.js';
import {BrowserLedgerStorage} from '../src/local/sqlite.ts';
import {LocalDatabase,LocalVault} from '../src/local/vault.ts';
import {decryptBackup,encryptBackup} from '../src/local/backup.ts';
import {IncrementalLedger} from '../src/server/incremental.ts';
import {accountKey,systemAccount} from '../src/finance/journal.ts';
import {pair} from '../src/finance/operations.ts';
import {singaporeDate} from '../src/core.ts';
import {bankHeader,prepareEvidenceFile} from '../src/finance/evidence.ts';
import {base64} from '../src/server/crypto.ts';

const migrations=readdirSync('migrations').filter(name=>/^\d+_.*\.sql$/.test(name)).sort().map(name=>readFileSync('migrations/'+name,'utf8'));
const sql=await initSqlJs();
const phrase='synthetic test passphrase';
const at=new Date().toISOString(),posted=singaporeDate(new Date(at));
const account={id:accountKey('test'),label:'Synthetic example',role:'asset' as const,currency:'SGD' as const,
  ownership:{registration:[],beneficial:'personal' as const,ppm:1_000_000,scope:'included' as const,purpose:'cash'}};

const request=(path:string,body?:unknown,revision?:number,key:string=crypto.randomUUID())=>new Request('https://local.invalid/api/v2'+path,body===undefined?{}:{
  method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json','If-Match':'"'+revision+'"','Idempotency-Key':key}
});
const send=(vault:LocalVault,path:string,body?:unknown,revision?:number,key?:string)=>vault.dispatch(path.split('?')[0],request(path,body,revision,key));

test('browser SQLite migrates earlier on-device schema and rolls back a failed batch',async()=>{
  const early=new BrowserLedgerStorage(sql,migrations.slice(0,7));
  const raw=early.snapshot();
  early.close();
  const db=new BrowserLedgerStorage(sql,migrations,raw);
  try {
    assert.ok(db.migrated);
    assert.equal(db.scalar('PRAGMA user_version'),migrations.length);
    const session=db.withSession();
    await assert.rejects(session.batch([
      session.prepare("UPDATE ledger_head SET revision=11"),
      session.prepare('INSERT INTO missing_table VALUES (1)')
    ]));
    assert.equal((await new IncrementalLedger(db).head()).revision,0);
  } finally {db.close();}
});

test('local vault encrypts bank evidence and supports CAS, idempotency, backup and isolated recovery',async()=>{
  const name='aurum-test-'+crypto.randomUUID();
  let db=new LocalDatabase(name);
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const other=await LocalVault.open(db,sql,migrations,phrase);
    const opening=await send(vault,'/commands',{accounts:[account],events:[]},0);
    assert.equal(opening.status,200,await opening.text());
    assert.equal((await send(other,'/commands',{accounts:[{...account,id:accountKey('stale')}],events:[]},0)).status,409);
    const csv=bankHeader+'\nPOSB,test,REF-100,'+posted+','+posted+',,SGD,4.21,income,Private synthetic receipt,,';
    const {bytes,digest,document}=await prepareEvidenceFile(new File([csv],'sample.csv'),at);
    const draft={document,batch:'paper',mime:'text/csv',bytes:base64(new Uint8Array(bytes)),account:account.id};
    const stage=await send(vault,'/evidence/stage',draft,1);
    assert.equal(stage.status,200,await stage.text());
    const key=crypto.randomUUID();
    const confirm={action:'confirm',id:'paper'};
    assert.equal((await send(vault,'/evidence/action',confirm,2,key)).status,200);
    assert.equal((await (await send(vault,'/evidence/action',confirm,2,key)).json()).replayed,true);
    assert.equal((await send(vault,'/evidence/stage',{...draft,batch:'repeat'},3)).status,409);
    const encrypted=(await db.originals.get(digest))!;
    assert.ok(!new TextDecoder().decode(encrypted.ciphertext).includes('Private synthetic receipt'));
    assert.ok(!new TextDecoder().decode((await db.vault.get('ledger'))!.ciphertext).includes(account.label));
    const archive=await encryptBackup(await vault.exportPacket(),phrase);
    const broken=new Uint8Array(await archive.arrayBuffer());broken[broken.length-1]^=1;
    await assert.rejects(decryptBackup(new Blob([broken]),phrase));
    await assert.rejects(decryptBackup(archive,'incorrect backup password'));
    vault.lock();
    assert.equal((await send(vault,'/overview?month='+posted.slice(0,7))).status,423);
    db.close();
    db=new LocalDatabase(name);
    await assert.rejects(LocalVault.open(db,sql,migrations,'incorrect vault password'));
    const reopened=await LocalVault.open(db,sql,migrations,phrase);
    const source=(await decryptBackup(archive,phrase)).data;
    assert.equal(source.book.events.length,1);
    assert.equal(source.evidence.links.length,1);
    assert.equal(await (await send(reopened,'/evidence/originals/'+digest)).text(),csv);

    const second=new LocalDatabase(name+'-restore');
    try {
      const restore=await LocalVault.open(second,sql,migrations,phrase,true);
      await restore.replace(source,await restore.restorePoint(),phrase);
      assert.equal(await (await send(restore,'/evidence/originals/'+digest)).text(),csv);
      const report=await (await send(restore,'/reports?from='+posted+'&to='+posted)).json();
      assert.equal(report.currencies[0].net,'421');
      assert.equal(report.currencies[0].income,'421');
      assert.ok(await restore.hasRecovery());
      await restore.recoverPrevious(phrase);
      assert.equal((await (await send(restore,'/overview?month='+posted.slice(0,7))).json()).sequence,0);
      await restore.recoverPrevious(phrase);
      assert.equal(await (await send(restore,'/evidence/originals/'+digest)).text(),csv);
    } finally {await second.delete();}
  } finally {await db.delete();}
});

test('exact postings, transfer invariance and historical correction survive a SQLite snapshot',async()=>{
  await fc.assert(fc.asyncProperty(fc.bigInt({min:1n,max:10n**18n}),fc.bigInt({min:1n,max:10n**18n}),async (amount,replacement)=>{
    const storage=new BrowserLedgerStorage(sql,migrations);
    const another={...account,id:accountKey('second')};
    const other=systemAccount('income','SGD','income/manual');
    const ledger=new IncrementalLedger(storage);
    const entry=pair({id:'in',posted,recordedAt:at,sourceKeys:['manual/in']},'income',account,other,amount);
    const transfer=pair({id:'transfer',posted,recordedAt:at,sourceKeys:['manual/transfer']},'transfer',another,account,amount);
    await ledger.commit({id:'initial',revision:0,hash:'initial'},{accounts:[account,another,other],events:[entry,transfer]});
    await ledger.changeManualEntry({id:'correction',revision:1,hash:'corrected'},entry.id,{amount:String(replacement),posted,memo:'Corrected entry'});
    const copy=new BrowserLedgerStorage(sql,migrations,storage.snapshot());
    storage.close();
    try {
      const result=await new IncrementalLedger(copy).overview(posted.slice(0,7));
      assert.equal(result.sequence,4);
      assert.equal(result.monthly.find(item=>item.kind==='income')?.units,String(replacement));
      assert.ok(!result.monthly.some(item=>item.kind==='expense'));
      assert.equal(result.balances.filter(item=>[account.id,another.id].includes(item.account)).reduce((sum,item)=>sum+BigInt(item.units),0n),replacement);
    } finally {copy.close();}
  }),{numRuns:18});
});

test('review links a bank row to one manual posting and its payslip, and keeps a proven separate payment',async()=>{
  const db=new LocalDatabase('aurum-matching-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const income=systemAccount('income','SGD','income/salary');
    const received=pair({id:'manual-wage',posted,recordedAt:at,sourceKeys:['manual/wage'],memo:'Manually recorded wages'},'income',account,income,50000n);
    const opened=await send(vault,'/commands',{accounts:[account,income],events:[received]},0);
    assert.equal(opened.status,200,await opened.text());
    let rev=1;
    async function file(name:string,content:string,kind:string,batch:string) {
      const {bytes,document}=await prepareEvidenceFile(new File([content],name),at);
      const staged=await send(vault,'/evidence/stage',{document,batch,mime:kind,bytes:base64(new Uint8Array(bytes)),account:kind==='text/csv'?account.id:undefined},rev++);
      assert.equal(staged.status,200,await staged.text());
      const done=await send(vault,'/evidence/action',{action:'confirm',id:batch},rev++);
      assert.equal(done.status,200,await done.text());
    }
    const baseRow='POSB,test,';
    const row=(id:string)=>baseRow+id+','+posted+','+posted+',,SGD,500.00,salary,Synthetic payroll,,';
    await file('payslip.json',JSON.stringify({format:'aurum-payroll-v1',institution:'SMRT',account:'test',slip:{
      id:'payref',currency:'SGD',paidOn:{date:posted},bankReference:'WAGE-1',gross:'50000',net:'50000',
      lines:[{type:'base',workMonth:posted.slice(0,7),paid:'50000'}]
    }}),'application/json','payroll');
    await file('bank.csv',bankHeader+'\n'+row('WAGE-1'),'text/csv','bank');
    const overview=async()=> (await send(vault,'/overview?month='+posted.slice(0,7))).json();
    const proof=async()=> (await send(vault,'/evidence')).json();
    assert.equal((await overview()).sequence,1);
    const held=(await proof()).exceptions.find((item:{reason:string})=>item.reason==='duplicate');
    assert.equal(held.matches[0].id,received.id);
    const rejected=await send(vault,'/evidence/action',{action:'match-overlap',id:held.id,target:'arbitrary'},rev);
    assert.equal(rejected.status,422);
    const confirmed=await send(vault,'/evidence/action',{action:'match-overlap',id:held.id,target:received.id},rev++);
    assert.equal(confirmed.status,200,await confirmed.text());
    assert.equal((await overview()).sequence,1);
    assert.equal((await proof()).evidence.links.filter((link:{event:string})=>link.event===received.id).length,2);
    await file('overlap.csv',bankHeader+'\n'+row('WAGE-1')+'\n'+row('WAGE-2'),'text/csv','overlap');
    assert.equal((await overview()).sequence,1);
    const second=(await proof()).exceptions.find((item:{reason:string})=>item.reason==='duplicate');
    assert.equal(second.row.reference,'WAGE-2');
    assert.deepEqual(second.matches,[]);
    const separate=await send(vault,'/evidence/action',{action:'keep-overlap',id:second.id},rev++);
    assert.equal(separate.status,200,await separate.text());
    assert.equal((await overview()).monthly[0].units,'100000');
    const reversed=await send(vault,'/evidence/action',{action:'undo',id:second.id},rev++);
    assert.equal(reversed.status,200,await reversed.text());
    assert.equal((await overview()).monthly[0].units,'50000');
    const unlinked=await send(vault,'/evidence/action',{action:'undo',id:held.id},rev++);
    assert.equal(unlinked.status,200,await unlinked.text());
    assert.equal((await overview()).monthly[0].units,'50000');
    assert.equal((await proof()).evidence.links.length,0);
  } finally {await db.delete();}
});

test('OCR uses the bank balance gate and requires a printed-count and balance review before posting',async()=>{
  const db=new LocalDatabase('aurum-ocr-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const {pdfLines}=await import('../src/finance/documents/pdf-text.ts');
    const lines=(await pdfLines(Uint8Array.from(readFileSync('tests/fixtures/bank-layout/ocbc-2026-10.pdf')).buffer))
      .map(line=>({...line,cells:line.cells.map(cell=>({...cell,confidence:98}))}));
    const image=new File([readFileSync('tests/fixtures/round4/receipt.png')],'ocr-scan.png');
    const intake=await prepareEvidenceFile(image,at,undefined,new Set(),async()=>({text:'Synthetic regression',pages:1,lines}));
    const draft=intake.document!;
    assert.equal(draft.extraction,'ocr');
    assert.equal(draft.report?.opening,'1750');
    assert.equal(draft.report?.closing,'3000');
    const said={count:1,opening:'1750',closing:'3000'};
    await send(vault,'/commands',{accounts:[account],events:[]},0);
    const input={document:draft,batch:'scan',mime:'image/png',bytes:base64(new Uint8Array(intake.bytes)),account:account.id};
    assert.equal((await send(vault,'/evidence/stage',input,1)).status,422);
    assert.equal((await send(vault,'/evidence/stage',{...input,scanReview:{...said,count:2}},1)).status,422);
    const wrong=structuredClone(draft);
    wrong.rows![0].observedBalance='3001';
    assert.equal((await send(vault,'/evidence/stage',{...input,document:wrong,scanReview:said},1)).status,422);
    const accepted=await send(vault,'/evidence/stage',{...input,scanReview:said},1);
    assert.equal(accepted.status,200,await accepted.text());
    const postedResult=await send(vault,'/evidence/action',{action:'confirm',id:'scan'},2);
    assert.equal(postedResult.status,200,await postedResult.text());
    const backup=await vault.exportPacket();
    assert.equal(backup.book.events.length,1);
    assert.equal(backup.evidence.links.length,1);
    assert.equal(backup.evidence.documents[0].scanReview?.count,1);
    assert.ok(backup.files.some(file=>file.id===draft.id));
  } finally {await db.delete();}
});

test('bank and broker cash statements settle one transfer without income or added wealth',async()=>{
  const db=new LocalDatabase('aurum-broker-cash-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const broker={...account,id:accountKey('broker-cash'),label:'Synthetic broker cash',
      ownership:{...account.ownership,purpose:'investment'}};
    const equity=systemAccount('equity','SGD','opening');
    const opening=pair({id:'starting-cash',posted,recordedAt:at,sourceKeys:[]},'opening',account,equity,20000n);
    const start=await send(vault,'/commands',{accounts:[account,broker,equity],events:[opening]},0);
    assert.equal(start.status,200,await start.text());
    let rev=1;
    const lines=[
      ['DBS,test,DBS-X1,'+posted+','+posted+',,SGD,-100.00,transfer,Synthetic outbound,broker-cash,BROKER-123',account.id],
      ['Tiger,broker-cash,TIG-X1,'+posted+','+posted+',,SGD,100.00,transfer,Synthetic broker receipt,test,BROKER-123',broker.id]
    ];
    for(const [index,[line,wallet]] of lines.entries()) {
      const {bytes,document}=await prepareEvidenceFile(new File([bankHeader+'\n'+line],'source-'+index+'.csv'),at);
      const batch='cash-'+index;
      const staged=await send(vault,'/evidence/stage',{document,batch,mime:'text/csv',bytes:base64(new Uint8Array(bytes)),account:wallet},rev++);
      assert.equal(staged.status,200,await staged.text());
      const done=await send(vault,'/evidence/action',{action:'confirm',id:batch},rev++);
      assert.equal(done.status,200,await done.text());
    }
    const result=await (await send(vault,'/reports?from='+posted+'&to='+posted)).json();
    assert.equal(result.currencies[0].net,'20000');
    assert.equal(result.currencies[0].income,'0');
    assert.equal(result.currencies[0].expenses,'0');
    assert.equal(result.unclassified,0);
    const backup=await vault.exportPacket();
    assert.equal(backup.book.events.filter(event=>event.flow).length,2);
    assert.equal(backup.evidence.links.length,3);
  } finally {await db.delete();}
});

test('Worker ZIP migrates original hashes and ledger projections after isolated verification',async()=>{
  const {backupSegments}=await import('../src/server/segments.ts');
  const {Encryption}=await import('../src/server/crypto.ts');
  const {UnifiedEvidence}=await import('../src/server/unified-evidence.ts');
  const {emptyState}=await import('../src/store.ts');
  const {zipSync}=await import('fflate');
  const storage=new BrowserLedgerStorage(sql,migrations),ledger=new IncrementalLedger(storage);
  const records=new Map<string,Uint8Array<ArrayBuffer>>();
  const files={save:async(file:{id:string},bytes:Uint8Array<ArrayBuffer>)=>{records.set(file.id,bytes);},
    read:async(file:{id:string})=>records.get(file.id)!};
  const csv=bankHeader+'\nPOSB,test,WORKER-LEG,'+posted+','+posted+',,SGD,5.21,income,Synthetic Worker original,,';
  const {document,digest,bytes}=await prepareEvidenceFile(new File([csv],'worker.csv'),at);
  const evidence=new UnifiedEvidence(storage,ledger);
  const equity=systemAccount('equity','SGD','worker-opening');
  const starting=pair({id:'starting',posted,recordedAt:at,sourceKeys:[]},'opening',account,equity,2000n);
  await evidence.migrate({id:'accounts',revision:0,hash:'accounts'},
    {...emptyState(),journal:{version:2,accounts:[account,equity],events:[starting]}},[],files);
  await evidence.stage({id:'original',revision:1,hash:'original'},
    {document,batch:'from-worker',mime:'text/csv',account:account.id,bytes:base64(new Uint8Array(bytes))},files);
  await evidence.action({id:'confirmed',revision:2,hash:'confirmed'},{action:'confirm',id:'from-worker'});
  const rawKey=base64(crypto.getRandomValues(new Uint8Array(32)));
  const crypt=new Encryption('backup','test-key',JSON.stringify({'test-key':rawKey}));
  const id=crypto.randomUUID(),segments:Record<string,Uint8Array>={};
  for await(const segment of backupSegments(ledger,crypt,id,files))
    segments[id+'/'+segment.part+'.ae1']=new TextEncoder().encode(segment.raw);
  const zip=new Blob([Uint8Array.from(zipSync(segments,{level:0}))]);
  const db=new LocalDatabase('worker-target-'+crypto.randomUUID());
  try {
    const target=await LocalVault.open(db,sql,migrations,phrase,true);
    await assert.rejects(target.prepareBackup(zip,base64(crypto.getRandomValues(new Uint8Array(32)))));
    const last=Object.keys(segments).at(-1)!;
    const malformed={...segments};delete malformed[last];
    await assert.rejects(target.prepareBackup(new Blob([Uint8Array.from(zipSync(malformed,{level:0}))]),rawKey));
    const plan=await target.prepareBackup(zip,rawKey);
    assert.equal(plan.events,2);
    assert.equal(plan.originals,1);
    assert.equal((await (await send(target,'/overview?month='+posted.slice(0,7))).json()).sequence,0);
    await assert.rejects(plan.apply('wrong workspace passphrase'));
    await plan.apply(phrase);
    const restored=await target.exportPacket();
    assert.deepEqual(restored.book.events,await ledger.backupEvents(0,2));
    assert.equal(restored.files[0].id,digest);
    assert.equal(await (await send(target,'/evidence/originals/'+digest)).text(),csv);
    const report=await (await send(target,'/reports?from='+posted+'&to='+posted)).json();
    assert.equal(report.currencies[0].net,'2521');
    assert.equal(report.currencies[0].income,'521');
    assert.deepEqual((await (await send(target,'/overview?month='+posted.slice(0,7))).json()).balances,
      (await ledger.overview(posted.slice(0,7))).balances);
    const localArchive=await target.exportBackup(phrase);
    const stale=await target.prepareBackup(localArchive,phrase);
    const updated=await send(target,'/accounts',{id:account.id,name:'Synthetic updated bank',profile:{kind:'bank'}},1);
    assert.equal(updated.status,200,await updated.text());
    await assert.rejects(stale.apply(phrase),/revision_conflict/);
    assert.equal((await target.exportPacket()).book.accounts.find(item=>item.id===account.id)?.label,'Synthetic updated bank');
  } finally {storage.close();await db.delete();}
});

test('an IndexedDB quota failure retains the prior ledger and original inventory',async()=>{
  const db=new LocalDatabase('quota-target-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const wallet=await send(vault,'/commands',{accounts:[account],events:[]},0);
    assert.equal(wallet.status,200,await wallet.text());
    const csv=bankHeader+'\nPOSB,test,QUOTA-X,'+posted+','+posted+',,SGD,5.21,income,Synthetic quota case,,';
    const {document,bytes,digest}=await prepareEvidenceFile(new File([csv],'quota.csv'),at);
    const request={document,batch:'retry',mime:'text/csv',account:account.id,bytes:base64(new Uint8Array(bytes))};
    const prior=(await db.vault.get('ledger'))!.generation;
    const fail=()=>{throw new DOMException('synthetic simulated quota','QuotaExceededError');};
    db.vault.hook('updating',fail);
    const rejected=await send(vault,'/evidence/stage',request,1);
    db.vault.hook('updating').unsubscribe(fail);
    assert.equal(rejected.status,413,await rejected.text());
    assert.equal((await db.vault.get('ledger'))!.generation,prior);
    assert.equal(await db.originals.get(digest),undefined);
    const lock=()=>vault.lock();
    db.vault.hook('updating',lock);
    const interrupted=await send(vault,'/evidence/stage',request,1);
    db.vault.hook('updating').unsubscribe(lock);
    assert.equal(interrupted.status,423);
    assert.equal((await db.vault.get('ledger'))!.generation,prior);
    assert.equal(await db.originals.get(digest),undefined);
    const reopened=await LocalVault.open(db,sql,migrations,phrase);
    const retry=await send(reopened,'/evidence/stage',request,1);
    assert.equal(retry.status,200,await retry.text());
    assert.equal(await (await send(reopened,'/evidence/originals/'+digest)).text(),csv);
  } finally {await db.delete();}
});

test('an incorrect transfer can be reopened and paired again without rewriting bank movements',async()=>{
  const db=new LocalDatabase('transfer-review-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const wrong={...account,id:accountKey('wrong'),label:'Synthetic wrong receiver'};
    const right={...account,id:accountKey('right'),label:'Synthetic intended receiver'};
    const equity=systemAccount('equity','SGD','transfer-opening');
    const opening=pair({id:'opening-transfer',posted,recordedAt:at,sourceKeys:[]},'opening',account,equity,20000n);
    const state=await send(vault,'/commands',{accounts:[account,wrong,right,equity],events:[opening]},0);
    assert.equal(state.status,200,await state.text());
    let revision=1;
    const mutate=async (path:string,body:unknown)=>{
      const result=await send(vault,path,body,revision);
      assert.equal(result.status,200,await result.text());
      revision++;
    };
    const evidence=async()=>(await send(vault,'/evidence')).json();
    const finance=async()=>(await send(vault,'/reports?from='+posted+'&to='+posted)).json();
    const balances=async()=>(await (await send(vault,'/overview?month='+posted.slice(0,7))).json()).balances
      .filter((line:{account:string})=>[account.id,wrong.id,right.id].includes(line.account));

    const rows=[
      ['POSB,test,OUT,'+posted+','+posted+',,SGD,-100.00,transfer,Synthetic outgoing,wrong,SHARED',account.id],
      ['OCBC,wrong,WRONG,'+posted+','+posted+',,SGD,100.00,transfer,Synthetic receipt,test,SHARED',wrong.id],
      ['POSB,right,RIGHT,'+posted+','+posted+',,SGD,100.00,transfer,Synthetic later evidence,,',right.id]
    ];
    for(const [index,[row,wallet]] of rows.entries()) {
      const {document,bytes}=await prepareEvidenceFile(new File([bankHeader+'\n'+row],'transfer-'+index+'.csv'),at);
      const batch='review-'+index;
      await mutate('/evidence/stage',{document,bytes:base64(new Uint8Array(bytes)),batch,mime:'text/csv',account:wallet});
      await mutate('/evidence/action',{action:'confirm',id:batch});
    }
    let review=(await evidence()).transfers;
    assert.equal(review.matched.length,1);
    assert.equal(review.pending.length,1);
    const originalBalances=await balances();
    const originalPostings=(await vault.exportPacket()).book.events;
    await mutate('/evidence/action',{action:'unmatch-transfer',flow:review.matched[0].id});
    assert.deepEqual(await balances(),originalBalances);
    review=(await evidence()).transfers;
    assert.equal(review.matched.length,0);
    assert.equal(review.pending.length,3);
    const outgoing=review.pending.find((row:{amount:string})=>row.amount==='-10000').key;
    const chosen=review.pending.find((row:{account:string})=>row.account==='right').key;
    const rejected=await send(vault,'/evidence/action',{action:'rematch-transfer',keys:[chosen,
      review.pending.find((row:{account:string})=>row.account==='wrong').key]},revision);
    assert.equal(rejected.status,422);
    await mutate('/evidence/action',{action:'rematch-transfer',keys:[outgoing,chosen]});
    const result=await finance();
    assert.equal(result.currencies[0].income,'0');
    assert.equal(result.currencies[0].expenses,'0');
    assert.equal(result.unclassified,1);
    assert.deepEqual(await balances(),originalBalances);
    const packet=await vault.exportPacket();
    assert.deepEqual(packet.book.events.slice(0,originalPostings.length),originalPostings);
    assert.equal(packet.evidence.transferReviews?.length,2);
    review=(await evidence()).transfers;
    assert.deepEqual(new Set(review.matched[0].rows.map((row:{account:string})=>row.account)),new Set(['test','right']));
    assert.deepEqual(review.pending.map((row:{account:string})=>row.account),['wrong']);

    const recovery=await vault.prepareBackup(await vault.exportBackup(phrase),phrase);
    await recovery.apply(phrase);
    assert.deepEqual((await vault.exportPacket()).evidence.transferReviews,packet.evidence.transferReviews);
    assert.deepEqual(await finance(),{...result,revision:result.revision+1});
  } finally {await db.delete();}
});

test('classification rules apply only to selected pending evidence and can reverse a run after disabling',async()=>{
  const db=new LocalDatabase('rule-impact-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    let rev=0;
    const mutate=async(path:string,body:unknown)=>{
      const response=await send(vault,path,body,rev);
      assert.equal(response.status,200,await response.text());
      rev++;
    };
    await mutate('/commands',{accounts:[account],events:[]});
    const rows=[
      ['BASE','-1.50','Synthetic cafe'],['APPLY1','-2.50','Synthetic cafe'],
      ['APPLY2','-3.00','Synthetic cafe'],['OTHER','-7.00','Synthetic fees']
    ];
    const csv=bankHeader+'\n'+rows.map(([reference,amount,description])=>
      ['POSB','test',reference,posted,posted,'','SGD',amount,'unknown',description,'',''].join(',')).join('\n');
    const {document,bytes}=await prepareEvidenceFile(new File([csv],'rules.csv'),at);
    await mutate('/evidence/stage',{document,bytes:base64(new Uint8Array(bytes)),batch:'rule-data',mime:'text/csv',account:account.id});
    await mutate('/evidence/action',{action:'confirm',id:'rule-data'});
    const info=async()=>(await send(vault,'/evidence')).json();
    const getId=(items:Array<{id:string;row:{reference:string}}>,ref:string)=>items.find(item=>item.row?.reference===ref)!.id;
    const data=await info();
    await mutate('/evidence/action',{action:'resolve',id:getId(data.exceptions,'BASE'),choice:'expense',remember:true});
    const rule=(await info()).evidence.rules[0];
    const blocked=await send(vault,'/evidence/action',{action:'apply-rule',id:rule.id,
      items:[getId(data.exceptions,'APPLY1'),getId(data.exceptions,'OTHER')]},rev);
    assert.equal(blocked.status,422);
    assert.equal((await info()).evidence.ruleRuns,undefined);
    await mutate('/evidence/action',{action:'apply-rule',id:rule.id,
      items:[getId(data.exceptions,'APPLY1'),getId(data.exceptions,'APPLY2')]});
    const expenses=async()=>(await (await send(vault,'/reports?from='+posted+'&to='+posted)).json()).currencies[0].expenses;
    assert.equal(await expenses(),'700');
    const run=(await info()).evidence.ruleRuns[0];
    await mutate('/evidence/action',{action:'disable-rule',id:rule.id});
    await mutate('/evidence/action',{action:'undo-rule-run',id:run.id});
    assert.equal(await expenses(),'150');
    assert.ok((await vault.exportPacket()).evidence.ruleRuns?.[0].undoneAt);
  } finally {await db.delete();}
});

test('a reviewed multi-account broker statement posts settlements, both FX legs, dividends and fees as one unit',async()=>{
  const db=new LocalDatabase('broker-posting-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const day='2026-01-02';
    const wallet=(id:string,currency:'SGD'|'USD')=>({...account,id:accountKey(id),currency,
      profile:{kind:'investment' as const},ownership:{...account.ownership,purpose:'investment'}});
    const sgd=wallet('primary-sgd','SGD'),usd=wallet('primary-usd','USD'),secondary=wallet('secondary','SGD');
    const se=systemAccount('equity','SGD');
    const seeded=await send(vault,'/commands',{accounts:[sgd,usd,secondary,se],
      events:[pair({id:'initial-broker-cash',posted:'2025-12-31',recordedAt:at,sourceKeys:[]},'opening',sgd,se,20000n)]},0);
    assert.equal(seeded.status,200,await seeded.text());
    const bytes=new TextEncoder().encode('%PDF-synthetic-broker-original');
    const {sha256}=await import('../src/server/crypto.ts');
    const id=await sha256(bytes);
    const cash=(row:number,kind:string,reference:string,amount:string,balance:string,related?:string)=>({
      date:{date:day},kind,reference,amount,balance,related,label:kind,locator:'P1:R'+row
    });
    const original={id,name:'broker.pdf',importedAt:at,format:'pdf',parser:'tiger-statement-text-v1',status:'parsed',
      brokerage:{broker:'Tiger',account:'primary',from:'2026-01-01',to:'2026-01-31',
        fills:[{reference:'BUY1',side:'buy',symbol:'SYN',currency:'USD',quantity:'2',price:'20',fee:'100',activity:{date:day},locator:'P1:R12'}],
        positions:[{symbol:'SYN',currency:'USD',opening:'0',closing:'2',marketValue:'4200',locator:'P1:R13'}],
        cash:[{currency:'SGD',opening:'20000',closing:'10000',rows:[cash(1,'fx','A','-10000','10000','FX1')]},
          {currency:'USD',opening:'0',closing:'3575',rows:[cash(2,'fx','B','7500','7500','FX1'),
            cash(3,'buy','C','-4000','3500','BUY1'),cash(4,'fee','D','-100','3400','BUY1'),
            cash(5,'dividend','E','200','3600','DIV1'),cash(6,'tax','F','-25','3575','DIV1')]}]},
      brokerageSections:[{broker:'Tiger',account:'secondary',from:'2026-01-01',to:'2026-01-31',positions:[],fills:[],
        cash:[{currency:'SGD',opening:'0',closing:'100',rows:[cash(8,'unknown','G','100','100')]}]}]};
    const staged=await send(vault,'/evidence/stage',{document:original,batch:'broker-review',mime:'application/pdf',bytes:base64(bytes)},1);
    assert.equal(staged.status,200,await staged.text());
    const body={action:'confirm-broker',id:'broker-review',mappings:[
      {statement:'primary',currency:'SGD',wallet:sgd.id},{statement:'primary',currency:'USD',wallet:usd.id},
      {statement:'secondary',currency:'SGD',wallet:secondary.id}]};
    assert.equal((await send(vault,'/evidence/action',body,2)).status,422);
    assert.equal((await vault.exportPacket()).book.events.length,1);
    const correct=await send(vault,'/evidence/action',{...body,edits:[
      {locator:'P1:R8',kind:'interest',amount:'100',balance:'100',posted:day,remember:true}]},2);
    assert.equal(correct.status,200,await correct.text());
    const packet=await vault.exportPacket();
    assert.deepEqual(packet.evidence.brokerRules?.map(rule=>rule.kind),['interest']);
    assert.equal(packet.evidence.documents[0].brokerageSections?.[0].cash?.[0].rows[0].kind,'unknown');
    assert.ok(packet.evidence.links.some(link=>link.locator==='P1:R12'));
    const balances=packet.book.accounts.filter(item=>item.security);
    assert.equal(balances.length,1);
    const report=await (await send(vault,'/reports?from=2026-01-01&to=2026-01-31')).json();
    assert.equal(report.currencies.find((item:{currency:string})=>item.currency==='USD').investmentCash,'75');
    assert.equal(report.currencies.find((item:{currency:string})=>item.currency==='USD').assets,'7575');
  } finally {await db.delete();}
});

test('2026 report and historical market CSV use the same encrypted workspace revision and survive restore',async()=>{
  const db=new LocalDatabase('market-history-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const income=systemAccount('income','SGD','salary');
    const expense=systemAccount('expense','SGD');
    const using=(id:string,posted:string)=>({id,posted,recordedAt:at,sourceKeys:[]});
    const seeded=await send(vault,'/commands',{accounts:[{...account,profile:{kind:'bank'}},income,expense],events:[
      pair(using('jan-salary','2026-01-02'),'income',account,income,100000n),
      pair(using('jan-spending','2026-01-03'),'expense',expense,account,50000n),
      pair(using('feb-spending','2026-02-02'),'expense',expense,account,20000n)
    ]},0);
    assert.equal(seeded.status,200,await seeded.text());
    const csv='kind,date,item,currency,value,source\nfx,2026-01-01,USD,SGD,1.3000,fixture independent source';
    const accepted=await send(vault,'/market-history',{csv},1);
    assert.equal(accepted.status,200,await accepted.text());
    const report=await (await send(vault,'/reports?year=2026&currency=SGD')).json();
    assert.equal(report.year,2026);
    assert.equal(report.from,'2026-01-01');
    assert.equal(report.cashFlow[0].net,'30000');
    assert.deepEqual(report.monthlySavings.map((item:{basisPoints:string|null})=>item.basisPoints),['5000',null]);
    const backup=await vault.exportBackup(phrase);
    await (await vault.prepareBackup(backup,phrase)).apply(phrase);
    assert.equal((await vault.exportPacket()).evidence.marketHistory?.[0].value,'1.3000');
  } finally {await db.delete();}
});

test('watchlist persists in the encrypted workspace and an empty list also survives recovery',async()=>{
  const db=new LocalDatabase('encrypted-watchlist-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const read=(owner:LocalVault)=>send(owner,'/watchlist').then(response=>response.json());
    assert.deepEqual(await read(vault),{revision:0,symbols:[],configured:false});
    const saved=await send(vault,'/watchlist',{symbols:['US.AAPL','HK.00700']},0);
    assert.equal(saved.status,200,await saved.text());
    assert.equal((await send(vault,'/watchlist',{symbols:['US.AAPL','US.AAPL']},1)).status,422);
    vault.lock();
    const reopened=await LocalVault.open(db,sql,migrations,phrase);
    assert.deepEqual((await read(reopened)).symbols,['US.AAPL','HK.00700']);
    const removed=await send(reopened,'/watchlist',{symbols:[]},1);
    assert.equal(removed.status,200,await removed.text());
    const archive=await reopened.exportBackup(phrase);
    await (await reopened.prepareBackup(archive,phrase)).apply(phrase);
    assert.deepEqual(await read(reopened),{revision:3,symbols:[],configured:true});
  } finally {await db.delete();}
});

test('correcting a retained PDF row requires reconciliation and keeps its original values and bytes',async()=>{
  const db=new LocalDatabase('corrected-bank-pdf-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const wallet=await send(vault,'/commands',{accounts:[account],events:[]},0);
    assert.equal(wallet.status,200);
    const pdf=readFileSync('tests/fixtures/bank-layout/ocbc-2026-09.pdf');
    const {document,bytes,digest}=await prepareEvidenceFile(new File([pdf],'bank-correction.pdf'),at);
    assert.ok(document?.rows?.length&&document.statementCheck);
    const row=document.rows[0],printed=row.observedBalance!;
    row.observedBalance=String(BigInt(printed)+1n);
    const {rowLocator}=await import('../src/finance/evidence.ts');
    const location=rowLocator(row,0);
    document.statementCheck.mismatch=[location];
    const staged=await send(vault,'/evidence/stage',{document,batch:'bank-correction',mime:'application/pdf',
      account:account.id,bytes:base64(new Uint8Array(bytes))},1);
    assert.equal(staged.status,200,await staged.text());
    const edit={row:location,date:row.posted,amount:row.amount,balance:printed};
    const denied=await send(vault,'/evidence/action',{action:'confirm-bank',id:'bank-correction',edits:[
      {...edit,amount:String(BigInt(edit.amount)+1n)}]},2);
    assert.equal(denied.status,422);
    assert.equal((await vault.exportPacket()).book.events.length,0);
    const confirmed=await send(vault,'/evidence/action',{action:'confirm-bank',id:'bank-correction',edits:[edit]},2);
    assert.equal(confirmed.status,200,await confirmed.text());
    const posted=await vault.exportPacket();
    assert.equal(posted.book.events.length,document.rows.length);
    assert.equal(posted.evidence.documents[0].bankCorrections?.[0].previous.balance,String(BigInt(printed)+1n));
    assert.equal(posted.evidence.documents[0].rows?.[0].observedBalance,printed);
    assert.deepEqual(Buffer.from(await (await send(vault,'/evidence/originals/'+digest)).arrayBuffer()),pdf);
  } finally {await db.delete();}
});

test('unrecognized export requires explicit mapping checks and distinct cross-version references',async()=>{
  const db=new LocalDatabase('mapped-source-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    assert.equal((await send(vault,'/commands',{accounts:[account],events:[]},0)).status,200);
    async function stage(data:string,batch:string,revision:number) {
      const {document,bytes}=await prepareEvidenceFile(new File([data],'original.csv'),at,undefined,new Set(),undefined,undefined,()=>{});
      assert.equal(document?.status,'unsupported');
      const response=await send(vault,'/evidence/stage',{document,batch,mime:'text/csv',bytes:base64(new Uint8Array(bytes))},revision);
      assert.equal(response.status,200,await response.text());
      return document!;
    }
    const first=await stage('Date,Amount,Description\n'+posted+',12.34,Synthetic credit','mapped-first',1);
    const mapping={account:account.id,institution:'OCBC',currency:'SGD',rows:[
      {date:posted,amount:'1234',description:'Synthetic credit',type:'interest',reference:'ID-ONE',sourceLine:2}]};
    const sendMapping=(id:string,revision:number,proof:unknown)=>send(vault,'/evidence/action',{action:'confirm-mapped',id,mapping:{...mapping,proof}},revision);
    const invalid=await sendMapping('mapped-first',2,{grade:'totals',count:1,debits:'0',credits:'1235'});
    assert.equal(invalid.status,422);
    assert.equal((await invalid.json()).error,'statement_reconciliation_failed');
    assert.equal((await vault.exportPacket()).book.events.length,0);
    const confirmed=await sendMapping('mapped-first',2,{grade:'totals',count:1,debits:'0',credits:'1234'});
    assert.equal(confirmed.status,200,await confirmed.text());
    assert.equal((await vault.exportPacket()).evidence.documents.find(doc=>doc.id===first.id)?.mappingProof?.grade,'totals');
    const retry=await sendMapping('mapped-first',3,{grade:'format'});
    assert.equal(retry.status,422);
    await stage('Amount,Date,Description\n12.34,'+posted+',Synthetic credit','mapped-second',3);
    const alternate=await sendMapping('mapped-second',4,{grade:'format'});
    assert.equal(alternate.status,200,await alternate.text());
    const restored=await vault.exportPacket();
    assert.equal(restored.book.events.length,1);
    assert.equal(restored.evidence.links.length,2);
    assert.equal(restored.evidence.batches.find(item=>item.id==='mapped-second')?.events.length,0);
  } finally {await db.delete();}
});

test('an irreconcilable native PDF remains pending after a direct API confirmation',async()=>{
  const db=new LocalDatabase('bank-reconciliation-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    assert.equal((await send(vault,'/commands',{accounts:[account],events:[]},0)).status,200);
    const data=readFileSync('tests/fixtures/bank-layout/ocbc-2026-09.pdf');
    const {document,bytes}=await prepareEvidenceFile(new File([data],'bank.pdf'),at);
    document!.statementCheck!.discrepancy='1';
    const staged=await send(vault,'/evidence/stage',{document,batch:'unbalanced',mime:'application/pdf',account:account.id,
      bytes:base64(new Uint8Array(bytes))},1);
    assert.equal(staged.status,200,await staged.text());
    const attempted=await send(vault,'/evidence/action',{action:'confirm',id:'unbalanced'},2);
    assert.equal(attempted.status,422);
    assert.equal((await attempted.json()).error,'statement_reconciliation_failed');
    const after=await vault.exportPacket();
    assert.equal(after.book.events.length,0);
    assert.equal(after.evidence.batches[0].status,'pending');
    assert.equal(after.files.length,1);
  } finally {await db.delete();}
});

test('a pending PDF can link an existing manual entry without posting a duplicate or weakening reconciliation',async()=>{
  const db=new LocalDatabase('pending-bank-overlap-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    const data=readFileSync('tests/fixtures/bank-layout/ocbc-2026-09.pdf');
    const {document,bytes}=await prepareEvidenceFile(new File([data],'bank.pdf'),at);
    assert.ok(document?.report&&document.rows?.length);
    const row=document.rows[0],amount=BigInt(row.amount),income=amount>0n;
    const offset=systemAccount(income?'income':'expense','SGD','manual-review');
    const manual=pair({id:'existing-manual',posted:row.posted,recordedAt:at,sourceKeys:['manual/existing-manual']},
      income?'income':'expense',income?account:offset,income?offset:account,income?amount:-amount);
    assert.equal((await send(vault,'/commands',{accounts:[account,offset],events:[manual]},0)).status,200);
    const staged=await send(vault,'/evidence/stage',{document,batch:'manual-overlap',mime:'application/pdf',account:account.id,
      bytes:base64(new Uint8Array(bytes))},1);
    assert.equal(staged.status,200,await staged.text());
    const {pendingOverlaps}=await (await send(vault,'/evidence')).json();
    assert.ok(pendingOverlaps[0].matches.some((match:{id:string})=>match.id===manual.id));
    const confirm={action:'confirm',id:'manual-overlap'};
    for(const body of [confirm,{...confirm,overlaps:[{id:pendingOverlaps[0].id,choice:'keep'}]}]) {
      const rejected=await send(vault,'/evidence/action',body,2);
      assert.equal(rejected.status,422,await rejected.text());
      assert.equal((await vault.exportPacket()).book.events.length,1);
    }
    const accepted=await send(vault,'/evidence/action',{...confirm,overlaps:[{
      id:pendingOverlaps[0].id,choice:'match',target:manual.id
    }]},2);
    assert.equal(accepted.status,200,await accepted.text());
    const after=await vault.exportPacket();
    assert.equal(after.book.events.length,document.rows.length);
    assert.ok(after.evidence.links.some(link=>link.document===document.id&&link.event===manual.id));
  } finally {await db.delete();}
});

test('a manually mapped SMRT PDF checks gross and net and links the existing salary without double posting',async()=>{
  const db=new LocalDatabase('mapped-smrt-'+crypto.randomUUID());
  try {
    const vault=await LocalVault.open(db,sql,migrations,phrase,true);
    assert.equal((await send(vault,'/commands',{accounts:[account],events:[]},0)).status,200);
    const csv=bankHeader+'\nDBS,test,SALARY1,'+posted+','+posted+',,SGD,42.00,salary,Synthetic payment,,';
    const bank=await prepareEvidenceFile(new File([csv],'salary-bank.csv'),at);
    assert.equal((await send(vault,'/evidence/stage',{document:bank.document,bytes:base64(new Uint8Array(bank.bytes)),
      batch:'salary-bank',mime:'text/csv',account:account.id},1)).status,200);
    assert.equal((await send(vault,'/evidence/action',{action:'confirm',id:'salary-bank'},2)).status,200);
    const bytes=new TextEncoder().encode('%PDF-synthetic retained payroll evidence');
    const {sha256}=await import('../src/server/crypto.ts');
    const id=await sha256(bytes);
    assert.equal((await send(vault,'/evidence/stage',{batch:'mapped-payroll',mime:'application/pdf',bytes:base64(bytes),
      document:{id,name:'smrt-original.pdf',format:'pdf',status:'unsupported',parser:'none',importedAt:at}},3)).status,200);
    const request={action:'confirm-payroll',id:'mapped-payroll',account:account.id,slip:{
      id:'mapped/'+id,currency:'SGD',paidOn:{date:posted},bankReference:'SALARY1',gross:'5000',net:'4200',
      lines:[{type:'base',workMonth:posted.slice(0,7),paid:'5000'},{type:'deduction',workMonth:posted.slice(0,7),paid:'800'}]
    }};
    assert.equal((await send(vault,'/evidence/action',{...request,slip:{...request.slip,net:'4201'}},4)).status,422);
    const accepted=await send(vault,'/evidence/action',request,4);
    assert.equal(accepted.status,200,await accepted.text());
    const state=await vault.exportPacket();
    assert.equal(state.book.events.length,1);
    assert.ok(state.evidence.links.some(link=>link.document===id&&link.event===state.book.events[0].id));
  } finally {await db.delete();}
});
