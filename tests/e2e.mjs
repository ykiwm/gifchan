// 本物のブラウザでアプリを動かす通しテスト。
// 実行: node tests/e2e.mjs [画像の保存先]   （ffmpeg と playwright が必要）
//
// 試す動画は自分で作る。左上に「何コマ目か」を白黒の四角で刻んであるので、
// できた GIF を ffmpeg で読み戻せば、正しい時刻の絵が取れたかを確かめられる。
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = mkdtempSync(path.join(tmpdir(), 'gifchan-'));
const SHOTS = process.argv[2] ?? TMP;
mkdirSync(SHOTS, { recursive: true });

// ---- 試験用の動画 ----
const W = 640, H = 400, FPS = 60, BITS = 11, CELL = 16;
const NES = ['000000', 'fcfcfc', '3cbcfc', '0058f8', '00a800', 'b8f818', 'f83800', 'fca044', '7c7c7c', 'd800cc', 'f8b800', '503000']
  .map((h) => [...Buffer.from(h, 'hex')]);
function scene(n) {
  const px = Buffer.alloc(W * H * 3);
  const dot = (x, y, c) => { const o = (y * W + x) * 3; px[o] = NES[c][0]; px[o + 1] = NES[c][1]; px[o + 2] = NES[c][2]; };
  const scroll = n >> 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const wx = x + scroll;
    dot(x, y, y >= 336 ? (((wx >> 4) + (y >> 4)) & 1 ? 7 : 11) : y >= 304 ? (wx % 8 < 4 ? 4 : 5) : (wx % 160 > 100 && y > 80 && y < 110 ? 1 : 2));
  }
  const jump = Math.round(Math.abs(Math.sin(n / 20)) * 80);
  for (let y = 0; y < 32; y++) for (let x = 0; x < 24; x++) {
    dot(300 + x, 272 - jump + y, [6, 10, 3, 9][((y >> 3) + (x >> 3)) & 3]);
  }
  for (let b = 0; b < BITS; b++) for (let y = 0; y < CELL; y++) for (let x = 0; x < CELL; x++) dot(b * CELL + x, y, (n >> b) & 1);
  return px;
}
const readBar = (buf, w) => {
  let n = 0;
  for (let b = 0; b < BITS; b++) if (buf[((CELL / 2) * w + b * CELL + CELL / 2) * 3] > 127) n |= 1 << b;
  return n;
};
/** 画面録画をまねて、変化のない間はコマを飛ばす（コマの間隔が不ぞろいになる）。 */
const kept = (n) => !(n > 130 && n < 200) && (n % 7 !== 3) && !(n > 300 && n < 400 && n % 11);
async function makeVideo(name, frames, args, { drop = true, scale = 4 } = {}) {
  const out = path.join(TMP, name);
  const vf = `${drop ? "select='not(between(n,131,199))*not(eq(mod(n,7),3))*not(between(n,301,399)*gt(mod(n,11),0))'," : ''}scale=iw*${scale}:ih*${scale}:flags=neighbor:out_color_matrix=bt709:out_range=tv`;
  const p = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', `${FPS}`, '-i', '-',
    '-vf', vf, '-fps_mode', 'vfr', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv', ...args, out],
  { stdio: ['pipe', 'inherit', 'inherit'] });
  for (let n = 0; n < frames; n++) if (!p.stdin.write(scene(n))) await new Promise((r) => p.stdin.once('drain', r));
  p.stdin.end();
  assert.equal(await new Promise((r) => p.on('close', r)), 0);
  return out;
}

