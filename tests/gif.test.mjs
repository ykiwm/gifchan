// 計算部分のテスト。GIF が正しいかは、別のソフト（ffmpeg）に読ませて画素ごとに比べる。
// 実行: node --test tests/gif.test.mjs （ffmpeg が必要）
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chooseDivisor, shrink, shrunkSize } from '../js/shrink.js';
import { GifMaker, editPlan, measureGif, pickBands, fadeDelays, fadePalette, longestSpan, planFrames, planGifFrames, thinFrames } from '../js/encode.js';
import { GifWriter } from '../js/gif.js';

const rgba = (r, g, b) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
let seed = 1;
const rnd = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return (seed >>> 8) % n; };

function encodeGif({ frames, width, height, dither, plays, fade }) {
  const gif = new GifMaker({ width, height, dither, plays });
  frames.forEach((f) => gif.count(f.pixels));
  frames.forEach((f) => gif.write(gif.index(f.pixels), f.delayCs));
  if (fade) gif.fadeOut(fade);
  return { blob: gif.finish(), colors: gif.palette.length / 3, writtenFrames: gif.gif.frameCount, palette: gif.palette };
}

async function decode(blob, width, height) {
  const input = Buffer.from(await blob.arrayBuffer());
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', '-', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { input, maxBuffer: 1 << 30 });
  const n = raw.length / (width * height * 4);
  return Array.from({ length: n }, (_, i) =>
    new Uint32Array(raw.buffer.slice(raw.byteOffset + i * width * height * 4, raw.byteOffset + (i + 1) * width * height * 4)));
}
async function delays(blob) {
  const b = new Uint8Array(await blob.arrayBuffer());
  const out = [];
  for (let i = 0; i < b.length - 7; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 4 && b[i + 7] === 0) out.push(b[i + 4] | (b[i + 5] << 8));
  return out;
}

test('縮小: 長辺 800 以下で最大の整数分の1', () => {
  assert.equal(chooseDivisor(2560, 1600, 800), 4);
  assert.equal(chooseDivisor(1600, 2560, 800), 4);
  assert.equal(chooseDivisor(1920, 1080, 800), 3);
  assert.equal(chooseDivisor(1600, 900, 800), 2);
  assert.equal(chooseDivisor(800, 600, 800), 1);
  assert.equal(chooseDivisor(256, 240, 800), 1);
  assert.deepEqual(shrunkSize(2560, 1600, 4), { width: 640, height: 400 });
});

test('縮小: 整数倍に拡大したドット絵は、最近傍で元どおりになる', () => {
  for (const n of [2, 3, 4, 5]) {
    const w = 7, h = 5;
    const art = Uint32Array.from({ length: w * h }, () => rgba(rnd(256), rnd(256), rnd(256)));
    const big = new Uint32Array(w * n * h * n);
    for (let y = 0; y < h * n; y++) for (let x = 0; x < w * n; x++) big[y * w * n + x] = art[((y / n) | 0) * w + ((x / n) | 0)];
    assert.deepEqual(shrink(big, w * n, h * n, n, false), art);
    assert.deepEqual(shrink(big, w * n, h * n, n, true), art);
  }
});

test('時刻の割りふり: 切り出した所だけを、等間隔に取り出す', () => {
  const p = planFrames({ end: 10, fps: 10 });
  assert.equal(p.length, 100);
  assert.ok(p.every((f) => f.delayCs === 10));
  assert.equal(planFrames({ end: 0.01, fps: 10 }).length, 1);
  const q = planFrames({ start: 2.5, end: 4, fps: 10 });
  assert.deepEqual([q.length, q[0].time, +q[14].time.toFixed(6)], [15, 2.5, 3.9]);
});

test('時刻の割りふり: どのコマ数と速さでも、合計時間が合い、短すぎるコマが出ない', () => {
  for (const fps of [5, 10, 15, 20, 30]) for (const speed of [0.5, 1, 1.5, 2]) {
    const p = planFrames({ start: 1, end: 7, fps, speed });
    const total = p.reduce((s, f) => s + f.delayCs, 0);
    assert.ok(Math.abs(total - 600 / speed) <= 2, `${fps}コマ ${speed}倍: ${total}`);
    assert.ok(p.every((f) => f.delayCs >= 2));
    assert.ok(p.at(-1).time < 7);
    if (fps * speed <= 50) assert.equal(p.length, fps * 6);
  }
});

