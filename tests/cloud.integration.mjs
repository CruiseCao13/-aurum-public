import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {cpSync,mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request as httpRequest} from 'node:http';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {exportJWK, generateKeyPair, SignJWT} from 'jose';
import {emptyState} from '../src/server/state.ts';
import {append, balancesOn} from '../src/finance/journal.ts';
import {migrateLegacy} from '../src/finance/migration.ts';
import {bankHeader,stageBatch,emptyEvidence} from '../src/finance/evidence.ts';
import {confirmBatch,decide,exceptions} from '../src/finance/reconciliation.ts';
import {exchange,movement,valueOn} from '../src/finance/operations.ts';
import {SegmentedArchives} from '../src/server/segments.ts';
import {IncrementalLedger} from '../src/server/incremental.ts';
import {Encryption} from '../src/server/crypto.ts';
import {BackupPreferences} from '../src/server/backup-preferences.ts';
import {Files,maxUnifiedFileBytes} from '../src/server/archive.ts';
import {packMetadata} from '../src/server/evidence-metadata.ts';
import {unzipSync,zipSync} from 'fflate';

const port=Number(process.env.AURUM_CLOUD_PORT??3195);
const host='http://127.0.0.1:'+port;
const issuer='https://aurum-test-0.cloudflareaccess.com';
const audience='synthetic-audience';
const owner='synthetic-owner';
const database='00000000-0000-4000-8000-000000000001';
const date='2026-11-27';
const asOf=date+'T00:00:00.000Z';

function accountState() {
  const state=emptyState();
  state.accounts.push({id:'synthetic-bank',name:'Synthetic staging',kind:'bank',currency:'SGD',opening:'0'});
  return state;
}
function post(state,id,units) {
  const journal=state.journal??migrateLegacy(state.accounts,state.entries);
  return {...state,journal:append(journal,[{id:'synthetic-income',role:'income',currency:'SGD'}],[{
    id,kind:'income',posted:date,recordedAt:asOf,sourceKeys:['synthetic/'+id],
    postings:[{account:'account/synthetic-bank',units:String(units)},{account:'synthetic-income',units:String(-units)}]
  }])};
}
const token=(key,claims={})=>new SignJWT({sub:owner,iss:issuer,aud:audience,iat:Math.floor(Date.now()/1000),
  exp:Math.floor(Date.now()/1000)+600,...claims}).setProtectedHeader({alg:'RS256',kid:'synthetic'}).sign(key);

