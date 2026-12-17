// 正方形に補正した盤面画像から81マスを切り出し、数字の有無を判定して 28×28 に正規化する。
// DOM にも OpenCV にも依存しない(Node でもテストできる)。
//
// 方針:
//   - 各マスの縁(既定12%)を捨てて格子線の残りを除く
//   - マスの背景色(縁の帯の中央値)からの色の差を「インク量」とする
//     → 色付きハイライト・ダークモード・色付きの数字でも同じ処理で扱える
//   - 横一列/縦一列にほぼつながったインク(格子線の残り)は消す
//   - 連結成分から中央付近の大きい成分を数字とし、小さすぎるものはメモ書き・ゴミとして無視する

export const WARP_SIZE = 450;
export const TENSOR_SIZE = 28;
const FIT_SIZE = 20; // 28×28 の中で数字を収める大きさ(MNIST と同じ)

export const DEFAULT_EXTRACT_OPTIONS = Object.freeze({
  marginRatio: 0.12, // マスの縁を捨てる割合
  minContrast: 40, // 背景との差がこれ未満なら空き(0〜255)
  // 数字とメモ書きの区別:
  //   まず高さ minCandidateHeight 以上の成分を数字の候補にし、
  //   盤面全体の「普通の数字の高さ」(高さ typicalHeight 以上の候補の中央値)の
  //   memoRatio 倍より低いものをメモ書きとみなす。
  //   (欧文書体の 1・2 のように背の低い数字があっても、メモ書きと区別できるように)
  minCandidateHeight: 0.2,
  typicalHeight: 0.36,
  memoRatio: 0.55,
  minDigitHeight: 0.36, // 盤面全体で基準が求まらないときの、数字の高さの下限
  maxDigitHeight: 0.98,
  minInkRatio: 0.012, // 切り出し範囲に対するインク面積の下限
  centerTolerance: 0.3, // 数字の中心がマスの中心からずれてよい範囲(マスの大きさに対する割合)
  lineFillRatio: 0.85, // 縁の近くで、この割合以上の長さで途切れずに続くインクは格子線の残りとみなす
});

/**
 * @typedef {object} CellInfo
 * @property {number} index 0〜80
 * @property {boolean} empty 数字がないと判定したか
 * @property {'blank'|'memo'|'noise'|'digit'} kind
 * @property {Float32Array|null} tensor 28×28(インク=1、背景=0)。空きなら null
 * @property {number} inkRatio インク面積の割合
 * @property {number} heightRatio 数字の高さ / マスの大きさ
 * @property {number} contrast 背景とインクの差(0〜255)
 * @property {number[]} bgColor 背景色 [r, g, b]
 * @property {number[]|null} inkColor インク(線の芯)の平均色 [r, g, b]
 * @property {number} strokeRatio 線の太さ / 数字の高さ(問題の数字と記入した数字の区別に使う)
 * @property {{x: number, y: number, w: number, h: number}} rect 切り出し範囲(盤面画像の座標)
 * @property {{x: number, y: number, w: number, h: number}|null} bbox 数字の外接矩形(盤面画像の座標)
 */

/**
 * @param {{width: number, height: number, data: Uint8ClampedArray}} img 正方形の盤面画像(RGBA)
 * @param {Partial<typeof DEFAULT_EXTRACT_OPTIONS>} [options]
 * @returns {{cells: CellInfo[], meta: {typicalHeight: number|null, memoThreshold: number}}}
 */
