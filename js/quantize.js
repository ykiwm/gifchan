// 減色: 全コマの色を数え、よく使われる色から「色の表」（パレット）を作る。

// 緑の違いは目につきやすく赤は鈍い、という目の癖を大まかに入れた重み
const WR = 2, WG = 4, WB = 3;

const BITS = 6;                       // 1 色あたり 6 ビット（64 段階）の引き出しに分けて数える
const DROP = 8 - BITS;
const BINS = 1 << (BITS * 3);

/** 全コマの色を数える係。コマを 1 枚ずつ add する。 */
export class ColorCounter {
  constructor(maxColors) {
    this.maxColors = maxColors;
    this.count = new Uint32Array(BINS);
    this.r = new Float64Array(BINS);
    this.g = new Float64Array(BINS);
    this.b = new Float64Array(BINS);
    this.exact = new Set();           // 色数が表に収まる間だけ、本当の色をそのまま覚える
  }

  /** @param {Uint32Array} pixels */
  add(pixels) {
    const { count, r, g, b } = this;
    let last = -1;
    for (let i = 0; i < pixels.length; i++) {
      const c = pixels[i] & 0xffffff;
      const cr = c & 255, cg = (c >>> 8) & 255, cb = c >>> 16;
      const bin = ((cr >> DROP) << (BITS * 2)) | ((cg >> DROP) << BITS) | (cb >> DROP);
      count[bin]++;
      r[bin] += cr; g[bin] += cg; b[bin] += cb;
      if (this.exact && c !== last) {
        this.exact.add(c);
        if (this.exact.size > this.maxColors) this.exact = null;
        last = c;
      }
    }
  }

  /** @returns {Uint8Array} 赤・緑・青の順に並んだ色の表 */
  buildPalette() {
    if (this.exact) {
      const out = new Uint8Array(this.exact.size * 3);
      let o = 0;
      for (const c of [...this.exact].sort((a, z) => a - z)) {
        out[o++] = c & 255; out[o++] = (c >>> 8) & 255; out[o++] = c >>> 16;
      }
      return out;
    }
    return reduce(this, this.maxColors);
  }
}

function reduce({ count, r, g, b }, maxColors) {
  let n = 0;
  for (let i = 0; i < BINS; i++) if (count[i]) n++;
  const px = new Float32Array(n), py = new Float32Array(n), pz = new Float32Array(n);
  const real = new Float64Array(n), weight = new Float64Array(n);
  for (let i = 0, k = 0; i < BINS; i++) {
    if (!count[i]) continue;
    px[k] = r[i] / count[i]; py[k] = g[i] / count[i]; pz[k] = b[i] / count[i];
    real[k] = count[i];
    // 広い背景ばかりが色を独り占めせず、小さなキャラの色も残るように、数の差をならす
    weight[k] = Math.sqrt(count[i]);
    k++;
  }

  // 1) 色のばらつきが大きいかたまりから順に 2 つに割っていく
  const boxes = [measure(Uint32Array.from({ length: n }, (_, i) => i))];
  while (boxes.length < maxColors) {
    let worst = -1;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].error > 0 && (worst < 0 || boxes[i].error > boxes[worst].error)) worst = i;
    }
    if (worst < 0) break;
    const pair = split(boxes[worst]);
    boxes[worst] = pair[0];
    boxes.push(pair[1]);
  }

  // 2) 「いちばん近い代表色に集まる → 代表色を平均に直す」をくり返してなじませる
  const k = boxes.length;
  const cx = new Float64Array(k), cy = new Float64Array(k), cz = new Float64Array(k);
  boxes.forEach((box, i) => { [cx[i], cy[i], cz[i]] = box.mean; });
  const ROUNDS = 6;
  for (let round = 0; round < ROUNDS; round++) {
    const w = round === ROUNDS - 1 ? real : weight;   // 仕上げは本当の画素数で平均する
    const sx = new Float64Array(k), sy = new Float64Array(k), sz = new Float64Array(k), sw = new Float64Array(k);
    for (let i = 0; i < n; i++) {
      let best = 0, bestD = Infinity;
      for (let j = 0; j < k; j++) {
        const dx = px[i] - cx[j], dy = py[i] - cy[j], dz = pz[i] - cz[j];
        const d = WR * dx * dx + WG * dy * dy + WB * dz * dz;
        if (d < bestD) { bestD = d; best = j; }
      }
      sx[best] += px[i] * w[i]; sy[best] += py[i] * w[i]; sz[best] += pz[i] * w[i]; sw[best] += w[i];
    }
    for (let j = 0; j < k; j++) {
      if (sw[j]) { cx[j] = sx[j] / sw[j]; cy[j] = sy[j] / sw[j]; cz[j] = sz[j] / sw[j]; }
    }
  }

  const out = new Uint8Array(k * 3);
  for (let j = 0; j < k; j++) {
    out[j * 3] = Math.round(cx[j]); out[j * 3 + 1] = Math.round(cy[j]); out[j * 3 + 2] = Math.round(cz[j]);
  }
  return out;

  function measure(ids) {
    let w = 0, x = 0, y = 0, z = 0, xx = 0, yy = 0, zz = 0;
    for (const i of ids) {
      const q = weight[i];
      w += q; x += px[i] * q; y += py[i] * q; z += pz[i] * q;
      xx += px[i] * px[i] * q; yy += py[i] * py[i] * q; zz += pz[i] * pz[i] * q;
    }
    const ex = WR * (xx - x * x / w), ey = WG * (yy - y * y / w), ez = WB * (zz - z * z / w);
    const axis = ex >= ey && ex >= ez ? px : ey >= ez ? py : pz;
    return { ids, axis, mean: [x / w, y / w, z / w], error: ids.length > 1 ? ex + ey + ez : 0 };
  }

  function split({ ids, axis }) {
    ids.sort((a, z) => axis[a] - axis[z]);
    let total = 0, all = 0;
    for (const i of ids) { total += weight[i]; all += axis[i] * weight[i]; }
    // 割った後の 2 組が、それぞれいちばんまとまる切れ目を探す
    let w = 0, s = 0, cut = 1, best = -1;
    for (let i = 0; i < ids.length - 1; i++) {
      w += weight[ids[i]]; s += axis[ids[i]] * weight[ids[i]];
      const score = s * s / w + (all - s) * (all - s) / (total - w);
      if (score > best) { best = score; cut = i + 1; }
    }
    return [measure(ids.slice(0, cut)), measure(ids.slice(cut))];
  }
}