const gifFrames = (delays) => { let cs = 0; return delays.map((delayCs) => { const f = { time: cs / 100, delayCs }; cs += delayCs; return f; }); };
const sum = (list) => list.reduce((s, v) => s + v, 0);

test('GIFの予定: 元のコマと表示時間を、そのまま引き継ぐ', () => {
  const src = gifFrames([7, 30, 3, 500, 2]);
  const plan = (o) => planGifFrames(src, o).map((f) => [f.index, f.delayCs]);
  assert.deepEqual(plan({ start: 0, end: 5.42 }), [[0, 7], [1, 30], [2, 3], [3, 500], [4, 2]]);
  assert.deepEqual(plan({ start: 0.1, end: 1.4 }), [[1, 27], [2, 3], [3, 100]], '端にかかったコマは、かかった分だけ');
  assert.deepEqual(plan({ start: 1, end: 1.1 }), [[3, 10]]);
  assert.deepEqual(plan({ start: 0, end: 5.42, speed: 0.5 }).map((f) => f[1]), [14, 60, 6, 1000, 4]);
});

test('GIFの予定: どの速さと範囲でも、合計時間が合い、短すぎるコマが出ない', () => {
  for (const base of [[2], [3], [4, 3], [2, 9, 30], [10]]) for (const speed of [0.5, 1, 1.5, 2]) for (const [start, end] of [[0, 6], [0.3, 4.1], [2, 2.1]]) {
    const all = [];
    while (sum(all) < 600) all.push(...base);
    all[all.length - 1] -= sum(all) - 600;
    if (all.at(-1) < 2) continue;
    const p = planGifFrames(gifFrames(all), { start, end, speed });
    assert.equal(sum(p.map((f) => f.delayCs)), Math.round(Math.round((end - start) * 100) / speed));
    assert.ok(p.every((f, i) => f.delayCs >= 2 && (!i || f.index > p[i - 1].index)));
  }
});

test('長さの上限: どこを切り出しても、コマ数が上限をこえない', () => {
  assert.equal(longestSpan(gifFrames([10, 1000, 5]), 3), 10.15);
  const src = gifFrames(Array.from({ length: 300 }, (_, i) => (i % 40 < 20 ? 3 : 12)));
  const total = sum(src.map((f) => f.delayCs)) / 100, span = longestSpan(src, 50);
  assert.ok(span > 1 && span < total);
  for (let start = 0; start + span <= total; start += 0.1) {
    assert.ok(planGifFrames(src, { start, end: start + span }).length <= 50);
  }
});

test('コマの編集: 番号ごとの変更だけが、予定に重なる', () => {
  const p = editPlan(planFrames({ end: 0.5, fps: 10 }), { 1: { removed: true, delayCs: 10 }, 3: { delayCs: 80 } });
  assert.deepEqual(p.map((f) => [!!f.removed, f.delayCs]), [[false, 10], [true, 10], [false, 10], [false, 80], [false, 10]]);
  assert.deepEqual(editPlan(p), p);
});

test('間引き: 残す・消すの間隔と、時間の足し方', () => {
  const thin = (delays, keep, drop, addTime) => thinFrames(delays, { keep, drop, addTime }).map((f) => (f.removed ? '×' : f.delayCs));
  const ten = Array(10).fill(10);
  assert.deepEqual(thin(ten, 1, 1, true), [20, '×', 20, '×', 20, '×', 20, '×', 20, '×']);
  assert.deepEqual(thin(ten, 1, 1, false), [10, '×', 10, '×', 10, '×', 10, '×', 10, '×']);
  assert.deepEqual(thin(ten, 2, 1, true), [15, 15, '×', 15, 15, '×', 15, 15, '×', 10]);
  assert.deepEqual(thin([10, 50, 10, 10], 1, 1, true), [60, '×', 20, '×']);
  assert.deepEqual(thin([10], 1, 5, true), [10]);
  for (const keep of [1, 2, 3, 7]) for (const drop of [1, 2, 5]) for (const n of [1, 9, 100]) {
    const delays = Array.from({ length: n }, (_, i) => 3 + (i % 5));
    const after = thinFrames(delays, { keep, drop, addTime: true }).filter((f) => !f.removed);
    assert.equal(after.reduce((s, f) => s + f.delayCs, 0), delays.reduce((s, d) => s + d, 0), `${keep}残し${drop}消し ${n}コマ`);
  }
});

