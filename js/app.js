// 画面の動き。どの場面を出すかは <main data-scene="..."> で切り替える。
import { Cancelled, convert, createSizer, probe } from './convert.js';
import { createCrop } from './crop.js';
import { editPlan, fadeDelays, longestSpan, makePlan } from './encode.js';
import { createFrameEditor } from './frames.js';
import { describeProblem } from './messages.js';
import { GifPlayer } from './player.js';
import { chooseDivisor, shrunkSize } from './shrink.js';
import { createStepper } from './stepper.js';
import { createTrim } from './trim.js';

const MAX_SIDE = 800;                 // 大きさの初期値は、長辺がこれ以下に収まる最大
const MIN_SIDE = 32;                  // これより小さくは縮めさせない
const MAX_SECONDS = 60;               // 一度に GIF にできる、動画の長さ（決めたわけは PLAN.md の段9）
const FIRST_SECONDS = 20;             // 動画を開いたとき、はじめに選んでおく長さ
const MAX_FRAMES = 1800;              // 元が GIF のときは、長さではなくコマ数で限る（1 コマを長く止めた作品もあるため）
const SIZE_GOAL = 1024 * 1024;         // note に貼れる目安。編集中、超えていたら知らせる
const HEAVY_PIXELS = 80e6;            // 画素の総数がこれを超えたら、重いと知らせる
const RUNNING_MARK = 'gifchan-running';

const $ = (id) => document.getElementById(id);
const main = document.querySelector('main');
const gifPlayer = new GifPlayer($('gif-source'));
const players = [$('video'), gifPlayer];

let file = null, info = null, job = null, videoUrl = null, gifUrl = null;
let edits = null;                     // コマの編集 { key, changes }。key は、どんな予定に対する編集か
let made = null;                      // 最後に作った GIF の { key, plan, thumbs, sizing, kept, bytes }
let sizer = null;                     // コマの編集中に容量を見積もる裏方

function show(scene) {
  main.dataset.scene = scene;
  if (scene !== 'ready') for (const p of players) p.pause();
}

const formatSeconds = (s) => `${s.toFixed(1)}秒`;
const formatSize = (w, h) => `${w} × ${h}`;
function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1023.5 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function release(url) {
  if (url) URL.revokeObjectURL(url);
  return null;
}

// ---- 動画か GIF を選ぶ ----

