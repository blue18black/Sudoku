// 幾何計算(射影変換など)。DOM にも OpenCV にも依存しない。
// 点は [x, y]、4隅は [左上, 右上, 右下, 左下] の順。

/** 4点を [左上, 右上, 右下, 左下] の順(時計回り)に並べ替える */
export function orderCorners(points) {
  if (!Array.isArray(points) || points.length !== 4) throw new Error('4点が必要です');
  const cx = points.reduce((s, p) => s + p[0], 0) / 4;
  const cy = points.reduce((s, p) => s + p[1], 0) / 4;
  // 画面座標(y が下向き)で atan2 昇順 = 時計回り
  const sorted = points
    .map((p) => [Number(p[0]), Number(p[1])])
    .sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // x + y が最小の点(左上)から始める
  let start = 0;
  for (let i = 1; i < 4; i++) {
    if (sorted[i][0] + sorted[i][1] < sorted[start][0] + sorted[start][1]) start = i;
  }
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
}

/** 多角形の面積(符号なし) */
export function polygonArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const [x1, y1] = pts[i];
    const [x2, y2] = pts[(i + 1) % pts.length];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

/** 凸四角形か(自己交差・へこみがない) */
export function isConvexQuad(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [x0, y0] = q[i];
    const [x1, y1] = q[(i + 1) % 4];
    const [x2, y2] = q[(i + 2) % 4];
    const cross = (x1 - x0) * (y2 - y1) - (y1 - y0) * (x2 - x1);
    if (Math.abs(cross) < 1e-9) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function dist(a, b) {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

/** 四角形の「正方形らしさ」(0〜1。辺の長さの比と対角線の比から) */
export function squareness(q) {
  const sides = [dist(q[0], q[1]), dist(q[1], q[2]), dist(q[2], q[3]), dist(q[3], q[0])];
  const minS = Math.min(...sides);
  const maxS = Math.max(...sides);
  if (maxS <= 0) return 0;
  return minS / maxS;
}

/**
 * src の4点を dst の4点に写す射影変換行列(3×3、長さ9の配列、h[8] = 1)を求める。
 * 解けない(点が一直線上など)ときは null。
 */
export function computeHomography(src, dst) {
  // 8元連立一次方程式 A h = b
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i];
    const [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear(A, b);
  if (!h) return null;
  return [...h, 1];
}

/** ガウスの消去法(部分ピボット選択)。特異なら null */
function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    [M[col], M[piv]] = [M[piv], M[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col] / M[col][col];
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = M[i][n] / M[i][i];
    if (!isFinite(out[i])) return null;
  }
  return out;
}

/** 射影変換を点に適用する */
export function applyHomography(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

/** 3×3 行列の逆行列(特異なら null) */
export function invertHomography(H) {
  const [a, b, c, d, e, f, g, h, i] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [
    A, -(b * i - c * h), b * f - c * e,
    B, a * i - c * g, -(a * f - c * d),
    C, -(a * h - b * g), a * e - b * d,
  ].map((v) => v / det);
  // 正規化(inv[8] = 1)
  const s = inv[8];
  return Math.abs(s) > 1e-12 ? inv.map((v) => v / s) : inv;
}

/** 正方形 [0,size]² → 四角形 corners の射影変換 */
export function squareToQuad(corners, size) {
  return computeHomography(
    [
      [0, 0],
      [size, 0],
      [size, size],
      [0, size],
    ],
    corners
  );
}

/** 画像全体を表す4隅(inset は内側への余白の割合) */
export function fullImageCorners(width, height, inset = 0) {
  const dx = width * inset;
  const dy = height * inset;
  return [
    [dx, dy],
    [width - dx, dy],
    [width - dx, height - dy],
    [dx, height - dy],
  ];
}

/** 4隅が画像の中に収まるように丸める */
export function clampCorners(corners, width, height) {
  return corners.map(([x, y]) => [Math.min(Math.max(x, 0), width), Math.min(Math.max(y, 0), height)]);
}

/** 4隅として使える形か(凸で、ある程度の大きさがある) */
export function isUsableQuad(corners, minArea = 100) {
  if (!Array.isArray(corners) || corners.length !== 4) return false;
  for (const p of corners) if (!Array.isArray(p) || !isFinite(p[0]) || !isFinite(p[1])) return false;
  return isConvexQuad(corners) && polygonArea(corners) >= minArea;
}

/**
 * OpenCV を使わずに射影変換で正方形に切り出す(双線形補間。縮小時は 2×2 の超標本化)。
 * @param {{width: number, height: number, data: Uint8ClampedArray}} src RGBA
 * @param {number[][]} corners 4隅(src の座標)
 * @param {number} size 出力の一辺
 * @returns {{width: number, height: number, data: Uint8ClampedArray}}
 */
export function warpQuadToSquare(src, corners, size) {
  const H = squareToQuad(corners, size);
  if (!H) throw new Error('4隅の位置が不正です');
  const out = new Uint8ClampedArray(size * size * 4);
  const sw = src.width;
  const sh = src.height;
  const sd = src.data;
  // 縮小率が大きいときは1画素あたり4点を平均する
  const side = Math.max(dist(corners[0], corners[1]), dist(corners[1], corners[2]), dist(corners[2], corners[3]), dist(corners[3], corners[0]));
  const ss = side / size > 1.4 ? 2 : 1;
  const offs = ss === 2 ? [0.25, 0.75] : [0.5];
  const acc = [0, 0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      for (const oy of offs) {
        for (const ox of offs) {
          const [fx, fy] = applyHomography(H, x + ox, y + oy);
          sampleBilinear(sd, sw, sh, fx - 0.5, fy - 0.5, acc);
        }
      }
      const n = offs.length * offs.length;
      const o = (y * size + x) * 4;
      out[o] = acc[0] / n;
      out[o + 1] = acc[1] / n;
      out[o + 2] = acc[2] / n;
      out[o + 3] = 255;
    }
  }
  return { width: size, height: size, data: out };
}

function sampleBilinear(d, w, h, x, y, acc) {
  const cx = Math.min(Math.max(x, 0), w - 1);
  const cy = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x1) * 4;
  const i01 = (y1 * w + x0) * 4;
  const i11 = (y1 * w + x1) * 4;
  for (let k = 0; k < 4; k++) {
    const top = d[i00 + k] * (1 - fx) + d[i10 + k] * fx;
    const bot = d[i01 + k] * (1 - fx) + d[i11 + k] * fx;
    acc[k] += top * (1 - fy) + bot * fy;
  }
}