test('容量の見積もり: 実際に書いたGIFと1バイトも違わない', () => {
  const w = 64, h = 48;
  const pictures = Array.from({ length: 6 }, () => Uint32Array.from({ length: w * h }, () => rgba(rnd(8) * 30, rnd(4) * 60, 90)));
  for (const fade of [null, { sheets: 5, sheetCs: 7, holdCs: 50, color: [0, 0, 0] }]) {
    const gif = new GifMaker({ width: w, height: h, plays: 2 });
    pictures.forEach((p) => gif.count(p));
    const frames = pictures.map((p) => gif.index(p));
    frames.forEach((f, i) => gif.write(f, 10 + i));
    if (fade) gif.fadeOut(fade);
    assert.equal(measureGif({ width: w, height: h, palette: gif.palette, plays: 2, fade, frames }), gif.finish().size);
  }
});

test('容量の見積もり: 帯の抜き出し', () => {
  const rows = (n) => Uint8Array.from({ length: n * 2 }, (_, i) => i >> 1);
  assert.equal(pickBands(rows(40), 2, 1).length, 80);
  assert.deepEqual([...pickBands(rows(40), 2, 2)].filter((_, i) => i % 2 === 0), [...Array(16).keys(), ...Array.from({ length: 8 }, (_, i) => 32 + i)]);
});

test('くり返し: ずっと・1回・3回の書き分け', async () => {
  const count = async (plays) => {
    const { blob } = encodeGif({ frames: [{ pixels: new Uint32Array(4).fill(rgba(1, 2, 3)), delayCs: 10 }], width: 2, height: 2, plays });
    const b = Buffer.from(await blob.arrayBuffer());
    const i = b.indexOf('NETSCAPE2.0');
    return i < 0 ? null : b.readUInt16LE(i + 13);
  };
  assert.deepEqual([await count(0), await count(1), await count(3)], [0, null, 2]);
});

test('フェード: 20・40・60・80・100%で色が変わり、最後は完全にその色になる', async () => {
  const w = 32, h = 32, table = [rgba(200, 100, 0), rgba(0, 50, 250), rgba(255, 255, 255)];
  const a = Uint32Array.from({ length: w * h }, (_, i) => table[i % 3]), b = a.map((_, i) => table[(i >> 2) % 3]);
  for (const color of [[0, 0, 0], [255, 255, 255], [10, 200, 30]]) {
    const { blob } = encodeGif({ frames: [a, b].map((pixels) => ({ pixels, delayCs: 10 })), width: w, height: h, fade: { sheets: 5, sheetCs: 7, holdCs: 50, color } });
    const got = await decode(blob, w, h);
    assert.equal(got.length, 7);
    assert.deepEqual(await delays(blob), [10, 10, 7, 7, 7, 7, 50]);
    assert.deepEqual([got[0], got[1]], [a, b]);
    for (let k = 1; k <= 5; k++) got[1 + k].forEach((c, i) => {
      const src = [b[i] & 255, (b[i] >> 8) & 255, (b[i] >> 16) & 255];
      assert.equal(c, rgba(...src.map((v, j) => Math.round(v + (color[j] - v) * k / 5))));
    });
  }
  assert.deepEqual([...fadePalette(Uint8Array.of(9, 8, 7), [1, 2, 3], 1)], [1, 2, 3]);
  assert.equal(fadeDelays({ sheets: 15, sheetCs: 2, holdCs: 10 }).length, 15);
});

