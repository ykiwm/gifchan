// オフライン係（Service Worker）。アプリの部品を端末に保存し、ネットが無くても開けるようにする。
// 共有メニューから渡された動画や GIF も、ここが端末の中で受け止めて画面へ渡す。外へは送らない。
//
// ★ 部品を 1 つでも変えたら VERSION を新しくする（変えないと端末に新しい版が届かない）
const VERSION = '7';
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
  'js/frames.js',
  'js/gif.js',
  'js/messages.js',
  'js/player.js',
  'js/quantize.js',
  'js/shrink.js',
  'js/sizer.js',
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

// ---- 共有された動画や GIF の受け渡し ----
// どちらも 'video' という名札で届く。名札を変えると、古い版をホーム画面に置いたままの端末から受け取れなくなる。
// 保存はせず、画面が取りに来るまでのわずかな間だけ手元に持つ。

const SHARE_PATH = new URL('share-target', self.registration.scope).pathname;
let held = null;                      // { file, taken }

async function receive(request) {
  let file = null;
  try {
    file = (await request.formData()).getAll('video').find((f) => f instanceof File && f.size > 0) ?? null;
  } catch { /* 読めなければ、画面側が「受け取れませんでした」と出す */ }
  held?.taken();
  let taken;
  const done = new Promise((resolve) => { taken = resolve; });
  held = { file, taken };
  // 画面が開くまでに係が眠るとファイルを忘れてしまうので、受け渡しが済むまで（最長 1 分）起きている
  const wait = Promise.race([done, new Promise((resolve) => { setTimeout(resolve, 60000); })]);
  return { response: Response.redirect(new URL('./?shared', self.registration.scope), 303), wait };
}

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
  if (event.data === 'take-shared') {
    event.ports[0].postMessage(held?.file ?? null);
    held?.taken();
    held = null;
  }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (!url.href.startsWith(self.registration.scope)) return;
  if (request.method === 'POST' && url.pathname === SHARE_PATH) {
    const received = receive(request);
    event.waitUntil(received.then((r) => r.wait));
    event.respondWith(received.then((r) => r.response));
    return;
  }
  // このアプリが何かを送ることはない。万一あっても、外へ出さずにここで断る
  if (request.method !== 'GET') return event.respondWith(new Response(null, { status: 405 }));
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const top = request.mode === 'navigate' && /\/(index\.html)?$/.test(url.pathname);
    return (await cache.match(top ? './' : request, { ignoreSearch: true })) ?? fetch(request);
  })());
});
