// 裏方（Worker）。重い計算を画面とは別の場所で行い、変換中も画面を固まらせない。
//
// 絵の取り出し方は 3 通り:
//   'decoder' : mediabunny + WebCodecs。頭から順に 1 回だけ読むので速い。ふだんはこちら
//   'player'  : 画面側の <video> に「この時刻の絵を」と 1 枚ずつ頼む。decoder が使えない動画用の控え
//   'gif'     : 元が GIF のとき。ブラウザの ImageDecoder で、元のコマを順にほどく
import { ALL_FORMATS, BlobSource, Input, VideoSampleSink } from '../vendor/mediabunny/mediabunny.min.js';
import { chooseDivisor, shrink, shrunkSize } from './shrink.js';
import { GifMaker, editPlan, makePlan, pickBands } from './encode.js';
import { paint } from './player.js';

// 時刻の端数で 1 つ前の絵を拾わないための、ごくわずかな上乗せ（0.5 ミリ秒）
const NUDGE = 0.0005;
// 絵をためておいてよい量。これを超える設定では、ためずに動画を 2 回読む（時間はかかるがメモリを食わない）
const KEEP_LIMIT = 300 * 1024 * 1024;
// コマの編集で見せる、小さな絵の長辺
const THUMB_SIDE = 240;
// 容量の見積もり用に渡す絵の量の上限。超える設定では、絵の一部だけを渡す
const SIZING_LIMIT = 64 * 1024 * 1024;

const problem = (code, cause) => Object.assign(new Error(code), { code, cause });

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'probe') {
      self.postMessage({ type: 'done', result: await probe(data.file) });
    } else if (data.type === 'convert') {
      const result = await convert(data);
      self.postMessage({ type: 'done', result }, [...result.thumbs.list, ...result.sizing.frames].map((t) => t.buffer));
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
  // 名前や種類の札は当てにならないので、中身の先頭で見分ける
  if ((await file.slice(0, 4).text()) === 'GIF8') return probeGif(file);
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

// 表示時間が 0〜0.01 秒の GIF は、ブラウザなどでは 0.1 秒で再生される。見えているとおりの速さに合わせる
const shownDelay = (cs) => (cs < 2 ? 10 : cs);

async function openGif(file) {
  if (!self.ImageDecoder) throw problem('nogif');
  const decoder = new ImageDecoder({ data: await file.arrayBuffer(), type: 'image/gif' });
  try {
    await decoder.tracks.ready;
    await decoder.completed;          // ここまで待つと、コマの総数が確定する
    return { decoder, count: decoder.tracks.selectedTrack.frameCount };
  } catch (e) {
    decoder.close();
    throw problem('gif', e);
  }
}

/** GIF を頭から全部ほどいて、コマごとの表示時間を調べる。 */
async function probeGif(file) {
  const { decoder, count } = await openGif(file);
  try {
    const frames = [];
    let width, height, clear = false, cs = 0;
    for (let i = 0; i < count; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      if (i === 0) {
        [width, height] = [image.displayWidth, image.displayHeight];
        const ctx = new OffscreenCanvas(width, height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        clear = new Uint32Array(ctx.getImageData(0, 0, width, height).data.buffer).some((c) => c >>> 24 < 255);
      }
      const delayCs = shownDelay(Math.round(image.duration / 10000));
      image.close();
      frames.push({ time: cs / 100, delayCs });
      cs += delayCs;
    }
    if (!frames.length) throw problem('gif');
    const repeat = decoder.tracks.selectedTrack.repetitionCount;
    return {
      route: 'gif', width, height, duration: cs / 100, frames,
      plays: Number.isFinite(repeat) ? repeat + 1 : 0,     // 0 はずっと
      clear,                                               // 透明な所がある
    };
  } catch (e) {
    throw codeOf(e) === 'unknown' ? problem('gif', e) : e;
  } finally {
    decoder.close();
  }
}

async function convert({ file, route, info, options, keepLimit = KEEP_LIMIT, sizingLimit = SIZING_LIMIT }) {
  const { crop, divisor, smooth, dither, plays, fade, edits } = options;
  const plan = editPlan(makePlan(info, options), edits);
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
    await READERS[route](file, plan, ctx, info, got);
  };

  const gif = new GifMaker({ ...size, dither, plays });
  const total = plan.length;
  // 消したコマも、後で元にもどせるように小さな絵だけは作っておく
  const thumbDivisor = Math.min(size.width, size.height, chooseDivisor(size.width, size.height, THUMB_SIDE));
  const thumbs = { ...shrunkSize(size.width, size.height, thumbDivisor), list: [] };
  const count = (pixels, i) => {
    thumbs.list.push(shrink(pixels, size.width, size.height, thumbDivisor, false));
    if (!plan[i].removed) gif.count(pixels);
  };
  const bandStep = Math.ceil((size.width * size.height * total) / sizingLimit);
  const samples = [];
  const write = (pixels, i) => {
    const indices = gif.index(pixels);
    if (!plan[i].removed) gif.write(indices, plan[i].delayCs);
    samples.push(pickBands(indices, size.width, bandStep));
  };
  if (size.width * size.height * 4 * total <= keepLimit) {
    const kept = [];
    await readAll((pixels, i) => {
      kept.push(pixels);
      count(pixels, i);
      report('read', ((i + 1) / total) * 0.8);
    });
    for (let i = 0; i < total; i++) {
      write(kept[i], i);
      kept[i] = null;
      report('encode', 0.8 + ((i + 1) / total) * 0.2);
    }
  } else {
    await readAll((pixels, i) => { count(pixels, i); report('read', ((i + 1) / total) * 0.45); });
    await readAll((pixels, i) => { write(pixels, i); report('encode', 0.45 + ((i + 1) / total) * 0.55); });
  }
  if (fade) gif.fadeOut(fade);
  const frameCount = plan.filter((f) => !f.removed).length + (fade ? fade.sheets : 0);
  const sizing = {
    width: size.width, height: samples[0].length / size.width, partial: bandStep > 1,
    palette: gif.palette, plays, fade, frames: samples,
  };
  return { blob: gif.finish(), ...size, frameCount, lengthCs: gif.lengthCs, thumbs, sizing };
}

let lastReport = 0;
function report(phase, ratio) {
  const now = performance.now();
  if (now - lastReport < 50 && ratio < 1) return;
  lastReport = now;
  self.postMessage({ type: 'progress', phase, ratio });
}

async function readWithDecoder(file, plan, ctx, info, got) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await openTrack(input);
    const start = await track.getFirstTimestamp();
    const sink = new VideoSampleSink(track);
    let seen = false;
    for await (const sample of sink.samplesAtTimestamps(plan.map((p) => start + p.time + NUDGE))) {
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
async function readWithPlayer(_file, plan, ctx, info, got) {
  for (const { time } of plan) {
    const bitmap = await new Promise((resolve) => {
      frameArrived = resolve;
      self.postMessage({ type: 'need', time: time + NUDGE });
    });
    ctx.drawImage(bitmap, 0, 0, info.width, info.height);
    bitmap.close();
    got();
  }
}

async function readWithGif(file, plan, ctx, _info, got) {
  const { decoder } = await openGif(file);
  try {
    for (const { index } of plan) {
      paint(ctx, (await decoder.decode({ frameIndex: index })).image);
      got();
    }
  } catch (e) {
    throw codeOf(e) === 'unknown' ? problem('gif', e) : e;
  } finally {
    decoder.close();
  }
}

const READERS = { decoder: readWithDecoder, player: readWithPlayer, gif: readWithGif };