test('255色以下なら、色も絵も1画素も変わらない', async () => {
  for (const colors of [1, 2, 3, 4, 5, 16, 17, 100, 254, 255]) {
    const w = 61, h = 47;
    const table = Array.from({ length: colors }, (_, i) => rgba(i, (i * 7) & 255, (i * 31) & 255));
    const base = Uint32Array.from({ length: w * h }, () => table[rnd(colors)]);
    const pictures = [base];
    for (let i = 1; i < 6; i++) {
      const next = pictures[i - 1].slice();
      for (let k = 0; k < 200; k++) next[rnd(next.length)] = table[rnd(colors)];
      pictures.push(next);
    }
    const { blob } = encodeGif({ frames: pictures.map((p) => ({ pixels: p.slice(), delayCs: 10 })), width: w, height: h });
    const got = await decode(blob, w, h);
    if (colors === 1) { assert.equal(got.length, 1); assert.deepEqual(got[0], base); continue; }
    assert.equal(got.length, pictures.length);
    got.forEach((g, i) => assert.deepEqual(g, pictures[i], `${colors}色 ${i}コマ目`));
  }
});

test('大きくて複雑な絵でも、圧縮がこわれない', async () => {
  const w = 640, h = 400;
  const mk = () => Uint32Array.from({ length: w * h }, () => { const v = rnd(200); return rgba(v, v, 255 - v); });
  const pictures = [mk(), mk()];
  const { blob } = encodeGif({ frames: pictures.map((p) => ({ pixels: p.slice(), delayCs: 10 })), width: w, height: h });
  (await decode(blob, w, h)).forEach((g, i) => assert.deepEqual(g, pictures[i]));
});

test('同じ絵が続いたら、1コマにまとめて表示時間を足す', async () => {
  const a = new Uint32Array(100).fill(rgba(1, 2, 3)), b = new Uint32Array(100).fill(rgba(9, 9, 9));
  const { blob, writtenFrames } = encodeGif({ frames: [a, a, a, b].map((p) => ({ pixels: p.slice(), delayCs: 10 })), width: 10, height: 10 });
  assert.equal(writtenFrames, 2);
  assert.deepEqual(await delays(blob), [30, 10]);
});

test('コマごとに色の表と表示時間を変えられる（段4のフェードの土台）', async () => {
  const palette = Uint8Array.of(200, 0, 0, 0, 200, 0, 0, 0, 200);
  const dark = palette.map((v) => v / 2), black = palette.map(() => 0);
  const indices = Uint8Array.from({ length: 64 }, (_, i) => i % 3);
  const gif = new GifWriter({ width: 8, height: 8, palette, transparent: 3 });
  gif.addFrame({ indices, delayCs: 10 });
  gif.addFrame({ indices, delayCs: 5, palette: dark });
  gif.addFrame({ indices, delayCs: 100, palette: black });
  const blob = gif.finish();
  const got = await decode(blob, 8, 8);
  assert.deepEqual(await delays(blob), [10, 5, 100]);
  [palette, dark, black].forEach((p, f) => got[f].forEach((c, i) => {
    const j = indices[i] * 3;
    assert.equal(c, rgba(p[j], p[j + 1], p[j + 2]));
  }));
});

test('色数が多くても255色に収まり、ディザのオン・オフどちらも動く', async () => {
  const w = 256, h = 128;
  const px = Uint32Array.from({ length: w * h }, (_, i) => rgba(i % w, ((i / w) | 0) * 2, 128));
  for (const dither of [false, true]) {
    const { blob, colors } = encodeGif({ frames: [{ pixels: px.slice(), delayCs: 10 }], width: w, height: h, dither });
    assert.equal(colors, 255);
    const [got] = await decode(blob, w, h);
    let err = 0;
    got.forEach((c, i) => { err += Math.abs((c & 255) - (px[i] & 255)) + Math.abs(((c >> 8) & 255) - ((px[i] >> 8) & 255)); });
    assert.ok(err / px.length < 20, `平均のずれ ${err / px.length}`);
  }
});