export function extractCells(img, options = {}) {
  const opt = { ...DEFAULT_EXTRACT_OPTIONS, ...options };
  if (!img || !img.data || img.width < 45 || img.height < 45) {
    throw new Error('盤面画像が小さすぎます');
  }
  const cells = [];
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      cells.push(extractCell(img, r, c, opt));
    }
  }

  // 盤面全体の普通の数字の高さを求め、それより十分低いものはメモ書きにする
  const tall = cells
    .filter((c) => !c.empty && c.heightRatio >= opt.typicalHeight)
    .map((c) => c.heightRatio)
    .sort((a, b) => a - b);
  const typical = tall.length >= 3 ? tall[Math.floor(tall.length / 2)] : null;
  const memoThreshold = typical ? Math.max(opt.minCandidateHeight, typical * opt.memoRatio) : opt.minDigitHeight;
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (!c.empty && c.heightRatio < memoThreshold) {
      cells[i] = { ...c, empty: true, kind: 'memo', tensor: null, bbox: null, inkColor: null };
    }
  }
  return { cells, meta: { typicalHeight: typical, memoThreshold } };
}

function extractCell(img, r, c, opt) {
  const csx = img.width / 9;
  const csy = img.height / 9;
  return extractCellRect(
    img,
    Math.round(c * csx),
    Math.round(r * csy),
    Math.round((c + 1) * csx),
    Math.round((r + 1) * csy),
    csx,
    csy,
    r * 9 + c,
    opt
  );
}

/**
 * 画像全体を1マスとして処理する(テンプレートの作成や、学習データとの照合に使う)。
 * 盤面の中のマスと同じ計算になるように、マスの大きさは画像の大きさとする。
 * @returns {CellInfo}
 */
export function extractSingleCell(img, options = {}) {
  const opt = { ...DEFAULT_EXTRACT_OPTIONS, ...options };
  if (!img || !img.data || img.width < 5 || img.height < 5) throw new Error('マスの画像が小さすぎます');
  return extractCellRect(img, 0, 0, img.width, img.height, img.width, img.height, 0, opt);
}