$('file').addEventListener('change', (e) => {
  const chosen = e.target.files[0];
  e.target.value = '';          // 同じファイルをもう一度選んでも反応するように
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
  info = edits = made = null;
  dropSizer();
  show('checking');
  try {
    info = await probe(chosen, { signal });
  } catch (e) {
    if (!(e instanceof Cancelled)) fail(e);
    return;
  }

  const fromGif = info.route === 'gif';
  videoUrl = release(videoUrl);
  gifPlayer.close();
  $('video').removeAttribute('src');
  $('video').load();
  if (fromGif) {
    gifPlayer.open(chosen, info).catch((e) => console.warn('GIFのプレビュー', e));
  } else {
    videoUrl = URL.createObjectURL(chosen);
    $('video').src = videoUrl;
  }
  setPlaybackRate();
  setPlays(info);
  $('video').hidden = fromGif;
  $('gif-source').hidden = $('gif-note').hidden = $('clear-note').hidden = !fromGif;
  if (!info.clear) $('clear-note').hidden = true;
  $('fps').hidden = fromGif;
  $('convert').textContent = fromGif ? 'GIFを作る' : 'GIFに変える';

  const max = fromGif ? longestSpan(info.frames, MAX_FRAMES) : MAX_SECONDS;
  const first = fromGif ? max : FIRST_SECONDS;
  $('long-note').hidden = info.duration <= first + 0.05;
  $('long-limit').textContent = fromGif ? `${MAX_FRAMES}コマまで` : `${MAX_SECONDS}秒まで`;
  $('long-now').textContent = formatSeconds(first);
  divisor = fromGif ? 1 : null;
  crop.open(info.width, info.height);
  trim.open({ player: fromGif ? gifPlayer : $('video'), seconds: info.duration, max, first });
  refresh();
  show('ready');
}

// ---- 設定 ----

const picked = (name) => document.querySelector(`[name=${name}]:checked`).value;
const seconds = (cs) => `${(cs / 100).toFixed(2)}秒`;

/** プレビューの再生も、「速さ」の設定に合わせる。 */
function setPlaybackRate() {
  for (const p of players) p.playbackRate = p.defaultPlaybackRate = Number(picked('speed'));
}

/** GIF を開いたら、くり返しの回数は元の GIF に合わせる。次に動画を開いたら「ずっと」にもどす。 */
let playsFromGif = false;
function setPlays({ route, plays }) {
  if (route !== 'gif' && !playsFromGif) return;
  playsFromGif = route === 'gif';
  const input = document.querySelector(`[name=plays][value="${plays}"]`) ?? document.querySelector('[name=plays][value="0"]');
  input.checked = true;
}

const trim = createTrim({ root: $('trim'), players, onChange: refresh });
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
  const options = {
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
  return { ...options, edits: edits?.key === planKey(options) ? edits.changes : {} };
}

/** 取り出すコマの並びが決まる設定。ここが変わると、前のコマの編集は当てはまらなくなる。 */
const planKey = ({ start, end, fps, speed }) => [start, end, fps, speed].join();

/** コマの編集が残っているか、使えなくなったかを知らせる。 */
function editNote(o) {
  const all = Object.values(edits?.changes ?? {});
  if (!all.length) return '';
  if (edits.key !== planKey(o)) return '時間・コマ数・速さを変えたので、コマの編集は使われません。元の設定にもどすと、また使われます。';
  const removed = all.filter((e) => e.removed).length;
  const parts = [removed && `${removed}コマを消す`, all.length - removed && `${all.length - removed}コマの時間を変える`];
  return `コマの編集（${parts.filter(Boolean).join('・')}）が入っています。`;
}

/** 設定が変わるたびに、できあがりの予定と、部品どうしのつじつまを直す。 */
function refresh() {
  if (!info) return;
  const { width, height } = crop.box;
  const smallest = Math.max(1, Math.min(width, height, Math.floor(Math.max(width, height) / MIN_SIDE)));
  if (divisor > smallest) divisor = smallest;
  const o = readOptions();
  sizeStep.set({ min: -smallest, max: -1, value: -o.divisor });

  const out = shrunkSize(width, height, o.divisor);
  const plan = editPlan(makePlan(info, o), o.edits).filter((f) => !f.removed);
  const note = editNote(o);
  $('edit-note').textContent = note;
  $('edit-note').hidden = !note;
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
  input.addEventListener('input', setPlaybackRate);
}

// ---- 変換 ----

let cameFrom = 'ready';               // 中止したときに戻る場面
$('convert').addEventListener('click', () => { cameFrom = 'ready'; start(); });
$('retry').addEventListener('click', () => (info ? start() : open(file)));
$('again').addEventListener('click', () => { refresh(); show('ready'); });
$('cancel').addEventListener('click', () => {
  job?.abort();
  refresh();
  show(cameFrom);
});

const PHASES = { read: '絵を取り出しています', encode: '色をまとめて、GIFを書いています' };

async function start() {
  job?.abort();
  job = new AbortController();
  const { signal } = job;
  progress('read', 0);
  show('working');
  mark(true);
  const awake = await keepScreenOn();
  try {
    const options = readOptions();
    const result = await convert(file, info, options, { signal, onProgress: ({ phase, ratio }) => progress(phase, ratio) });
    const plan = makePlan(info, options);
    const kept = editPlan(plan, options.edits).flatMap((f, i) => (f.removed ? [] : [i]));
    made = { key: planKey(options), plan, kept, bytes: result.blob.size, thumbs: result.thumbs, sizing: result.sizing };
    dropSizer();
    if (edits?.key !== made.key) edits = null;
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
  // 元が GIF なら、元のファイルと見分けがつくように名前を変える
  const name = file.name.replace(/\.[^.]*$/, '') || 'gifchan';
  save.download = info.route === 'gif' ? `${name.replace(/-edit$/, '')}-edit.gif` : `${name}.gif`;
  $('saved-note').hidden = true;
  show('done');
}

// ---- コマの編集 ----

function dropSizer() {
  sizer?.close();
  sizer = null;
}

/** @param size 見積もったバイト数。'busy' は計算中、null は出せないとき */
function showSize(size) {
  const over = size > SIZE_GOAL;
  $('edit-size').textContent = size === null ? '' : size === 'busy' ? '容量を計算中…'
    : `容量 約${formatBytes(size)}${over ? '（1MBを超えます）' : ''}`;
  $('edit-size').classList.toggle('over', over);
}

const editor = createFrameEditor({
  measure: (kept, reply) => sizer.measure(kept, reply),
  showSize,
  grid: $('frames'),
  summary: $('edit-summary'),
  hint: $('edit-hint'),
  mode: $('edit-mode'),
  tools: $('edit-tools'),
  time: $('edit-time'),
  quick: $('edit-quick'),
  thin: { keep: $('thin-keep'), drop: $('thin-drop'), addTime: $('thin-add-time'), preview: $('thin-preview'), apply: $('thin-apply') },
  buttons: {
    all: $('edit-all'), none: $('edit-none'), remove: $('edit-remove'), restore: $('edit-restore'),
    undo: $('edit-undo'), reset: $('edit-reset'), apply: $('edit-apply'),
  },
});
$('edit').addEventListener('click', () => {
  sizer ??= createSizer(made.sizing, { kept: made.kept, bytes: made.bytes });
  editor.open(made.plan, edits?.changes ?? {}, made.thumbs);
  show('edit');
});
$('edit-back').addEventListener('click', () => show('done'));
$('edit-apply').addEventListener('click', () => {
  edits = { key: made.key, changes: editor.changes() };
  cameFrom = 'edit';
  start();
});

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
const shared = new URLSearchParams(location.search).has('shared');
try {
  if (!shared && localStorage.getItem(RUNNING_MARK)) {
    mark(false);
    fail({ code: 'crashed' });
  }
} catch { /* 同上 */ }

// ---- 共有メニューから開かれたとき ----

if (shared) {
  history.replaceState(null, '', './');   // 開き直したときに、もう一度受け取ろうとしないように
  show('checking');
  takeShared().then((sent) => (sent ? open(sent) : fail({ code: 'share' })));
}

/** 動画や GIF は、いったんオフライン係（sw.js）が端末の中で預かっている。それを受け取る。 */
function takeShared() {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => resolve(data);
    setTimeout(resolve, 10000, null);
    navigator.serviceWorker?.ready.then((reg) => reg.active.postMessage('take-shared', [port2]));
  });
}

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
  navigator.serviceWorker.ready.then(() => {
    $('offline').hidden = false;
    // 端末の空きが減っても、オフライン係を勝手に消さないようブラウザに頼む。
    // 係がいないと、共有された動画を端末の中で受け止められない（README の「外へ送らない仕組み」を参照）
    navigator.storage?.persist?.().catch(() => {});
  });
}
