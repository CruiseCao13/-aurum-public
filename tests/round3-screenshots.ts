import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium,webkit} from '@playwright/test';

const output = process.env.EVIDENCE_DIR ?? 'test-results/round3';
for (const engine of ['chromium','webkit'] as const) {
  if (engine === 'webkit' && !process.env.AURUM_WEBKIT) continue;
  const folder = join(output,engine);
  await mkdir(folder,{recursive:true});
  const browser = engine === 'chromium' ? await chromium.launch({executablePath:process.env.CHROMIUM_PATH}) :
    await webkit.launch({executablePath:process.env.WEBKIT_PATH});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,
      locale:'zh-SG',colorScheme:'dark',reducedMotion:'reduce'});
    const capture = async (file:string) => {
      await page.evaluate(() => document.fonts.ready);
      if (await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth+1)) {
        throw new Error('Horizontal overflow in '+file);
      }
      await page.screenshot({path:join(folder,file+'.png')});
    };
    await page.goto('http://localhost:3000/');
    await page.getByRole('button',{name:'进入演示'}).click();
    await page.getByRole('link',{name:'录入',exact:true}).click();
    await page.getByLabel('选择凭证文件').setInputFiles([
      'tests/fixtures/round3/bank.csv','tests/fixtures/round3/payroll.json','tests/fixtures/round3/balance.json'
    ]);
    await page.getByRole('button',{name:'确认批次',exact:true}).waitFor();
    await capture('01-batch-preview');
    await page.getByRole('button',{name:'确认批次',exact:true}).click();
    await page.getByRole('heading',{name:/异常中心/}).evaluate(node =>
      window.scrollTo(0,window.scrollY+node.getBoundingClientRect().top-45));
    await page.getByRole('button',{name:'C · 消费'}).waitFor();
    await capture('02-review-inbox');
    await page.getByRole('link',{name:'总览',exact:true}).click();
    await page.getByText('有待对账',{exact:true}).waitFor();
    await capture('03-uncertain-wealth');
    await page.getByRole('link',{name:'资产',exact:true}).click();
    await page.getByRole('button',{name:/储蓄账户/}).click();
    const dialogue = page.getByRole('dialog');
    await dialogue.getByText(/余额一致/).click();
    await dialogue.getByText(/Synthetic reserve transfer/).click();
    await dialogue.getByText(/bank.csv · R5/).waitFor();
    await capture('04-account-reconciliation');
    console.log(engine,browser.version(),'390 × 844','4 screenshots');
  } finally {await browser.close();}
}
