// オフライン係（Service Worker）。アプリの部品を端末に保存し、ネットが無くても開けるようにする。
// 扱うのはこのアプリ自身のファイルだけ。動画や GIF はここを通らない。
//
// ★ 部品を 1 つでも変えたら VERSION を新しくする（変えないと端末に新しい版が届かない）
const VERSION = '2';
const PREFIX = 'gifchan-';            // 同じ住所にあるほかのアプリの保存物と混ざらないための名札
const CACHE = `${PREFIX}v${VERSION}`;

const FILES = [
  './',
  'manifest.webmanifest',
  'css/style.css',
  'js/app.js',
  'js/convert.js',
  'js/crop.js',
  'js/encode.js',
  'js/gif.js',
  'js/messages.js',
  'js/quantize.js',
  'js/shrink.js',
  'js/stepper.js',
  'js/trim.js',
  'js/worker.js',
  'vendor/mediabunny/mediabunny.min.js',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) =>
    cache.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const top = request.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname);
    return (await cache.match(top ? './' : request, { ignoreSearch: true })) ?? fetch(request);
  })());
});
