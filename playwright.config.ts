import {defineConfig} from '@playwright/test';

export default defineConfig({
  testDir:'./tests',
  testMatch:'*.spec.ts',
  fullyParallel:true,
  workers:2,
  use:{
    baseURL:'http://localhost:3000',
    launchOptions:process.env.CHROMIUM_PATH ? {executablePath:process.env.CHROMIUM_PATH} : undefined,
    trace:'retain-on-failure',
    locale:'en-SG'
  },
  projects:[
    {name:'desktop',use:{viewport:{width:1440,height:1000}}},
    {name:'iphone',use:{viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true}},
    ...(process.env.AURUM_WEBKIT ? [{
      name:'webkit-iphone',
      use:{browserName:'webkit' as const,viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:true,hasTouch:true,
        launchOptions:process.env.WEBKIT_PATH ? {executablePath:process.env.WEBKIT_PATH} : {}}
    }] : [])
  ],
  webServer:{command:'npm run preview -- --host 0.0.0.0 --port 3000 --strictPort',url:'http://localhost:3000',reuseExistingServer:!process.env.CI}
});
