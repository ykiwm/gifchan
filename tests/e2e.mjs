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
import { GifWriter } from '../js/gif.js';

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
const SHARE = JSON.parse(readFileSync(path.join(ROOT, 'manifest.webmanifest'))).share_target;
const requests = [];
let nextVersion = false;               // true の間は「新しい版の sw.js」を配る
const server = createServer((req, res) => {
  requests.push(`${req.method} ${req.url} ${req.headers.referer ?? ''}`);
  if (req.url.endsWith('/share-from')) {   // 「共有する側のアプリ」の代わり。Android と同じ形で動画を渡す
    return res.writeHead(200, { 'content-type': 'text/html' }).end(`<form method="post" enctype="multipart/form-data" action="${SHARE.action}"><input type="file" name="${SHARE.params.files[0].name}" multiple><button>共有</button></form>`);
  }
  let p = new URL(req.url, 'http://x').pathname.replace(/^\/gifchan\//, '/');
  if (p.endsWith('/')) p += 'index.html';
  try {
    let body = readFileSync(path.join(ROOT, p));
    if (p === '/js/app.js') body = String(body).replace(/((MAX|FIRST)_SECONDS =) \d+/g, '$1 10').replace(/(MAX_FRAMES =) \d+/, '$1 100');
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
// PART=1/2 のように書くと、全体を 2 つに分けた 1 つ目だけを動かす
const [part, parts] = (process.env.PART ?? '1/1').split('/').map(Number);
let nth = 0;
const check = (name, fn) => {
  if (name.includes(process.env.ONLY ?? '') && nth++ % parts === part - 1) queue.push(() => run(name, fn));
};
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
/** 指 1 本で、部品の真ん中から (dx, dy) だけなぞる。 */
async function swipe(page, selector, dx, dy = 0) {
  await page.locator(selector).scrollIntoViewIfNeeded();
  const b = await page.locator(selector).boundingBox();
  const cdp = page.cdp ??= await page.context().newCDPSession(page);
  const x = b.x + b.width / 2, y = b.y + b.height / 2;
  const send = (type, k) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx * k, y: y + dy * k }] });
  await send('touchStart', 0);
  for (let i = 1; i <= 8; i++) await send('touchMove', i / 8);
  await send('touchEnd');
}
/** 「−／＋」で時刻を合わせる。値は 0.1 秒きざみ。 */
async function trimTo(page, start, end) {
  const go = async (which, target) => {
    for (let i = 0; i < 300; i++) {
      const [m, s] = (await page.textContent(`[data-trim=${which}] output`)).split(':').map(Number);
      const d = Math.round((target - m * 60 - s) * 10);
      if (!d) return;
      await page.evaluate(([w, k]) => { const b = document.querySelectorAll(`[data-trim=${w}] button`)[k > 0 ? 1 : 0]; for (let i = 0; i < Math.abs(k); i++) b.click(); }, [which, d]);
    }
    throw new Error('時刻を合わせられない');
  };
  await go('start', start);
  await go('end', end);
}
const num = async (page, id) => Number(await page.textContent(`#${id} output`));
/** GIF の各コマが、その時刻に出ているべき絵かどうか。 */
function assertTimes(gif, frames, start = 0, speed = 1) {
  const wrong = [];
  for (const f of gif.frames) {
    let want = Math.min(frames - 1, Math.floor((start + f.time * speed) * FPS + 0.05));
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
const LONG = 750;   // 12.5 秒。はじめに選ばれる長さと上限は、試験では 10 秒にして配る
const x264 = ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '16M', '-bf', '0'];
const rec = await makeVideo('Screenrecorder-2026.12.22.mp4', LONG, [...x264, '-g', '600']);
const small = await makeVideo('short.mp4', 120, [...x264, '-g', '60'], { drop: false, scale: 1 });
const vp9 = await makeVideo('vp9.webm', 90, ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '4M'], { drop: false, scale: 2 });
const busy = path.join(TMP, 'busy.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'mandelbrot=s=1280x800:r=30:start_scale=0.4:end_scale=0.05:end_pts=120', '-t', '4', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', '12M', busy]);
const rotated = path.join(TMP, 'rotated.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-display_rotation', '90', '-i', small, '-c', 'copy', rotated]);
const audio = path.join(TMP, 'audio.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=d=1', '-c:a', 'aac', audio]);
const junk = path.join(TMP, 'junk.mp4');
writeFileSync(junk, Buffer.alloc(5000, 7));
// 編集のもとにする GIF。色はちょうどの値、表示時間はまちまち、くり返しは 2 回
const GIF_DELAYS = [7, 30, 10, 3, 100, 12, 12, 12, 5, 9, 11, 13];
async function makeGif(name, frames, delays, plays = 2) {
  const palette = Uint8Array.from(NES.flat());
  const at = new Map(NES.map((c, i) => [c.join(), i]));
  const gif = new GifWriter({ width: W, height: H, palette, transparent: NES.length, plays });
  for (let n = 0; n < frames; n++) {
    const px = scene(n * 6);
    gif.addFrame({ indices: Uint8Array.from({ length: W * H }, (_, i) => at.get(`${px[i * 3]},${px[i * 3 + 1]},${px[i * 3 + 2]}`)), delayCs: delays[n % delays.length] });
  }
  const out = path.join(TMP, name);
  writeFileSync(out, Buffer.from(await gif.finish().arrayBuffer()));
  return out;
}
const anime = await makeGif('anime.gif', 12, GIF_DELAYS);
const longGif = await makeGif('long.gif', 130, [5]);
const instant = await makeGif('instant.gif', 5, [0], 0);          // 表示時間 0 の GIF
const cutGif = path.join(TMP, 'cut.gif');
writeFileSync(cutGif, readFileSync(anime).subarray(0, readFileSync(anime).length * 0.6));
const junkGif = path.join(TMP, 'junk.gif');
writeFileSync(junkGif, Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(3000, 7)]));
const clearGif = path.join(TMP, 'clear.gif');                     // 透明な背景の上を、赤い四角が動く
execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=black@0:s=32x32:r=10:d=0.5,format=rgba', '-f', 'lavfi', '-i', 'color=red:s=8x8:r=10:d=0.5', '-filter_complex', '[0][1]overlay=x=n*4:y=12:format=auto,split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse', clearGif]);
const cut = path.join(TMP, 'cut.mp4');
writeFileSync(cut, readFileSync(rec).subarray(0, readFileSync(rec).length >> 1));

