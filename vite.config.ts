import {createHash} from 'node:crypto';
import {defineConfig} from 'vite';
import metadata from './package.json' with {type:'json'};

export default defineConfig({
  build:{sourcemap:false,rollupOptions:{output:{assetFileNames:asset=>{
    if(asset.names.includes('worker.min.js')) return 'assets/ocr-script-[hash][extname]';
    if(asset.names.includes('eng.traineddata.gz')) return 'assets/ocr-eng-v1/eng.traineddata.gz';
    return 'assets/[name]-[hash][extname]';
  }}}},
  define:{__APP_VERSION__: JSON.stringify(metadata.version)},
  plugins: [{
    name: 'aurum-offline-shell',
    transformIndexHtml(html) {
      if (process.env.VITE_AURUM_PRIVATE === 'true') {
        const stripped=html.replace(/<script>\s*try \{[\s\S]+?<\/script>/,'');
        return process.env.VITE_AURUM_INCREMENTAL==='true'?
          stripped.replace('</head>','<meta name="aurum-build" content="incremental-'+metadata.version+'"></head>'):stripped;
      }
    },
    generateBundle(_options, bundle) {
      if (process.env.VITE_AURUM_PRIVATE === 'true') return;
      const files = ['/', '/us-securities.json', '/manifest.webmanifest', '/icon-180.png', '/icon-192.png', '/icon-512.png', '/brand/meridian.png', '/brand/hallmark.png', '/brand/bearing.png', '/statement-template.csv', '/samples/round3-bank.csv', '/samples/round3-payroll.json', '/samples/round3-balance.json', ...Object.keys(bundle).map(file => '/' + file)];
      const shell=files.filter(file=>!/^\/assets\/(?:ocr-|tesseract-)/.test(file));
      const version = createHash('sha256').update('ocr-lazy|'+files.join('|')).digest('hex').slice(0,12);
      this.emitFile({type:'asset', fileName:'sw.js', source:`
const cacheName = 'aurum-shell-${version}';
const files = ${JSON.stringify(files)};
const shell = ${JSON.stringify(shell)};
self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(shell)));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys
    .filter(key => key.startsWith('aurum-shell-') && key !== cacheName)
    .map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/api' || url.pathname.startsWith('/cdn-cgi/')) return;
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.open(cacheName).then(cache => cache.match('/'))));
  } else if (files.includes(url.pathname)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(url.pathname)).then(cached => cached || fetch(event.request)));
  }
});
`});
    }
  }]
});
