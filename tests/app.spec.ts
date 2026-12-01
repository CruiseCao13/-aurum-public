import {expect,test,type Page} from '@playwright/test';

async function enter(page: Page) {
  await page.goto('/');
  await page.getByRole('button',{name:'Enter demo'}).click();
  await expect(page.getByRole('heading',{name:'Overview',exact:true})).toBeVisible();
}
const go = (page: Page, name: string) => page.getByRole('navigation').getByRole('link',{name,exact:true}).click();

test('navigation, chart drill-down, keyboard and privacy', async ({page}) => {
  const errors: string[] = [];
  page.on('pageerror',error => errors.push(error.message));
  await enter(page);
  await expect(page.locator('.net-number')).toHaveText(/SGD\s+132,460/);
  await page.getByRole('button',{name:'View trend details'}).click();
  const chart = page.getByRole('dialog');
  await chart.getByRole('button',{name:'1Y'}).click();
  const slider = chart.getByRole('slider');
  await slider.focus();
  await slider.press('ArrowLeft');
  await expect(slider).not.toHaveValue('0');
  await chart.getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'Hide balances'}).click();
  await expect(page.locator('.net-number')).toHaveText('••••');
  await expect(page.locator('.chart svg')).toHaveCount(0);
  await go(page,'Markets');
  await expect(page.getByText('No market connection')).toBeVisible();
  await expect(page.getByText(/18,600/)).toHaveCount(0);
  await go(page,'Settings');
  await page.getByRole('button',{name:'Exit demo'}).click();
  await expect(page.getByRole('button',{name:'Enter demo'})).toBeVisible();
  expect(errors).toEqual([]);
});

test('persisted locale, currency and system theme work across reload', async ({page}) => {
  await enter(page);
  await go(page,'Settings');
  await page.getByLabel('Theme',{exact:true}).selectOption('aurum');
  await page.getByLabel('Base currency').selectOption('USD');
  await page.getByLabel('Language').selectOption('zh');
  await expect(page.getByRole('heading',{name:'设置',exact:true})).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme','aurum');
  await expect(page.getByLabel('基准币种')).toHaveValue('USD');
  await go(page,'总览');
  await expect(page.locator('.net-number')).toHaveText(/USD\s+98,851/);
  await go(page,'设置');
  await page.getByLabel('主题',{exact:true}).selectOption('system');
  await page.emulateMedia({colorScheme:'dark'});
  await expect(page.locator('html')).toHaveCSS('color-scheme','dark');
});

test('account create, edit, search and archive persist', async ({page}) => {
  await enter(page);
  await go(page,'Assets');
  await page.getByRole('button',{name:'Add account'}).click();
  await page.getByLabel('Account name').fill('Synthetic wallet');
  await page.getByLabel('Account type').last().selectOption('cash');
  await page.getByLabel('Opening balance').fill('21.15');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('21.15');
  await page.getByRole('button',{name:'Edit account'}).click();
  await page.getByLabel('Account name').fill('Renamed synthetic wallet');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  await page.getByRole('button',{name:'Close'}).click();
  await page.reload();
  await page.getByRole('textbox',{name:'Search accounts'}).fill('Renamed');
  await page.getByRole('button',{name:/Renamed synthetic wallet/}).click();
  await page.getByRole('button',{name:'Archive account'}).click();
  await page.getByRole('button',{name:'Archive account'}).click();
  await expect(page.getByText('No matching accounts')).toBeVisible();
  await expect(page.getByText(/Account archived/)).toBeVisible();
});