check('録画もどき（2560×1600・間隔不ぞろい・12.5秒）が、正しい時刻のGIFになる', async () => {
  const page = await newPage();
  await page.screenshot({ path: path.join(SHOTS, '1-start.png') });
  await pick(page, rec);
  await sceneIs(page, 'ready');
  assert.equal(await page.isVisible('#long-note'), true);
  assert.match(await page.textContent('#plan-size'), /^640 × 400$/);
  assert.equal(await page.textContent('#size output'), '4分の1');
  assert.equal(await page.textContent('#plan-length'), '10.0秒・100コマ');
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
  await trimTo(page, 2, 5);
  const t = Date.now();
  await page.tap('#convert');
  await sceneIs(page, 'done', 300000);
  console.log(`     変換 ${(Date.now() - t) / 1000}秒`);
  assertTimes(probeGif((await save(page, 'player.gif')).file), LONG, 2);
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
  await page.tap('summary:has-text("画質")');
  await page.tap('text=なめらか');
  await page.tap('text=点々で色を混ぜ');
  await page.screenshot({ path: path.join(SHOTS, '5-settings.png'), fullPage: true });
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await page.context().close();
});

check('時間の切り出し: 指でつまみを動かせて、選んだ所だけがGIFになる', async () => {
  const page = await newPage();
  await pick(page, rec);
  await sceneIs(page, 'ready');
  const clock = async () => [await page.textContent('[data-trim=start] output'), await page.textContent('[data-trim=end] output')];
  assert.deepEqual(await clock(), ['0:00.0', '0:10.0']);
  const { width } = await page.locator('[data-trim=track]').boundingBox();
  const scrolled = () => page.evaluate(() => scrollY);
  assert.ok((await page.locator('#video').boundingBox()).width > 600, '動画が見えていない');
  const y = await scrolled();
  await swipe(page, '[data-trim=end-grip]', width);          // 右端まで: 10 秒を保って始まりがついてくる
  assert.deepEqual(await clock(), ['0:02.5', '0:12.5']);
  await swipe(page, '[data-trim=end-grip]', -width * 0.52);  // 12.5 → 6.0
  await swipe(page, '[data-trim=start-grip]', width * 0.04); // 2.5 → 3.0
  const [a, b] = (await clock()).map((t) => Number(t.split(':')[1]));
  assert.ok(Math.abs(a - 3) <= 0.1 && Math.abs(b - 6) <= 0.1, `${a} ${b}`);
  await swipe(page, '[data-trim=range]', width * 0.08);      // まんなかを動かすと、長さはそのままずれる
  const [c, d] = (await clock()).map((t) => Number(t.split(':')[1]));
  assert.ok(Math.abs(c - a - 1) <= 0.1 && Math.abs((d - c) - (b - a)) < 0.01, `${c} ${d}`);
  assert.equal(await scrolled(), y, '帯をなぞったら画面までスクロールした');
  await page.waitForFunction((t) => Math.abs(document.getElementById('video').currentTime - t) < 0.01, c);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS, '9-trim.png') });
  await page.tap('#convert');
  await sceneIs(page, 'done');
  const gif = probeGif((await save(page, 'trim.gif')).file);
  assert.ok(Math.abs(gif.frames.at(-1).time + gif.frames.at(-1).duration - (d - c)) < 0.011);
  assertTimes(gif, LONG, c);
  await page.context().close();
});

