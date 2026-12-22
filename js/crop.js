// 範囲の切り抜き。動画に重ねた枠を指で動かす。値はすべて、元の動画の画素の数。
import { createStepper } from './stepper.js';

const MIN_SIDE = 16;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// つまみの名前 → [横に動かす辺, 縦に動かす辺]（-1 は左・上、1 は右・下、0 は動かさない）
const GRIPS = { nw: [-1, -1], n: [0, -1], ne: [1, -1], w: [-1, 0], e: [1, 0], sw: [-1, 1], s: [0, 1], se: [1, 1] };

export function createCrop({ stage, frame, steppers, reset, onChange }) {
  let width = 0, height = 0;
  let box = { x: 0, y: 0, width: 0, height: 0 };

  const minOf = (full) => Math.min(MIN_SIDE, full);
  const px = (v) => `${v}`;
  const step = (name, label) => createStepper(steppers[name], {
    label, format: px, onInput: (v) => set({ ...box, [name]: v }),
  });
  const steps = { x: step('x', '左の位置'), y: step('y', '上の位置'), width: step('width', '幅'), height: step('height', '高さ') };

  function set(next) {
    box = next;
    draw();
    onChange();
  }

  function draw() {
    const s = frame.style;
    s.left = `${(box.x / width) * 100}%`;
    s.top = `${(box.y / height) * 100}%`;
    s.width = `${(box.width / width) * 100}%`;
    s.height = `${(box.height / height) * 100}%`;
    steps.x.set({ min: 0, max: width - box.width, value: box.x });
    steps.y.set({ min: 0, max: height - box.height, value: box.y });
    steps.width.set({ min: minOf(width), max: width - box.x, value: box.width });
    steps.height.set({ min: minOf(height), max: height - box.y, value: box.height });
    reset.disabled = box.width === width && box.height === height;
  }

  /** 1 つの向き（横か縦）について、辺を by だけ動かした後の [位置, 長さ] */
  function pull(side, pos, len, by, full) {
    const min = minOf(full);
    if (side < 0) { const p = clamp(pos + by, 0, pos + len - min); return [p, pos + len - p]; }
    if (side > 0) return [pos, clamp(len + by, min, full - pos)];
    return [pos, len];
  }

  frame.addEventListener('pointerdown', (e) => {
    if (!width || !e.isPrimary) return;
    e.preventDefault();
    const grip = GRIPS[e.target.dataset.grip];
    const from = box, scale = width / stage.getBoundingClientRect().width;
    frame.setPointerCapture(e.pointerId);
    const onMove = (m) => {
      if (m.pointerId !== e.pointerId) return;
      const dx = Math.round((m.clientX - e.clientX) * scale), dy = Math.round((m.clientY - e.clientY) * scale);
      if (grip) {
        const [x, w] = pull(grip[0], from.x, from.width, dx, width);
        const [y, h] = pull(grip[1], from.y, from.height, dy, height);
        set({ x, y, width: w, height: h });
      } else {
        set({ ...from, x: clamp(from.x + dx, 0, width - from.width), y: clamp(from.y + dy, 0, height - from.height) });
      }
    };
    const stop = (u) => {
      if (u.pointerId !== e.pointerId) return;
      frame.removeEventListener('pointermove', onMove);
      frame.removeEventListener('pointerup', stop);
      frame.removeEventListener('pointercancel', stop);
    };
    frame.addEventListener('pointermove', onMove);
    frame.addEventListener('pointerup', stop);
    frame.addEventListener('pointercancel', stop);
  });
  for (const name of Object.keys(GRIPS)) {
    const grip = document.createElement('span');
    grip.dataset.grip = name;
    frame.append(grip);
  }

  const whole = () => ({ x: 0, y: 0, width, height });
  reset.addEventListener('click', () => set(whole()));

  return {
    get box() { return box; },
    open(w, h) {
      width = w;
      height = h;
      stage.style.setProperty('--ratio', w / h);
      box = whole();
      draw();
    },
  };
}
