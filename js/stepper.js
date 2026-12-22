// 「−　値　＋」の部品。押し続けると連続で動く。

export function createStepper(root, { label, min = 0, max = 0, step = 1, value = 0, format = String, onInput = () => {} }) {
  const state = { min, max, value };
  const button = (text, name, dir) => {
    const b = Object.assign(document.createElement('button'), { type: 'button', textContent: text });
    b.setAttribute('aria-label', `${label}を${name}`);
    let timer = 0, held = false, down = false;
    const stop = () => { clearTimeout(timer); down = false; };
    const repeat = (wait) => { timer = setTimeout(() => { held = true; if (move(dir)) repeat(60); }, wait); };
    b.addEventListener('pointerdown', () => { stop(); down = true; held = false; repeat(450); });
    // 指には click ではなく「離した」で応える。枠を勢いよく動かした直後は、ブラウザが click を捨てることがあるため
    b.addEventListener('pointerup', () => { const tap = down && !held; stop(); if (tap) move(dir); });
    for (const type of ['pointercancel', 'pointerleave']) b.addEventListener(type, stop);
    b.addEventListener('click', (e) => { if (e.detail === 0) move(dir); });   // キーボードや読み上げ機能からの操作
    b.addEventListener('contextmenu', (e) => e.preventDefault());   // 長押しのメニューを出さない
    return b;
  };
  const minus = button('−', '減らす', -1), plus = button('＋', '増やす', 1);
  const out = document.createElement('output');
  root.classList.add('stepper');
  root.append(minus, out, plus);

  const clamp = (v) => Math.min(state.max, Math.max(state.min, v));
  function draw() {
    out.textContent = format(state.value);
    minus.disabled = state.value <= state.min;
    plus.disabled = state.value >= state.max;
  }
  function move(dir) {
    // 0.1 を足し続けたときの細かい端数を消しておく
    const next = clamp(Math.round((state.value + dir * step) * 1000) / 1000);
    if (next === state.value) return false;
    state.value = next;
    draw();
    onInput(next);
    return true;
  }
  draw();
  return {
    get value() { return state.value; },
    /** 外から値や範囲を変える。onInput は呼ばない。 */
    set(changes) {
      Object.assign(state, changes);
      state.value = clamp(state.value);
      draw();
    },
  };
}