check('再生は、選んだ所だけをくり返す', async () => {
  const page = await newPage();
  await pick(page, small);
  await sceneIs(page, 'ready');
  await trimTo(page, 0.5, 1);
  await page.tap('[data-trim=play]');
  const seen = await page.evaluate(async () => {
    const v = document.getElementById('video'), out = [];
    for (let i = 0; i < 60; i++) { await new Promise((r) => setTimeout(r, 25)); out.push(v.currentTime); }
    return out;
  });
  assert.ok(Math.min(...seen.slice(5)) >= 0.45 && Math.max(...seen) <= 1.1, `${Math.min(...seen)}〜${Math.max(...seen)}`);
  assert.ok(seen.some((t, i) => i && t < seen[i - 1]), 'くり返していない');
  await page.tap('[data-trim=play]');
  assert.equal(await page.evaluate(() => document.getElementById('video').paused), true);
  await page.context().close();
});

for (const [name, width, height] of [['縦', 800, 1280], ['横', 1280, 730]]) {
  check(`範囲の切り抜き（${name}向き）: 指で枠を動かせて、枠の中と同じ絵になる`, async () => {
    const page = await newPage({ width, height });
    await pick(page, small);
    await sceneIs(page, 'ready');
    const stage = await page.locator('#stage').boundingBox();
    assert.ok(Math.abs(stage.width / stage.height - 1.6) < 0.01, JSON.stringify(stage));
    await page.tap('summary:has-text("切り抜き")');
    await page.locator('#crop-reset').scrollIntoViewIfNeeded();
    assert.ok((await page.locator('#stage').boundingBox()).y >= 0, '設定を開くと、動画が画面の外へ出てしまう');
    const read = async () => ({ x: await num(page, 'crop-x'), y: await num(page, 'crop-y'), w: await num(page, 'crop-width'), h: await num(page, 'crop-height') });
    await swipe(page, '[data-grip=nw]', stage.width * 0.25, stage.height * 0.5);
    let b = await read();
    assert.ok(Math.abs(b.x - 160) <= 2 && Math.abs(b.y - 200) <= 2 && b.x + b.w === 640 && b.y + b.h === 400, JSON.stringify(b));
    await swipe(page, '[data-grip=e]', -stage.width * 0.25);
    assert.ok(Math.abs((await read()).w - 320) <= 3);
    await swipe(page, '#crop-frame', -stage.width * 0.05, -stage.height * 0.05);
    const c = await read();
    assert.ok(Math.abs(c.x - 128) <= 3 && Math.abs(c.y - 180) <= 3, JSON.stringify(c));
    await swipe(page, '#crop-frame', stage.width * 2, stage.height * 2);
    b = await read();
    assert.ok(b.x + b.w === 640 && b.y + b.h === 400, '外へはみ出した');
    await page.locator('#crop-x button').first().tap();       // 1 ピクセルだけ左へ
    assert.equal((await read()).x, b.x - 1);
    const hold = await page.locator('#crop-x button').first().boundingBox();
    const touch = (type) => page.cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: hold.x + 20, y: hold.y + 20 }] });
    await touch('touchStart');
    await page.waitForTimeout(900);
    await touch('touchEnd');
    const held = (await read()).x;
    assert.ok(held < b.x - 4, `押し続けても連続で動かない ${held}`);
    await page.waitForTimeout(200);
    assert.equal((await read()).x, held, '離しても止まらない');
    b = await read();
    await page.screenshot({ path: path.join(SHOTS, `10-crop-${width}.png`) });
    assert.equal(await page.textContent('#plan-size'), `${b.w} × ${b.h}`);
    await page.tap('#convert');
    await sceneIs(page, 'done');
    const gif = probeGif((await save(page, `crop${width}.gif`)).file);
    assert.deepEqual([gif.w, gif.h], [b.w, b.h]);
    let bad = 0, count = 0;
    for (const f of gif.frames) {
      const want = scene(Math.floor(f.time * FPS + 0.05));
      for (let y = 0; y < b.h; y += 3) for (let x = 0; x < b.w; x += 3) for (let k = 0; k < 3; k++) {
        count++;
        if (Math.abs(want[((y + b.y) * W + x + b.x) * 3 + k] - f.px[(y * b.w + x) * 3 + k]) > 60) bad++;
      }
    }
    assert.ok(bad / count < 0.02, `ちがう画素 ${(bad / count * 100).toFixed(2)}%`);
    await page.tap('#again');
    assert.deepEqual(await read(), b, '設定にもどると枠が消えた');
    await page.tap('#crop-reset');
    assert.deepEqual(await read(), { x: 0, y: 0, w: 640, h: 400 });
    await page.context().close();
  });
}

