// コマの編集。サムネイルの一覧から選んで、消したり表示時間を変えたりする。
// ここで作るのは「どのコマをどう変えるか」の覚え書きだけ。GIF は裏方が作り直す。
import { createStepper } from './stepper.js';

const seconds = (cs) => `${(cs / 100).toFixed(2)}秒`;

export function createFrameEditor({ grid, summary, hint, mode, tools, time, quick, buttons }) {
  let items = [];          // { baseCs, delayCs, removed, selected, tile, label }
  let anchor = null;       // 範囲で選ぶときの、はじめのコマ
  let mixed = false;

  const chosen = () => items.filter((f) => f.selected);
  const kept = () => items.filter((f) => !f.removed);
  const byRange = () => mode.querySelector(':checked').value === 'range';

  const timeStep = createStepper(time, {
    label: '表示時間', min: 2, max: 1000, value: 10,
    format: (v) => (mixed ? 'まちまち' : seconds(v)),
    onInput: setTime,
  });

  function setTime(cs) {
    for (const f of chosen()) f.delayCs = cs;
    draw();
  }
  function setRemoved(removed) {
    for (const f of chosen()) Object.assign(f, { removed, selected: false });
    draw();
  }
  function selectAll(selected) {
    for (const f of items) f.selected = selected;
    anchor = null;
    draw();
  }

  function tap(index) {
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
    buttons.apply.disabled = !rest.length;
    if (selected.length) {
      mixed = selected.some((f) => f.delayCs !== selected[0].delayCs);
      timeStep.set({ value: selected[0].delayCs });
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
  buttons.reset.addEventListener('click', () => {
    for (const f of items) Object.assign(f, { removed: false, delayCs: f.baseCs, selected: false });
    anchor = null;
    draw();
  });

  return {
    changes,
    /** @param plan 元の予定（planFrames の答え） @param edits 前回までの変更 @param thumbs 裏方が作った小さな絵 */
    open(plan, edits, thumbs) {
      anchor = null;
      items = plan.map((p, i) => {
        const canvas = Object.assign(document.createElement('canvas'), { width: thumbs.width, height: thumbs.height });
        const pixels = new Uint8ClampedArray(thumbs.list[i].buffer);
        canvas.getContext('2d').putImageData(new ImageData(pixels, thumbs.width, thumbs.height), 0, 0);
        const number = Object.assign(document.createElement('b'), { textContent: i + 1 });
        const label = document.createElement('span');
        const tile = Object.assign(document.createElement('button'), { type: 'button', className: 'tile' });
        tile.append(canvas, number, label);
        tile.addEventListener('click', () => tap(i));
        return { baseCs: p.delayCs, delayCs: p.delayCs, removed: false, selected: false, ...edits[i], tile, label };
      });
      grid.replaceChildren(...items.map((f) => f.tile));
      grid.parentElement.scrollTop = 0;
      draw();
    },
  };
}