function extractCellRect(img, cellX0, cellY0, cellX1, cellY1, csx, csy, index, opt) {
  const W = img.width;
  const cs = Math.min(csx, csy);
  const mx = Math.round(csx * opt.marginRatio);
  const my = Math.round(csy * opt.marginRatio);
  const x0 = cellX0 + mx;
  const y0 = cellY0 + my;
  const x1 = cellX1 - mx;
  const y1 = cellY1 - my;
  const w = Math.max(1, x1 - x0);
  const h = Math.max(1, y1 - y0);
  const n = w * h;
  const rect = { x: x0, y: y0, w, h };

  // ---- 背景色:縁の帯の中央値 ----
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.1));
  const histR = new Uint32Array(256);
  const histG = new Uint32Array(256);
  const histB = new Uint32Array(256);
  let ringCount = 0;
  for (let y = 0; y < h; y++) {
    const inRingY = y < ring || y >= h - ring;
    for (let x = 0; x < w; x++) {
      if (!inRingY && x >= ring && x < w - ring) continue;
      const o = ((y0 + y) * W + (x0 + x)) * 4;
      histR[img.data[o]]++;
      histG[img.data[o + 1]]++;
      histB[img.data[o + 2]]++;
      ringCount++;
    }
  }
  const bg = [median(histR, ringCount), median(histG, ringCount), median(histB, ringCount)];

  // ---- 背景との差(インク量)----
  const d = new Uint8Array(n);
  const dHist = new Uint32Array(256);
  let maxD = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = ((y0 + y) * W + (x0 + x)) * 4;
      const v = Math.max(
        Math.abs(img.data[o] - bg[0]),
        Math.abs(img.data[o + 1] - bg[1]),
        Math.abs(img.data[o + 2] - bg[2])
      );
      d[y * w + x] = v;
      dHist[v]++;
      if (v > maxD) maxD = v;
    }
  }

  const base = {
    index,
    empty: true,
    kind: 'blank',
    tensor: null,
    inkRatio: 0,
    heightRatio: 0,
    contrast: maxD,
    bgColor: bg,
    inkColor: null,
    strokeRatio: 0,
    rect,
    bbox: null,
  };
  if (maxD < opt.minContrast) return base;

  // ---- 二値化(大津の方法。ただし最低限の差は必要)----
  const t = Math.max(otsu(dHist, n), opt.minContrast * 0.75);
  const mask = new Uint8Array(n);
  for (let i = 0; i < n; i++) mask[i] = d[i] > t ? 1 : 0;

  // ---- 格子線の残りを消す(ほぼ端から端までつながった行・列)----
  removeLines(mask, w, h, opt.lineFillRatio);

  // ---- 連結成分(8近傍)----
  const comps = connectedComponents(mask, w, h);
  if (!comps.length) return { ...base, kind: 'noise' };

  const thin = Math.max(2, Math.round(Math.min(w, h) * 0.15));
  const edgeX = Math.ceil(w * 0.25);
  const edgeY = Math.ceil(h * 0.25);
  const cxCell = w / 2;
  const cyCell = h / 2;
  const tol = cs * opt.centerTolerance;
  const candidates = [];
  let largestOther = null;
  for (const comp of comps) {
    const bw = comp.maxX - comp.minX + 1;
    const bh = comp.maxY - comp.minY + 1;
    const touches = comp.minX === 0 || comp.minY === 0 || comp.maxX === w - 1 || comp.maxY === h - 1;
    // 縁に接していて、縁に沿った帯の中にある細長い成分は格子線の残り
    // (中央にある細長い成分は 1 の縦線なので残す)
    const nearLeftRight = comp.maxX < edgeX || comp.minX >= w - edgeX;
    const nearTopBottom = comp.maxY < edgeY || comp.minY >= h - edgeY;
    if (touches && ((bw <= thin && nearLeftRight) || (bh <= thin && nearTopBottom))) continue;
    const hr = bh / cs;
    const ccx = (comp.minX + comp.maxX + 1) / 2;
    const ccy = (comp.minY + comp.maxY + 1) / 2;
    const centered = Math.abs(ccx - cxCell) <= tol && Math.abs(ccy - cyCell) <= tol;
    comp.bw = bw;
    comp.bh = bh;
    if (hr >= opt.minCandidateHeight && hr <= opt.maxDigitHeight && centered) candidates.push(comp);
    else if (!largestOther || comp.area > largestOther.area) largestOther = comp;
  }

  if (!candidates.length) {
    // 数字らしい成分がない:小さい成分があればメモ書き、なければゴミ
    if (largestOther && largestOther.area >= 6 && largestOther.bh / cs >= 0.1) {
      return { ...base, kind: 'memo' };
    }
    return { ...base, kind: 'noise' };
  }

  // 最大の候補を数字の本体とし、外接矩形が重なる成分(かすれて切れた部分)をまとめる
  candidates.sort((a, b) => b.area - a.area);
  const main = candidates[0];
  const picked = [main];
  let bx0 = main.minX;
  let by0 = main.minY;
  let bx1 = main.maxX;
  let by1 = main.maxY;
  for (const comp of comps) {
    if (comp === main || comp.bw === undefined) continue;
    const pad = 2;
    if (comp.maxX >= bx0 - pad && comp.minX <= bx1 + pad && comp.maxY >= by0 - pad && comp.minY <= by1 + pad) {
      picked.push(comp);
      bx0 = Math.min(bx0, comp.minX);
      by0 = Math.min(by0, comp.minY);
      bx1 = Math.max(bx1, comp.maxX);
      by1 = Math.max(by1, comp.maxY);
    }
  }

  let area = 0;
  for (const p of picked) area += p.area;
  const inkRatio = area / n;
  if (inkRatio < opt.minInkRatio) return { ...base, kind: 'noise', inkRatio };

  // 選んだ成分の画素だけを残したマスク
  const sel = new Uint8Array(n);
  const labels = comps.labels;
  const pickedIds = new Set(picked.map((p) => p.id));
  for (let i = 0; i < n; i++) if (labels[i] && pickedIds.has(labels[i])) sel[i] = 1;

  // 線の太さ・強さの基準
  let perimeter = 0;
  const selD = [];
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      if (!sel[i]) continue;
      selD.push(d[i]);
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !sel[i - 1] || !sel[i + 1] || !sel[i - w] || !sel[i + w]) {
        perimeter++;
      }
    }
  }
  selD.sort((a, b) => a - b);
  const dRef = Math.max(selD[Math.floor(selD.length * 0.9)] || maxD, 1);
  const bh = by1 - by0 + 1;
  const bw = bx1 - bx0 + 1;
  const strokeWidth = perimeter > 0 ? area / (perimeter / 2) : 0;

  // インクの色:線の芯(背景との差が大きい画素)だけの平均。
  // 縁の画素は背景色と混ざっていて、問題の数字と記入した数字の色の違いが薄まるため
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let coreCount = 0;
  const coreMin = dRef * 0.7;
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const i = y * w + x;
      if (!sel[i] || d[i] < coreMin) continue;
      const o = ((y0 + y) * W + (x0 + x)) * 4;
      sr += img.data[o];
      sg += img.data[o + 1];
      sb += img.data[o + 2];
      coreCount++;
    }
  }
  coreCount = Math.max(1, coreCount);

  // ソフトなインク値(境界のアンチエイリアスを残す)。選んだ成分を1画素広げた範囲だけ
  const vmap = new Float32Array(n);
  for (let y = Math.max(0, by0 - 1); y <= Math.min(h - 1, by1 + 1); y++) {
    for (let x = Math.max(0, bx0 - 1); x <= Math.min(w - 1, bx1 + 1); x++) {
      const i = y * w + x;
      const near =
        sel[i] ||
        (x > 0 && sel[i - 1]) ||
        (x < w - 1 && sel[i + 1]) ||
        (y > 0 && sel[i - w]) ||
        (y < h - 1 && sel[i + w]);
      if (near) vmap[i] = Math.min(1, d[i] / dRef);
    }
  }

  return {
    ...base,
    empty: false,
    kind: 'digit',
    tensor: normalizeDigit(vmap, w, h, { x: bx0, y: by0, w: bw, h: bh }),
    inkRatio,
    heightRatio: bh / cs,
    inkColor: [sr / coreCount, sg / coreCount, sb / coreCount],
    strokeRatio: strokeWidth / bh,
    bbox: { x: x0 + bx0, y: y0 + by0, w: bw, h: bh },
  };
}