// ---- 配信役 ----
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', webmanifest: 'application/manifest+json' };
const requests = [];
let nextVersion = false;               // true の間は「新しい版の sw.js」を配る
const server = createServer((req, res) => {
  requests.push(`${req.url} ${req.headers.referer ?? ''}`);
  let p = new URL(req.url, 'http://x').pathname.replace(/^\/gifchan\//, '/');
  if (p.endsWith('/')) p += 'index.html';
  try {
    let body = readFileSync(path.join(ROOT, p));
    if (nextVersion && p === '/sw.js') body = String(body).replace(/VERSION = '.*?'/, "VERSION = 'next'");
    res.writeHead(200, { 'content-type': TYPES[p.split('.').pop()] ?? 'text/plain' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => server.listen(0, r));
const URL_ = `http://localhost:${server.address().port}/gifchan/`;

// ---- 道具 ----
const probeGif = (file) => {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=width,height:packet=pts_time,duration_time', '-of', 'json', file]));
  const { width: w, height: h } = j.streams[0];
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 30 });
  const size = w * h * 3;
  return { w, h, frames: j.packets.map((p, i) => ({ time: +p.pts_time, duration: +p.duration_time, px: raw.subarray(i * size, (i + 1) * size) })) };
};
let passed = 0;
// 名前の一部を ONLY に入れると、その試験だけ動かす。試験どうしは独立なので、まとめて並べて動かす
const queue = [];
const check = (name, fn) => { if (name.includes(process.env.ONLY ?? '')) queue.push(() => run(name, fn)); };
const run = async (name, fn) => {
  const t = performance.now();
  try { await fn(); passed++; console.log(`ok   ${name}  (${((performance.now() - t) / 1000).toFixed(1)}s)`); }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}\n     ${e.stack}`); }
};
const sceneIs = (page, s, timeout = 120000) => page.waitForSelector(`main[data-scene=${s}]`, { timeout });

const browser = await chromium.launch();
async function newPage({ width = 800, height = 1280, init } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: true, isMobile: true, acceptDownloads: true });
  const page = await context.newPage();
  page.problems = [];
  page.on('console', (m) => m.type() === 'error' && page.problems.push(m.text()));
  page.on('pageerror', (e) => page.problems.push(String(e)));
  if (init) await page.addInitScript(init);
  await page.goto(URL_);
  return page;
}
const pick = (page, file) => page.setInputFiles('#file', file);
async function save(page, name) {
  const [d] = await Promise.all([page.waitForEvent('download'), page.tap('#save')]);
  const file = path.join(TMP, name);
  await d.saveAs(file);
  return { file, suggested: d.suggestedFilename() };
}
/** GIF の各コマが、その時刻に出ているべき絵かどうか。 */
function assertTimes(gif, frames) {
  const wrong = [];
  for (const f of gif.frames) {
    let want = Math.min(frames - 1, Math.floor(f.time * FPS + 0.05));
    while (!kept(want)) want--;
    const got = readBar(f.px, gif.w);
    if (got !== want) wrong.push(`${f.time}秒: ${want}のはずが${got}`);
  }
  assert.deepEqual(wrong, []);
}
/** 平らな所の色が、元の絵とどれだけ違うか（真ん中の列をふくむ格子で見る）。 */
function colorError(gif) {
  let worst = 0, sum = 0, count = 0, bad = 0;
  for (const f of gif.frames.filter((_, i) => i % 9 === 0)) {
    const want = scene(readBar(f.px, gif.w));
    for (let i = 0; i < want.length; i += 3) {
      const e = Math.max(...[0, 1, 2].map((c) => Math.abs(want[i + c] - f.px[i + c])));
      worst = Math.max(worst, e); sum += e; count++; if (e > 24) bad++;
    }
  }
  return { worst, mean: +(sum / count).toFixed(2), badPercent: +((bad / count) * 100).toFixed(3) };
}

// ---- ここから試験 ----
console.log('動画を作っています…');
const LONG = 750;   // 12.5 秒
const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '16M', '-bf', '0'];
const rec = await makeVideo('Screenrecorder-2026.12.22.mp4', LONG, [...x264, '-g', '600']);
const small = await makeVideo('short.mp4', 120, [...x264, '-g', '60'], { drop: false, scale: 1 });
const vp9 = await makeVideo('vp9.webm', 90, ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '4M'], { drop: false, scale: 2 });
const rotated = path.join(TMP, 'rotated.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-display_rotation', '90', '-i', small, '-c', 'copy', rotated]);
const audio = path.join(TMP, 'audio.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'aac', audio]);
const junk = path.join(TMP, 'junk.mp4');
writeFileSync(junk, Buffer.alloc(5000, 7));
const cut = path.join(TMP, 'cut.mp4');
writeFileSync(cut, readFileSync(rec).subarray(0, readFileSync(rec).length >> 1));

check('録画もどき（2560×1600・間隔不ぞろい・12.5秒）が、正しい時刻のGIFになる', async () => {
  const page = await newPage();
  await page.screenshot({ path: path.join(SHOTS, '1-start.png') });
  await pick(page, rec);
  await sceneIs(page, 'ready');
  assert.equal(await page.isVisible('#long-note'), true);
  assert.match(await page.textContent('#plan-size'), /640 × 400（4分の1）/);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '2-ready.png') });
  // 画面が固まらないか: 変換中、画面の描き直しがどれだけ間延びしたかを測る
  await page.evaluate(() => { window.gap = 0; let l = performance.now(); (function f() { const n = performance.now(); window.gap = Math.max(window.gap, n - l); l = n; requestAnimationFrame(f); })(); });
  const t = Date.now();
  await page.tap('#convert');
  await sceneIs(page, 'working');
  await page.waitForFunction(() => document.getElementById('bar').value > 30);
  await page.screenshot({ path: path.join(SHOTS, '3-working.png') });
  await sceneIs(page, 'done');
  const gap = await page.evaluate(() => window.gap);
  console.log(`     変換 ${(Date.now() - t) / 1000}秒 / 画面の最大の間延び ${gap.toFixed(0)}ミリ秒`);
  assert.ok(gap < 500, `画面が ${gap}ms 止まった`);
  await page.waitForFunction(() => document.getElementById('gif').naturalWidth === 640);
  await page.screenshot({ path: path.join(SHOTS, '4-done.png') });
  const { file, suggested } = await save(page, 'rec.gif');
  assert.equal(suggested, 'Screenrecorder-2026.12.22.gif');
  const gif = probeGif(file);
  assert.deepEqual([gif.w, gif.h], [640, 400]);
  const total = gif.frames.at(-1).time + gif.frames.at(-1).duration;
  assert.ok(Math.abs(total - 10) < 0.011, `長さ ${total}`);
  assertTimes(gif, LONG);
  console.log('     容量', await page.textContent('#gif-bytes'), '/ 色のずれ', colorError(gif));
  assert.ok(readFileSync(file).includes(Buffer.from('NETSCAPE2.0\x03\x01\x00\x00\x00', 'latin1')), '無限ループ');
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

check('控えの方法（<video>）でも、同じ時刻の絵が取れる', async () => {
  const page = await newPage({ init: () => {
    const make = URL.createObjectURL;
    // 裏方だけ WebCodecs が無いことにする
    URL.createObjectURL = (b) => make.call(URL, b.type === 'text/javascript' ? new Blob(['self.VideoDecoder = undefined;', b], { type: b.type }) : b);
  } });
  await pick(page, rec);
  await sceneIs(page, 'ready');
  const t = Date.now();
  await page.tap('#convert');
  await sceneIs(page, 'done', 300000);
  console.log(`     変換 ${(Date.now() - t) / 1000}秒`);
  assertTimes(probeGif((await save(page, 'player.gif')).file), LONG);
  await page.context().close();
});

for (const [name, file, size, flat] of [['短いH.264', small, [640, 400], true], ['VP9のWebM', vp9, [640, 400], true], ['縦に回した録画', rotated, [400, 640], false]]) {
  check(`${name}も変換できる`, async () => {
    const page = await newPage();
    await pick(page, file);
    await sceneIs(page, 'ready');
    assert.equal(await page.isVisible('#long-note'), false);
    await page.tap('#convert');
    await sceneIs(page, 'done');
    const gif = probeGif((await save(page, 'x.gif')).file);
    assert.deepEqual([gif.w, gif.h], size);
    if (flat) gif.frames.forEach((f) => assert.equal(readBar(f.px, gif.w), Math.floor(f.time * FPS + 0.05)));
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

check('「なめらか」と「ディザ」に切り替えても変換できる', async () => {
  const page = await newPage();
  await pick(page, vp9);
  await sceneIs(page, 'ready');
  await page.tap('summary');
  await page.tap('text=なめらか');
  await page.tap('text=点々で色を混ぜ');
  await page.screenshot({ path: path.join(SHOTS, '5-settings.png'), fullPage: true });
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await page.context().close();
});

check('中止するとすぐ戻り、もう一度変換できる', async () => {
  const page = await newPage();
  await pick(page, rec);
  await sceneIs(page, 'ready');
  await page.tap('#convert');
  await page.waitForFunction(() => document.getElementById('bar').value > 5);
  const t = Date.now();
  await page.tap('#cancel');
  await sceneIs(page, 'ready', 1000);
  console.log(`     中止まで ${Date.now() - t}ミリ秒`);
  await page.waitForTimeout(1500);
  assert.equal(await page.getAttribute('main', 'data-scene'), 'ready');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await page.context().close();
});

for (const [name, file, title] of [['こわれたファイル', junk, /開けません/], ['音だけのファイル', audio, /絵が入っていない/], ['途中で切れた録画', cut, /開けません/]]) {
  check(`${name}は、理由と対処を出す`, async () => {
    const page = await newPage();
    await pick(page, file);
    await sceneIs(page, 'problem', 30000);
    const text = await page.textContent('#problem-title');
    console.log(`     「${text}」 ${await page.textContent('#problem-code')}`);
    assert.match(text, title);
    if (file === junk) await page.screenshot({ path: path.join(SHOTS, '6-problem.png') });
    await page.context().close();
  });
}

check('メモリ不足は、理由と対処を出す', async () => {
  const page = await newPage({ init: () => {
    const make = URL.createObjectURL;
    const fake = `const U = Uint32Array; let n = 0; self.Uint32Array = class extends U { constructor(...a) { if (typeof a[0] === 'number' && a[0] > 1e5 && ++n > 5) throw new RangeError('Array buffer allocation failed'); super(...a); } };`;
    URL.createObjectURL = (b) => make.call(URL, b.type === 'text/javascript' ? new Blob([fake, b], { type: b.type }) : b);
  } });
  await pick(page, rec);
  await sceneIs(page, 'ready');
  await page.tap('#convert');
  await sceneIs(page, 'problem');
  assert.match(await page.textContent('#problem-title'), /メモリ/);
  await page.context().close();
});

check('変換中にアプリごと落ちたら、次に開いたとき知らせる', async () => {
  const page = await newPage({ init: () => localStorage.setItem('gifchan-running', '1') });
  await sceneIs(page, 'problem', 3000);
  assert.match(await page.textContent('#problem-title'), /途中で終わった/);
  await page.context().close();
});

check('外部への通信は、画面からも裏方からも止められる', async () => {
  // 別の住所の受け口を用意し、1 件も届かないことを確かめる
  let hits = 0;
  const other = createServer((_, res) => { hits++; res.writeHead(200, { 'access-control-allow-origin': '*' }).end('x'); });
  await new Promise((r) => other.listen(0, r));
  const target = `http://127.0.0.1:${other.address().port}/`;
  const page = await newPage({ init: `(() => {
    const make = URL.createObjectURL;
    const spy = \`const real = self.postMessage.bind(self);
      const tries = Promise.all([
        fetch('${target}').then(() => 'fetch', () => ''),
        new Promise((r) => { const s = new WebSocket('${target.replace('http', 'ws')}'); s.onopen = () => r('ws'); s.onerror = () => r(''); }).catch(() => ''),
        import('${target}a.js').then(() => 'import', () => ''),
      ]);
      self.postMessage = async (m) => { if (m.type === 'done') m.result.leak = (await tries).join(''); real(m); };\\n\`;
    URL.createObjectURL = (b) => make.call(URL, b.type === 'text/javascript' ? new Blob([spy, b], { type: b.type }) : b);
    const P = Worker.prototype, d = Object.getOwnPropertyDescriptor(P, 'onmessage');
    Object.defineProperty(P, 'onmessage', { set(f) { d.set.call(this, (e) => { if (e.data.type === 'done') window.leak = e.data.result.leak; f(e); }); } });
  })()` });
  await pick(page, small);
  await sceneIs(page, 'ready');
  assert.equal(await page.evaluate(() => window.leak), '', '裏方から外へ通信できてしまう');
  const fromPage = await page.evaluate(async (t) => [
    await fetch(t).then(() => 'fetch', () => ''),
    await new Promise((r) => { const i = new Image(); i.onload = i.onerror = () => r(''); i.src = `${t}i.png`; }),
    navigator.sendBeacon(t, 'x') && '',
  ].join(''), target);
  assert.equal(fromPage, '');
  await page.waitForTimeout(300);
  assert.equal(hits, 0, '外の受け口に届いてしまった');
  other.close();
  await page.context().close();
});

check('一度開けば、オフラインでも開いて変換できる', async () => {
  const page = await newPage();
  await page.waitForSelector('#offline:not([hidden])');
  await page.context().setOffline(true);
  const before = requests.length;
  await page.goto(`${URL_}?offline-test`);
  await pick(page, small);
  await sceneIs(page, 'ready');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  assert.deepEqual(requests.slice(before).filter((r) => r.includes('offline-test')), []);
  await page.context().close();
});

check('新しい版が出たら知らせ、押すと切り替わる', async () => {
  const page = await newPage();
  await page.waitForSelector('#offline:not([hidden])');
  assert.equal(await page.isVisible('#update'), false);
  nextVersion = true;
  await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update(); });
  await page.waitForSelector('#update:not([hidden])');
  await Promise.all([page.waitForEvent('load'), page.tap('#update-now')]);
  await page.waitForFunction(async () => (await caches.keys()).join() === 'gifchan-vnext');
  nextVersion = false;
  await page.context().close();
});

