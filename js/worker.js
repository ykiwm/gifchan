// 裏方（Worker）。重い計算を画面とは別の場所で行い、変換中も画面を固まらせない。
//
// 絵の取り出し方は 2 通り:
//   'decoder' : mediabunny + WebCodecs。頭から順に 1 回だけ読むので速い。ふだんはこちら
//   'player'  : 画面側の <video> に「この時刻の絵を」と 1 枚ずつ頼む。decoder が使えない動画用の控え
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from '../vendor/mediabunny/mediabunny.min.js';
import { shrink, shrunkSize } from './shrink.js';
import { GifMaker, planFrames } from './encode.js';

// 時刻の端数で 1 つ前の絵を拾わないための、ごくわずかな上乗せ（0.5 ミリ秒）
const NUDGE = 0.0005;
// 絵をためておいてよい量。これを超える設定では、ためずに動画を 2 回読む（時間はかかるがメモリを食わない）
const KEEP_LIMIT = 300 * 1024 * 1024;

const problem = (code, cause) => Object.assign(new Error(code), { code, cause });

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'probe') {
      self.postMessage({ type: 'done', result: await probe(data.file) });
    } else if (data.type === 'convert') {
      self.postMessage({ type: 'done', result: await convert(data) });
    } else if (data.type === 'frame') {
      frameArrived?.(data.bitmap);
    }
  } catch (e) {
    self.postMessage({ type: 'error', code: codeOf(e), detail: String(e?.cause?.message ?? e?.message ?? e) });
  }
};

function codeOf(e) {
  if (e?.code && typeof e.code === 'string') return e.code;
  const text = `${e?.name} ${e?.message}`;
  if (/NotReadableError|NotFoundError/.test(text)) return 'file';
  if (/out of memory|allocation failed|array length|array buffer|quota/i.test(text)) return 'memory';
  return 'unknown';
}

async function openTrack(input) {
  let track;
  try {
    track = await input.getPrimaryVideoTrack();
  } catch (e) {
    throw codeOf(e) === 'file' ? problem('file', e) : problem('format', e);
  }
  if (!track) throw problem('novideo');
  if (!(await track.canDecode())) throw problem('codec');
  return track;
}

async function probe(file) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await openTrack(input);
    const start = await track.getFirstTimestamp();
    // 止まった画面では絵の記録が早めに終わることがあるので、音声も含めた長さを使う
    const duration = (await input.computeDuration()) - start;
    return {
      route: 'decoder',
      width: await track.getDisplayWidth(),
      height: await track.getDisplayHeight(),
      duration,
    };
  } finally {
    input.dispose();
  }
}

async function convert({ file, route, info, options, keepLimit = KEEP_LIMIT }) {
  const { start, end, crop, fps, speed, divisor, smooth, dither, plays, fade } = options;
  const plan = planFrames({ start, end, fps, speed });
  const size = shrunkSize(crop.width, crop.height, divisor);

  const canvas = new OffscreenCanvas(info.width, info.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  if (!ctx) throw problem('memory');

  /** 予定の時刻の絵を順に取り出し、切り抜いて縮めたものを use に渡す。 */
  const readAll = async (use) => {
    let i = 0;
    const got = () => {
      const { data } = ctx.getImageData(crop.x, crop.y, crop.width, crop.height);
      use(shrink(new Uint32Array(data.buffer), crop.width, crop.height, divisor, smooth), i++);
    };
    const read = route === 'decoder' ? readWithDecoder : readWithPlayer;
    await read(file, plan.map((p) => p.time), ctx, info, got);
  };

  const gif = new GifMaker({ ...size, dither, plays });
  const total = plan.length;
  if (size.width * size.height * 4 * total <= keepLimit) {
    const kept = [];
    await readAll((pixels, i) => {
      kept.push(pixels);
      gif.count(pixels);
      report('read', ((i + 1) / total) * 0.8);
    });
    for (let i = 0; i < total; i++) {
      gif.write(kept[i], plan[i].delayCs);
      kept[i] = null;
      report('encode', 0.8 + ((i + 1) / total) * 0.2);
    }
  } else {
    await readAll((pixels, i) => { gif.count(pixels); report('read', ((i + 1) / total) * 0.45); });
    await readAll((pixels, i) => { gif.write(pixels, plan[i].delayCs); report('encode', 0.45 + ((i + 1) / total) * 0.55); });
  }
  if (fade) gif.fadeOut(fade);
  return { blob: gif.finish(), ...size, frameCount: total + (fade ? fade.sheets : 0), lengthCs: gif.lengthCs };
}

let lastReport = 0;
function report(phase, ratio) {
  const now = performance.now();
  if (now - lastReport < 50 && ratio < 1) return;
  lastReport = now;
  self.postMessage({ type: 'progress', phase, ratio });
}

async function readWithDecoder(file, times, ctx, info, got) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await openTrack(input);
    const start = await track.getFirstTimestamp();
    const sink = new VideoSampleSink(track);
    let seen = false;
    for await (const sample of sink.samplesAtTimestamps(times.map((t) => start + t + NUDGE))) {
      // 絵が無い時刻は、前の絵が画面に出続けているのと同じ
      if (sample) {
        try { sample.draw(ctx, 0, 0, info.width, info.height); seen = true; } finally { sample.close(); }
      } else if (!seen) {
        throw problem('decode');
      }
      got();
    }
  } catch (e) {
    const code = codeOf(e);
    throw code === 'unknown' ? problem('decode', e) : e;
  } finally {
    input.dispose();
  }
}

let frameArrived = null;
async function readWithPlayer(_file, times, ctx, info, got) {
  for (const t of times) {
    const bitmap = await new Promise((resolve) => {
      frameArrived = resolve;
      self.postMessage({ type: 'need', time: t + NUDGE });
    });
    ctx.drawImage(bitmap, 0, 0, info.width, info.height);
    bitmap.close();
    got();
  }
}
