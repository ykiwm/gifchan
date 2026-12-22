// 画面の動き。どの場面を出すかは <main data-scene="..."> で切り替える。
import { Cancelled, convert, probe } from './convert.js';
import { createCrop } from './crop.js';
import { fadeDelays, planFrames } from './encode.js';
import { describeProblem } from './messages.js';
import { chooseDivisor, shrunkSize } from './shrink.js';
import { createStepper } from './stepper.js';
import { createTrim } from './trim.js';

const MAX_SIDE = 800;                 // 大きさの初期値は、長辺がこれ以下に収まる最大
const MIN_SIDE = 32;                  // これより小さくは縮めさせない
const MAX_SECONDS = 10;
const HEAVY_PIXELS = 80e6;            // 画素の総数がこれを超えたら、重いと知らせる
const RUNNING_MARK = 'gifchan-running';

const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');

let file = null, info = null, job = null, videoUrl = null, gifUrl = null;

function show(scene) {
  main.dataset.scene = scene;
  if (scene !== 'ready') $('video').pause();
}

const formatSeconds = (s) => `${s.toFixed(1)}秒`;
const formatSize = (w, h) => `${w} × ${h}`;
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function release(url) {
  if (url) URL.revokeObjectURL(url);
  return null;
}

// ---- 動画を選ぶ ----

$('file').addEventListener('change', (e) => {
  const chosen = e.target.files[0];
  e.target.value = '';          // 同じ動画をもう一度選んでも反応するように
  if (chosen) open(chosen);
});
for (const b of document.querySelectorAll('[data-pick]')) b.addEventListener('click', () => $('file').click());

async function open(chosen) {
  job?.abort();
  job = new AbortController();
  const { signal } = job;
  gifUrl = release(gifUrl);
  $('gif').removeAttribute('src');
  file = chosen;
  info = null;
  show('checking');
  try {
    info = await probe(chosen, { signal });
  } catch (e) {
    if (!(e instanceof Cancelled)) fail(e);
    return;
  }

  release(videoUrl);
  videoUrl = URL.createObjectURL(chosen);
  $('video').src = videoUrl;
  $('video').playbackRate = $('video').defaultPlaybackRate = Number(picked('speed'));
  $('long-note').hidden = info.duration <= MAX_SECONDS + 0.05;
  divisor = null;
  crop.open(info.width, info.height);
  trim.open(info.duration);
  refresh();
  show('ready');
}

// ---- 設定 ----

const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;
const seconds = (cs) => `${(cs / 100).toFixed(2)}秒`;

const trim = createTrim({ root: $('trim'), video: $('video'), maxSeconds: MAX_SECONDS, onChange: refresh });
const crop = createCrop({
  stage: $('stage'),
  frame: $('crop-frame'),
  steppers: { x: $('crop-x'), y: $('crop-y'), width: $('crop-width'), height: $('crop-height') },
  reset: $('crop-reset'),
  onChange: refresh,
});

// 大きさは「n分の1」の n で決まる。null の間は、切り抜いた範囲に合わせて自動で選ぶ
let divisor = null;
const sizeStep = createStepper($('size'), {
  label: '大きさ',
  // 「＋」で大きくなるように、n にマイナスを付けた数で持つ
  format: (v) => (v === -1 ? '元のまま' : `${-v}分の1`),
  onInput: (v) => { divisor = -v; refresh(); },
});

const fadeSteps = {
  sheets: createStepper($('fade-sheets'), { label: '枚数', min: 2, max: 15, value: 5, format: (v) => `${v}枚`, onInput: refresh }),
  sheetCs: createStepper($('fade-each'), { label: '1枚の表示時間', min: 2, max: 100, value: 10, format: seconds, onInput: refresh }),
  holdCs: createStepper($('fade-hold'), { label: '止める時間', min: 10, max: 500, step: 10, value: 50, format: seconds, onInput: refresh }),
};