test('capture preview, accounting, duplicate guard and undo', async ({page}) => {
  await enter(page);
  await go(page,'Capture');
  await page.getByLabel('Account',{exact:true}).selectOption('everyday');
  await page.getByLabel('Amount').fill('1.001');
  await page.getByRole('button',{name:'Review entry'}).click();
  await expect(page.getByRole('alert')).toContainText('two decimal places');
  await page.getByLabel('Amount').fill('123.45');
  await page.getByLabel('Note').fill('Synthetic extra income');
  await page.getByRole('button',{name:'Review entry'}).click();
  const review = page.getByRole('dialog');
  await expect(review).toContainText('123.45');
  await review.getByRole('button',{name:'Confirm and post'}).click();
  await expect(page.getByRole('status').filter({hasText:'Entry posted'})).toBeVisible();
  await page.getByRole('button',{name:'Review entry'}).click();
  await expect(page.getByRole('alert')).toContainText('matching entry');
  await page.getByRole('button',{name:'Undo',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Entry reversed'})).toBeVisible();
  await go(page,'Overview');
  await expect(page.locator('.net-number')).toHaveText(/SGD\s+132,460/);
});

test('PWA caches the production shell for offline reload', async ({page,context}) => {
  await enter(page);
  await page.evaluate(async () => {await navigator.serviceWorker.ready;});
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('status').filter({hasText:'Offline'})).toBeVisible();
  await go(page,'Assets');
  await expect(page.getByRole('button',{name:/Everyday account/})).toBeVisible();
});

test('corrupt data is reported and preserved', async ({page}) => {
  await page.addInitScript(() => localStorage.setItem('aurum.v1','{corrupt'));
  await enter(page);
  await expect(page.getByRole('alert')).toContainText('could not be read');
  await page.getByRole('button',{name:'Hide balances'}).click();
  expect(await page.evaluate(() => localStorage.getItem('aurum.v1'))).toBe('{corrupt');
});

test('partial receivable repayment moves value to cash and keeps net worth steady', async ({page}) => {
  await enter(page);
  await go(page,'Capture');
  await page.getByLabel('Entry type').selectOption('repayment');
  await page.getByLabel('Account',{exact:true}).selectOption('receivable');
  await page.getByLabel('Destination account').selectOption('everyday');
  await page.getByLabel('Amount').fill('100.00');
  await page.getByRole('button',{name:'Review entry'}).click();
  await expect(page.getByRole('dialog').getByText(/100\.00/)).toHaveCount(2);
  await page.getByRole('button',{name:'Confirm and post'}).click();
  await go(page,'Overview');
  await expect(page.locator('.net-number')).toHaveText(/SGD\s+132,460/);
  await expect(page.locator('.hero-side')).toContainText(/SGD\s+72,570/);
  await go(page,'Assets');
  await expect(page.getByRole('button',{name:/Shared trip reimbursement/})).toContainText(/1,720\.00/);
});

test('narrow and tablet layouts reflow at increased font size', async ({page}) => {
  await enter(page);
  for (const width of [320,768]) {
    await page.setViewportSize({width,height:900});
    await page.addStyleTag({content:'html { font-size: 125% !important; }'});
    for (const name of ['Overview','Assets','Capture','Markets','Settings']) {
      await go(page,name);
      await expect(page.getByRole('heading',{name,exact:true})).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width+1);
    }
  }
});

test('category, CSV review and duplicate detection are local and reversible across reload', async ({page}) => {
  await enter(page);
  await go(page,'Capture');
  await page.getByLabel('Category').selectOption('overtime');
  await expect(page.getByLabel('Category')).toHaveValue('overtime');
  const buffer = Buffer.from('date,account_id,type,amount,note,category\n2026-11-25,everyday,income,25.75,CSV synthetic overtime,overtime\n2026-11-25,everyday,expense,4.25,CSV synthetic commute,transport');
  const file = {name:'synthetic.csv',mimeType:'text/csv',buffer};
  await page.getByLabel('Choose CSV').setInputFiles(file);
  const review = page.getByRole('dialog');
  await expect(review).toContainText('Overtime');
  await expect(review).toContainText('25.75');
  await review.getByRole('button',{name:'Confirm and post'}).click();
  await page.reload();
  await page.getByLabel('Choose CSV').setInputFiles(file);
  await expect(page.getByRole('alert')).toContainText('matching entry');
  await page.getByRole('button',{name:'Undo latest posting'}).click();
  await page.getByLabel('Choose CSV').setInputFiles(file);
  await expect(review).toBeVisible();
  await review.getByRole('button',{name:'Cancel',exact:true}).click();
  await go(page,'Overview');
  await expect(page.locator('.net-number')).toHaveText(/SGD\s+132,460/);
});

test('dated balance entry and snapshot survive backup export and confirmed recovery', async ({page}) => {
  await enter(page);
  await go(page,'Assets');
  await page.getByRole('button',{name:/Everyday account/}).click();
  await page.getByRole('button',{name:'Update balance'}).click();
  await page.getByLabel('New balance').fill('30000');
  await page.getByRole('button',{name:'Review entry'}).click();
  await expect(page.getByRole('dialog')).toContainText('30,000.00');
  await page.getByRole('button',{name:'Confirm and post'}).click();
  await go(page,'Assets');
  await page.getByRole('button',{name:'Save snapshot'}).click();
  await page.getByRole('button',{name:/Everyday account/}).click();
  await expect(page.getByRole('dialog')).toContainText('Balance snapshots');
  await page.getByRole('button',{name:'Close'}).click();
  await go(page,'Settings');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button',{name:/Export demo data/}).click();
  const download = await downloadPromise;
  const backup = await download.path();
  expect(backup).toBeTruthy();
  await page.getByLabel('Base currency').selectOption('USD');
  await page.getByLabel('Restore demo backup').setInputFiles(backup!);
  await page.getByRole('dialog').getByRole('button',{name:'Replace and restore'}).click();
  await expect(page.getByRole('status').filter({hasText:'Backup restored'})).toHaveText('Backup restored');
  await expect(page.getByLabel('Base currency')).toHaveValue('SGD');
  await page.reload();
  await go(page,'Assets');
  await expect(page.getByRole('button',{name:/Everyday account/})).toContainText('30,000.00');
});

