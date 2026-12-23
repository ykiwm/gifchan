// コマの編集。サムネイルの一覧から選んで、消したり表示時間を変えたりする。
// ここで作るのは「どのコマをどう変えるか」の覚え書きだけ。GIF は裏方が作り直す。
import { thinFrames } from './encode.js';
import { createStepper } from './stepper.js';

const seconds = (cs) => `${(cs / 100).toFixed(2)}秒`;

export function createFrameEditor({ measure, showSize, grid, summary, hint, mode, tools, time, quick, thin, buttons }) {
  let items = [];          // { baseCs, delayCs, removed, selected, tile, label }
  let anchor = null;       // 範囲で選ぶときの、はじめのコマ
  let mixed = false;
  let history = [];        // 「1つ取り消す」用の、変える前の状態
  let sized = null;        // 最後に容量をたずねたコマの並び
  let sizeTimer = 0;
  let nudging = false;     // 同じ選び方のまま時間を変え続けている間は、まとめて 1 回と数える

  // コマが何百枚あっても軽いように、絵は一覧の中で見えそうになってから描く
  const seen = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) if (isIntersecting) { target.paint(); seen.unobserve(target); }
  }, { root: grid.parentElement, rootMargin: '600px' });

  const chosen = () => items.filter((f) => f.selected);
  const kept = () => items.filter((f) => !f.removed);
  const byRange = () => mode.querySelector(':checked').value === 'range';

  const timeStep = createStepper(time, {
    label: '表示時間', min: 2, max: 1000, value: 10,
    format: (v) => (mixed ? 'まちまち' : seconds(v)),
    onInput: setTime,
  });

  const thinKeep = createStepper(thin.keep, { label: '残す数', min: 1, max: 20, value: 1, format: (v) => `${v}コマ`, onInput: draw });
  const thinDrop = createStepper(thin.drop, { label: '消す数', min: 1, max: 20, value: 1, format: (v) => `${v}コマ`, onInput: draw });

  function remember() {
    history.push(items.map(({ delayCs, removed }) => ({ delayCs, removed })));
    nudging = false;
  }
  function undo() {
    history.pop().forEach((before, i) => Object.assign(items[i], before));
    nudging = false;
    draw();
  }

  /** 間引く相手（選んだコマ。選んでいなければ全部）と、間引いた後の姿 */
  function planThin() {
    const pool = chosen().length ? chosen() : items;
    const targets = pool.filter((f) => !f.removed);
    const after = thinFrames(targets.map((f) => f.delayCs), { keep: thinKeep.value, drop: thinDrop.value, addTime: thin.addTime.checked });
    return { targets, after };
  }
  function applyThin() {
    const { targets, after } = planThin();
    remember();
    targets.forEach((f, i) => Object.assign(f, after[i]));
    for (const f of items) f.selected = false;
    anchor = null;
    draw();
  }

  /** 残るコマの並びが変わったら、容量を見積もり直してもらう。続けて変えている間は待つ。 */
  function askSize() {
    const numbers = items.flatMap((f, i) => (f.removed ? [] : [i]));
    const key = numbers.join();
    if (key === sized) return;
    sized = key;
    clearTimeout(sizeTimer);
    showSize(numbers.length ? 'busy' : null);
    if (!numbers.length) return;
    sizeTimer = setTimeout(() => measure(numbers, (bytes) => { if (sized === key) showSize(bytes); }), 150);
  }

  function setTime(cs) {
    if (!nudging) remember();
    nudging = true;
    for (const f of chosen()) f.delayCs = cs;
    draw();
  }
  function setRemoved(removed) {
    remember();
    for (const f of chosen()) Object.assign(f, { removed, selected: false });
    draw();
  }
  function selectAll(selected) {
    nudging = false;
    for (const f of items) f.selected = selected;
    anchor = null;
    draw();
  }

  function tap(index) {
    nudging = false;
    if (!byRange()) {
      items[index].selected = !items[index].selected;
    } else if (anchor === null) {
      anchor = index;
      items[index].selected = true;
    } else {
      const [from, to] = [Math.min(anchor, index), Math.max(anchor, index)];
      for (let i = from; i <= to; i++) items[i].selected = true;
      anchor = null;
    }
    draw();
  }

  function draw() {
    items.forEach((f, i) => {
      f.tile.setAttribute('aria-pressed', f.selected);
      f.tile.classList.toggle('removed', f.removed);
      f.label.textContent = f.removed ? '消す' : seconds(f.delayCs);
      f.tile.setAttribute('aria-label', `${i + 1}コマ目 ${f.label.textContent}`);
    });
    const selected = chosen(), rest = kept();
    const cs = rest.reduce((sum, f) => sum + f.delayCs, 0);
    summary.textContent = `残り${rest.length}コマ・${(cs / 100).toFixed(1)}秒`;
    hint.textContent = selected.length && anchor === null ? `${selected.length}コマを選んでいます`
      : !byRange() ? '変えたいコマに触れて選びます'
      : anchor === null ? '範囲の、はじめのコマに触れます'
      : `${anchor + 1}コマ目から。終わりのコマに触れます`;
    tools.disabled = !selected.length;
    buttons.none.disabled = !selected.length;
    buttons.remove.disabled = selected.every((f) => f.removed);
    buttons.restore.disabled = !selected.some((f) => f.removed);
    buttons.reset.disabled = !Object.keys(changes()).length;
    askSize();
    buttons.undo.disabled = !history.length;
    buttons.apply.disabled = !rest.length;
    const { targets, after } = planThin();
    const left = after.filter((f) => !f.removed).length;
    thin.preview.textContent = `${selected.length ? '選んだ' : '全部の'}${targets.length}コマ → ${left}コマ`;
    thin.apply.disabled = left === targets.length;
    if (selected.length) {
      mixed = selected.some((f) => f.delayCs !== selected[0].delayCs);
      const value = selected[0].delayCs;
      timeStep.set({ max: Math.max(1000, value), value });   // 間引きで 10 秒を超えたコマも、そのまま見せる
    }
  }

  /** 元の予定から変えた所だけを、コマの番号ごとにまとめる。 */
  function changes() {
    const out = {};
    items.forEach((f, i) => {
      if (f.removed) out[i] = { removed: true, delayCs: f.delayCs };
      else if (f.delayCs !== f.baseCs) out[i] = { delayCs: f.delayCs };
    });
    return out;
  }

  mode.addEventListener('input', () => { anchor = null; draw(); });
  for (const b of quick.querySelectorAll('button')) b.addEventListener('click', () => setTime(Number(b.value)));
  buttons.all.addEventListener('click', () => selectAll(true));
  buttons.none.addEventListener('click', () => selectAll(false));
  buttons.remove.addEventListener('click', () => setRemoved(true));
  buttons.restore.addEventListener('click', () => setRemoved(false));
  thin.addTime.addEventListener('input', draw);
  thin.apply.addEventListener('click', applyThin);
  buttons.undo.addEventListener('click', undo);
  buttons.reset.addEventListener('click', () => {
    remember();
    for (const f of items) Object.assign(f, { removed: false, delayCs: f.baseCs, selected: false });
    anchor = null;
    draw();
  });

  return {
    changes,
    /** @param plan 元の予定（planFrames の答え） @param edits 前回までの変更 @param thumbs 裏方が作った小さな絵 */
    open(plan, edits, thumbs) {
      anchor = null;
      history = [];
      sized = null;
      nudging = false;
      items = plan.map((p, i) => {
        const canvas = Object.assign(document.createElement('canvas'), { width: thumbs.width, height: thumbs.height });
        canvas.paint = () => {
          const pixels = new Uint8ClampedArray(thumbs.list[i].buffer);
          canvas.getContext('2d').putImageData(new ImageData(pixels, thumbs.width, thumbs.height), 0, 0);
        };
        const number = Object.assign(document.createElement('b'), { textContent: i + 1 });
        const label = document.createElement('span');
        const tile = Object.assign(document.createElement('button'), { type: 'button', className: 'tile' });
        tile.append(canvas, number, label);
        tile.addEventListener('click', () => tap(i));
        return { baseCs: p.delayCs, delayCs: p.delayCs, removed: false, selected: false, ...edits[i], tile, label };
      });
      grid.replaceChildren(...items.map((f) => f.tile));
      seen.disconnect();
      for (const canvas of grid.querySelectorAll('canvas')) seen.observe(canvas);
      grid.parentElement.scrollTop = 0;
      draw();
    },
  };
}
