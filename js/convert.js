// 画面側と裏方（Worker）の橋渡し。動画や GIF を調べる probe と、変換する convert の 2 つを使う。

const problem = (code, detail = '') => Object.assign(new Error(code), { code, detail });

export class Cancelled extends Error {}

/**
 * 裏方を 1 人雇う。返す dismiss を呼ぶと、その場で仕事をやめさせられる。
 *
 * 裏方のファイルを直接開かず、いったん blob: に包むのには訳がある。直接開くと、index.html に
 * 書いた通信の制限（CSP）が裏方には効かない。blob: 経由なら制限がそのまま引き継がれる。
 */
function hire(script) {
  const code = `import ${JSON.stringify(new URL(script, import.meta.url).href)};`;
  const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  const worker = new Worker(url, { type: 'module' });
  return { worker, dismiss: () => { worker.terminate(); URL.revokeObjectURL(url); } };
}

/**
 * 編集中の容量の見積もり役。measure(コマ番号の並び, 答えを受け取る関数) で頼む。
 * 計算中に次の頼みが来たら、間の頼みは飛ばして最新のものだけを計算する。
 */
export function createSizer(data, known) {
  const { worker, dismiss } = hire('./sizer.js');
  let current = null, next = null;
  const send = (job) => { current = job; worker.postMessage({ type: 'measure', kept: job.kept }); };
  const answer = (bytes) => {
    const done = current;
    current = null;
    if (next) { send(next); next = null; }
    done?.reply(bytes);
  };
  worker.onmessage = ({ data: bytes }) => answer(bytes);
  worker.onerror = (e) => { e.preventDefault(); answer(null); };      // 見積もれなくても、編集はできる
  worker.postMessage({ type: 'load', data, known }, data.frames.map((f) => f.buffer));
  return {
    measure(kept, reply) {
      const job = { kept, reply };
      if (current) next = job; else send(job);
    },
    close: dismiss,
  };
}

/** 裏方に仕事を 1 つ頼む。中止は裏方ごと止めるので、その場で終わる。 */
function runWorker(job, { signal, onProgress, onNeed } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Cancelled());
    const { worker, dismiss } = hire('./worker.js');

    const finish = (settle, value) => {
      dismiss();
      signal?.removeEventListener('abort', onAbort);
      settle(value);
    };
    const onAbort = () => finish(reject, new Cancelled());
    signal?.addEventListener('abort', onAbort);

    worker.onerror = (e) => {
      e.preventDefault();
      finish(reject, problem(/memory|allocation/i.test(e.message ?? '') ? 'memory' : 'app', e.message));
    };
    worker.onmessage = async ({ data }) => {
      if (data.type === 'progress') onProgress?.(data);
      else if (data.type === 'done') finish(resolve, data.result);
      else if (data.type === 'error') finish(reject, problem(data.code, data.detail));
      else if (data.type === 'need') {
        try {
          const bitmap = await onNeed(data.time);
          worker.postMessage({ type: 'frame', bitmap }, [bitmap]);
        } catch (e) {
          finish(reject, e.code ? e : problem('decode', String(e?.message ?? e)));
        }
      }
    };
    worker.postMessage(job);
  });
}

// decoder の方法では無理でも、<video> でなら開けるかもしれない失敗
const WORTH_RETRY = new Set(['format', 'codec', 'decode', 'unknown']);

export async function probe(file, { signal } = {}) {
  let info;
  try {
    info = await runWorker({ type: 'probe', file }, { signal });
  } catch (e) {
    if (e instanceof Cancelled || !WORTH_RETRY.has(e.code)) throw e;
    const player = new Player(file);
    try {
      info = await player.open();
    } catch (e2) {
      // 中身の種類まで分かっているなら、そちらの理由のほうが役に立つ
      throw e.code === 'codec' ? e : e2;
    } finally {
      player.close();
    }
  }
  if (signal?.aborted) throw new Cancelled();
  if (!(info.width > 0 && info.height > 0)) throw problem('novideo');
  if (!(info.duration > 0 && Number.isFinite(info.duration))) throw problem('length');
  return info;
}

export async function convert(file, info, options, { signal, onProgress } = {}) {
  const job = { type: 'convert', file, info, options };
  if (info.route === 'gif') return runWorker({ ...job, route: 'gif' }, { signal, onProgress });
  if (info.route === 'decoder') {
    try {
      return await runWorker({ ...job, route: 'decoder' }, { signal, onProgress });
    } catch (e) {
      if (e instanceof Cancelled || !WORTH_RETRY.has(e.code)) throw e;
    }
  }
  const player = new Player(file);
  try {
    await player.open();
    return await runWorker({ ...job, route: 'player' }, {
      signal, onProgress, onNeed: (time) => player.frameAt(time),
    });
  } finally {
    player.close();
  }
}

/** 控えの方法: 画面に出さない <video> を目当ての時刻へ動かし、そのつど絵を写し取る。 */
class Player {
  constructor(file) {
    this.url = URL.createObjectURL(file);
    this.video = Object.assign(document.createElement('video'), {
      muted: true, playsInline: true, preload: 'auto',
    });
  }

  #wait(event, start) {
    const v = this.video;
    return new Promise((resolve, reject) => {
      const done = (settle, value) => {
        clearTimeout(timer);
        v.removeEventListener(event, ok);
        v.removeEventListener('error', bad);
        settle(value);
      };
      const ok = () => done(resolve);
      const bad = () => done(reject, problem(
        v.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED ? 'format' : 'decode', v.error?.message));
      const timer = setTimeout(() => done(reject, problem('decode', `${event} timeout`)), 20000);
      v.addEventListener(event, ok);
      v.addEventListener('error', bad);
      start();
    });
  }

  async open() {
    const v = this.video;
    await this.#wait('loadeddata', () => { v.src = this.url; });
    return { route: 'player', width: v.videoWidth, height: v.videoHeight, duration: v.duration };
  }

  async frameAt(time) {
    const v = this.video;
    await this.#wait('seeked', () => { v.currentTime = Math.min(time, v.duration); });
    return createImageBitmap(v);
  }

  close() {
    this.video.removeAttribute('src');
    this.video.load();
    URL.revokeObjectURL(this.url);
  }
}