test('brand icon and standalone manifest load, and long records stay accessible', async ({page,request}) => {
  await enter(page);
  const manifest = await (await request.get('/manifest.webmanifest')).json();
  expect(manifest.name).toBe('Aurum');
  expect(manifest.display).toBe('standalone');
  await expect(page.locator('link[rel=apple-touch-icon]')).toHaveAttribute('href','/icon-180.png');
  expect((await request.get('/icon-180.png')).ok()).toBeTruthy();
  await page.setViewportSize({width:320,height:680});
  await page.addStyleTag({content:'html {font-size:125% !important;}'});
  await go(page,'Assets');
  await page.getByRole('button',{name:'Add account'}).click();
  await page.getByLabel('Account name').fill('跨境长期资产配置备用账户用于压力测试的长账户名称');
  await page.getByLabel('Opening balance').fill('9999999999.99');
  await page.getByRole('button',{name:'Save',exact:true}).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('9,999,999,999.99');
  await dialog.getByRole('button',{name:'Close'}).click();
  await go(page,'Overview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  await go(page,'Settings');
  const save = page.getByRole('button',{name:'Save',exact:true});
  await save.scrollIntoViewIfNeeded();
  await expect(save).toBeInViewport();
  const rect = await save.boundingBox();
  const nav = await page.getByRole('navigation').boundingBox();
  expect(rect!.y + rect!.height).toBeLessThan(nav!.y);
});

test('chart pointer scrubbing moves between real points and changes the date', async ({page}) => {
  await enter(page);
  await page.getByRole('button',{name:'3M'}).click();
  const input = page.getByRole('slider');
  await input.scrollIntoViewIfNeeded();
  const rect = (await input.boundingBox())!;
  const y = rect.y+rect.height/2;
  await page.mouse.move(rect.x+4,y);
  await page.mouse.down();
  const initial = await input.getAttribute('aria-valuetext');
  await page.mouse.move(rect.x+rect.width-4,y,{steps:6});
  await page.mouse.up();
  await expect(input).not.toHaveAttribute('aria-valuetext',initial!);
  await expect(page.locator('.chart-meta')).toContainText('Current');
});

test('evidence-first workflow confirms once, opens exceptions, and shows the account statement', async ({page}) => {
  await enter(page);
  await go(page,'Capture');
  await page.getByLabel('Choose evidence files').setInputFiles([
    'tests/fixtures/round3/bank.csv','tests/fixtures/round3/payroll.json','tests/fixtures/round3/balance.json'
  ]);
  await expect(page.getByText('Files processed 3/3')).toBeVisible();
  await expect(page.getByText('Ready for confirmation')).toBeVisible();
  await page.getByRole('button',{name:'Confirm batch',exact:true}).click();
  await expect(page.getByText('Batch confirmed',{exact:true})).toBeVisible();
  await expect(page.getByText('Unidentified transaction',{exact:true})).toBeVisible();
  await go(page,'Overview');
  await expect(page.locator('.net-number')).toHaveText('Pending reconciliation');
  await expect(page.getByText('Insufficient verified history to show a trend.')).toBeVisible();
  await go(page,'Capture');
  await page.getByRole('button',{name:'C · Expense'}).click();
  await expect(page.getByText('No exceptions to review.')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No exceptions to review.')).toBeVisible();
  await page.getByLabel('Choose evidence files').setInputFiles('tests/fixtures/round3/bank.csv');
  await expect(page.getByText('Duplicate file',{exact:false})).toBeVisible();
  await go(page,'Assets');
  await page.getByRole('button',{name:/Savings reserve/}).click();
  const dialogue = page.getByRole('dialog');
  await dialogue.getByText(/Balances verified/).click();
  await expect(dialogue).toContainText('Calculated closing');
  await expect(dialogue).toContainText('45,227.19');
  await dialogue.getByText(/Synthetic reserve transfer/).click();
  await expect(dialogue.getByText(/bank.csv · R5/)).toBeVisible();
  await expect(dialogue.getByText(/Linked event.*2026-10-31/)).toBeVisible();
});

test('Round 4 PDF worker, three-format evidence, anchored history and reload work in the PWA', async ({page},testInfo) => {
  await page.clock.setFixedTime(new Date('2026-12-01T04:00:00Z'));
  await enter(page);
  await go(page,'Capture');
  await page.getByLabel('Choose evidence files').setInputFiles([
    'posb-monthly.pdf','ocbc-wealth.pdf','smrt-payslip.pdf','overlap.csv','receipt.png','receipt-ocr.json'
  ].map(name=>'tests/fixtures/round4/'+name));
  // This batch also loads the on-device OCR engine and its English model.
  await expect(page.getByText('Files processed 6/6')).toBeVisible({timeout:25_000});
  await expect(page.getByText(/AURUM SYNTHETIC RECEIPT/)).toHaveCount(1);
  await expect(page.getByText(/Failed · choose/)).toHaveCount(0);
  // The file results and the detailed document list are both rendered.
  const providerReport=page.locator('details.evidence-file').filter({hasText:'posb-monthly.pdf'});
  await providerReport.locator('summary').click();
  await expect(providerReport.getByText(/P1:R1.*SYN-PUR-1.*1,187.57/)).toBeVisible();
  if (process.env.AURUM_R4_EVIDENCE) {
    await providerReport.scrollIntoViewIfNeeded();
    await page.screenshot({path:process.env.AURUM_R4_EVIDENCE+'/'+testInfo.project.name+'-pdf.png'});
  }
  await page.getByRole('button',{name:'Confirm batch',exact:true}).click();
  await expect(page.getByText('Batch confirmed',{exact:true})).toBeVisible();
  await go(page,'Assets');
  await page.getByRole('button',{name:/Statement sandbox/}).click();
  const dialog=page.getByRole('dialog');
  await dialog.getByText(/Balance discrepancy/).click();
  await dialog.getByRole('button',{name:'Confirm statement opening'}).click();
  await expect(dialog.getByText(/Balances verified/)).toBeVisible();
  await dialog.getByLabel('Balance date').fill('2026-11-02');
  await expect(dialog.getByText(/SGD\s+1,175.14/)).toBeVisible();
  await dialog.getByText(/CARD PURCHASE Depot/).last().click();
  await expect(dialog.getByText(/receipt.png · I1/)).toBeVisible();
  if (process.env.AURUM_R4_EVIDENCE) {
    await dialog.getByText(/receipt.png · I1/).scrollIntoViewIfNeeded();
    await page.screenshot({path:process.env.AURUM_R4_EVIDENCE+'/'+testInfo.project.name+'-history.png'});
  }
  await page.reload();
  await page.getByRole('button',{name:/Statement sandbox/}).click();
  await expect(page.getByRole('dialog').getByText(/Balances verified/)).toBeVisible();
});

test('Round 4 bulk confirmation saves a scoped rule and requires confirmation for its suggestion', async ({page}) => {
  await enter(page);
  await go(page,'Capture');
  const header='institution,account_id,reference,activity_date,posted_date,value_date,currency,amount,type,description,counterparty,transfer_ref';
  const rows=['A1','A2','A3'].map(id=>`POSB,everyday,${id},2026-11-05,2026-11-06,,SGD,-3.25,unknown,Synthetic merchant,,`);
  await page.getByLabel('Choose evidence files').setInputFiles({name:'round4.csv',mimeType:'text/csv',buffer:Buffer.from([header,...rows].join('\n'))});
  await page.getByRole('button',{name:'Confirm batch',exact:true}).click();
  const boxes=page.getByRole('checkbox',{name:'Unidentified transaction'});
  await expect(boxes).toHaveCount(3);
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.getByRole('button',{name:'Confirm selected expenses'}).click();
  await expect(boxes).toHaveCount(1);
  await page.getByText('Review decisions',{exact:true}).click();
  await page.getByRole('button',{name:'Save classification rule'}).first().click();
  await expect(page.getByText('Verified rule suggests:',{exact:false})).toBeVisible();
  await expect(boxes).toHaveCount(1);
  await boxes.check();
  await page.getByRole('button',{name:'Confirm suggested classifications'}).click();
  await expect(page.getByText('No exceptions to review.')).toBeVisible();
});