check('コマ数・速さ・大きさ・くり返し・フェードを、まとめて変えられる', async () => {
  const page = await newPage();
  await pick(page, rec);
  await sceneIs(page, 'ready');
  await trimTo(page, 4, 6);
  await page.locator('[name=fps][value="20"]').tap();
  await page.locator('[name=speed][value="0.5"]').tap();
  await page.locator('[name=plays][value="2"]').tap();
  await page.locator('#size button').first().tap();           // 4分の1 → 5分の1
  await page.tap('summary:has-text("フェード")');
  await page.tap('text=フェードアウトする');
  await page.locator('[name=fade-color][value=free]').tap();
  await page.fill('#fade-free', '#0058f8');
  await page.locator('#fade-sheets button').last().tap();     // 5 → 6 枚
  assert.equal(await page.textContent('#plan-size'), '512 × 320');
  assert.equal(await page.textContent('#plan-length'), '5.0秒・46コマ');
  await page.screenshot({ path: path.join(SHOTS, '11-fade.png'), fullPage: true });
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await page.waitForFunction(() => document.getElementById('gif').naturalWidth === 512);
  const { file } = await save(page, 'all.gif');
  const gif = probeGif(file);
  assert.deepEqual([gif.w, gif.h], [512, 320]);
  assert.ok(Math.abs(gif.frames.at(-1).time + gif.frames.at(-1).duration - 5) < 0.011);
  const raw = readFileSync(file);
  assert.equal(raw.readUInt16LE(raw.indexOf('NETSCAPE2.0') + 13), 1);
  const end = gif.frames.at(-1).px;
  for (let i = 0; i < end.length; i += 3) assert.deepEqual([end[i], end[i + 1], end[i + 2]], [0, 0x58, 0xf8]);
  const near = (f) => { let s = 0; for (let i = 0; i < f.px.length; i += 3) s += Math.abs(f.px[i]) + Math.abs(f.px[i + 1] - 0x58) + Math.abs(f.px[i + 2] - 0xf8); return s; };
  const steps = gif.frames.slice(-7).map(near);
  assert.ok(steps.every((v, i) => !i || v < steps[i - 1]), `だんだん近づいていない ${steps}`);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

check('絵をためない読み方（大きな設定のとき）でも、まったく同じGIFになる', async () => {
  const make = async (init) => {
    const page = await newPage({ init });
    await pick(page, rec);
    await sceneIs(page, 'ready');
    await trimTo(page, 1, 4);
    await page.tap('#convert');
    await sceneIs(page, 'done');
    const bytes = readFileSync((await save(page, `keep${init ? 1 : 0}.gif`)).file);
    await page.context().close();
    return bytes;
  };
  const [normal, streamed] = await Promise.all([make(), make(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...r) { return post.call(this, m.type === 'convert' ? { ...m, keepLimit: 0 } : m, ...r); };
  })]);
  assert.ok(normal.equals(streamed));
});

async function shareTo(page, files) {
  await page.waitForSelector('#offline:not([hidden])');
  await page.goto(`${URL_}share-from`);
  await page.setInputFiles('input', files);
  await page.tap('button');
}

check('共有メニューから渡された動画を、端末の中だけで受け取って開く', async () => {
  const page = await newPage();
  const before = requests.length;
  await shareTo(page, rec);
  await sceneIs(page, 'ready');
  assert.equal(page.url(), URL_);
  assert.equal(await page.textContent('#plan-size'), '640 × 400');
  await trimTo(page, 0, 1);
  await page.tap('#convert');
  await sceneIs(page, 'done');
  assert.equal((await save(page, 'shared.gif')).suggested, 'Screenrecorder-2026.12.22.gif');
  assert.deepEqual(requests.slice(before).filter((r) => !r.startsWith('GET')), [], '動画がサーバーへ送られた');
  await page.reload();
  assert.equal(await page.getAttribute('main', 'data-scene'), 'start');
  await shareTo(page, small);                                  // 続けて別の動画を共有しても、新しいほうが開く
  await sceneIs(page, 'ready');
  assert.equal(await page.textContent('[data-trim=end] output'), '0:02.0');
  await page.context().close();
});

