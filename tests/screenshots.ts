import {mkdir} from 'node:fs/promises';
import {chromium,webkit} from '@playwright/test';
import {join} from 'node:path';

const root = process.env.EVIDENCE_DIR ?? 'test-results/screenshots';
const browser = process.env.AURUM_WEBKIT ?
  await webkit.launch({executablePath:process.env.WEBKIT_PATH}) :
  await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
const base = process.env.AURUM_SCREENSHOT_ORIGIN ?? 'http://localhost:3000';
const names = ['overview','assets','capture','markets','settings'] as const;
const timings: Record<string,number> = {};
try {
  for (const mode of ['desktop','iphone'] as const) {
    const folder = join(root,mode);
    await mkdir(folder,{recursive:true});
    const mobile = mode === 'iphone';
    const page = await browser.newPage({
      viewport:mobile ? {width:390,height:844} : {width:1440,height:1000},
      isMobile:mobile,hasTouch:mobile,locale:'en-SG',colorScheme:'light',reducedMotion:'reduce'
    });
    const screenshot = async (name: string) => {
      await page.evaluate(() => document.fonts.ready);
      const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (width > 1) throw new Error(name+' overflows by '+width+'px');
      await page.screenshot({path:join(folder,name+'.png'),fullPage:true});
    };
    const start = Date.now();
    await page.goto(base);
    await page.getByRole('button',{name:'Enter demo'}).waitFor();
    timings[mode+'ColdLocalMs'] = Date.now()-start;
    await screenshot('01-login-light-en');
    await page.getByRole('button',{name:'Enter demo'}).click();
    await page.getByRole('heading',{name:'Overview',exact:true}).waitFor();
    for (const [index,name] of names.entries()) {
      await page.locator('nav a[href="#'+name+'"]').click();
      await page.locator('nav a[aria-current=page][href="#'+name+'"]').waitFor();
      await screenshot('0'+(index+2)+'-'+name+'-light-en');
    }
    await page.getByLabel('Theme',{exact:true}).selectOption('dark');
    await page.locator('nav a[href="#overview"]').click();
    await page.locator('.net-number').waitFor();
    await screenshot('07-overview-dark-en');
    const navStart = Date.now();
    await page.locator('nav a[href="#assets"]').click();
    await page.getByRole('heading',{name:'Assets',exact:true}).waitFor();
    timings[mode+'LocalNavigationMs'] = Date.now()-navStart;
    await page.locator('nav a[href="#settings"]').click();
    await page.getByLabel('Theme',{exact:true}).selectOption('aurum');
    await page.getByLabel('Base currency').selectOption('CNY');
    await page.getByLabel('Language').selectOption('zh');
    await screenshot('08-settings-aurum-zh');
    await page.locator('nav a[href="#overview"]').click();
    await page.getByRole('heading',{name:'总览',exact:true}).waitFor();
    await screenshot('09-overview-aurum-zh');
    await page.screenshot({path:join(folder,'13-overview-viewport-aurum-zh.png')});
    await page.getByRole('button',{name:'查看走势详情'}).click();
    await page.getByRole('dialog').waitFor();
    await screenshot('10-trend-aurum-zh');
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.locator('nav a[href="#capture"]').click();
    await page.getByLabel('账户',{exact:true}).selectOption('everyday');
    await page.getByLabel('金额',{exact:true}).fill('23.45');
    await page.getByRole('button',{name:'预览记录'}).click();
    await page.getByRole('dialog').waitFor();
    await screenshot('11-review-aurum-zh');
    await page.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByLabel('金额',{exact:true}).fill('0.001');
    await page.getByRole('button',{name:'预览记录'}).click();
    await page.getByRole('alert').waitFor();
    await screenshot('12-invalid-aurum-zh');
    await page.evaluate(async () => {await navigator.serviceWorker.ready;});
    await page.context().setOffline(true);
    await page.reload();
    await page.getByRole('status').waitFor();
    await screenshot('14-offline-aurum-zh');
    await page.close();
  }
  for (const variant of ['meridian','hallmark','bearing']) {
    const folder = join(root,'brands',variant);
    await mkdir(folder,{recursive:true});
    const page = await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,locale:'en-SG',reducedMotion:'reduce'});
    await page.goto(base+'/?brand='+variant+'&surface=home');
    await page.locator('.study-tile img').waitFor();
    await page.screenshot({path:join(folder,'home.png')});
    await page.goto(base+'/?brand='+variant);
    await page.getByRole('button',{name:'Enter demo'}).waitFor();
    await page.locator('.login-card img').evaluate(image => (image as HTMLImageElement).decode());
    await page.screenshot({path:join(folder,'login.png')});
    await page.getByRole('button',{name:'Enter demo'}).click();
    await page.locator('.top-brand img').evaluate(image => (image as HTMLImageElement).decode());
    await page.screenshot({path:join(folder,'navigation.png')});
    await page.close();
  }
  console.log(JSON.stringify({browser:browser.version(),...timings}));
} finally {
  await browser.close();
}
