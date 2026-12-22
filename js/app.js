// 画面の動き。どの場面を出すかは <main data-scene="..."> で切り替える。
import { Cancelled, convert, probe } from './convert.js';
import { describeProblem } from './messages.js';
import { chooseDivisor, shrunkSize } from './shrink.js';

const MAX_SIDE = 800;
const DEFAULTS = { fps: 10, maxSeconds: 10, loop: 0 };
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

  const long = info.duration > DEFAULTS.maxSeconds + 0.05;
  $('video-size').textContent = formatSize(info.width, info.height);
  $('video-length').textContent = formatSeconds(info.duration);
  $('long-note').hidden = !long;
  const n = chooseDivisor(info.width, info.height, MAX_SIDE);
  const out = shrunkSize(info.width, info.height, n);
  $('plan-size').textContent = `${formatSize(out.width, out.height)}（${n === 1 ? '元のまま' : `${n}分の1`}）`;
  $('plan-length').textContent = formatSeconds(Math.min(info.duration, DEFAULTS.maxSeconds));
  show('ready');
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
    const result = await convert(file, info, {
      ...DEFAULTS,
      divisor: chooseDivisor(info.width, info.height, MAX_SIDE),
      smooth: document.querySelector('[name=shrink]:checked').value === 'smooth',
      dither: $('dither').checked,
    }, { signal, onProgress: ({ phase, ratio }) => progress(phase, ratio) });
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

function finish({ blob, width, height, frameCount }) {
  release(gifUrl);
  gifUrl = URL.createObjectURL(blob);
  const img = $('gif');
  img.width = width;
  img.height = height;
  img.src = gifUrl;
  $('gif-size').textContent = formatSize(width, height);
  $('gif-bytes').textContent = formatBytes(blob.size);
  $('gif-frames').textContent = `${frameCount}コマ`;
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
