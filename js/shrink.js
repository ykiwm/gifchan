// 絵を「整数分の1」に縮める計算。画素は 1 個を 32 ビットの数（RGBA）で持つ。

/** 長辺が maxSide 以下に収まる、いちばん大きい「整数分の1」の n を返す。 */
export function chooseDivisor(width, height, maxSide) {
  const long = Math.max(width, height);
  let n = 1;
  while (Math.floor(long / n) > maxSide) n++;
  return n;
}

export function shrunkSize(width, height, n) {
  return {
    width: Math.max(1, Math.floor(width / n)),
    height: Math.max(1, Math.floor(height / n)),
  };
}

/** 最近傍: n×n のかたまりの真ん中の 1 画素をそのまま使う。新しい色は生まれない。 */
function shrinkNearest(src, srcWidth, out, width, height, n) {
  const mid = n >> 1;
  let o = 0;
  for (let y = 0; y < height; y++) {
    let s = (y * n + mid) * srcWidth + mid;
    for (let x = 0; x < width; x++, s += n) out[o++] = src[s];
  }
}

/** なめらか: n×n のかたまりの平均の色にする。 */
function shrinkAverage(src, srcWidth, out, width, height, n) {
  const area = n * n;
  const half = area >> 1;
  let o = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = half, g = half, b = half;
      for (let j = 0; j < n; j++) {
        let s = (y * n + j) * srcWidth + x * n;
        for (let i = 0; i < n; i++) {
          const c = src[s++];
          r += c & 255;
          g += (c >>> 8) & 255;
          b += (c >>> 16) & 255;
        }
      }
      out[o++] = (0xff000000 | (((b / area) | 0) << 16) | (((g / area) | 0) << 8) | ((r / area) | 0)) >>> 0;
    }
  }
}

/** @param {Uint32Array} src @returns {Uint32Array} */
export function shrink(src, srcWidth, srcHeight, n, smooth) {
  if (n === 1) return src.slice();
  // 元の絵が n より細い極端な動画でも、はみ出して読まないようにする
  if (srcWidth < n || srcHeight < n) throw new Error('video too thin');
  const { width, height } = shrunkSize(srcWidth, srcHeight, n);
  const out = new Uint32Array(width * height);
  (smooth ? shrinkAverage : shrinkNearest)(src, srcWidth, out, width, height, n);
  return out;
}