/**
 * 数字の外接矩形を 20×20 に収まるように縮尺を合わせ、28×28 の中央に置く。
 * 各出力画素は 4×4 点の双線形補間の平均(縮小・拡大の両方に対応)。
 * ※ training/ の Python 側も同じ計算をする(学習時と推論時で前処理を揃えるため)
 * @param {Float32Array} vmap 0〜1 のインク値(幅 w × 高さ h)
 * @returns {Float32Array} 長さ 784
 */
export function normalizeDigit(vmap, w, h, box) {
  const S = TENSOR_SIZE;
  const out = new Float32Array(S * S);
  const scale = FIT_SIZE / Math.max(box.w, box.h);
  const ow = box.w * scale;
  const oh = box.h * scale;
  const ox = (S - ow) / 2;
  const oy = (S - oh) / 2;
  const SUB = 4;
  for (let Y = 0; Y < S; Y++) {
    for (let X = 0; X < S; X++) {
      let acc = 0;
      for (let j = 0; j < SUB; j++) {
        const py = Y + (j + 0.5) / SUB;
        if (py < oy || py >= oy + oh) continue;
        const sy = box.y + (py - oy) / scale - 0.5;
        for (let i = 0; i < SUB; i++) {
          const px = X + (i + 0.5) / SUB;
          if (px < ox || px >= ox + ow) continue;
          const sx = box.x + (px - ox) / scale - 0.5;
          acc += bilinear(vmap, w, h, sx, sy);
        }
      }
      out[Y * S + X] = acc / (SUB * SUB);
    }
  }
  return out;
}

