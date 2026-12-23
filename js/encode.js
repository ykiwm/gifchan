// 絵の並びを GIF にまとめる。画面の部品には触らないので、Node のテストからも呼べる。
import { ColorCounter, ColorMapper } from './quantize.js';
import { GifWriter } from './gif.js';

// GIF の表は 256 色まで。そのうち 1 つは「前のコマのまま」を表す透明に使う
export const MAX_COLORS = 255;

// 表示時間がこれより短い（1/100 秒単位）と、多くのソフトが勝手に 0.1 秒へ伸ばしてしまう
const MIN_DELAY = 2;

/**
 * 何秒目の絵を、何 1/100 秒ずつ見せるか。コマ番号ではなく時刻で決める。
 * speed は再生の速さ。取り出す絵は変えず、表示時間を変える。
 */
export function planFrames({ start = 0, end, fps, speed = 1 }) {
  // 短すぎる表示時間になる組み合わせのときだけ、取り出す絵を間引く
  const rate = Math.min(fps, 100 / MIN_DELAY / speed);
  const count = Math.max(1, Math.round((end - start) * rate));
  const cs = (i) => Math.round((i * 100) / (rate * speed));
  return Array.from({ length: count }, (_, i) => ({ time: start + i / rate, delayCs: cs(i + 1) - cs(i) }));
}

/**
 * GIF を元にするときの予定。元のコマと表示時間を、そのまま引き継ぐ（speed が 1 で、全部を使う場合）。
 * 使う時間の端にかかったコマは、かかった分だけ見せる。短くなりすぎるコマは飛ばし、その時間を次へ回す。
 * @param frames 元のコマ [{ time, delayCs }] @returns {{index:number, time:number, delayCs:number}[]}
 */
export function planGifFrames(frames, { start = 0, end, speed = 1 }) {
  const from = Math.round(start * 100), to = Math.round(end * 100);
  const plan = [];
  let at = 0, seen = 0, given = 0;       // at: 元の時刻 / seen: 使った元の時間 / given: 割りふった表示時間
  for (const [index, { time, delayCs }] of frames.entries()) {
    const used = Math.min(to, at + delayCs) - Math.max(from, at);
    at += delayCs;
    if (used <= 0) continue;
    seen += used;
    const cs = Math.round(seen / speed) - given;
    if (cs < MIN_DELAY) continue;
    plan.push({ index, time, delayCs: cs });
    given += cs;
  }
  const rest = Math.round(seen / speed) - given;
  if (plan.length) plan.at(-1).delayCs += rest;
  else plan.push({ index: 0, time: 0, delayCs: MIN_DELAY });
  return plan;
}

/** どこを切り出してもコマ数が max 以下に収まる、いちばん長い時間（0.1 秒きざみ）。全部で max 以下なら、全体の長さ */
export function longestSpan(frames, max) {
  const last = frames.at(-1);
  if (frames.length <= max) return last.time + last.delayCs / 100;
  let span = Infinity;
  for (let i = 0; i + max - 1 < frames.length; i++) span = Math.min(span, frames[i + max - 1].time - frames[i].time);
  return Math.max(0.1, Math.floor(span * 10 + 0.001) / 10);
}

/** 元が動画か GIF かに合わせて、予定を立てる。info は probe の答え */
export const makePlan = (info, options) => (info.frames ? planGifFrames(info.frames, options) : planFrames(options));

/** 予定に、コマの編集（番号ごとの { removed, delayCs }）を重ねる。消したコマにも removed の印を付けて残す。 */
export function editPlan(plan, edits = {}) {
  return plan.map((frame, i) => ({ ...frame, ...edits[i] }));
}

/**
 * 一定間隔の間引き（フレーム数削減）。「keep コマ残して drop コマ消す」を頭からくり返す。
 * addTime なら、消したコマの表示時間を、同じ組の残したコマへ均等に足す。全体の長さは変わらない。
 * @param {number[]} delays いまの表示時間 @returns {{removed:boolean, delayCs:number}[]}
 */
