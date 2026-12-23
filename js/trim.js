// 時間の切り出し。帯の上の 2 つのつまみで、使う始まりと終わりを決める。
// 長さは最長 maxSeconds（ファイルを開くたびに決まる）。超えるように動かすと、反対側のつまみがついてくる。
import { createStepper } from './stepper.js';

const MIN_SECONDS = 0.1;
const tidy = (v) => Math.round(v * 10) / 10;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function formatClock(s) {
  const t = Math.round(s * 10);
  return `${Math.floor(t / 600)}:${String(Math.floor(t / 10) % 60).padStart(2, '0')}.${t % 10}`;
}

/** @param players 絵を映す役。<video> と、それと同じ操作ができる GifPlayer。どちらを使うかは open で決める */
export function createTrim({ root, players, onChange }) {
  const $ = (name) => root.querySelector(`[data-trim=${name}]`);
  const track = $('track'), range = $('range'), head = $('head'), play = $('play');
  let start = 0, end = 0, duration = 0, maxSeconds = 0;
  let video = players[0];
  const listen = (type, fn) => { for (const p of players) p.addEventListener(type, () => { if (p === video) fn(); }); };

  // 0.1 秒きざみにそろえる。いちばん右だけは、端数のある本当の長さを使う
  const neat = (v) => (v >= duration ? duration : tidy(v));
  const steps = {
    start: createStepper($('start'), { label: '始まり', step: 0.1, format: formatClock, onInput: (v) => set('start', neat(v)) }),
    end: createStepper($('end'), { label: '終わり', step: 0.1, format: formatClock, onInput: (v) => set('end', neat(v)) }),
  };

  // ---- 値を変える ----
  function set(which, value) {
    if (which === 'start') {
      start = clamp(value, 0, Math.max(0, duration - MIN_SECONDS));
      end = clamp(end, Math.min(duration, start + MIN_SECONDS), start + maxSeconds);
      peek(start);
    } else {
      end = clamp(value, Math.min(duration, MIN_SECONDS), duration);
      start = clamp(start, Math.max(0, end - maxSeconds), Math.max(0, end - MIN_SECONDS));
      peek(Math.max(start, end - 0.05));
    }
    draw();
    onChange();
  }
  function slide(toStart) {
    const length = end - start;
    start = clamp(tidy(toStart), 0, duration - length);
    end = Math.min(duration, start + length);
    peek(start);
    draw();
    onChange();
  }

  function draw() {
    root.style.setProperty('--from', start / duration);
    root.style.setProperty('--to', end / duration);
    steps.start.set({ min: 0, max: duration, value: start });
    steps.end.set({ min: 0, max: duration, value: end });
    drawHead();
  }
  function drawHead() {
    root.style.setProperty('--now', clamp(video.currentTime / duration || 0, 0, 1));
  }

  // ---- 動画に今の所を映す（前の移動が終わるまで、次の移動は待たせる） ----
  let wanted = null;
  function peek(time) {
    video.pause();
    wanted = time;
    if (!video.seeking) seekWanted();
  }
  function seekWanted() {
    if (wanted === null) return;
    video.currentTime = wanted;
    wanted = null;
  }
  listen('seeked', () => { seekWanted(); drawHead(); });

  // ---- 再生は、選んだ所だけをくり返す ----
  play.addEventListener('click', () => {
    if (!video.paused) return video.pause();
    if (video.currentTime < start || video.currentTime >= end - 0.1) video.currentTime = start;
    video.play().catch(() => {});
  });
  const showPlaying = () => {
    play.textContent = video.paused ? '▶' : '❚❚';
    play.setAttribute('aria-label', video.paused ? '再生' : '一時停止');
  };
  listen('play', () => { showPlaying(); requestAnimationFrame(watch); });
  listen('pause', showPlaying);
  listen('ended', () => { video.currentTime = start; video.play().catch(() => {}); });
  function watch() {
    if (video.paused) return;
    if (video.currentTime >= end && !video.seeking) video.currentTime = start;
    drawHead();
    requestAnimationFrame(watch);
  }

  // ---- 指の操作 ----
  const timeAt = (x) => { const r = track.getBoundingClientRect(); return ((x - r.left) / r.width) * duration; };
  function drag(element, begin) {
    element.addEventListener('pointerdown', (e) => {
      if (!duration) return;
      e.preventDefault();
      e.stopPropagation();
      element.setPointerCapture(e.pointerId);
      const move = begin(timeAt(e.clientX));
      const onMove = (m) => { if (m.pointerId === e.pointerId) move(timeAt(m.clientX)); };
      const stop = () => {
        element.removeEventListener('pointermove', onMove);
        element.removeEventListener('pointerup', stop);
        element.removeEventListener('pointercancel', stop);
      };
      element.addEventListener('pointermove', onMove);
      element.addEventListener('pointerup', stop);
      element.addEventListener('pointercancel', stop);
    });
  }
  for (const which of ['start', 'end']) {
    drag($(`${which}-grip`), (at) => {
      const gap = (which === 'start' ? start : end) - at;
      return (now) => set(which, neat(now + gap));
    });
  }
  const scrub = (at) => { peek(clamp(at, 0, duration)); return (now) => peek(clamp(now, 0, duration)); };
  drag(track, scrub);
  drag(range, (at) => {
    const move = scrub(at);           // 軽く触れただけなら、その時刻の絵を見せる
    if (end - start >= duration) return move;
    const gap = start - at;
    return (now) => slide(now + gap);
  });
  showPlaying();

  return {
    get start() { return start; },
    get end() { return end; },
    /** @param max 使える最長の秒数 @param first はじめに選んでおく秒数 */
    open({ player, seconds, max, first }) {
      video = player;
      duration = seconds;
      maxSeconds = max;
      showPlaying();
      start = 0;
      end = Math.min(duration, first);
      head.hidden = false;
      draw();
      peek(0);
    },
  };
}
