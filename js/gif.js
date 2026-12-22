// GIF ファイル（GIF89a）を書き出す。
//
// コマは { indices, delayCs, palette } で渡す。
//   indices : 画素ごとの色番号
//   delayCs : 表示時間（100分の1秒）
//   palette : そのコマだけの色の表。省くと全コマ共通の表を使う
// 番号 transparent は「前のコマのまま」を表す透明用で、絵には使わない。

const MAX_DELAY = 0xffff;

export class GifWriter {
  /** @param {{width:number, height:number, palette:Uint8Array, transparent:number, plays?:number}} o plays: 再生する回数。0 はずっと */
  constructor({ width, height, palette, transparent, plays = 0 }) {
    this.width = width;
    this.height = height;
    this.palette = palette;
    this.transparent = transparent;
    this.bits = Math.max(1, Math.ceil(Math.log2(transparent + 1)));   // 色の表の大きさ = 2^bits
    this.pending = null;     // まだ書いていないコマ（次も同じ絵なら表示時間を足すため）
    this.shown = null;       // 最後に書いたコマ
    this.frameCount = 0;
    this.out = new ByteSink();

    const o = this.out;
    o.text('GIF89a');
    o.u16(width); o.u16(height);
    o.u8(0x80 | 0x70 | (this.bits - 1));
    o.u8(0); o.u8(0);
    this.#table(palette);
    // GIF に書くのは「1 回目が終わった後に、あと何回くり返すか」。1 回だけなら、くり返しの指示ごと書かない
    if (plays !== 1) {
      o.bytes([0x21, 0xff, 11]); o.text('NETSCAPE2.0');
      o.bytes([3, 1]); o.u16(plays === 0 ? 0 : plays - 1); o.u8(0);
    }
  }

  addFrame({ indices, delayCs, palette = null }) {
    if (indices.length !== this.width * this.height) throw new Error('frame size mismatch');
    const p = this.pending;
    if (p && p.palette === palette && p.delayCs + delayCs <= MAX_DELAY && same(p.indices, indices)) {
      p.delayCs += delayCs;
      return;
    }
    this.#flush();
    this.pending = { indices, delayCs, palette };
  }

  /** @returns {Blob} */
  finish() {
    this.#flush();
    this.out.u8(0x3b);
    return new Blob(this.out.chunks(), { type: 'image/gif' });
  }

  #flush() {
    const frame = this.pending;
    if (!frame) return;
    this.pending = null;
    const { width, height, transparent } = this;
    const { indices, delayCs, palette } = frame;

    // 前のコマと同じ色の表なら、変わった所だけを書いて容量を減らす
    let box = { x: 0, y: 0, w: width, h: height };
    let data = indices;
    const delta = this.shown && this.shown.palette === palette;
    if (delta) {
      box = changedBox(this.shown.indices, indices, width, height);
      data = new Uint8Array(box.w * box.h);
      for (let y = 0, o = 0; y < box.h; y++) {
        let i = (box.y + y) * width + box.x;
        for (let x = 0; x < box.w; x++, i++) {
          data[o++] = indices[i] === this.shown.indices[i] ? transparent : indices[i];
        }
      }
    }

    const o = this.out;
    o.bytes([0x21, 0xf9, 4, (1 << 2) | (delta ? 1 : 0)]);
    o.u16(Math.min(MAX_DELAY, delayCs)); o.u8(delta ? transparent : 0); o.u8(0);
    o.u8(0x2c);
    o.u16(box.x); o.u16(box.y); o.u16(box.w); o.u16(box.h);
    o.u8(palette ? 0x80 | (this.bits - 1) : 0);
    if (palette) this.#table(palette);
    lzw(data, Math.max(2, this.bits), o);
    this.shown = frame;
    this.frameCount++;
  }

  #table(palette) {
    const bytes = new Uint8Array(3 << this.bits);
    bytes.set(palette);
    this.out.bytes(bytes);
  }
}

function same(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function changedBox(a, b, width, height) {
  let left = width, right = -1, top = -1, bottom = -1;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (a[i] === b[i]) continue;
      if (top < 0) top = y;
      bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
    }
  }
  if (top < 0) return { x: 0, y: 0, w: 1, h: 1 };
  return { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
}

const HASH = 1 << 14;
const hashKey = new Int32Array(HASH);
const hashCode = new Uint16Array(HASH);

/** GIF の圧縮（LZW）。くり返し出る並びに短い番号を付けていく。 */
function lzw(data, minBits, out) {
  const CLEAR = 1 << minBits, END = CLEAR + 1;
  let size = minBits + 1, next = END + 1;
  let acc = 0, accBits = 0;
  const block = new Uint8Array(256);
  let used = 0;

  const flushBlock = () => {
    if (!used) return;
    block[0] = used;
    out.bytes(block.subarray(0, used + 1));
    used = 0;
  };
  const emit = (code) => {
    acc |= code << accBits;
    accBits += size;
    while (accBits >= 8) {
      block[++used] = acc & 255;
      if (used === 255) flushBlock();
      acc >>>= 8;
      accBits -= 8;
    }
  };

  out.u8(minBits);
  hashKey.fill(-1);
  emit(CLEAR);
  let prefix = data[0];
  for (let i = 1; i < data.length; i++) {
    const c = data[i];
    const key = (prefix << 8) | c;
    let h = Math.imul(key, 0x9e3779b1) >>> 18;
    while (hashKey[h] !== key && hashKey[h] !== -1) h = (h + 1) & (HASH - 1);
    if (hashKey[h] === key) { prefix = hashCode[h]; continue; }
    emit(prefix);
    if (next < 4096) {
      if (next === 1 << size) size++;
      hashKey[h] = key;
      hashCode[h] = next++;
    } else {
      emit(CLEAR);
      hashKey.fill(-1);
      size = minBits + 1;
      next = END + 1;
    }
    prefix = c;
  }
  emit(prefix);
  // 読む側はこの時点で番号を 1 つ増やしているので、桁数の切り替わりを合わせる
  if (next < 4096 && next === 1 << size) size++;
  emit(END);
  if (accBits > 0) {
    block[++used] = acc & 255;
  }
  flushBlock();
  out.u8(0);
}

/** 書き出したバイトをためる入れ物。大きな 1 枚にせず、小分けにして持つ。 */
class ByteSink {
  #done = [];
  #buf = new Uint8Array(1 << 16);
  #n = 0;
  u8(v) {
    if (this.#n === this.#buf.length) this.#turn();
    this.#buf[this.#n++] = v;
  }
  u16(v) { this.u8(v & 255); this.u8(v >> 8); }
  text(s) { for (let i = 0; i < s.length; i++) this.u8(s.charCodeAt(i)); }
  bytes(a) {
    if (this.#n + a.length > this.#buf.length) this.#turn();
    this.#buf.set(a, this.#n);
    this.#n += a.length;
  }
  #turn() {
    this.#done.push(this.#buf.subarray(0, this.#n));
    this.#buf = new Uint8Array(1 << 16);
    this.#n = 0;
  }
  chunks() { return [...this.#done, this.#buf.subarray(0, this.#n)]; }
}