function bilinear(m, w, h, x, y) {
  const cx = Math.min(Math.max(x, 0), w - 1);
  const cy = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(x0 + 1, w - 1);
  const y1 = Math.min(y0 + 1, h - 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const top = m[y0 * w + x0] * (1 - fx) + m[y0 * w + x1] * fx;
  const bot = m[y1 * w + x0] * (1 - fx) + m[y1 * w + x1] * fx;
  return top * (1 - fy) + bot * fy;
}

function median(hist, count) {
  const half = count / 2;
  let acc = 0;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (acc >= half) return v;
  }
  return 255;
}

/** 大津の方法でしきい値を求める */
export function otsu(hist, total) {
  let sum = 0;
  for (let v = 0; v < 256; v++) sum += v * hist[v];
  let sumB = 0;
  let wB = 0;
  let best = 0;
  let bestT = 0;
  for (let v = 0; v < 256; v++) {
    wB += hist[v];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += v * hist[v];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) {
      best = between;
      bestT = v;
    }
  }
  return bestT;
}

/**
 * 格子線の残りを消す。
 * 対象は「切り出し範囲の縁に近い(外側25%の帯の中)」かつ「端から端近くまで途切れずに続く」行・列だけ。
 * (背の高い数字の縦画、たとえば 1 の縦線を消さないように、位置と連続性の両方を条件にする)
 */
function removeLines(mask, w, h, ratio) {
  const edgeY = Math.ceil(h * 0.25);
  const edgeX = Math.ceil(w * 0.25);
  const rowsToClear = [];
  for (let y = 0; y < h; y++) {
    if (y >= edgeY && y < h - edgeY) continue;
    let cur = 0;
    let best = 0;
    for (let x = 0; x < w; x++) {
      cur = mask[y * w + x] ? cur + 1 : 0;
      if (cur > best) best = cur;
    }
    if (best >= w * ratio) rowsToClear.push(y);
  }
  const colsToClear = [];
  for (let x = 0; x < w; x++) {
    if (x >= edgeX && x < w - edgeX) continue;
    let cur = 0;
    let best = 0;
    for (let y = 0; y < h; y++) {
      cur = mask[y * w + x] ? cur + 1 : 0;
      if (cur > best) best = cur;
    }
    if (best >= h * ratio) colsToClear.push(x);
  }
  for (const y of rowsToClear) for (let x = 0; x < w; x++) mask[y * w + x] = 0;
  for (const x of colsToClear) for (let y = 0; y < h; y++) mask[y * w + x] = 0;
}

/** 8近傍の連結成分。返り値の配列に labels(画素ごとの成分番号、0 = 背景)を付ける */
function connectedComponents(mask, w, h) {
  const labels = new Int32Array(w * h);
  const comps = [];
  const stack = new Int32Array(w * h);
  let next = 0;
  for (let start = 0; start < w * h; start++) {
    if (!mask[start] || labels[start]) continue;
    next++;
    const comp = { id: next, area: 0, minX: w, minY: h, maxX: -1, maxY: -1 };
    let sp = 0;
    stack[sp++] = start;
    labels[start] = next;
    while (sp > 0) {
      const i = stack[--sp];
      const x = i % w;
      const y = (i - x) / w;
      comp.area++;
      if (x < comp.minX) comp.minX = x;
      if (x > comp.maxX) comp.maxX = x;
      if (y < comp.minY) comp.minY = y;
      if (y > comp.maxY) comp.maxY = y;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
          const j = yy * w + xx;
          if (mask[j] && !labels[j]) {
            labels[j] = next;
            stack[sp++] = j;
          }
        }
      }
    }
    comps.push(comp);
  }
  comps.labels = labels;
  return comps;
}
