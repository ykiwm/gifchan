// GIF のプレビュー役。<video> は GIF を映せないので、代わりに 1 コマずつほどいて canvas に描く。
// 時間の帯（trim.js）が動画と同じように扱えるよう、<video> と同じ名前の操作だけをまねている。

export class GifPlayer extends EventTarget {
  #canvas; #ctx;
  #decoder = null;
  #frames = [];              // [{ time, delayCs }]
  #time = 0;
  #busy = false;             // コマをほどいている最中
  #shown = -1;               // いま描いてあるコマ
  #ticket = 0;               // 別の GIF に替わった後、前の GIF の絵を描かないための番号
  paused = true;
  seeking = false;
  playbackRate = 1;
  duration = 0;

  constructor(canvas) {
    super();
    this.#canvas = canvas;
    this.#ctx = canvas.getContext('2d', { alpha: false });
  }

  async open(file, { width, height, duration, frames }) {
    this.close();
    const ticket = this.#ticket;
    Object.assign(this.#canvas, { width, height });
    this.duration = duration;
    this.#frames = frames;
    const data = await file.arrayBuffer();
    if (ticket !== this.#ticket) return;
    this.#decoder = new ImageDecoder({ data, type: 'image/gif' });
    this.currentTime = this.#time;
  }

  close() {
    this.#ticket++;
    this.pause();
    this.#decoder?.close();
    this.#decoder = null;
    this.#busy = this.seeking = false;
    this.#shown = -1;
    this.#time = 0;
  }

  get currentTime() { return this.#time; }
  set currentTime(time) {
    this.#time = Math.min(this.duration, Math.max(0, time));
    this.seeking = true;
    this.#draw();
  }

  async play() {
    if (!this.paused) return;
    this.paused = false;
    this.#tell('play');
    let last = performance.now();
    const step = (now) => {
      if (this.paused) return;
      const next = this.#time + (Math.max(0, now - last) / 1000) * this.playbackRate;
      last = now;
      if (next >= this.duration) {
        this.#time = this.duration;
        this.paused = true;
        this.#tell('pause');
        this.#tell('ended');
        return;
      }
      this.#time = next;
      this.#draw();
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  pause() {
    if (this.paused) return;
    this.paused = true;
    this.#tell('pause');
  }

  #tell(type) { this.dispatchEvent(new Event(type)); }

  /** 今の時刻のコマを描く。ほどくのが間に合わない間は、途中のコマを飛ばして最新のものへ進む。 */
  async #draw() {
    if (this.#busy || !this.#decoder) return;
    this.#busy = true;
    const ticket = this.#ticket;
    await null;                    // <video> と同じく、「移動が済んだ」は必ず後から知らせる
    if (ticket !== this.#ticket) return;
    try {
      for (let i = this.#indexNow(); i !== this.#shown; i = this.#indexNow()) {
        const { image } = await this.#decoder.decode({ frameIndex: i });
        if (ticket !== this.#ticket) return image.close();
        paint(this.#ctx, image);
        this.#shown = i;
      }
    } catch (e) {
      if (ticket !== this.#ticket) return;
      console.warn('GIFのプレビュー', e);      // 映せなくても、変換はできる
    }
    this.#busy = false;
    if (this.seeking) {
      this.seeking = false;
      this.#tell('seeked');
    }
  }

  /** 今の時刻に出ているコマの番号（二分探索） */
  #indexNow() {
    let lo = 0, hi = this.#frames.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.#frames[mid].time <= this.#time + 0.0005) lo = mid; else hi = mid - 1;
    }
    return lo;
  }
}

/** コマを描く。透明な所に前のコマが残らないよう、先に黒く塗っておく。 */
export function paint(ctx, image) {
  const { width, height } = ctx.canvas;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(image, 0, 0, width, height);
  image.close();
}