test('D1 Worker authentication, migration, guarded batches, replay, recovery and encrypted file restore',async () => {
  const temporary=mkdtempSync(join(tmpdir(),'aurum-cloud-synthetic-'));
  const sandbox=join(temporary,'worker.mjs');
  const cli='./node_modules/.bin/wrangler';
  const running=new Set();
  const fixture=readFileSync('tests/fixtures/round4/posb-monthly.pdf');
  const fileId=createHash('sha256').update(fixture).digest('hex');
  const firstKeys=await generateKeyPair('RS256',{extractable:true});
  const forged=await generateKeyPair('RS256');
  const publicKey={...await exportJWK(firstKeys.publicKey),kid:'synthetic',alg:'RS256'};
  const valid=await token(firstKeys.privateKey);
  const fileKey=randomBytes(32).toString('base64');
  const backupKey=randomBytes(32).toString('base64');
  function boot(location,readingKey=fileKey,filesKeyId='f1',browser=false,withoutKeys=false,overrides={}) {
    const root=join(temporary,location);
    const runtime=new Miniflare(convertV4MiniflareOptions({
      resourcePersistencePath:join(root,'v3'),...(browser?{host:'127.0.0.1',port}:{}),workers:[{name:'aurum-test',modules:[{type:'ESModule',path:'worker.mjs',contents:readFileSync(sandbox,'utf8')}],compatibilityDate:'2026-11-01',
      d1Databases:{LEDGER:database},
      r2Buckets:{PRIVATE_FILES:'aurum-local-synthetic'},
      bindings:{
        APP_ORIGIN:host,ACCESS_ISSUER:issuer,ACCESS_AUDIENCE:audience,ACCESS_OWNER_SUB:owner,
        SYNTHETIC_JWKS:JSON.stringify({keys:[publicKey]}),
        ...(withoutKeys?{}:{FILE_KEY_ID:filesKeyId,FILE_KEYS:JSON.stringify({[filesKeyId]:readingKey}),
          BACKUP_KEY_ID:'b1',BACKUP_KEYS:JSON.stringify({b1:backupKey})}),...overrides
      },
      serviceBindings:{ASSETS:request=>{
        if(!browser) return new Response('<title>Aurum</title>',{headers:{'Content-Type':'text/html'}});
        const pathname=new URL(request.url).pathname;
        const file=pathname==='/'?'index.html':pathname.slice(1);
        if(!/^(?:(?:assets(?:\/ocr-eng-v1)?|brand)\/)?[\w.-]+$/.test(file)) return new Response(null,{status:404});
        const types={html:'text/html; charset=utf-8',js:'text/javascript',mjs:'text/javascript',css:'text/css',png:'image/png',webmanifest:'application/manifest+json'};
        try {return new Response(new Uint8Array(readFileSync(join(process.env.AURUM_CLOUD_DIST??'dist',file))),{headers:{'Content-Type':types[file.split('.').at(-1)]??'application/octet-stream'}});}
        catch {return new Response(null,{status:404});}
      }}
    }]}));
    running.add(runtime);
    return runtime;
  }
  function migrate(location,config='wrangler.local.toml') {
    const cwd=process.cwd();
    execFileSync(cli,['d1','migrations','apply','LEDGER','--local','--config',config,'--persist-to',join(temporary,location)],{
      cwd,env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'},stdio:'pipe'
    });
  }
  const request=(where,path,init={})=>where.dispatchFetch(host+'/api/v1/'+path,init);
  const headers=(jwt=valid)=>({'Cf-Access-Jwt-Assertion':jwt});
  const change=(where,path,rev,body,opts={})=>request(where,path,{
    method:opts.method??'PUT',headers:{...headers(),Origin:host,'X-Aurum-Intent':'write',
      'If-Match':`"${rev}"`,'Idempotency-Key':opts.id??randomUUID(),'Content-Type':opts.type??'application/json',...opts.headers},
    body:opts.type?body:JSON.stringify(body)
  });
  const read=async where=>{
    const response=await request(where,'state',{headers:headers()});
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/no-store/);
    return response.json();
  };

    const r7=(hosted,path,init={})=>hosted.dispatchFetch(host+'/api/v2/'+path,init);
    const get7=(hosted,path)=>r7(hosted,path,{headers:headers()});
    const write7=(hosted,path,revision,body,method='POST',contentType='application/json')=>r7(hosted,path,{
      method,headers:{...headers(),Origin:host,'X-Aurum-Intent':'write','If-Match':`"${revision}"`,
        'Idempotency-Key':randomUUID(),'Content-Type':contentType},
      body:body===undefined?undefined:contentType==='application/json'?JSON.stringify(body):body
    });
    async function ok(response,status=200) {
      const raw=await response.text();
      assert.equal(response.status,status,raw);
      return JSON.parse(raw);
    }
  async function productFlow() {
      const productKeys=join(temporary,'product-keys.json');
      writeFileSync(productKeys,JSON.stringify({b1:backupKey}),{mode:0o600});
      migrate('unified-browser');
      const live=boot('unified-browser',fileKey,'f1',true);
      await live.ready;
      assert.equal((await get7(live,'overview?month=2026-11')).status,200);
      const ready=await ok(await write7(live,'readiness',0,{}));
      assert.deepEqual(ready,{ledger:true,originals:true,backup:true,
        checks:{r2:[],mode:'read_write',file:'ok',backup:'ok',separation:'ok'}});
      assert.equal((await (await live.getR2Bucket('PRIVATE_FILES')).list({prefix:'aurum-readiness/'})).objects.length,0);
      const {chromium,webkit}=await import('@playwright/test');
      const packaged=process.env.AURUM_BUILD_CHROMIUM?(await import('@sparticuz/chromium')).default:null;
      const browser=process.env.AURUM_WEBKIT?await webkit.launch({executablePath:process.env.WEBKIT_PATH}):
        await chromium.launch(packaged?{executablePath:await packaged.executablePath()}:
          {executablePath:process.env.CHROMIUM_PATH});
      try {
        const output=process.env.EVIDENCE_DIR??'test-results/unified';
        mkdirSync(output,{recursive:true});
        const context=await browser.newContext({viewport:{width:375,height:812},isMobile:true,hasTouch:true,
          extraHTTPHeaders:headers(),locale:'en-SG',colorScheme:'light',reducedMotion:'reduce'});
        const page=await context.newPage();
        const uncaught=[];
        page.on('pageerror',error=>uncaught.push(error.message));
        page.setDefaultTimeout(10000);
        page.on('response',async response=>{
          if(response.status()>=400&&response.url().includes('/api/v2/')) {
            const data=await response.json().catch(()=>null);
            console.log('Product API response',new URL(response.url()).pathname,response.status(),data?.error??'');
          }
        });
        await page.clock.setFixedTime(new Date('2026-11-27T10:00:00.000Z'));
        const nav=async key=>{
          await page.locator('nav a[href="#'+key+'"]').click();
          assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0,key+' overflows the viewport');
        };
        const button=(name,root=page)=>root.getByRole('button',{name,exact:true});
        const dialog=()=>page.getByRole('dialog');
        const original='tests/fixtures/round4/posb-monthly.pdf';
        const capture=async (type,amount,account,to)=>{
          await button('Manual entry').click();
          await button(type,dialog()).click();
          await dialog().getByLabel('Account',{exact:true}).selectOption({label:account+' · SGD'});
          await dialog().getByLabel('Amount',{exact:true}).fill(amount);
          await dialog().getByLabel('Date',{exact:true}).fill(type==='Transfer'?'2026-10-31':'2026-11-05');
          if(to) await dialog().getByLabel('Destination account').selectOption({label:to});
          await dialog().getByLabel('Note',{exact:true}).fill('Synthetic '+type.toLowerCase());
          await button('Review entry',dialog()).click();
          if(type==='Expense') await page.screenshot({path:join(output,'03-manual-review.png')});
          await button('Confirm',dialog()).click();
          await page.getByRole('status').filter({hasText:'Entry posted.'}).waitFor();
        };
        async function saveAccount(name,opening,{kind='bank',institution=''}={}) {
          await dialog().getByLabel('Account type').selectOption(kind);
          if(institution) await dialog().getByLabel('Institution',{exact:true}).selectOption(institution);
          await dialog().getByLabel('Account name').fill(name);
          await dialog().getByLabel('Opening balance').fill(opening);
          await dialog().getByLabel('Balance date').fill('2026-10-31');
          await button('Save account',dialog()).click();
          await page.getByRole('status').filter({hasText:'Account added.'}).waitFor();
        }
        async function saveStatement(path,expected,{originalOnly=false,evidenceOnly=false,capture=false,interrupt=false}={}) {
          const field=page.locator('input[aria-label="Choose files"]:enabled');
          if(path===original) {
            const [picker]=await Promise.all([page.waitForEvent('filechooser'),field.tap()]);
            await page.getByRole('status').filter({hasText:'Waiting for file selection…'}).waitFor();
            await picker.setFiles(path);
          } else await field.setInputFiles(path);
          await page.getByRole('heading',{name:'Review files'}).waitFor();
          if(expected) await page.getByLabel('Statement account').selectOption({label:expected+' · SGD'});
          assert.equal(await button('Save for confirmation').count(),0);
          if(capture) await page.screenshot({path:join(output,'04-statement.png'),fullPage:true});
          const confirm=button(originalOnly?'Save originals':'Confirm import');
          if(interrupt) {
            await page.route('**/api/v2/evidence/action',route=>route.fulfill({status:503,json:{error:'storage_unavailable'}}),{times:1});
          }
          await confirm.click();
          if(interrupt) {
            await page.getByRole('alert').filter({hasText:'Private document storage is unavailable'}).waitFor();
            const current=await ok(await get7(live,'evidence'));
            const draft=current.evidence.documents.find(row=>row.name===path.split('/').at(-1));
            assert.ok(current.evidence.batches.some(batch=>batch.status==='pending'&&batch.documents.includes(draft.id)));
            await confirm.click();
          }
          const expectedStatus=originalOnly||evidenceOnly?'No new ledger entries · Originals saved: 1':'Confirmed statements: 1';
          await page.getByRole('status').filter({hasText:expectedStatus}).waitFor();
          const file=page.locator('details').filter({has:page.locator('summary').filter({hasText:path.split('/').at(-1)})});
          const summary=file.locator(':scope > summary');
          await summary.waitFor();
          const expectedHistory=originalOnly?'Original saved · not posted':evidenceOnly?'Evidence saved · no new entries':'Entries posted';
          assert.ok((await summary.innerText()).includes(expectedHistory));
          return file;
        }
        await page.goto(host);
        await button('Add your first account').waitFor();
        await page.screenshot({path:join(output,'00-empty.png')});
        await nav('capture');
        await button('Manual entry').click();
        await dialog().getByRole('heading',{name:'Add an account first'}).waitFor();
        await button('Add account',dialog()).click();
        await saveAccount('Daily account','1210',{institution:'DBS / POSB'});
        await nav('overview');
        await button('ALL').click();
        const history=page.locator('.private-wealth-chart');
        const range=page.getByRole('slider',{name:'Explore historical balances'});
        await range.waitFor();
        assert.equal(await history.locator('svg circle').count(),1);
        assert.match(await range.getAttribute('aria-valuetext'),/1,210\.00/);
        await page.screenshot({path:join(output,'01-single-point.png')});
        await nav('assets');
        await button('Add account').click();
        await saveAccount('Savings account','0',{kind:'savings',institution:'OCBC'});
        assert.equal((await ok(await get7(live,'reports?from=2026-10-01&to=2026-11-27'))).currencies[0].income,'0');

        await page.getByRole('button',{name:/Savings account/}).click();
        await button('Edit account',dialog()).click();
        await dialog().getByLabel('Account name').fill('Reserve account');
        await button('Save account',dialog()).click();
        await page.getByRole('status').filter({hasText:'Account updated.'}).waitFor();
        const guarded=await live.getD1Database('LEDGER');
        await assert.rejects(guarded.prepare("UPDATE ledger_chart SET payload=json_set(payload,'$.currency','USD') WHERE json_extract(payload,'$.label')='Reserve account'").run(),/append_only/);
        await page.getByRole('button',{name:/Reserve account/}).click();
        await button('Archive account',dialog()).click();await button('Confirm',dialog()).click();
        await page.getByRole('checkbox',{name:'Archived'}).check();
        await page.getByRole('button',{name:/Reserve account/}).click();
        await button('Restore account',dialog()).click();await button('Confirm',dialog()).click();
        await page.getByRole('checkbox',{name:'Archived'}).waitFor({state:'hidden'});
        await page.screenshot({path:join(output,'02-assets.png')});

        await nav('capture');
        await page.screenshot({path:join(output,'03-capture.png')});
        await capture('Income','250','Reserve account');
        await capture('Expense','50','Reserve account');
        await capture('Transfer','10','Daily account','Reserve account');
        assert.equal(await page.getByRole('heading',{name:'Upload statements'}).count(),1);
        assert.equal(await page.getByText('Private workspace',{exact:true}).count(),0);
        const beforeUpload=await ok(await get7(live,'wealth-history?currency=SGD&range=ALL'));
        const broken=page.getByLabel('Choose files');
        await broken.setInputFiles({name:'unreadable.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-broken document')});
        await page.getByRole('alert').filter({hasText:'This PDF could not be read'}).waitFor();
        const bank=await saveStatement(original,'Daily account',{capture:true});
        await bank.locator('summary').click();
        await bank.getByText('4 extracted transaction rows',{exact:true}).waitFor();
        assert.equal(await bank.locator('.message.error').count(),0);
        await bank.getByText('Balance reconciled',{exact:true}).waitFor();
        const afterUpload=await ok(await get7(live,'wealth-history?currency=SGD&range=ALL'));
        assert.equal(beforeUpload.points.at(-1).net,'141000');
        assert.equal(afterUpload.points.at(-1).net,'176154');
        assert.equal((await get7(live,'wealth-history?currency=SGD&range=INVALID')).status,400);
        const selectedDates=afterUpload.points.map(point=>point.date);
        assert.ok(selectedDates.includes('2026-11-03'));
        assert.deepEqual(await ok(await get7(live,'wealth-history?currency=USD&range=ALL')).then(data=>data.points.map(point=>point.net)),
          selectedDates.map(()=>null));
        await page.locator('input[aria-label="Choose files"]:enabled').setInputFiles(original);
        await page.getByRole('heading',{name:'Review files'}).waitFor();
        await button('Confirm import').click();
        await page.getByText(/No new ledger entries · Duplicates or withdrawn: 1/).waitFor();

        await saveStatement('tests/fixtures/round4/overlap.csv','Daily account',{evidenceOnly:true,interrupt:true});
        await saveStatement('tests/fixtures/round4/receipt.png',undefined,{originalOnly:true});
        await saveStatement('tests/fixtures/round4/receipt-ocr.json',undefined,{evidenceOnly:true});
        const imageHash=createHash('sha256').update(readFileSync('tests/fixtures/round4/receipt.png')).digest('hex');
        const attached=await ok(await get7(live,'evidence'));
        assert.ok(attached.evidence.links.some(link=>link.document===imageHash&&link.locator==='I1'));

        await saveStatement('tests/fixtures/round8/tiger-sample.pdf',undefined,{evidenceOnly:true});
        const overview=await ok(await get7(live,'overview?month=2026-11'));
        const byName=Object.fromEntries(overview.chart.map(row=>[row.label,row.id]));
        const amounts=Object.fromEntries(overview.balances.map(row=>[row.account,row.units]));
        assert.equal(amounts[byName['Daily account']],'155154');
        assert.equal(amounts[byName['Reserve account']],'21000');
        assert.equal(overview.sequence,8);

        const quoteAt='2026-11-30T15:00:00.000Z';
        await page.clock.setFixedTime(new Date(quoteAt));
        await page.route('**/api/v2/markets/quotes?*',route=>route.fulfill({json:{connected:true,quotes:[{
          symbol:'US.TEST',name:'Synthetic stock',currency:'USD',date:quoteAt.slice(0,10),time:quoteAt,price:'250.00',
          freshness:'delayed',broker:'tiger'
        }]}}));
        await page.route('**/api/v2/markets/tiger-account/status',route=>route.fulfill({json:{available:true,connected:true}}));
        await page.route('**/api/v2/markets/tiger-account/snapshot',route=>route.fulfill({json:{
          observedAt:quoteAt,broker:'Tiger',currency:'USD',funds:{total_assets:'200.00',cash:'51.25'},positions:[]
        }}));
        await nav('markets');
        await page.getByText('US.TEST',{exact:true}).waitFor();
        await page.locator('.holding-row summary').click();
        await page.getByText('USD 208.80',{exact:true}).waitFor();
        await page.getByText('Estimated value at latest quote',{exact:true}).waitFor();
        await page.getByText('USD 1,500.00',{exact:true}).waitFor();
        await page.getByLabel('Search securities').fill('AAPL');
        await page.getByRole('list',{name:'Matching securities'}).getByRole('button',{name:/US\.AAPL.*Apple/}).click();
        await button('US.AAPL').waitFor();
        await page.screenshot({path:join(output,'05-markets.png'),fullPage:true});
        await page.getByRole('button',{name:/Tiger/}).click();
        await dialog().getByText('USD 51.25',{exact:true}).waitFor();
        await dialog().getByRole('link',{name:'Official authorization requirements'}).waitFor();
        await button('Close',dialog()).click();
        await page.getByRole('button',{name:/Moomoo/}).click();
        await dialog().getByRole('link',{name:'Official authorization requirements'}).waitFor();
        await button('Close',dialog()).click();
        await page.unroute('**/api/v2/markets/quotes?*');
        await page.unroute('**/api/v2/markets/tiger-account/status');
        await page.unroute('**/api/v2/markets/tiger-account/snapshot');
        await page.clock.setFixedTime(new Date());

        await nav('assets');
        await page.getByRole('button',{name:/Daily account/}).click();
        await dialog().getByText(/Reconciled/).waitFor();
        await dialog().getByRole('link',{name:/posb-monthly/}).waitFor();
        await button('Close',dialog()).click();
        await nav('overview');
        assert.equal(await page.locator('.net-number').textContent(),'SGD 1,761.54');
        for(const period of ['1W','1M','3M','6M','YTD','1Y','ALL']) {
          await button(period).click();
          await range.waitFor();
          assert.equal(await button(period).getAttribute('aria-pressed'),'true');
        }
        await range.focus();await range.press('Home');
        assert.match(await range.getAttribute('aria-valuetext'),/1,210\.00/);
        await range.press('ArrowRight');
        assert.match(await range.getAttribute('aria-valuetext'),/1,210\.00/);
        const day=await range.getAttribute('aria-valuetext');
        const width=(await range.boundingBox()).width;
        await range.tap({position:{x:width-4,y:35}});
        assert.notEqual(await range.getAttribute('aria-valuetext'),day);
        assert.match(await range.getAttribute('aria-valuetext'),/1,761\.54/);
        const track=await range.boundingBox();
        await page.mouse.move(track.x+5,track.y+35);
        await page.mouse.down();
        assert.match(await range.getAttribute('aria-valuetext'),/1,210\.00/);
        await page.mouse.move(track.x+track.width-4,track.y+35,{steps:8});
        await page.mouse.up();
        assert.match(await range.getAttribute('aria-valuetext'),/1,761\.54/);
        await history.getByLabel('Amount scale SGD').waitFor();
        assert.ok(await history.locator('.wealth-y-axis span').count()>=3);
        await history.getByText(/Since.*45\.58%/).waitFor();
        await range.blur();
        await page.screenshot({path:join(output,'01-overview.png'),fullPage:true});
        await button('Personal statement').click();
        await button('Generate statement',dialog()).click();
        await dialog().getByText('SGD 626.40',{exact:true}).waitFor();
        await dialog().getByText('SGD 74.86',{exact:true}).waitFor();
        await dialog().locator('.row').filter({has:page.getByText('Net savings',{exact:true})}).getByText('SGD 551.54',{exact:true}).waitFor();
        await page.screenshot({path:join(output,'07-report.png'),fullPage:true});
        if(!process.env.AURUM_WEBKIT) {
          await page.evaluate(()=>document.body.classList.add('print-financial-report'));
          await page.pdf({path:join(output,'synthetic-personal-statement.pdf'),format:'A4',printBackground:true});
          await page.evaluate(()=>document.body.classList.remove('print-financial-report'));
        }
        await button('Close',dialog()).click();
        await button('Hide amounts').click();
        assert.equal(await page.locator('.net-number').textContent(),'••••');
        await button('Show amounts').click();

        await nav('settings');
        await page.getByLabel('Language').selectOption('zh');await page.getByLabel('外观').selectOption('aurum');
        await page.getByLabel('基准币种').selectOption('USD');
        await page.reload();
        await page.getByRole('heading',{name:'设置',exact:true}).waitFor();
        assert.equal(await page.getByLabel('语言').inputValue(),'zh');
        assert.equal(await page.getByLabel('外观').inputValue(),'aurum');
        assert.equal(await page.getByLabel('基准币种').inputValue(),'USD');
        await page.screenshot({path:join(output,'06-settings-zh.png'),fullPage:true});
        await nav('capture');
        const chineseStatement=page.locator('details').filter({has:page.locator('summary').filter({hasText:'posb-monthly.pdf'})});
        await chineseStatement.locator('summary').click();
        await chineseStatement.getByText('提取 4 笔交易',{exact:true}).waitFor();
        await chineseStatement.locator('time').first().filter({hasText:/2026年/}).waitFor();
        assert.equal(await chineseStatement.getByText('Balance reconciled',{exact:true}).count(),0);
        await page.screenshot({path:join(output,'04-statement-zh.png'),fullPage:true});
        await nav('settings');
        await page.getByLabel('基准币种').selectOption('SGD');
        await page.getByLabel('外观').selectOption('light');
        await page.getByLabel('语言').selectOption('en');
        await page.getByText('Workspace status',{exact:true}).click();
        await page.locator('.readiness-list').getByText('Available',{exact:true}).first().waitFor();
        await page.screenshot({path:join(output,'06-settings.png'),fullPage:true});

        const beforeDemo=await ok(await get7(live,'overview?month=2026-11'));
        await page.getByRole('button',{name:/Explore demo/}).click();
        await page.getByText('Demo workspace · Sample data',{exact:true}).waitFor();
        await page.locator('summary').getByText('Personal statement',{exact:true}).click();
        await page.screenshot({path:join(output,'08-demo.png'),fullPage:true});
        await nav('capture');
        await page.getByLabel('Amount',{exact:true}).fill('33.08');
        await button('Review entry').click();
        await dialog().getByRole('button',{name:/Confirm/}).click();
        await page.getByText('Entry posted',{exact:false}).first().waitFor();
        await page.getByLabel('Choose evidence files').setInputFiles('tests/fixtures/round4/ocbc-wealth.pdf');
        await page.getByText('Ready for confirmation',{exact:true}).waitFor();
        await button('Return to private workspace').click();
        await page.getByRole('heading',{name:'Settings',exact:true}).waitFor();
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),beforeDemo);
        const privatePrefs=await page.evaluate(()=>Object.keys(localStorage).filter(key=>key.startsWith('aurum.')));
        assert.deepEqual(privatePrefs.sort(),['aurum.private.preferences','aurum.v08.demo']);

        await page.getByText('Backup and recovery',{exact:true}).click();
        await button('Prepare encrypted backup').click();
        const backupLink=page.getByRole('link',{name:'Download encrypted ZIP'});
        await backupLink.waitFor({timeout:25_000}).catch(async error=>{
          const status=await page.locator('.private-backup [role="status"]').textContent();
          throw new Error('Backup did not finish: '+status,{cause:error});
        });
        await page.screenshot({path:join(output,'09-backup.png')});
        const [download]=await Promise.all([page.waitForEvent('download'),backupLink.click()]);
        const downloaded=await download.path();
        const bundle=unzipSync(readFileSync(downloaded));
        const entries=Object.entries(bundle),archiveId=entries[0][0].split('/')[0];
        assert.ok(entries.length>=6&&entries.every(([name,bytes])=>name.endsWith('.ae1')&&!!JSON.parse(Buffer.from(bytes).toString()).ciphertext));
        const phoneFolder=join(temporary,'phone-backup');
        mkdirSync(join(phoneFolder,archiveId),{recursive:true});
        for(const [name,bytes] of entries) writeFileSync(join(phoneFolder,name),bytes);
        const databaseFile=join(temporary,'phone-backup.sqlite');
        const phoneRestore=execFileSync(process.execPath,['scripts/restore-segments.ts',phoneFolder,archiveId,productKeys,databaseFile],{encoding:'utf8'});
        assert.equal(JSON.parse(phoneRestore).events,8);
        const {DatabaseSync}=await import('node:sqlite');
        const restoredPhone=new DatabaseSync(databaseFile);
        assert.equal(restoredPhone.prepare('SELECT units FROM ledger_total WHERE account=?').get(byName['Daily account']).units,'155154');
        assert.equal(restoredPhone.prepare('SELECT count(*) AS total FROM ledger_original').get().total,5);
        restoredPhone.close();
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth),0);
        const desktop=await browser.newPage({viewport:{width:1440,height:900},extraHTTPHeaders:headers(),locale:'en-SG',colorScheme:'light'});
        await desktop.goto(host);
        await desktop.locator('.net-number').waitFor();
        await desktop.screenshot({path:join(output,'10-desktop.png')});
        await desktop.close();
        assert.deepEqual(uncaught,[]);
        const beforeReset=await ok(await get7(live,'overview?month=2026-11'));
        const corrupted={...bundle};
        const last=entries.at(-1)[0];
        const envelope=JSON.parse(Buffer.from(corrupted[last]).toString());
        envelope.ciphertext=(envelope.ciphertext[0]==='A'?'B':'A')+envelope.ciphertext.slice(1);
        corrupted[last]=Buffer.from(JSON.stringify(envelope));
        const corrupt=zipSync(corrupted,{level:0});
        for(const broken of [corrupt,zipSync(Object.fromEntries(entries.filter((_,index)=>index!==entries.length-2)),{level:0})]) {
          assert.deepEqual(await ok(await write7(live,'restore/verify',0,broken,'POST','application/zip'),422),
            {error:'invalid_verification_backup'});
        }
        assert.equal((await r7(live,'data/reset',{method:'POST'})).status,401);
        const staleIdentity=await token(firstKeys.privateKey,{iat:Math.floor(Date.now()/1000)-3600});
        assert.deepEqual(await ok(await r7(live,'data/identity',{headers:headers(staleIdentity)})),{recent:false});
        const zipField=page.getByLabel('Select an encrypted ZIP to verify');
        await zipField.setInputFiles({name:'broken.zip',mimeType:'application/zip',buffer:Buffer.from(corrupt)});
        await page.locator('#restore-backup').getByRole('alert').filter({hasText:'Recovery failed.'}).waitFor();
        assert.equal(await page.locator('#reset-ledger').getByRole('alert').count(),0);
        assert.equal(await button('Restore backup').isDisabled(),true);
        const [zipChooser]=await Promise.all([page.waitForEvent('filechooser'),zipField.tap()]);
        await zipChooser.setFiles(downloaded);
        await page.locator('#restore-backup').getByRole('status').filter({hasText:'Independent recovery check passed.'}).waitFor();
        assert.equal(await button('Verify recovery').count(),0);
        assert.equal(await page.locator('#reset-ledger').getByRole('status').count(),0);
        await page.getByText(/2 accounts · 8 entries · 5 evidence records · 5 originals/).waitFor();
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),beforeReset);

        await page.getByRole('checkbox',{name:'Back up changes automatically'}).check();
        assert.deepEqual(await ok(await get7(live,'data/preferences')),{automatic:true});
        const scheduledDb=await live.getD1Database('LEDGER'),scheduledBucket=await live.getR2Bucket('PRIVATE_FILES');
        const fileEncryption=new Encryption('file','f1',JSON.stringify({f1:fileKey}));
        const encryptedBackups=new SegmentedArchives(new IncrementalLedger(scheduledDb),scheduledBucket,
          new Encryption('backup','b1',JSON.stringify({b1:backupKey})),new Files(scheduledBucket,fileEncryption,maxUnifiedFileBytes));
        const scheduler=new BackupPreferences(scheduledDb,encryptedBackups);
        await scheduler.scheduled('2026-11-28',false);
        await scheduler.scheduled('2026-11-29',false);
        assert.ok(await scheduledBucket.head('segmented/daily-2026-11-28/2.ae1'));
        assert.equal(await scheduledBucket.head('segmented/daily-2026-11-29/0.ae1'),null);
        await page.getByRole('checkbox',{name:'Back up changes automatically'}).uncheck();
        assert.deepEqual(await ok(await get7(live,'data/preferences')),{automatic:false});
        await button('Show backup history').click();
        await page.getByRole('button',{name:'Preview backup',exact:true}).first().waitFor();

        const recoveryRequired=await ok(await write7(live,'data/prepare',0,{action:'reset',recovery:randomUUID()}),404);
        assert.equal(recoveryRequired.error,'segment_missing');
        assert.equal((await write7(live,'data/reset',0,{permit:'no-confirmation'})).status,422);
        const proof=await ok(await write7(live,'restore/verify',0,readFileSync(downloaded),'POST','application/zip'));
        assert.equal((await write7(live,'data/reset',0,{permit:proof.proof,confirmation:'reset-ledger'})).status,422);

        await button('Reset ledger').click();
        await dialog().getByRole('heading',{name:'Reset ledger?'}).waitFor();
        await dialog().getByText('All accounts, transactions and evidence will be cleared.',{exact:false}).waitFor();
        assert.equal(await dialog().getByRole('status').count(),0);
        await page.screenshot({path:join(output,'12-clear-confirmation.png')});
        await button('Close',dialog()).click();
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),beforeReset);

        const localDb=await live.getD1Database('LEDGER');
        await localDb.prepare("CREATE TRIGGER synthetic_abort_reset BEFORE DELETE ON ledger_event BEGIN SELECT RAISE(ABORT,'synthetic_stop'); END").run();
        await button('Reset ledger').click();
        await button('Confirm ledger reset',dialog()).click();
        await dialog().getByRole('alert').waitFor();
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),beforeReset);
        assert.equal(await localDb.prepare('SELECT count(*) AS n FROM ledger_data_change').first('n'),0);
        await localDb.prepare('DROP TRIGGER synthetic_abort_reset').run();

        const preferences=await page.evaluate(()=>localStorage.getItem('aurum.private.preferences'));
        await button('Confirm ledger reset',dialog()).click();
        await page.getByText('Accounts, transactions, evidence, chart and reports are empty.',{exact:true}).waitFor();
        const emptyView=await ok(await get7(live,'overview?month=2026-11'));
        assert.deepEqual(emptyView,{api:2,revision:beforeReset.revision+1,sequence:0,emptyAfterReset:true,chart:[],balances:[],monthly:[]});
        assert.equal(await page.evaluate(()=>localStorage.getItem('aurum.private.preferences')),preferences);
        assert.equal((await get7(live,'evidence/originals/'+fileId)).status,404);
        assert.equal((await get7(live,'archives/'+archiveId+'/0')).status,200);
        assert.equal((await request(live,'state',{headers:headers()})).status,409);
        await page.screenshot({path:join(output,'13-empty-verified.png')});
        await page.reload();
        await page.getByText('Backup and recovery',{exact:true}).click();
        assert.equal(await button('Recheck empty workspace').count(),0);
        await page.getByLabel('Select an encrypted ZIP to verify').setInputFiles(downloaded);
        await button('Restore backup').click();
        await button('Confirm restore',dialog()).click();
        await page.locator('#restore-backup').getByRole('status').filter({hasText:'Backup restored and verified.'}).waitFor();
        // Start a fresh request window for the independent, nonempty-ledger recovery scenario.
        await localDb.prepare("DELETE FROM throttle WHERE slot LIKE 'read:%' OR slot LIKE 'verify-backup:%'").run();
        const restored=await ok(await get7(live,'overview?month=2026-11'));
        assert.deepEqual(restored.balances,beforeReset.balances);
        assert.equal(restored.sequence,8);
        assert.equal((await get7(live,'evidence/originals/'+fileId)).status,200);
        await page.screenshot({path:join(output,'11-restore.png')});

        // Protect a newer nonempty ledger before overwriting it with the selected older archive.
        const zeroAccount={id:'account/empty-close',currency:'SGD',role:'asset',label:'Synthetic closed account',
          ownership:{registration:[],beneficial:'personal',ppm:1000000,scope:'included',purpose:'cash'}};
        const manual={id:'synthetic-new-manual',kind:'income',posted:date,recordedAt:asOf,sourceKeys:['manual/synthetic-new-manual'],
          postings:[{account:byName['Reserve account'],units:'1100'},{account:'system/SGD/income/income/other',units:'-1100'}]};
        // Reuse an existing income category from the actual chart, rather than depending on an internal ID.
        manual.postings[1].account=restored.chart.find(account=>account.role==='income').id;
        const newVersion=await ok(await write7(live,'commands',restored.revision,{accounts:[zeroAccount],events:[manual]}));
        assert.deepEqual(await ok(await write7(live,'accounts/delete',newVersion.revision,{id:byName['Reserve account']}),409),
          {error:'account_has_balance'});
        const closed=await ok(await write7(live,'accounts/delete',newVersion.revision,{id:zeroAccount.id}));
        const changed=await ok(await write7(live,'transactions/change',closed.revision,{action:'correct',id:manual.id,amount:'1250',
          posted:date,memo:'Synthetic corrected'}));
        const correctedLedger=await ok(await get7(live,'overview?month=2026-11'));
        assert.equal(correctedLedger.chart.find(account=>account.id===zeroAccount.id).profile.archived,true);
        assert.equal(correctedLedger.balances.find(row=>row.account===byName['Reserve account']).units,'22250');
        const correctedEvents=(await ok(await get7(live,'transactions?search=corrected'))).events;
        const correctionId=correctedEvents.find(row=>row.event.revises===manual.id).event.id;
        const deleted=await ok(await write7(live,'transactions/change',changed.revision,{action:'delete',id:correctionId}));
        assert.equal((await ok(await get7(live,'overview?month=2026-11'))).balances.find(row=>row.account===byName['Reserve account']).units,'21000');
        const refreshedEvidence=await ok(await get7(live,'evidence'));
        const pendingImage=refreshedEvidence.evidence.batches.find(batch=>batch.documents.includes(imageHash));
        await ok(await write7(live,'evidence/action',deleted.revision,{action:'delete',id:pendingImage.id}));
        const evidenceAfter=await ok(await get7(live,'evidence'));
        assert.equal(evidenceAfter.evidence.batches.find(batch=>batch.id===pendingImage.id).status,'reversed');
        await page.reload();await page.getByText('Backup and recovery',{exact:true}).click();
        await page.getByLabel('Select an encrypted ZIP to verify').setInputFiles(downloaded);
        await button('Restore backup').click();
        await button('Confirm restore',dialog()).click();
        await page.locator('#restore-backup').getByRole('status').filter({hasText:'Backup restored and verified.'}).waitFor();
        assert.deepEqual((await ok(await get7(live,'overview?month=2026-11'))).balances,beforeReset.balances);
        const audit=(await localDb.prepare('SELECT action,recovery_id FROM ledger_data_change ORDER BY previous_revision').all()).results;
        assert.deepEqual(audit.map(item=>item.action),['reset','restore','restore']);
        assert.ok((await ok(await get7(live,'archives/'+audit.at(-1).recovery_id))).through>8);

        await button('Reset ledger').click();
        await button('Confirm ledger reset',dialog()).click();
        await page.getByText('Accounts, transactions, evidence, chart and reports are empty.',{exact:true}).waitFor();
        assert.equal(await localDb.prepare("SELECT count(*) AS n FROM ledger_data_change WHERE action='reset'").first('n'),2);
        await nav('overview');await button('Add your first account').waitFor();
        assert.equal(await history.count(),0);
        await nav('capture');assert.equal(await page.getByRole('heading',{name:'Statement history'}).count(),0);
        // A complete standard JSON package uses the same authenticated staging path as the UI.
        const privateCheck='tests/fixtures/bank-layout/ocbc-2026-09.pdf';
        const backgroundWrites=[];
        const observeWrite=request=>{if(request.method()!=='GET'&&request.url().includes('/api/')) backgroundWrites.push(request.url());};
        page.on('request',observeWrite);
        await page.getByText('Verify bank PDFs on this device',{exact:true}).click();
        await page.getByLabel('Choose statements for local verification').setInputFiles(privateCheck);
        await page.getByText('Readable bank tables · 1/1',{exact:true}).waitFor();
        await page.getByLabel('Expected printed transaction count').fill('2');
        await page.getByText('Extracted / independently counted · 2/2',{exact:true}).waitFor();
        assert.deepEqual(backgroundWrites,[]);
        page.off('request',observeWrite);
        await page.getByText('Verify bank PDFs on this device',{exact:true}).click();

        const recognitionRequests=[];
        const observeRecognition=request=>recognitionRequests.push(request);
        context.on('request',observeRecognition);
        const importInput=page.getByLabel('Choose files');
        await importInput.setInputFiles('tests/fixtures/round4/receipt.png');
        await page.getByText(/AURUM SYNTHETIC RECEIPT/).waitFor({timeout:60_000});
        await page.getByRole('button',{name:'Save originals',exact:true}).waitFor();
        if(process.env.AURUM_PUBLIC_OCBC) {
          await importInput.setInputFiles(process.env.AURUM_PUBLIC_OCBC);
          await page.getByText(/business growth account/i).first().waitFor({timeout:60_000});
          await page.getByRole('button',{name:'Save originals',exact:true}).waitFor();
        }
        context.off('request',observeRecognition);
        assert.ok(recognitionRequests.some(request=>/\/assets\/ocr-eng-v1\/eng\.traineddata\.gz$/.test(request.url())));
        assert.ok(recognitionRequests.some(request=>/\/assets\/ocr-script-/.test(request.url())));
        assert.ok(recognitionRequests.every(request=>new URL(request.url()).origin===host&&request.method()==='GET'));
        console.log('Local OCR extracted expected screenshot text without transferring the file.');

        const earlierPdf=readFileSync('tests/fixtures/bank-layout/posb-2026-09.pdf');
        const earlierHash=createHash('sha256').update(earlierPdf).digest('hex');
        const beforeSaved=await ok(await get7(live,'overview?month=2026-11'));
        const savedOriginal=await ok(await write7(live,'evidence/stage',beforeSaved.revision,{
          batch:'old-unsupported',mime:'application/pdf',bytes:earlierPdf.toString('base64'),
          document:{id:earlierHash,name:'synthetic-unreadable.pdf',importedAt:asOf,format:'pdf',parser:'none',status:'unsupported'}
        }));
        await ok(await write7(live,'evidence/action',savedOriginal.revision,{action:'confirm',id:'old-unsupported'}));

        const packet='tests/fixtures/exchange/synthetic-aurum-draft-0.1.json';
        const supplemented=JSON.parse(readFileSync(packet,'utf8'));
        supplemented.sources[0].sha256=earlierHash;
        const bytes=Buffer.from(JSON.stringify(supplemented)),packetHash=createHash('sha256').update(bytes).digest('hex');
        const selectedPackage={name:'synthetic-supplemented.json',mimeType:'application/json',buffer:bytes};
        const baseline=await ok(await get7(live,'overview?month=2026-11'));
        assert.equal((await r7(live,'exchange/preview',{method:'POST',body:bytes})).status,401);
        const sendExchange=(path,content=bytes)=>r7(live,'exchange/'+path,{method:'POST',body:content,
          headers:{...headers(),Origin:host,'X-Aurum-Intent':'write','If-Match':`"${baseline.revision}"`,
            'Idempotency-Key':randomUUID(),'Content-Type':'application/json'}});
        const packetPreview=await ok(await sendExchange('preview'));
        assert.equal(packetPreview.accounts.filter(row=>row.created).length,3);
        assert.equal(packetPreview.posted,8);
        assert.equal(packetPreview.sources[0].duplicate,false);
        assert.equal(packetPreview.openingCount,2);
        assert.equal(packetPreview.matchedTransfers,1);
        assert.ok(packetPreview.gaps.some(row=>row.months.includes('2026-10')));
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),baseline);
        const wrongPackage=JSON.parse(bytes);
        wrongPackage.bank_transactions[0].amount=250;
        assert.equal((await sendExchange('preview',Buffer.from(JSON.stringify(wrongPackage)))).status,422);
        await localDb.prepare("CREATE TRIGGER synthetic_stop_packet BEFORE INSERT ON ledger_event BEGIN SELECT RAISE(ABORT,'synthetic_stop'); END").run();
        assert.equal((await sendExchange('confirm')).status,500);
        await localDb.prepare('DROP TRIGGER synthetic_stop_packet').run();
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),baseline);
        assert.equal((await get7(live,'evidence/originals/'+packetHash)).status,404);

        const packageInput=page.getByLabel('Choose files');
        const [packageChooser]=await Promise.all([page.waitForEvent('filechooser'),packageInput.tap()]);
        await packageChooser.setFiles(selectedPackage);
        await page.getByRole('heading',{name:'Review exchange package'}).waitFor();
        await page.getByText(/Coverage gaps.*2026-10/).waitFor();
        await page.screenshot({path:join(output,'14-exchange-preview.png'),fullPage:true});
        await button('Confirm package import').click();
        await page.getByText('Exchange package imported.',{exact:true}).waitFor();
        const packetState=await ok(await get7(live,'overview?month=2026-11'));
        assert.equal(packetState.sequence,10);
        const storedPdf=Buffer.from(await (await get7(live,'evidence/originals/'+earlierHash)).arrayBuffer());
        assert.deepEqual(storedPdf,earlierPdf);
        const values=Object.fromEntries(packetState.balances.map(row=>[row.account,row.units]));
        assert.equal(values['account/exchange/qa-posb'],'22115');
        assert.equal(values['account/exchange/qa-ocbc'],'9500');
        assert.equal(values['account/exchange/qa-tiger'],undefined);
        assert.equal(await (await get7(live,'evidence/originals/'+packetHash)).text(),bytes.toString());
        const activity=await ok(await get7(live,'transactions?account=account%2Fexchange%2Fqa-posb'));
        assert.equal(activity.events.filter(row=>row.event.memo==='Synthetic course fee').length,2);
        assert.equal(activity.events.find(row=>row.event.memo==='Synthetic salary credit').event.dates.activity.instant,'2026-09-03T00:07:22.000Z');
        assert.equal(activity.events.find(row=>row.event.memo==='Synthetic unclear debit').event.dates.activity,undefined);
        const packageEvidence=await ok(await get7(live,'evidence'));
        const slip=packageEvidence.evidence.documents.find(row=>row.payroll);
        assert.equal(slip.payroll.slip.lines[1].workMonth,'2026-08');
        assert.ok(packageEvidence.evidence.links.some(row=>row.document===slip.id));
        const actualReport=await ok(await get7(live,'reports?from=2026-09-01&to=2026-11-20'));
        assert.equal(actualReport.currencies[0].salary,'25000');
        assert.equal(actualReport.currencies[0].income,'25615');
        assert.equal(actualReport.currencies[0].expenses,'5000');
        assert.equal(actualReport.categories.find(row=>row.category==='education').units,'5000');
        assert.equal(actualReport.brokerageSnapshots[0].difference,'0.01');
        const exchangeHistory=await ok(await get7(live,'wealth-history?currency=SGD&range=ALL'));
        assert.ok(exchangeHistory.points.some(point=>point.date==='2026-10-01'&&point.net===null));
        const packetPortfolio=await ok(await get7(live,'portfolio'));
        assert.deepEqual(packetPortfolio.holdings.map(row=>[row.symbol,row.marketValue,row.quantity]),[['US.TEST','2500','2.5']]);
        await packageInput.setInputFiles(selectedPackage);
        await page.getByText('All sources are already in the ledger.').waitFor();
        assert.equal((await ok(await get7(live,'overview?month=2026-11'))).sequence,10);
        const overlapPackage=JSON.parse(bytes);
        overlapPackage.sources[0].sha256=createHash('sha256').update('synthetic-exchange-overlap').digest('hex');
        for(const row of overlapPackage.bank_transactions.filter(row=>row.source_id==='posb-september')) row.id+='-overlap';
        overlapPackage.bank_transactions[1].reported_balance=null;
        const overlapping=Buffer.from(JSON.stringify(overlapPackage));
        const crossSource=await ok(await sendExchange('preview',overlapping));
        assert.equal(crossSource.posted,0);
        assert.equal(crossSource.duplicates,5);
        assert.equal(crossSource.unresolved,1);
        const held=await ok(await write7(live,'exchange/confirm',crossSource.revision,overlapPackage),422);
        assert.equal(held.error,'statement_reconciliation_failed');
        assert.deepEqual(await ok(await get7(live,'overview?month=2026-11')),packetState);
        overlapPackage.bank_transactions[1].reported_balance=JSON.parse(bytes).bank_transactions[1].reported_balance;
        const verifiedOverlap=await ok(await sendExchange('preview',Buffer.from(JSON.stringify(overlapPackage))));
        assert.equal(verifiedOverlap.posted,0);
        assert.equal(verifiedOverlap.duplicates,6);
        const overlapCommit=await ok(await write7(live,'exchange/confirm',verifiedOverlap.revision,overlapPackage));
        assert.equal(overlapCommit.revision,verifiedOverlap.revision+1);
        assert.equal((await ok(await get7(live,'overview?month=2026-11'))).sequence,10);

        const exchangeMark='2026-11-30T15:00:00.000Z';
        await page.clock.setFixedTime(new Date(exchangeMark));
        await page.route('**/api/v2/markets/quotes?*',route=>route.fulfill({json:{connected:true,quotes:[{
          symbol:'US.TEST',name:'Synthetic stock',currency:'USD',date:'2026-11-30',time:exchangeMark,price:'11.00',freshness:'delayed',broker:'tiger'
        }]}}));
        await nav('markets');
        await page.getByText('Tiger statements',{exact:true}).waitFor();
        await page.getByText('SGD 122.12',{exact:true}).waitFor();
        await page.locator('.holding-row summary').click();
        await page.getByText('USD 27.50',{exact:true}).waitFor();
        await page.screenshot({path:join(output,'15-exchange-markets.png'),fullPage:true});
        await page.unroute('**/api/v2/markets/quotes?*');
        await page.clock.setFixedTime(new Date());
        // This scenario starts a fresh rate-limit window in the isolated test database.
        await localDb.prepare("DELETE FROM throttle WHERE slot LIKE 'read:%' OR slot LIKE 'write:%'").run();
        const betterPdf=readFileSync('tests/fixtures/bank-layout/ocbc-2026-10.pdf');
        const {prepareEvidenceFile}=await import('../src/finance/evidence.ts');
        const {digest:betterId,document:betterDocument}=await prepareEvidenceFile(new File([betterPdf],'synthetic-october.pdf'),asOf);
        const earlierState=await ok(await get7(live,'overview?month=2026-11'));
        const rawBody={mime:'application/pdf',bytes:betterPdf.toString('base64')};
        const storedUnparsed=await ok(await write7(live,'evidence/stage',earlierState.revision,{...rawBody,batch:'unparsed-october',
          document:{id:betterId,name:'synthetic-october.pdf',importedAt:asOf,format:'pdf',parser:'none',status:'unsupported'}}));
        const confirmedOriginal=await ok(await write7(live,'evidence/action',storedUnparsed.revision,{action:'confirm',id:'unparsed-october'}));
        const stagedGeometry=await ok(await write7(live,'evidence/stage',confirmedOriginal.revision,{...rawBody,batch:'recognized-october',
          account:'account/exchange/qa-ocbc',document:betterDocument}));
        const confirmation=await write7(live,'evidence/action',stagedGeometry.revision,{action:'confirm',id:'recognized-october'});
        assert.equal(confirmation.status,422);
        assert.equal((await confirmation.json()).error,'statement_reconciliation_failed');
        const afterGeometry=await ok(await get7(live,'overview?month=2026-11'));
        assert.equal(afterGeometry.sequence,earlierState.sequence);
        assert.equal(afterGeometry.balances.find(row=>row.account==='account/exchange/qa-ocbc').units,
          earlierState.balances.find(row=>row.account==='account/exchange/qa-ocbc').units);
        const bankHistory=await ok(await get7(live,'evidence/statements?account=account%2Fexchange%2Fqa-ocbc'));
        assert.equal(bankHistory.find(row=>row.id===betterId).status,null);
        assert.deepEqual(Buffer.from(await (await get7(live,'evidence/originals/'+betterId)).arrayBuffer()),betterPdf);

        const merchant='Synthetic unknown merchant';
        const source=Buffer.from(bankHeader+'\nOCBC,test-review,QA-REVIEW-001,2026-11-21,2026-11-21,,SGD,-3.21,unknown,'+merchant+',,\n');
        const ruleId=createHash('sha256').update(source).digest('hex');
        const stagedRule=await ok(await write7(live,'evidence/stage',afterGeometry.revision,{batch:'rule-review',account:'account/exchange/qa-ocbc',
          mime:'text/csv',bytes:source.toString('base64'),document:{id:ruleId,name:'synthetic-rule.csv',importedAt:asOf,
            format:'csv',status:'parsed',parser:'aurum-bank-v1',
            rows:[{institution:'OCBC',account:'test-review',reference:'QA-REVIEW-001',activity:{date:'2026-11-21'},
              posted:'2026-11-21',currency:'SGD',amount:'-321',type:'unknown',description:merchant}]}}));
        await ok(await write7(live,'evidence/action',stagedRule.revision,{action:'confirm',id:'rule-review'}));
        await nav('capture');
        await page.reload();
        const correction=page.getByText(merchant+' · QA-REVIEW-001',{exact:true}).locator('..');
        await correction.getByLabel('Remember for this description and account').check();
        await correction.getByRole('button',{name:'Classify as expense'}).click();
        await page.getByText('Saved classification rules',{exact:true}).waitFor();
        await page.reload();
        await page.getByText('Saved classification rules',{exact:true}).click();
        const rule=(await ok(await get7(live,'evidence'))).evidence.rules.find(item=>item.description===merchant.toLowerCase());
        assert.equal(rule.action,'expense');
        await page.getByText(rule.description+' · Expense',{exact:true}).click();
        await page.getByText('0 unclassified entries in scope',{exact:true}).waitFor();
        await page.getByRole('button',{name:'Stop using this rule'}).click();
        await page.getByText('Saved classification rules',{exact:true}).waitFor({state:'hidden'});
        const inactive=(await ok(await get7(live,'evidence'))).evidence.rules.find(item=>item.id===rule.id);
        assert.ok(inactive.disabledAt);
        await page.getByText('Previous classifications',{exact:true}).click();
        await page.getByRole('button',{name:'Undo classification'}).click();
        await page.getByText(merchant+' · QA-REVIEW-001',{exact:true}).waitFor();

        // The protected staging origin can serve a local-only workspace without accepting its documents.
        const onDevice=await context.newPage();
        const privateTransfers=[];
        onDevice.on('request',request=>{if(new URL(request.url()).pathname.startsWith('/api/')) privateTransfers.push(request.url());});
        try {
          const staging=new URL(page.url()).origin;
          await onDevice.goto(staging+'/?ledger=local#capture');
          await onDevice.getByLabel('Ledger password',{exact:true}).fill('synthetic staging local password');
          await onDevice.getByLabel('Repeat ledger password').fill('synthetic staging local password');
          await onDevice.getByRole('button',{name:'Create private ledger'}).click();
          await onDevice.getByText('Verify bank PDFs on this device',{exact:true}).click();
          await onDevice.getByLabel('Choose statements for local verification').setInputFiles(original);
          await onDevice.getByText('Readable bank tables · 1/1',{exact:true}).waitFor();
          await onDevice.getByRole('button',{name:'Download redacted diagnostics'}).waitFor();
          assert.deepEqual(privateTransfers,[]);
        } finally {await onDevice.close();}
        await nav('settings');
        await page.getByRole('button',{name:'Sign out',exact:true}).click();
        let logout=false;
        await page.route('**/cdn-cgi/access/logout',async route=>{
          logout=true;await route.fulfill({status:200,contentType:'text/plain',body:'Synthetic Access sign-out'});
        });
        await dialog().getByRole('button',{name:'Sign out',exact:true}).click();
        await page.waitForURL('**/cdn-cgi/access/logout');
        assert.equal(logout,true);
        console.log(JSON.stringify({v08ProductBrowser:browser.version(),sequence:overview.sequence,net:'1761.54',
          periodIncome:'626.40',expenses:'74.86',bankClosing:'1551.54',backupParts:entries.length,documentsRestored:5}));
      } finally {await browser.close();}
    }

  try {
    execFileSync('./node_modules/.bin/esbuild',['tests/cloud-worker.ts','--bundle','--format=esm','--platform=browser','--outfile='+sandbox],{stdio:'pipe'});
    if(process.env.AURUM_PRODUCT_ONLY) {await productFlow();return;}
    migrate('source');
    migrate('source');
    const migrationFolder=join(temporary,'upgrade-migrations');
    const migrationConfig=join(temporary,'upgrade.json');
    mkdirSync(migrationFolder);
    writeFileSync(migrationConfig,JSON.stringify({name:'aurum-local-upgrade',compatibility_date:'2026-11-01',
      d1_databases:[{binding:'LEDGER',database_name:'aurum-local-upgrade',database_id:database,migrations_dir:'upgrade-migrations'}]}));
    const earlier=['0001_private_ledger.sql','0002_incremental_ledger.sql','0003_market_vault.sql','0004_unified_evidence.sql','0005_report_projection.sql'];
    for(const name of earlier) cpSync('migrations/'+name,join(migrationFolder,name));
    migrate('upgrade',migrationConfig);
    const preUpgrade=boot('upgrade');
    const oldDb=await preUpgrade.getD1Database('LEDGER');
    await oldDb.prepare("INSERT INTO ledger_original VALUES (?,'text/csv',100,?,0)").bind('0'.repeat(64),asOf).run();
    await preUpgrade.dispose();running.delete(preUpgrade);
    const sixth='0006_larger_originals.sql';
    cpSync('migrations/'+sixth,join(migrationFolder,sixth));
    migrate('upgrade',migrationConfig);
    const seventh='0007_account_profile.sql';
    cpSync('migrations/'+seventh,join(migrationFolder,seventh));
    migrate('upgrade',migrationConfig);
    const eighth='0008_wealth_history.sql';
    cpSync('migrations/'+eighth,join(migrationFolder,eighth));
    migrate('upgrade',migrationConfig);
    const ninth='0009_test_ledger_reset.sql';
    cpSync('migrations/'+ninth,join(migrationFolder,ninth));
    migrate('upgrade',migrationConfig);
    const tenth='0010_ledger_lifecycle.sql';
    cpSync('migrations/'+tenth,join(migrationFolder,tenth));
    migrate('upgrade',migrationConfig);
    const eleventh='0011_tiger_account.sql';
    cpSync('migrations/'+eleventh,join(migrationFolder,eleventh));
    migrate('upgrade',migrationConfig);
    const broken='0012_failure_test.sql';
    writeFileSync(join(migrationFolder,broken),"DELETE FROM ledger_original;\nINSERT INTO absent_probe_table VALUES (1);");
    const failedMigration=spawnSync(cli,['d1','migrations','apply','LEDGER','--local','--config',migrationConfig,'--persist-to',join(temporary,'upgrade')],{
      env:{...process.env,CI:'true',WRANGLER_SEND_METRICS:'false'},encoding:'utf8'
    });
    assert.notEqual(failedMigration.status,0);
    const upgraded=boot('upgrade');
    const upgradeDb=await upgraded.getD1Database('LEDGER');
    assert.equal(await upgradeDb.prepare('SELECT count(*) AS n FROM ledger_original').first('n'),1);
    assert.deepEqual((await upgradeDb.prepare('SELECT name FROM d1_migrations ORDER BY id').all()).results.map(row=>row.name),[...earlier,sixth,seventh,eighth,ninth,tenth,eleventh]);
    await upgraded.dispose();running.delete(upgraded);
    rmSync(join(migrationFolder,broken));
    migrate('upgrade',migrationConfig);
    let source=boot('source');
    const db=await source.getD1Database('LEDGER');
    assert.equal((await request(source,'state')).status,401);
    assert.equal((await request(source,'state',{headers:{'Cf-Access-Authenticated-User-Email':'synthetic@example.test'}})).status,401);
    assert.equal((await request(source,'files/'+fileId)).status,401);
    assert.equal((await request(source,'state',{method:'PUT',body:'{}'})).status,401);
    for(const claim of [{exp:1},{iat:Math.floor(Date.now()/1000)+86400},{aud:'other'},{iss:'https://aurum-test-1.cloudflareaccess.com'}])
      assert.equal((await request(source,'state',{headers:headers(await token(firstKeys.privateKey,claim))})).status,401);
    assert.equal((await request(source,'state',{headers:headers(await token(forged.privateKey))})).status,401);
    assert.equal((await request(source,'state',{headers:headers(await token(firstKeys.privateKey,{sub:'other-member'}))})).status,403);
    const initial=await read(source);
    assert.equal(initial.revision,0);
    assert.deepEqual(initial.state.accounts,[]);
    assert.equal((await change(source,'migrate',0,{}, {method:'POST',headers:{Origin:'https://other.test'}})).status,403);
    assert.equal((await change(source,'state',0,'not JSON',{type:'application/json'})).status,400);
    const local=await source.ready;
    const tooLarge=await new Promise((resolve,reject)=>{
      const probe=httpRequest(new URL('/api/v1/state',local),{method:'PUT',headers:{
        ...headers(),Host:new URL(host).host,Origin:host,'X-Aurum-Intent':'write','If-Match':'"0"',
        'Idempotency-Key':randomUUID(),'Content-Type':'application/json','Content-Length':1_500_001
      }},response=>{
        resolve(response.statusCode);response.resume();response.on('end',()=>probe.destroy());
      });
      probe.once('error',reject);
      probe.setTimeout(3000,()=>probe.destroy(new Error('Oversize body was not rejected from its headers')));
      probe.flushHeaders();
    });
    assert.equal(tooLarge,413);
    for(const path of ['/','/manifest.webmanifest','/icons.png','/api/v2/evidence/originals/'+fileId,'/api/v2/archives']) {
      assert.equal((await source.dispatchFetch(host+path)).status,401);
    }
    assert.equal((await source.dispatchFetch('https://alias.synthetic.test/',{headers:headers()})).status,403);
    const shell=await source.dispatchFetch(host,{headers:headers()});
    assert.match(shell.headers.get('Content-Security-Policy'),/worker-src 'self'/);
    assert.equal(shell.headers.get('Cache-Control'),'private, no-store');

    const legacy=accountState();
    delete legacy.journal;
    assert.equal((await change(source,'migrate',0,legacy,{method:'POST'})).status,200);
    const ready=(await read(source)).state;
    const left=post(ready,'first',10001),right=post(ready,'competing',875);
    const id=randomUUID();
    const results=await Promise.all([change(source,'state',1,left,{id}),change(source,'state',1,right)]);
    assert.deepEqual(results.map(item=>item.status).sort(),[200,409]);
    const winner=results[0].status===200?left:right;
    assert.deepEqual((await read(source)).state.journal.events,winner.journal.events);
    assert.equal((await change(source,'state',1,results[0].status===200?right:left)).status,409);
    const replayKey=randomUUID();
    const stable=post(winner,'replay',36);
    assert.equal((await change(source,'state',2,stable,{id:replayKey})).status,200);
    assert.deepEqual(await (await change(source,'state',2,stable,{id:replayKey})).json(),{revision:3,replayed:true});
    assert.equal((await change(source,'state',2,winner,{id:replayKey})).status,409);
    assert.equal((await change(source,'state',3,winner)).status,409);
    assert.equal((await change(source,'state',3,{...stable,journal:{...stable.journal,events:stable.journal.events.map(event=>({...event,postings:event.postings.slice(0,1)}))}})).status,422);

    await db.prepare("CREATE TRIGGER synthetic_abort BEFORE INSERT ON posting WHEN NEW.event_id='forced-failure' BEGIN SELECT RAISE(ABORT,'synthetic FK-like fault'); END").run();
    const failed=post(stable,'forced-failure',55);
    const failureKey=randomUUID();
    assert.equal((await change(source,'state',3,failed,{id:failureKey})).status,500);
    assert.equal((await read(source)).revision,3);
    assert.equal(await db.prepare("SELECT count(*) n FROM event WHERE id='forced-failure'").first('n'),0);
    assert.equal(await db.prepare('SELECT count(*) n FROM operation WHERE id=?').bind('/api/v1/state/'+failureKey).first('n'),0);
    await db.prepare('DROP TRIGGER synthetic_abort').run();
    assert.equal((await change(source,'state',3,failed,{id:failureKey})).status,200);

    const evidence={version:1,documents:[{id:fileId,name:'synthetic.pdf',importedAt:asOf,format:'pdf',parser:'none',status:'unsupported'}],
      batches:[{id:'synthetic',at:asOf,documents:[fileId],status:'pending',events:[]}],links:[],decisions:[]};
    const statement=new File([[bankHeader,'POSB,synthetic-bank,SYNTH-1,2026-11-02,2026-11-02,,SGD,1.00,interest,Synthetic interest,,',
      'POSB,synthetic-bank,SYNTH-2,2026-11-03,2026-11-03,,SGD,-0.25,unknown,Synthetic exception,,'].join('\n')],'independent.csv');
    const staged=await stageBatch(evidence,[statement],'independent',asOf,()=>{});
    const confirmed=confirmBatch(failed.journal,staged,'independent',asOf);
    const issue=exceptions(confirmed.book,confirmed.evidence).find(item=>item.row?.reference==='SYNTH-2');
    assert.ok(issue);
    const reviewed=decide(confirmed.book,confirmed.evidence,issue.id,'expense','synthetic-review',asOf);
    assert.ok(reviewed.evidence.links.length>=2);
    const withSource={...failed,journal:reviewed.book,evidence:reviewed.evidence};
    assert.equal((await change(source,'state',4,withSource)).status,200);
    const archived={...withSource,accounts:withSource.accounts.map(account=>({...account,archived:true}))};
    assert.equal((await (await change(source,'state',5,archived)).json()).error,'archive_balance');
    const literal="synthetic ' ; SELECT";
    assert.equal((await change(source,'state',5,post(withSource,literal,77))).status,200);
    assert.equal(await db.prepare('SELECT count(*) n FROM event WHERE id=?').bind(literal).first('n'),1);
    assert.equal((await change(source,'files/'+fileId,5,new Uint8Array([0,1]),{type:'application/pdf'})).status,415);
    assert.equal((await change(source,'files/'+fileId,5,fixture,{type:'application/pdf'})).status,201);
    assert.equal((await change(source,'files/'+fileId,5,fixture,{type:'application/pdf'})).status,201);
    const bucket=await source.getR2Bucket('PRIVATE_FILES');
    const encrypted=await (await bucket.get('files/'+fileId)).text();
    assert.equal(JSON.parse(encrypted).kid,'f1');
    assert.ok(!encrypted.includes('%PDF-'));
    const original=await read(source);
    const exported=await request(source,'backup',{headers:headers()});
    const backup=await exported.text();
    assert.equal(exported.status,200);
    assert.match(exported.headers.get('cache-control'),/no-store/);
    assert.ok(!backup.includes('Synthetic staging'));
    assert.equal(JSON.parse(backup).kid,'b1');
    const archivePath=join(temporary,'portable.ae1'), keyPath=join(temporary,'keys.json'), output=join(temporary,'standalone');
    writeFileSync(archivePath,backup,{mode:0o600});
    writeFileSync(keyPath,JSON.stringify({b1:backupKey}),{mode:0o600});
    execFileSync(process.execPath,['--experimental-transform-types','scripts/recover-archive.ts',archivePath,keyPath,output],{stdio:'pipe'});
    assert.deepEqual(JSON.parse(readFileSync(join(output,'ledger.json'),'utf8')),original.state);
    assert.deepEqual(readFileSync(join(output,'files',fileId)),fixture);
    assert.equal(JSON.parse(readFileSync(join(output,'manifest.json'),'utf8')).revision,original.revision);

    await source.dispose();running.delete(source);
    source=boot('source');
    assert.deepEqual(await read(source),original);
    assert.deepEqual(Buffer.from(await (await request(source,'files/'+fileId,{headers:headers()})).arrayBuffer()),fixture);
    migrate('isolated-restore');
    const recovered=boot('isolated-restore',randomBytes(32).toString('base64'),'f2');
    const spoiled=JSON.parse(backup);
    spoiled.ciphertext=(spoiled.ciphertext[0]==='A'?'B':'A')+spoiled.ciphertext.slice(1);
    assert.equal((await change(recovered,'restore',0,JSON.stringify(spoiled),{method:'POST',type:'application/octet-stream'})).status,422);
    assert.equal((await read(recovered)).revision,0);
    assert.equal((await change(recovered,'restore',0,backup,{method:'POST',type:'application/octet-stream'})).status,200);
    const result=await read(recovered);
    assert.deepEqual(result.state,original.state);
    assert.deepEqual(balancesOn(result.state.journal),balancesOn(original.state.journal));
    assert.deepEqual(balancesOn(result.state.journal,'2026-10-31'),balancesOn(original.state.journal,'2026-10-31'));
    assert.deepEqual(valueOn(result.state.journal,date,'SGD',{quote:()=>undefined}),
      valueOn(original.state.journal,date,'SGD',{quote:()=>undefined}));
    assert.deepEqual(result.state.evidence.decisions,reviewed.evidence.decisions);
    assert.deepEqual(result.state.evidence.links,reviewed.evidence.links);
    assert.equal((await request(recovered,'files/'+fileId)).status,401);
    const restored=await request(recovered,'files/'+fileId,{headers:headers()});
    assert.equal(restored.status,200);
    assert.match(restored.headers.get('cache-control'),/no-store/);
    assert.deepEqual(Buffer.from(await restored.arrayBuffer()),fixture);
    assert.equal((await change(recovered,'restore',1,backup,{method:'POST',type:'application/octet-stream'})).status,409);
    console.log('Workerd/D1 migration, competing writers, rollback/retry, encrypted R2, restart and independently keyed restore passed.');

    // Exercise the unified UI data plane against real local Worker/D1/R2 requests.
    migrate('unified-source');
    const old=boot('unified-source');
    const priorState=emptyState();
    priorState.accounts=[
      {id:'overseas',name:'Synthetic SGD',kind:'bank',currency:'SGD',opening:'120000'},
      {id:'reserve',name:'Synthetic USD',kind:'bank',currency:'USD',opening:'0'}
    ];
    const opening=migrateLegacy(priorState.accounts,[]);
    const [sgd,usd]=[opening.accounts[0],opening.accounts[1]];
    const send=movement({id:'test-send',posted:'2026-11-16',recordedAt:asOf,sourceKeys:['test/send']},'send',sgd,'synthetic-fx',10000n);
    const convert=exchange({id:'test-fx',posted:'2026-11-16',recordedAt:asOf,sourceKeys:['test/fx']},'synthetic-fx','SGD','USD',10000n,7400n,'0.74','synthetic');
    const receive=movement({id:'test-receive',posted:'2026-11-17',recordedAt:asOf,sourceKeys:['test/receive']},'receive',usd,'synthetic-fx',7400n);
    const reserve=append(opening,[...send.accounts,...convert.accounts,...receive.accounts],[...send.events,...convert.events,...receive.events]);
    const pdf=()=>new File([fixture],'synthetic-posb.pdf');
    const priorEvidence=await stageBatch(emptyEvidence(),[pdf()],'old-batch',asOf,()=>{});
    const reconciled=confirmBatch(reserve,priorEvidence,'old-batch',asOf);
    const legacyUnified={...priorState,journal:reconciled.book,evidence:reconciled.evidence,
      snapshots:[{id:'synthetic-oct',date:'2026-10-31',recordedAt:asOf,source:'private-ledger',
        balances:[{account:'overseas',currency:'SGD',kind:'bank',opening:'120000'}],fx:{SGD:'1000000'}}]};
    assert.equal((await change(old,'migrate',0,legacyUnified,{method:'POST'})).status,200);
    assert.equal((await change(old,'files/'+fileId,1,fixture,{type:'application/pdf'})).status,201);
    const oldArchive=await (await request(old,'backup',{headers:headers()})).text();
    assert.equal((await read(old)).state.journal.events.length,reconciled.book.events.length);

    migrate('unified-target');
    const unified=boot('unified-target',randomBytes(32).toString('base64'),'unified-file');
    migrate('no-keys');
    const noKeys=boot('no-keys',undefined,undefined,false,true);
    assert.equal((await get7(noKeys,'overview?month=2026-11')).status,200);
    assert.equal((await r7(noKeys,'readiness',{method:'POST'})).status,401);
    assert.equal((await r7(noKeys,'readiness',{method:'POST',headers:headers()})).status,403);
    assert.deepEqual(await ok(await get7(noKeys,'readiness')),{ledger:true,originals:false,backup:false,
      checks:{r2:[],mode:'head_only',file:'key_id_missing',backup:'key_id_missing',separation:'key_separation_not_tested'}});
    migrate('invalid-keys');
    const invalidKeys=boot('invalid-keys',fileKey,'f1',false,false,{FILE_KEYS:'invalid-synthetic-keyring',BACKUP_KEYS:'invalid-synthetic-keyring'});
    const brokenKeys=await ok(await write7(invalidKeys,'readiness',0,{}));
    assert.deepEqual(brokenKeys.checks,{r2:[],mode:'read_write',file:'keyring_json_invalid',backup:'keyring_json_invalid',separation:'key_separation_not_tested'});
    assert.deepEqual(await ok(await write7(invalidKeys,'evidence/stage',0,{}),503),
      {error:'encryption_unavailable',detail:'keyring_json_invalid'});
    assert.deepEqual(await ok(await write7(invalidKeys,'archives',0,{}),503),
      {error:'backup_unavailable',detail:'keyring_json_invalid'});
    await invalidKeys.dispose();running.delete(invalidKeys);
    const checkedNoKeys=await ok(await write7(noKeys,'readiness',0,{}));
    assert.deepEqual(checkedNoKeys.checks,{r2:[],mode:'read_write',file:'key_id_missing',backup:'key_id_missing',separation:'key_separation_not_tested'});
    await ok(await write7(noKeys,'evidence/stage',0,{}),503).then(body=>assert.equal(body.error,'encryption_unavailable'));
    await ok(await write7(noKeys,'archives',0,{}),503).then(body=>assert.equal(body.error,'backup_unavailable'));
    assert.equal((await (await noKeys.getR2Bucket('PRIVATE_FILES')).list()).objects.length,0);
    const isolatedBucket=await noKeys.getR2Bucket('PRIVATE_FILES');
    const scheduler=new SegmentedArchives(new IncrementalLedger(await noKeys.getD1Database('LEDGER')),isolatedBucket,
      new Encryption('backup','b1',JSON.stringify({b1:backupKey})));
    await scheduler.tick('2026-11-25');
    await scheduler.tick('2026-11-26');
    assert.ok(await isolatedBucket.head('segmented/daily-2026-11-25/0.ae1'));
    assert.equal(await isolatedBucket.head('segmented/daily-2026-11-26/0.ae1'),null);


    const converted=await ok(await write7(unified,'migrate',0,oldArchive,'POST','application/octet-stream'));
    assert.equal(converted.revision,1);
    assert.equal((await r7(unified,'evidence/originals/'+fileId)).status,401);
    assert.equal((await get7(unified,'evidence/originals/'+fileId)).headers.get('cache-control'),'private, no-store');
    assert.deepEqual(Buffer.from(await (await get7(unified,'evidence/originals/'+fileId)).arrayBuffer()),fixture);
    const initial7=await ok(await get7(unified,'overview?month=2026-11'));
    const expected=balancesOn(reconciled.book);
    assert.equal(initial7.sequence,reconciled.book.events.length);
    for(const row of initial7.balances) assert.equal(row.units,String(expected.get(row.account)));
    const snapshots7=await ok(await get7(unified,'snapshots?currency=SGD'));
    assert.equal(snapshots7[0].net,'120000');
    assert.equal((await ok(await get7(unified,'snapshots?currency=USD')))[0].net,null);
    const oldRange=await ok(await get7(unified,'reports?from=2026-10-01&to=2026-11-16'));
    const inTransit=reconciled.book.accounts.find(row=>row.currency==='USD'&&row.role==='transit');
    assert.equal(balancesOn(reconciled.book,'2026-11-16').get(inTransit.id),7400n);
    assert.equal(oldRange.currencies.find(row=>row.currency==='USD').assets,'7400');
    const legacyDb=await unified.getD1Database('LEDGER');
    await legacyDb.batch([
      legacyDb.prepare('UPDATE ledger_report_baseline SET through=?').bind(initial7.sequence),
      legacyDb.prepare('DELETE FROM ledger_report_day')
    ]);
    assert.deepEqual(await ok(await get7(unified,'reports?from=2026-10-01&to=2026-11-16')),oldRange);
    const imported=await ok(await get7(unified,'evidence'));
    assert.deepEqual(imported.evidence.links,legacyUnified.evidence.links);
    assert.equal((await write7(unified,'migrate',1,oldArchive,'POST','application/octet-stream')).status,409);

    const overlapped=readFileSync('tests/fixtures/round4/overlap.csv');
    const csv=new File([overlapped],'overlap.csv');
    const overlap=await stageBatch(emptyEvidence(),[csv],'new-overlap',asOf,()=>{});
    const stage={batch:'new-overlap',mime:'text/csv',bytes:overlapped.toString('base64'),document:overlap.documents[0]};
    assert.equal((await ok(await write7(unified,'evidence/stage',1,stage))).revision,2);
    assert.equal((await write7(unified,'evidence/stage',2,stage)).status,409);
    assert.equal((await ok(await write7(unified,'evidence/action',2,{action:'confirm',id:stage.batch}))).revision,3);
    assert.equal((await ok(await get7(unified,'overview?month=2026-11'))).sequence,initial7.sequence);
    const timedHeader=bankHeader+',activity_time,activity_zone,posted_time,posted_zone,settled_date,settled_time,settled_zone';
    const timed=Buffer.from(timedHeader+'\n'+[
      'POSB','overseas','ROUND7-TIMED','2026-11-19','2026-11-20','','SGD','-15.05','unknown','Synthetic timed expense','','',
      '2026-11-19T07:05:31+08:00','Asia/Singapore','2026-11-20T12:16:58+08:00','Asia/Singapore','2026-11-21','',''
    ].join(',')+'\n'+' '.repeat(3_600_000));
    assert.ok(timed.length>2*1024*1024);
    const typed=await stageBatch(emptyEvidence(),[new File([timed],'timed.csv')],'timed',asOf,()=>{});
    assert.equal(typed.documents.length,1);
    assert.equal((await ok(await write7(unified,'evidence/stage',3,{batch:'timed',mime:'text/csv',bytes:timed.toString('base64'),document:typed.documents[0]}))).revision,4);
    assert.equal((await ok(await write7(unified,'evidence/action',4,{action:'confirm',id:'timed'}))).revision,5);
    const review7=await ok(await get7(unified,'evidence'));
    const unknown=review7.exceptions.find(row=>row.reason==='unknown'&&row.row.reference==='ROUND7-TIMED');
    assert.ok(unknown);
    assert.equal((await ok(await write7(unified,'evidence/action',5,{action:'resolve',id:unknown.id,choice:'expense'}))).revision,6);
    const tradeSearch=await ok(await get7(unified,'transactions?search=ROUND7-TIMED&currency=SGD&account=account%2Foverseas'));
    assert.equal(tradeSearch.events.length,1);
    assert.equal(tradeSearch.events[0].event.dates.activity.instant,'2026-11-19T07:05:31+08:00');
    assert.equal(tradeSearch.events[0].event.dates.booking.instant,'2026-11-20T12:16:58+08:00');
    assert.deepEqual(tradeSearch.events[0].event.dates.settled,{date:'2026-11-21'});
    const report7=await ok(await get7(unified,'reports?from=2026-11-01&to=2026-11-27'));
    assert.equal(report7.currencies.find(row=>row.currency==='SGD').expenses,'3991');

    let currentRevision=6;
    for(const [id,parts] of [
      ['cross-send',['POSB','overseas','R7-X-FROM','2026-11-23','2026-11-23','','SGD','-20.00','transfer','Synthetic cross-account send','reserve','R7-CROSS','0.74','synthetic']],
      ['cross-receive',['Tiger','reserve','R7-X-TO','2026-11-24','2026-11-24','','USD','14.80','transfer','Synthetic cross-account receipt','overseas','R7-CROSS','','']]
    ]) {
      const file=Buffer.from(bankHeader+',fx_rate,fx_source\n'+parts.join(','));
      const parsed=await stageBatch(emptyEvidence(),[new File([file],id+'.csv')],id,asOf,()=>{});
      currentRevision=(await ok(await write7(unified,'evidence/stage',currentRevision,{
        batch:id,mime:'text/csv',document:parsed.documents[0],bytes:file.toString('base64')
      }))).revision;
      currentRevision=(await ok(await write7(unified,'evidence/action',currentRevision,{action:'confirm',id}))).revision;
    }
    const fxSearch=await ok(await get7(unified,'transactions?kind=exchange'));
    assert.equal(fxSearch.events.length,2);
    assert.equal(fxSearch.events[0].event.fx.received,'1480');
    const reportAfterFX=await ok(await get7(unified,'reports?from=2026-11-01&to=2026-11-27'));
    assert.equal(reportAfterFX.currencies.find(row=>row.currency==='SGD').expenses,'3991');
    assert.equal(reportAfterFX.currencies.find(row=>row.currency==='USD').income,'0');

    const archive7=await ok(await write7(unified,'archives',currentRevision,undefined),201);
    migrate('unified-restore');
    const cloned=boot('unified-restore',randomBytes(32).toString('base64'),'restored-file');
    const fileArchiveRoot=join(temporary,'unified-portable');
    mkdirSync(join(fileArchiveRoot,archive7.id),{recursive:true,mode:0o700});
    for(let part=0,revision=0;part<archive7.parts;part++) {
      if(part) await ok(await write7(unified,'archives/'+archive7.id+'/'+part,currentRevision,undefined,'PUT'));
      const raw=await (await get7(unified,'archives/'+archive7.id+'/'+part)).text();
      writeFileSync(join(fileArchiveRoot,archive7.id,part+'.ae1'),raw,{mode:0o600});
      const applied=await ok(await write7(cloned,'restore/'+archive7.id+'/'+part,revision,raw,'PUT','application/octet-stream'));
      revision=applied.revision;
      if(part===0) assert.equal((await get7(cloned,'evidence/originals/'+fileId)).status,409);
    }
    assert.deepEqual((await ok(await get7(cloned,'evidence'))).evidence,(await ok(await get7(unified,'evidence'))).evidence);
    assert.deepEqual((await ok(await get7(cloned,'overview?month=2026-11'))).balances,(await ok(await get7(unified,'overview?month=2026-11'))).balances);
    assert.deepEqual(Buffer.from(await (await get7(cloned,'evidence/originals/'+fileId)).arrayBuffer()),fixture);
    const archivedMeta=await (await cloned.getD1Database('LEDGER')).prepare('SELECT payload FROM ledger_legacy_metadata').first('payload');
    assert.deepEqual(JSON.parse(archivedMeta).snapshots,legacyUnified.snapshots);
    const offline7=join(temporary,'round7-offline.sqlite');
    const restore7=execFileSync(process.execPath,['scripts/restore-segments.ts',fileArchiveRoot,archive7.id,keyPath,offline7],{encoding:'utf8'});
    assert.equal(JSON.parse(restore7).events,(await ok(await get7(unified,'overview?month=2026-11'))).sequence);
    assert.deepEqual(readFileSync(join(offline7+'.originals',fileId)),fixture);
    const syntheticProof=Array.from({length:48},(_,i)=>({
      id:createHash('sha256').update('synthetic-metadata-'+i).digest('hex'),
      name:'Synthetic compressed evidence segment '+i,
      importedAt:asOf,format:'csv',status:'parsed',parser:'aurum-bank-v1',
      rows:Array.from({length:190},(_,n)=>({institution:'POSB',account:'size-fixture',
        reference:'source-'+i+'-'+n,activity:{date},posted:date,currency:'SGD',amount:'-105',type:'expense',description:'合成记账凭证'}))
    }));
    const metadataFixture={...emptyEvidence(),documents:syntheticProof,batches:syntheticProof.map((item,i)=>({
      id:'batch-'+i,at:asOf,status:'pending',documents:[item.id],events:[]
    }))};
    assert.ok(Buffer.byteLength(JSON.stringify(metadataFixture))>1_500_000);
    const packed=await packMetadata(metadataFixture);
    assert.match(packed,/^gzip:/);
    const isolatedLedger=new IncrementalLedger(await noKeys.getD1Database('LEDGER'));
    await (await noKeys.getD1Database('LEDGER')).prepare('UPDATE ledger_evidence SET payload=?').bind(packed).run();
    const metadataArchiveId=randomUUID();
    const metadataStart=await scheduler.start(metadataArchiveId);
    migrate('compressed-metadata-restore');
    const recoveredMetadata=new IncrementalLedger(await boot('compressed-metadata-restore').getD1Database('LEDGER'));
    const metadataRestore=new SegmentedArchives(recoveredMetadata,isolatedBucket,
      new Encryption('backup','b1',JSON.stringify({b1:backupKey})));
    const metadataHeader=await (await scheduler.download(metadataArchiveId,0)).text();
    let metadataRevision=(await metadataRestore.restoreHeader(metadataArchiveId,metadataHeader)).revision;
    for(let part=1;part<metadataStart.parts;part++) {
      await scheduler.writePart(metadataArchiveId,part);
      const raw=await (await scheduler.download(metadataArchiveId,part)).text();
      metadataRevision=(await metadataRestore.restorePart(metadataArchiveId,part,raw,metadataRevision)).revision;
    }
    assert.deepEqual((await isolatedLedger.backupStart()).evidence,metadataFixture);
    assert.deepEqual((await recoveredMetadata.backupStart()).evidence,metadataFixture);
    console.log('Sequential/repeated D1 migrations, failed migration rollback and compressed evidence recovery passed.');
    console.log('Unified V1 migration, historical FX transit, authenticated PDF original, repeat import, timed large CSV, cross-account FX, report and segmented original recovery passed.');

    if(process.env.AURUM_UNIFIED_BROWSER) await productFlow();

    if(process.env.AURUM_CLOUD_BROWSER) {
      migrate('browser');
      const live=boot('browser',fileKey,'f1',true);
      await live.ready;
      const {chromium,webkit}=await import('@playwright/test');
      const browser=process.env.AURUM_WEBKIT
        ? await webkit.launch({executablePath:process.env.WEBKIT_PATH})
        : await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
      try {
        const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
          extraHTTPHeaders:headers(),locale:'en-SG',colorScheme:'light',reducedMotion:'reduce'});
        const page=await context.newPage();
        page.setDefaultTimeout(8000);
        const output=process.env.EVIDENCE_DIR??'test-results/screenshots-private';
        mkdirSync(output,{recursive:true});
        await page.goto(host,{waitUntil:'networkidle'});
        await page.getByRole('button',{name:'Open workspace'}).waitFor();
        await page.screenshot({path:join(output,'00-private-login.png')});
        await page.getByRole('button',{name:'Open workspace'}).click();
        await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
        await page.locator('.top-brand img').evaluate(image=>image.decode());
        assert.equal(await page.locator('.net-number').textContent(),'—');
        assert.equal(await page.evaluate(()=>localStorage.getItem('aurum.v1')),null);
        assert.deepEqual(await page.evaluate(async()=>await caches.keys()),[]);
        await page.screenshot({path:join(output,'01-private-empty-overview.png')});
        assert.equal((await change(live,'migrate',0,legacy,{method:'POST'})).status,200);
        await page.reload();
        await page.getByRole('button',{name:'Open workspace'}).click();
        await page.locator('nav a[href="#capture"]').click();
        const timings=[];
        for(const [type,value] of [['Income','12345.67'],['Expenses','40.00']]) {
          await page.getByRole('button',{name:type,exact:true}).click();
          await page.getByLabel('Amount',{exact:true}).fill(value);
          await page.getByRole('button',{name:'Review entry',exact:true}).click();
          await page.getByRole('dialog').waitFor();
          let release;
          const gate=new Promise(resolve=>{release=resolve;});
          let observed;
          const seen=new Promise(resolve=>{observed=resolve;});
          await page.route('**/api/v1/state',async route=>{
            if(route.request().method()!=='PUT') return route.continue();
            observed();await gate;await route.continue();
          });
          await page.evaluate(()=>{
            window.aurumTestPending=new Promise(resolve=>{
              document.addEventListener('click',()=>{
                const start=performance.now();
                const timer=new MutationObserver(()=>{
                  if(!document.querySelector('dialog [role="status"]')) return;
                  timer.disconnect();
                  resolve(performance.now()-start);
                });
                timer.observe(document.body,{childList:true,subtree:true});
              },{once:true,capture:true});
            });
          });
          await page.getByRole('dialog').getByRole('button',{name:'Confirm and post'}).click();
          await seen;
          await page.getByRole('dialog').getByRole('status').waitFor();
          const pendingMs=+(await page.evaluate(()=>window.aurumTestPending)).toFixed(1);
          await page.screenshot({path:join(output,'02-private-sync-'+type.toLowerCase()+'.png')});
          const start=performance.now();
          release();
          await page.getByText('Entry posted',{exact:false}).first().waitFor();
          timings.push({type,pendingMs,convergenceMs:+(performance.now()-start).toFixed(1)});
          await page.unroute('**/api/v1/state');
        }
        await page.locator('nav a[href="#overview"]').click();
        const net=await page.locator('.net-number').textContent();
        assert.match(net,/12,306/);
        const fresh=await context.newPage();
        await fresh.goto(host);
        await fresh.getByRole('button',{name:'Open workspace'}).click();
        assert.equal(await fresh.locator('.net-number').textContent(),net);
        await page.screenshot({path:join(output,'03-private-confirmed-overview.png')});
        await page.locator('nav a[href="#capture"]').click();
        await page.getByLabel('Amount',{exact:true}).fill('88.00');
        await page.getByRole('button',{name:'Review entry',exact:true}).click();
        const competing=await read(live);
        assert.equal((await change(live,'state',competing.revision,{...competing.state,prefs:{...competing.state.prefs,privacy:true}})).status,200);
        await page.getByRole('dialog').getByRole('button',{name:'Confirm and post'}).click();
        await page.getByRole('dialog').getByRole('alert').filter({hasText:'Another session'}).waitFor();
        await page.screenshot({path:join(output,'06-private-conflict-recovery.png')});
        await page.getByRole('dialog').getByRole('button',{name:'Load latest data'}).click();
        await page.getByRole('dialog').waitFor({state:'hidden'});
        assert.equal((await read(live)).revision,competing.revision+1);
        await page.getByLabel('Choose evidence files').setInputFiles('tests/fixtures/round4/posb-monthly.pdf');
        await page.getByText('Ready for confirmation',{exact:true}).waitFor();
        const pdf=page.locator('details.evidence-file').filter({hasText:'posb-monthly.pdf'});
        assert.match(await pdf.textContent(),/Parsed/);
        await page.waitForResponse(response=>response.url().endsWith('/files/'+fileId)&&response.request().method()==='PUT'
          && response.status()===201,{timeout:3000}).catch(async()=>{
          assert.equal((await request(live,'files/'+fileId,{headers:headers()})).status,200);
        });
        await page.screenshot({path:join(output,'04-private-evidence-preview.png')});
        await context.setOffline(true);
        await page.getByText(/offline.*server confirmation/i).waitFor();
        await page.screenshot({path:join(output,'05-private-offline.png')});
        await context.setOffline(false);
        const current=await read(live);
        const hostile='<img src=x onerror=alert(1)>';
        const xss={...current.state,accounts:current.state.accounts.map(account=>({...account,name:hostile}))};
        assert.equal((await change(live,'state',current.revision,xss)).status,200);
        await page.reload();
        await page.getByRole('button',{name:'Open workspace'}).click();
        await page.locator('nav a[href="#assets"]').click();
        await page.getByText(hostile,{exact:true}).waitFor();
        assert.equal(await page.locator('.asset-groups img[src="x"]').count(),0);
        console.log(JSON.stringify({browser:browser.version(),viewport:'390×844',timings}));
      } finally {await browser.close();}
    }
  } finally {
    await Promise.all([...running].map(runtime=>runtime.dispose()));
    rmSync(temporary,{force:true,recursive:true});
  }
});
