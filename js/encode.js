// 絵の並びを GIF にまとめる。画面の部品には触らないので、Node のテストからも呼べる。
import { ColorCounter, ColorMapper } from './quantize.js';
import { GifWriter } from './gif.js';

// GIF の表は 256 色まで。そのうち 1 つは「前のコマのまま」を表す透明に使う
export const MAX_COLORS = 255;

/** 何秒目の絵を、何 1/100 秒ずつ見せるか。コマ番号ではなく時刻で決める。 */
export function planFrames({ duration, fps, maxSeconds }) {
  const seconds = Math.min(duration, maxSeconds);
  const count = Math.max(1, Math.round(seconds * fps));
  const cs = (i) => Math.round((i * 100) / fps);
  return Array.from({ length: count }, (_, i) => ({ time: i / fps, delayCs: cs(i + 1) - cs(i) }));
}

/**
 * @param {{pixels: Uint32Array|null, delayCs: number}[]} frames 使い終わった pixels は順に手放す
 * @param {(done:number, total:number) => void} onProgress
 */
export function encodeGif({ frames, width, height, dither = false, loop = 0, onProgress = () => {} }) {
  const total = frames.length * 2;
  const counter = new ColorCounter(MAX_COLORS);
  frames.forEach((f, i) => { counter.add(f.pixels); onProgress(i + 1, total); });

  const palette = counter.buildPalette();
  const mapper = new ColorMapper(palette);
  const gif = new GifWriter({ width, height, palette, transparent: palette.length / 3, loop });
  frames.forEach((f, i) => {
    const indices = mapper.map(f.pixels, width, dither);
    f.pixels = null;
    gif.addFrame({ indices, delayCs: f.delayCs });
    onProgress(frames.length + i + 1, total);
  });
  const blob = gif.finish();
  return { blob, colors: palette.length / 3, writtenFrames: gif.frameCount };
}