check('PWA としてインストールできる条件を満たす', async () => {
  const page = await newPage();
  await page.waitForSelector('#offline:not([hidden])');
  const cdp = await page.context().newCDPSession(page);
  const { errors } = await cdp.send('Page.getAppManifest');
  assert.deepEqual(errors, []);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  // 試験用の窓（シークレット扱い）では必ず出る項目だけは除く
  assert.deepEqual(installabilityErrors.filter((e) => e.errorId !== 'in-incognito'), []);
  await page.context().close();
});

check('横向きでも、主なボタンが画面の中に収まる', async () => {
  const page = await newPage({ width: 1280, height: 800 });
  await pick(page, vp9);
  await sceneIs(page, 'ready');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS, '7-land-ready.png') });
  const inside = async (s) => { const b = await page.locator(s).boundingBox(); assert.ok(b.y + b.height <= 800 && b.x + b.width <= 1280 && b.height >= 48, `${s} ${JSON.stringify(b)}`); };
  await inside('#convert');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await inside('#save');
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, '8-land-done.png') });
  await page.context().close();
});

await queue.shift()?.();             // 1 件目は速さも測るので、ほかと重ねない
await Promise.all([1, 2, 3].map(async () => { while (queue.length) await queue.shift()(); }));
await browser.close();
server.close();
console.log(`${passed} 件が合格`);