// 8×8 のディザ模様（-0.5〜+0.5）
const BAYER = (() => {
  let m = [[0]];
  while (m.length < 8) {
    const s = m.length;
    m = Array.from({ length: s * 2 }, (_, y) => Array.from({ length: s * 2 }, (_, x) =>
      m[y % s][x % s] * 4 + [[0, 2], [3, 1]][y < s ? 0 : 1][x < s ? 0 : 1]));
  }
  return Float32Array.from(m.flat(), (v) => (v + 0.5) / 64 - 0.5);
})();
const DITHER_STRENGTH = 24;

/** 画素の色を、色の表の番号に置きかえる係。色の表は 255 色まで。 */
export class ColorMapper {
  constructor(palette) {
    if (palette.length > 255 * 3) throw new Error('palette too large');
    this.palette = palette;
    this.memo = new Uint8Array(1 << 24);   // 一度調べた色の答え（番号+1）。0 はまだ調べていない印
  }

  #find(c) {
    const p = this.palette;
    const r = c & 255, g = (c >>> 8) & 255, b = c >>> 16;
    let best = 0, bestD = Infinity;
    for (let i = 0, j = 0; j < p.length; i++, j += 3) {
      const dr = r - p[j], dg = g - p[j + 1], db = b - p[j + 2];
      const d = WR * dr * dr + WG * dg * dg + WB * db * db;
      if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
    }
    this.memo[c] = best + 1;
    return best;
  }

  /** @param {Uint32Array} pixels @returns {Uint8Array} */
  map(pixels, width, dither) {
    const out = new Uint8Array(pixels.length);
    const memo = this.memo;
    for (let i = 0; i < pixels.length; i++) {
      const c = pixels[i] & 0xffffff;
      const m = memo[c];
      out[i] = m ? m - 1 : this.#find(c);
    }
    if (dither) this.#dither(pixels, out, width);
    return out;
  }

  #dither(pixels, out, width) {
    const p = this.palette, memo = this.memo;
    const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
    for (let i = 0; i < pixels.length; i++) {
      const c = pixels[i];
      const r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
      const j = out[i] * 3;
      // 表の色でほぼ正しく出せる所（ベタ塗り）には点々を入れない
      if (Math.abs(r - p[j]) + Math.abs(g - p[j + 1]) + Math.abs(b - p[j + 2]) <= 6) continue;
      const x = i % width, y = (i / width) | 0;
      const t = BAYER[(y & 7) * 8 + (x & 7)] * DITHER_STRENGTH;
      const d = clamp(r + t) | (clamp(g + t) << 8) | (clamp(b + t) << 16);
      const m = memo[d];
      out[i] = m ? m - 1 : this.#find(d);
    }
  }
}
