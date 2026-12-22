// 裏方（Worker）。重い計算を画面とは別の場所で行い、変換中も画面を固まらせない。
//
// 絵の取り出し方は 2 通り:
//   'decoder' : mediabunny + WebCodecs。頭から順に 1 回だけ読むので速い。ふだんはこちら
//   'player'  : 画面側の <video> に「この時刻の絵を」と 1 枚ずつ頼む。decoder が使えない動画用の控え
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from '../vendor/mediabunny/mediabunny.min.js';
import { shrink, shrunkSize } from './shrink.js';
import { encodeGif, planFrames } from './encode.js';

// 時刻の端数で 1 つ前の絵を拾わないための、ごくわずかな上乗せ（0.5 ミリ秒）
const NUDGE = 0.0005;
// 進み具合の棒で、絵の取り出しが占める割合
const READ_SHARE = 0.75;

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

async function convert({ file, route, info, options }) {
  const { divisor, smooth, dither, fps, maxSeconds, loop } = options;
  const plan = planFrames({ duration: info.duration, fps, maxSeconds });
  const size = shrunkSize(info.width, info.height, divisor);

  const canvas = new OffscreenCanvas(info.width, info.height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
  if (!ctx) throw problem('memory');

  const frames = [];
  const keep = () => {
    const full = ctx.getImageData(0, 0, info.width, info.height).data;
    frames.push({
      pixels: shrink(new Uint32Array(full.buffer), info.width, info.height, divisor, smooth),
      delayCs: plan[frames.length].delayCs,
    });
    report('read', (frames.length / plan.length) * READ_SHARE);
  };

  const times = plan.map((p) => p.time);
  if (route === 'decoder') await readWithDecoder(file, times, ctx, info, keep);
  else await readWithPlayer(times, ctx, info, keep);
  canvas.width = canvas.height = 1;   // 大きな作業用の紙はもう要らないので手放す

  const { blob, colors, writtenFrames } = encodeGif({
    frames, ...size, dither, loop,
    onProgress: (done, total) => report('encode', READ_SHARE + (done / total) * (1 - READ_SHARE)),
  });
  return { blob, ...size, colors, writtenFrames, frameCount: plan.length };
}

let lastReport = 0;
function report(phase, ratio) {
  const now = performance.now();
  if (now - lastReport < 50 && ratio < 1) return;
  lastReport = now;
  self.postMessage({ type: 'progress', phase, ratio });
}

async function readWithDecoder(file, times, ctx, info, keep) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await openTrack(input);
    const start = await track.getFirstTimestamp();
    const sink = new VideoSampleSink(track);
    let got = 0;
    for await (const sample of sink.samplesAtTimestamps(times.map((t) => start + t + NUDGE))) {
      // 絵が無い時刻は、前の絵が画面に出続けているのと同じ
      if (sample) {
        try { sample.draw(ctx, 0, 0, info.width, info.height); got++; } finally { sample.close(); }
      } else if (!got) {
        throw problem('decode');
      }
      keep();
    }
  } catch (e) {
    const code = codeOf(e);
    throw code === 'unknown' ? problem('decode', e) : e;
  } finally {
    input.dispose();
  }
}

let frameArrived = null;
async function readWithPlayer(times, ctx, info, keep) {
  for (const t of times) {
    const bitmap = await new Promise((resolve) => {
      frameArrived = resolve;
      self.postMessage({ type: 'need', time: t + NUDGE });
    });
    ctx.drawImage(bitmap, 0, 0, info.width, info.height);
    bitmap.close();
    keep();
  }
}