export function thinFrames(delays, { keep, drop, addTime }) {
  const out = delays.map((delayCs, i) => ({ removed: i % (keep + drop) >= keep, delayCs }));
  if (!addTime) return out;
  for (let head = 0; head < out.length; head += keep + drop) {
    const group = out.slice(head, head + keep + drop);
    const lost = group.reduce((sum, f) => sum + (f.removed ? f.delayCs : 0), 0);
    // 割り切れない端数は、合計がずれないように 1/100 秒ずつ振り分ける
    group.slice(0, keep).forEach((f, i) => {
      f.delayCs += Math.round((lost * (i + 1)) / keep) - Math.round((lost * i) / keep);
    });
  }
  return out;
}

/** 色の表を、color（[赤, 緑, 青]）へ ratio だけ近づけた表を作る。1 なら全部その色になる。 */
export function fadePalette(palette, color, ratio) {
  return palette.map((v, i) => Math.round(v + (color[i % 3] - v) * ratio));
}

/** フェードの 1 枚ごとの表示時間。最後の 1 枚（完全にその色）だけは、止める時間を使う。 */
export const fadeDelays = ({ sheets, sheetCs, holdCs }) =>
  Array.from({ length: sheets }, (_, i) => (i === sheets - 1 ? holdCs : sheetCs));

/**
 * 使い方: 全部の絵を count → 同じ絵を index で色番号に直し、write → （fadeOut）→ finish。
 * 2 周する作りなのは、色の表を決めるのに全コマの色を先に知る必要があるため。
 */
export class GifMaker {
  constructor({ width, height, dither = false, plays = 0 }) {
    Object.assign(this, { width, height, dither, plays, lengthCs: 0 });
    this.counter = new ColorCounter(MAX_COLORS);
  }

  /** @param {Uint32Array} pixels */
  count(pixels) { this.counter.add(pixels); }

  /** 絵を、色の表の番号に直す。ここから先は count できない。 @returns {Uint8Array} */
  index(pixels) {
    if (!this.gif) {
      const { width, height, plays } = this;
      this.palette = this.counter.buildPalette();
      this.counter = null;
      this.mapper = new ColorMapper(this.palette);
      this.gif = new GifWriter({ width, height, palette: this.palette, transparent: this.palette.length / 3, plays });
    }
    return this.mapper.map(pixels, this.width, this.dither);
  }

  write(indices, delayCs) {
    this.last = indices;
    this.gif.addFrame({ indices, delayCs });
    this.lengthCs += delayCs;
  }

  /** 最後の絵のまま、色の表だけを段階的に color へ近づける。絵は描き直さないので、にじまない。 */
  fadeOut(fade) {
    addFade(this.gif, this.last, this.palette, fade);
    this.lengthCs += fadeDelays(fade).reduce((sum, d) => sum + d, 0);
  }

  /** @returns {Blob} */
  finish() { return this.gif.finish(); }
}

function addFade(gif, indices, palette, fade) {
  fadeDelays(fade).forEach((delayCs, i) => {
    gif.addFrame({ indices, delayCs, palette: fadePalette(palette, fade.color, (i + 1) / fade.sheets) });
  });
}

/** 色番号に直してある絵を並べて GIF を書いてみて、何バイトになるかを返す。表示時間は容量に関わらない。 */
export function measureGif({ width, height, palette, plays, fade, frames }) {
  const gif = new GifWriter({ width, height, palette, transparent: palette.length / 3, plays });
  for (const indices of frames) gif.addFrame({ indices, delayCs: 10 });
  if (fade) addFade(gif, frames.at(-1), palette, fade);
  return gif.finish().size;
}

const BAND = 16;
/** 容量の見積もり用に、絵を帯（横長の 16 行）に分け、step 本に 1 本だけを抜き出す。 */
export function pickBands(indices, width, step) {
  if (step === 1) return indices;
  const height = indices.length / width, parts = [];
  for (let y = 0; y < height; y += BAND * step) parts.push(indices.subarray(y * width, Math.min(height, y + BAND) * width));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
