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
 * 使い方: 全部の絵を count → 同じ絵を同じ順に write → （fadeOut）→ finish。
 * 2 周する作りなのは、色の表を決めるのに全コマの色を先に知る必要があるため。
 */
export class GifMaker {
  constructor({ width, height, dither = false, plays = 0 }) {
    Object.assign(this, { width, height, dither, plays, lengthCs: 0 });
    this.counter = new ColorCounter(MAX_COLORS);
  }

  /** @param {Uint32Array} pixels */
  count(pixels) { this.counter.add(pixels); }

  write(pixels, delayCs) {
    if (!this.gif) {
      const { width, height, plays } = this;
      this.palette = this.counter.buildPalette();
      this.counter = null;
      this.mapper = new ColorMapper(this.palette);
      this.gif = new GifWriter({ width, height, palette: this.palette, transparent: this.palette.length / 3, plays });
    }
    this.last = this.mapper.map(pixels, this.width, this.dither);
    this.#add({ indices: this.last, delayCs });
  }

  /** 最後の絵のまま、色の表だけを段階的に color へ近づける。絵は描き直さないので、にじまない。 */
  fadeOut(fade) {
    fadeDelays(fade).forEach((delayCs, i) => {
      this.#add({ indices: this.last, delayCs, palette: fadePalette(this.palette, fade.color, (i + 1) / fade.sheets) });
    });
  }

  /** @returns {Blob} */
  finish() { return this.gif.finish(); }

  #add(frame) {
    this.gif.addFrame(frame);
    this.lengthCs += frame.delayCs;
  }
}