check('共有メニューから渡されたGIFも、端末の中だけで受け取って開く', async () => {
  assert.deepEqual(SHARE.params.files[0].accept, ['video/*', 'image/gif']);
  const page = await newPage();
  const before = requests.length;
  await shareTo(page, anime);
  await sceneIs(page, 'ready');
  assert.equal(page.url(), URL_);
  assert.equal(await page.textContent('#plan-length'), '2.2秒・12コマ');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  const { file, suggested } = await save(page, 'shared-anime.gif');
  assert.equal(suggested, 'anime-edit.gif');
  assertExact(probeGif(file), [...Array(12).keys()]);
  await shareTo(page, small);                                  // 続けて動画を共有すれば、動画として開く
  await sceneIs(page, 'ready');
  assert.equal(await page.isVisible('#fps'), true);
  assert.deepEqual(requests.slice(before).filter((r) => !r.startsWith('GET')), [], 'GIFがサーバーへ送られた');
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

check('共有を受け取れなかったら、理由と対処を出す', async () => {
  const page = await newPage();
  await page.waitForSelector('#offline:not([hidden])');
  await page.goto(`${URL_}?shared`);
  await sceneIs(page, 'problem', 5000);
  assert.match(await page.textContent('#problem-title'), /共有/);
  assert.equal(await page.isVisible('#retry'), false);
  await page.context().close();
});

for (const [name, width, height] of [['縦', 800, 1150], ['横', 1280, 700]]) {
  check(`コマの編集（${name}向き）: 消す・時間を変える・元にもどすが、GIFに反映される`, async () => {
    const page = await newPage({ width, height });
    await pick(page, small);                                   // 2 秒 → 20 コマ。i コマ目には 6i 番の絵
    await sceneIs(page, 'ready');
    await page.tap('summary:has-text("フェード")');
    await page.tap('text=フェードアウトする');
    await page.tap('#convert');
    await sceneIs(page, 'done');
    await page.tap('#edit');
    await sceneIs(page, 'edit');
    const tile = (n) => page.locator('.tile').nth(n - 1);
    assert.equal(await page.locator('.tile').count(), 20);
    const [first1, second] = [await tile(1).boundingBox(), await tile(4).boundingBox()];
    assert.ok(first1.y === second.y && first1.width > 130, '一覧が横に並んでいない');
    assert.equal(await page.locator('#edit-remove').isDisabled(), true);
    for (const s of ['#edit-apply', '#edit-remove', '#edit-back']) {
      const b = await page.locator(s).boundingBox();
      assert.ok(b.y >= 0 && b.y + b.height <= height && b.height >= 48, `${s} が画面の外 ${JSON.stringify(b)}`);
    }
    await tile(1).tap();
    await page.tap('#edit-remove');
    await page.tap('[name=edit-mode][value=range]');
    await tile(15).tap();
    await tile(20).tap();                                      // 15〜20 を消す（最後のコマも消える）
    assert.match(await page.textContent('#edit-hint'), /^6コマ/);
    await page.tap('#edit-remove');
    await page.tap('[name=edit-mode][value=one]');
    await tile(16).tap();
    await page.tap('#edit-restore');                           // 16 だけもどす
    await tile(3).tap();
    await tile(4).tap();
    await page.tap('#edit-quick [value="50"]');
    await tile(4).tap();
    await page.locator('#edit-time button').last().tap();      // 3 コマ目だけ 0.51 秒
    await tile(4).tap();
    assert.equal(await page.textContent('#edit-time output'), 'まちまち');
    assert.equal(await page.textContent('#edit-summary'), '残り14コマ・2.2秒');
    await page.screenshot({ path: path.join(SHOTS, `12-edit-${width}.png`) });
    const run = async () => { await page.tap('#edit-apply'); await sceneIs(page, 'done'); };
    await run();
    assert.equal(await page.textContent('#gif-length'), '3.1秒・19コマ');
    const gif = probeGif((await save(page, `edit${width}.gif`)).file);
    const want = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16];
    assert.deepEqual(gif.frames.slice(0, 14).map((f) => readBar(f.px, gif.w) / 6 + 1), want);
    assert.deepEqual(gif.frames.map((f) => Math.round(f.duration * 100)), [10, 51, 50, ...Array(11).fill(10), 10, 10, 10, 10, 50]);
    // フェードは、残った最後のコマ（16）から始まる
    const last = gif.frames[13].px, first = gif.frames[14].px;
    for (let i = 0; i < last.length; i += 997) assert.ok(Math.abs(first[i] - last[i] * 0.8) <= 1);

    await page.tap('#again');                                  // 設定にもどっても編集は残る
    assert.match(await page.textContent('#edit-note'), /6コマを消す・2コマの時間を変える/);
    assert.equal(await page.textContent('#plan-length'), '3.1秒・19コマ');
    await page.locator('[name=fps][value="5"]').tap();         // コマの並びが変わると、編集は使われない
    assert.match(await page.textContent('#edit-note'), /使われません/);
    assert.equal(await page.textContent('#plan-length'), '2.9秒・15コマ');
    await page.locator('[name=fps][value="10"]').tap();
    assert.equal(await page.textContent('#plan-length'), '3.1秒・19コマ');
    await page.tap('#convert');
    await sceneIs(page, 'done');
    await page.tap('#edit');
    assert.equal(await page.locator('.tile.removed').count(), 6);
    await page.tap('#edit-all');
    await page.tap('#edit-remove');
    assert.equal(await page.locator('#edit-apply').isDisabled(), true, '全部消しても作り直せてしまう');
    await page.tap('#edit-reset');
    assert.equal(await page.textContent('#edit-summary'), '残り20コマ・2.0秒');
    await run();
    assert.equal(await page.textContent('#gif-length'), '2.9秒・25コマ');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

for (const [name, width, height] of [['縦', 800, 1150], ['横', 1280, 700]]) {
  check(`コマの間引き（${name}向き）: 半分に減らしても長さが変わらず、取り消しもできる`, async () => {
    const page = await newPage({ width, height });
    await pick(page, small);
    await sceneIs(page, 'ready');
    await page.tap('#convert');
    await sceneIs(page, 'done');
    await page.tap('#edit');
    const summary = () => page.textContent('#edit-summary');
    const tile = (n) => page.locator('.tile').nth(n - 1);
    assert.equal(await page.locator('#edit-undo').isDisabled(), true);
    await tile(20).tap();                                      // 先に別の編集をしておく
    await page.tap('#edit-quick [value="50"]');
    await page.locator('#edit-time button').last().tap();
    await tile(20).tap();
    assert.equal(await summary(), '残り20コマ・2.4秒');
    await page.tap('summary:has-text("間引く")');
    await page.waitForTimeout(200);
    await page.locator('#thin-apply').scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SHOTS, `14-thin-${width}.png`) });
    assert.ok((await page.locator('#frames').locator('..').boundingBox()).height > 200, '一覧がつぶれた');
    assert.equal(await page.textContent('#thin-preview'), '全部の20コマ → 10コマ');
    await page.tap('text=消した分の時間を足す');
    await page.tap('#thin-apply');
    assert.equal(await summary(), '残り10コマ・1.0秒');          // 足さなければ短くなる（早送り）
    await page.tap('#edit-undo');
    assert.equal(await summary(), '残り20コマ・2.4秒');          // 間引きだけが取り消され、先の編集は残る
    await page.tap('text=消した分の時間を足す');
    await page.tap('[name=edit-mode][value=range]');
    await tile(1).tap();
    await tile(9).tap();
    await page.locator('#thin-keep button').last().tap();      // 1〜9 だけを「2 残して 1 消す」
    assert.equal(await page.textContent('#thin-preview'), '選んだ9コマ → 6コマ');
    await page.tap('#thin-apply');
    assert.equal(await summary(), '残り17コマ・2.4秒');
    await page.tap('#edit-undo');
    await page.locator('#thin-keep button').first().tap();
    await page.tap('#thin-apply');
    assert.equal(await summary(), '残り10コマ・2.4秒');
    await page.tap('#edit-apply');
    await sceneIs(page, 'done');
    const gif = probeGif((await save(page, `thin${width}.gif`)).file);
    assert.deepEqual(gif.frames.map((f) => readBar(f.px, gif.w) / 6 + 1), [1, 3, 5, 7, 9, 11, 13, 15, 17, 19]);
    assert.deepEqual(gif.frames.map((f) => Math.round(f.duration * 100)), [...Array(9).fill(20), 61]);
    await page.tap('#edit');
    await page.tap('#edit-reset');
    await page.tap('#edit-undo');                              // 「全部取り消す」も取り消せる
    assert.equal(await summary(), '残り10コマ・2.4秒');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

// 本物の録画のように、細かい絵が大きく動いて容量がふくらむ動画でも確かめる
for (const [name, limit] of [['ふつうの設定', null], ['絵の一部だけで測る大きな設定', 2e6]]) {
  check(`編集中の容量の見積もりが、作り直したGIFとほぼ合う（${name}）`, async () => {
    const page = await newPage({ init: limit && `{
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (m, ...r) { return post.call(this, m.type === 'convert' ? { ...m, sizingLimit: ${limit} } : m, ...r); };
    }` });
    const bytes = async (id) => {
      const [, n, unit] = (await page.textContent(id)).match(/([\d.]+) (KB|MB)/);
      return n * (unit === 'MB' ? 1024 : 1);
    };
    const settled = () => page.waitForFunction(() => /約/.test(document.getElementById('edit-size').textContent));
    await pick(page, busy);
    await sceneIs(page, 'ready');
    await page.tap('summary:has-text("フェード")');
    await page.tap('text=フェードアウトする');
    await page.tap('#convert');
    await sceneIs(page, 'done');
    await page.tap('#edit');
    await settled();
    assert.equal(await bytes('#edit-size'), await bytes('#gif-bytes'), '何も変えていないのに違う');
    assert.match(await page.textContent('#edit-size'), /1MBを超えます/);
    await page.tap('summary:has-text("間引く")');
    const errors = [];
    for (let round = 0; round < 3; round++) {                 // 半分 → 4分の1 → さらに一部
      const t = Date.now();
      await page.tap('#thin-apply');
      await settled();
      const took = Date.now() - t, guess = await bytes('#edit-size');
      if (round === 0) await page.screenshot({ path: path.join(SHOTS, `15-size-${limit ? 'part' : 'full'}.png`) });
      await page.tap('#edit-apply');
      await sceneIs(page, 'done');
      const real = await bytes('#gif-bytes');
      errors.push(`${guess}→${real}KB (${((guess / real - 1) * 100).toFixed(1)}%, ${took}ms)`);
      assert.ok(Math.abs(guess / real - 1) < (limit ? 0.15 : 0.05), errors.at(-1));
      await page.tap('#edit');
      await settled();
    }
    console.log('     見積もり', errors.join(' / '));
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

const cs = (gif) => gif.frames.map((f) => Math.round(f.duration * 100));
/** GIF の各コマが、元の絵（番号は 6 とび）と 1 画素も違わないか。 */
function assertExact(gif, numbers) {
  assert.deepEqual(gif.frames.map((f) => readBar(f.px, gif.w) / 6), numbers);
  gif.frames.forEach((f, i) => assert.ok(scene(numbers[i] * 6).equals(f.px), `${i + 1}コマ目の色が元とちがう`));
}

for (const [name, width, height] of [['縦', 800, 1280], ['横', 1280, 730]]) {
  check(`GIFの編集（${name}向き）: そのまま作れば、絵も表示時間も元と同じ。消す・切り抜く・フェードも効く`, async () => {
    const page = await newPage({ width, height });
    await pick(page, anime);
    await sceneIs(page, 'ready');
    assert.equal(await page.isVisible('#fps'), false);
    assert.equal(await page.isVisible('#long-note'), false);
    assert.equal(await page.isVisible('#clear-note'), false);
    assert.equal(await page.isVisible('#video'), false);
    assert.equal(await page.textContent('#size output'), '元のまま');
    assert.equal(await page.isChecked('[name=plays][value="2"]'), true);
    assert.equal(await page.textContent('#plan-length'), '2.2秒・12コマ');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, `16-gif-ready-${width}.png`) });
    await page.tap('#convert');
    await sceneIs(page, 'done');
    const same = await save(page, `same${width}.gif`);
    assert.equal(same.suggested, 'anime-edit.gif');
    const gif = probeGif(same.file);
    assert.deepEqual(cs(gif), GIF_DELAYS);
    assertExact(gif, [...Array(12).keys()]);
    const raw = readFileSync(same.file);
    assert.equal(raw.readUInt16LE(raw.indexOf('NETSCAPE2.0') + 13), 1);

    await page.tap('#edit');
    await sceneIs(page, 'edit');
    await page.locator('.tile').nth(1).tap();
    await page.tap('#edit-remove');
    await page.locator('.tile').nth(4).tap();
    await page.tap('#edit-quick [value="20"]');
    await page.screenshot({ path: path.join(SHOTS, `17-gif-edit-${width}.png`) });
    await page.tap('#edit-apply');
    await sceneIs(page, 'done');
    const edited = probeGif((await save(page, `edited${width}.gif`)).file);
    assert.deepEqual(cs(edited), [7, 10, 3, 20, 12, 12, 12, 5, 9, 11, 13]);
    assertExact(edited, [0, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

    await page.tap('#again');
    await page.tap('summary:has-text("切り抜き")');
    await page.locator('#crop-height button').first().tap();
    await page.tap('summary:has-text("フェード")');
    await page.tap('text=フェードアウトする');
    await page.locator('#size button').first().tap();
    await page.locator('[name=speed][value="2"]').tap();
    await page.tap('#convert');
    await sceneIs(page, 'done');
    const all = probeGif((await save(page, `all${width}.gif`)).file);
    assert.deepEqual([all.w, all.h], [320, 199]);
    assert.ok(all.frames.at(-1).px.every((v) => v === 0), '最後が黒くない');

    await pick(page, small);                                   // 動画にもどしても、いつもどおり使える
    await sceneIs(page, 'ready');
    assert.equal(await page.isVisible('#fps'), true);
    assert.equal(await page.isVisible('#gif-source'), false);
    assert.equal(await page.isChecked('[name=plays][value="0"]'), true);
    assert.equal(await page.textContent('#convert'), 'GIFに変える');
    assert.deepEqual(page.problems, []);
    await page.context().close();
  });
}

check('GIFのプレビュー: 帯の時刻のコマが映り、再生は選んだ所をくり返す', async () => {
  const page = await newPage();
  await pick(page, anime);
  await sceneIs(page, 'ready');
  const shown = () => page.evaluate(([bits, cell]) => {
    const c = document.getElementById('gif-source'), { data } = c.getContext('2d').getImageData(0, cell / 2, c.width, 1);
    let n = 0;
    for (let b = 0; b < bits; b++) if (data[(b * cell + cell / 2) * 4] > 127) n |= 1 << b;
    return n / 6;
  }, [BITS, CELL]);
  await page.waitForTimeout(200);
  assert.equal(await shown(), 0);
  await trimTo(page, 0.4, 1.8);                                // 0.37〜0.47 秒は 2 番、終わりの手前 1.75 秒は 6 番か 7 番
  await page.waitForTimeout(200);
  const last = await shown();
  let t = 0; const at = GIF_DELAYS.map((d) => (t += d) - d);
  assert.equal(last, at.findLastIndex((v) => v <= 175));
  await page.tap('[data-trim=play]');
  const seen = [];
  for (let i = 0; i < 60; i++) { seen.push(await shown()); await page.waitForTimeout(50); }
  const from = at.findLastIndex((v) => v <= 40), to = at.findLastIndex((v) => v <= 180);
  assert.ok(seen.slice(3).every((n) => n >= from && n <= to), `選んだ所の外が映った ${seen}`);
  assert.ok(seen.some((n, i) => i > 3 && n < seen[i - 1]), `くり返していない ${seen}`);
  await page.tap('[data-trim=play]');
  const still = await shown();
  await page.waitForTimeout(300);
  assert.equal(await shown(), still, '止まらない');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  const gif = probeGif((await save(page, 'part.gif')).file);
  assert.deepEqual(cs(gif), [7, 3, 100, 12, 12, 6]);
  assert.deepEqual(page.problems, []);
  await page.context().close();
});

check('長いGIFは、上限のコマ数におさまる所だけを選ぶ（試験の上限は100コマ）', async () => {
  const page = await newPage();
  await pick(page, longGif);
  await sceneIs(page, 'ready');
  assert.match(await page.textContent('#long-note'), /100コマまで.*最初の4\.9秒/);
  const count = async () => Number((await page.textContent('#plan-length')).match(/(\d+)コマ/)[1]);
  assert.equal(await count(), 98);
  await swipe(page, '[data-trim=range]', 100);
  assert.ok(await count() <= 100);
  await page.context().close();
});

check('表示時間0のGIFは、見えているとおり0.1秒ずつとして扱う', async () => {
  const page = await newPage();
  await pick(page, instant);
  await sceneIs(page, 'ready');
  assert.equal(await page.textContent('#plan-length'), '0.5秒・5コマ');
  assert.equal(await page.isChecked('[name=plays][value="0"]'), true);
  await page.context().close();
});

check('透明な所のあるGIFは、黒くなると知らせ、前のコマの跡も残らない', async () => {
  const page = await newPage();
  await pick(page, clearGif);
  await sceneIs(page, 'ready');
  assert.equal(await page.isVisible('#clear-note'), true);
  await page.screenshot({ path: path.join(SHOTS, '18-gif-clear.png') });
  await page.tap('#convert');
  await sceneIs(page, 'done');
  const gif = probeGif((await save(page, 'clear-out.gif')).file);
  assert.equal(gif.frames.length, 5);
  for (const f of gif.frames) {
    let red = 0;
    for (let i = 0; i < f.px.length; i += 3) if (f.px[i] > 200) red++;
    assert.equal(red, 64);
  }
  await page.context().close();
});

check('コマの編集を中止すると、編集の画面にもどる', async () => {
  const page = await newPage();
  await pick(page, rec);
  await sceneIs(page, 'ready');
  await page.tap('#convert');
  await sceneIs(page, 'done');
  await page.tap('#edit');
  await page.locator('.tile').nth(1).tap();
  await page.tap('#edit-remove');
  await page.screenshot({ path: path.join(SHOTS, '13-edit-100.png') });
  await page.locator('.tile').last().scrollIntoViewIfNeeded();
  assert.equal(await page.evaluate(() => scrollY), 0);
  await page.tap('#edit-apply');
  await page.waitForFunction(() => document.getElementById('bar').value > 5);
  await page.tap('#cancel');
  assert.equal(await page.getAttribute('main', 'data-scene'), 'edit');
  assert.equal(await page.locator('.tile.removed').count(), 1);
  await page.tap('#edit-back');
  assert.equal(await page.getAttribute('main', 'data-scene'), 'done');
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

for (const [name, file, title] of [['こわれたファイル', junk, /開けません/], ['こわれたGIF', junkGif, /GIFは開けません/], ['途中で切れたGIF', cutGif, /GIFは開けません/], ['音だけのファイル', audio, /絵が入っていない/], ['途中で切れた録画', cut, /開けません/]]) {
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
