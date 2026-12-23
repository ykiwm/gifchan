// 容量を見積もる裏方（Worker）。編集中のコマの並びで実際に GIF を書いてみて、その大きさを測る。
import { measureGif } from './encode.js';

let data = null;      // { width, height, palette, plays, fade, frames }
let known = null;     // 作った GIF の { kept, bytes }。本物の大きさが分かっている並び
let factor = 1;       // 絵の一部だけで測るとき（大きな設定）の、本物との比

const measure = (kept) => measureGif({ ...data, frames: kept.map((i) => data.frames[i]) });

self.onmessage = ({ data: job }) => {
  if (job.type === 'load') {
    ({ data, known } = job);
    if (data.partial) factor = known.bytes / measure(known.kept);
    return;
  }
  const same = job.kept.join() === known.kept.join();
  self.postMessage(same ? known.bytes : Math.round(measure(job.kept) * factor));
};