function fadeOptions() {
  if (!$('fade').checked) return null;
  const hex = picked('fade-color') === 'free' ? $('fade-free').value : picked('fade-color');
  return {
    sheets: fadeSteps.sheets.value,
    sheetCs: fadeSteps.sheetCs.value,
    holdCs: fadeSteps.holdCs.value,
    color: [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
  };
}

/** 今の設定をひとまとめにする。これがそのまま裏方への注文書になる。 */
function readOptions() {
  const { width, height } = crop.box;
  return {
    start: trim.start,
    end: trim.end,
    crop: crop.box,
    divisor: divisor ?? chooseDivisor(width, height, MAX_SIDE),
    fps: Number(picked('fps')),
    speed: Number(picked('speed')),
    plays: Number(picked('plays')),
    fade: fadeOptions(),
    smooth: picked('shrink') === 'smooth',
    dither: $('dither').checked,
  };
}

/** 設定が変わるたびに、できあがりの予定と、部品どうしのつじつまを直す。 */
function refresh() {
  if (!info) return;
  const { width, height } = crop.box;
  const smallest = Math.max(1, Math.floor(Math.max(width, height) / MIN_SIDE));
  if (divisor > smallest) divisor = smallest;
  const o = readOptions();
  sizeStep.set({ min: -smallest, max: -1, value: -o.divisor });

  const out = shrunkSize(width, height, o.divisor);
  const plan = planFrames(o);
  const fade = o.fade ? fadeDelays(o.fade) : [];
  const cs = plan.reduce((sum, f) => sum + f.delayCs, 0) + fade.reduce((sum, d) => sum + d, 0);
  $('plan-size').textContent = formatSize(out.width, out.height);
  $('plan-length').textContent = `${formatSeconds(cs / 100)}・${plan.length + fade.length}コマ`;
  $('heavy-note').hidden = out.width * out.height * plan.length <= HEAVY_PIXELS;

  $('fade-fields').disabled = !o.fade;
  $('fade-free-row').hidden = picked('fade-color') !== 'free';
  $('fade-preview').replaceChildren(...fade.map((_, i) => {
    const chip = document.createElement('i');
    chip.style.background = `color-mix(in srgb, rgb(${o.fade.color}) ${((i + 1) / fade.length) * 100}%, #3cbcfc)`;
    return chip;
  }));
}
for (const input of document.querySelectorAll('.settings input')) input.addEventListener('input', refresh);
for (const input of document.querySelectorAll('[name=speed]')) {
  input.addEventListener('input', () => { $('video').playbackRate = $('video').defaultPlaybackRate = Number(input.value); });
}

// ---- 変換 ----

$('convert').addEventListener('click', start);
$('retry').addEventListener('click', () => (info ? start() : open(file)));
$('again').addEventListener('click', () => show('ready'));
$('cancel').addEventListener('click', () => {
  job?.abort();
  show('ready');
});

const PHASES = { read: '動画から絵を取り出しています', encode: '色をまとめて、GIFを書いています' };

async function start() {
  job?.abort();
  job = new AbortController();
  const { signal } = job;
  progress('read', 0);
  show('working');
  mark(true);
  const awake = await keepScreenOn();
  try {
    const result = await convert(file, info, readOptions(), { signal, onProgress: ({ phase, ratio }) => progress(phase, ratio) });
    finish(result);
  } catch (e) {
    if (!(e instanceof Cancelled)) fail(e);
  } finally {
    awake?.release().catch(() => {});
    if (job.signal === signal) mark(false);
  }
}

function progress(phase, ratio) {
  const percent = Math.floor(ratio * 100);
  $('phase').textContent = PHASES[phase];
  $('percent').textContent = `${percent}%`;
  $('bar').value = percent;
}

function finish({ blob, width, height, frameCount, lengthCs }) {
  release(gifUrl);
  gifUrl = URL.createObjectURL(blob);
  const img = $('gif');
  img.width = width;
  img.height = height;
  img.src = gifUrl;
  $('gif-size').textContent = formatSize(width, height);
  $('gif-bytes').textContent = formatBytes(blob.size);
  $('gif-length').textContent = `${formatSeconds(lengthCs / 100)}・${frameCount}コマ`;
  const save = $('save');
  save.href = gifUrl;
  save.download = `${file.name.replace(/\.[^.]*$/, '') || 'gifchan'}.gif`;
  $('saved-note').hidden = true;
  show('done');
}

$('save').addEventListener('click', () => { $('saved-note').hidden = false; });

function fail(e) {
  console.error(e.code ?? e, e.detail ?? '');
  const { title, reason, fixes } = describeProblem(e.code);
  $('problem-title').textContent = title;
  $('problem-reason').textContent = reason;
  $('problem-fixes').replaceChildren(...fixes.map((t) => Object.assign(document.createElement('li'), { textContent: t })));
  $('problem-code').textContent = `記号: ${e.code ?? 'unknown'}${e.detail ? ` / ${e.detail}` : ''}`;
  $('retry').hidden = !file;
  show('problem');
}

/** 変換中に画面が消えると処理が止まりがちなので、終わるまで点けておく（できない端末では何もしない）。 */
async function keepScreenOn() {
  try { return await navigator.wakeLock.request('screen'); } catch { return null; }
}

// メモリ不足で端末にアプリごと閉じられると、その場では何も知らせられない。
// 変換中の印を残しておき、次に開いたとき印があれば知らせる。
function mark(on) {
  try {
    if (on) localStorage.setItem(RUNNING_MARK, '1');
    else localStorage.removeItem(RUNNING_MARK);
  } catch { /* 印を残せない設定でも、変換そのものはできる */ }
}
window.addEventListener('pagehide', () => mark(false));
try {
  if (localStorage.getItem(RUNNING_MARK)) {
    mark(false);
    fail({ code: 'crashed' });
  }
} catch { /* 同上 */ }

// ---- オフライン用の保存と、新しい版への切り替え ----

if ('serviceWorker' in navigator) {
  const offerUpdate = (worker) => {
    $('update').hidden = false;
    $('update-now').onclick = () => {
      navigator.serviceWorker.addEventListener('controllerchange', () => location.reload(), { once: true });
      worker.postMessage('skip-waiting');
    };
  };
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    const watch = (worker) => worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) offerUpdate(worker);
    });
    if (reg.waiting && navigator.serviceWorker.controller) offerUpdate(reg.waiting);
    watch(reg.installing);
    reg.addEventListener('updatefound', () => watch(reg.installing));
  }).catch((e) => console.error('service worker', e));
  navigator.serviceWorker.ready.then(() => { $('offline').hidden = false; });
}
