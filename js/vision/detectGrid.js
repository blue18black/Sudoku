// 盤面(9×9の格子)の4隅を OpenCV.js で探す。
// 流れ:グレースケール → 明暗の判定(暗ければ反転)→ 適応的二値化 → 四角形の輪郭を探す
//      → 候補ごとに正方形へ補正して「格子らしさ」を採点 → 最も良いものを選ぶ
// 見つからなければ投影ヒストグラム(長い横線・縦線)で格子の範囲を探し、それでもだめなら画像全体。
// cv.Mat は必ず finally で delete() する。
import { orderCorners, polygonArea, isConvexQuad, squareness, fullImageCorners } from './geometry.js';

const DETECT_MAX_SIDE = 1000; // 検出はこの大きさに縮小して行う(速度のため)
const SCORE_SIZE = 180; // 格子らしさの採点に使う正方形の大きさ
export const MIN_GRID_SCORE = 0.3;
const MAX_CANDIDATES = 12;

/**
 * @param {any} cv OpenCV.js
 * @param {HTMLCanvasElement} canvas 元画像
 * @param {{debug?: boolean}} [options]
 * @returns {{corners: number[][], method: 'contour'|'lines'|'none', score: number,
 *   candidates: {corners: number[][], score: number, source: string}[], dark: boolean, ms: number, debug: any}}
 */
export function detectGrid(cv, canvas, { debug = false } = {}) {
  const t0 = performance.now();
  const W = canvas.width;
  const H = canvas.height;
  const mats = [];
  const track = (m) => {
    mats.push(m);
    return m;
  };
  try {
    const src = track(cv.imread(canvas));
    const scale = Math.min(1, DETECT_MAX_SIDE / Math.max(W, H));
    let work = src;
    if (scale < 1) {
      work = track(new cv.Mat());
      cv.resize(src, work, new cv.Size(Math.round(W * scale), Math.round(H * scale)), 0, 0, cv.INTER_AREA);
    }
    const gray = track(new cv.Mat());
    cv.cvtColor(work, gray, cv.COLOR_RGBA2GRAY);
    const meanVal = cv.mean(gray)[0];
    const dark = meanVal < 110;

    // 明暗どちらの向きでも試す(暗い画面に明るい盤面がある場合などに備える)
    const polarities = dark ? [true, false] : [false, true];
    let best = null;
    const allCandidates = [];
    let debugBinary = null;
    for (const invert of polarities) {
      const res = searchWithPolarity(cv, gray, invert, track);
      if (debug && !debugBinary) debugBinary = matToImageData(cv, res.bin, track);
      for (const c of res.candidates) allCandidates.push(c);
      if (res.best && (!best || res.best.total > best.total)) best = res.best;
      if (best && best.score >= 0.55) break; // 十分に格子らしければもう一方は試さない
    }

    const toOriginal = (q) => q.map(([x, y]) => [x / scale, y / scale]);
    const candidates = allCandidates
      .sort((a, b) => b.total - a.total)
      .map((c) => ({ corners: toOriginal(c.corners), score: c.score, source: c.source }));

    let result;
    if (best && best.score >= MIN_GRID_SCORE) {
      result = { corners: toOriginal(best.corners), method: best.source, score: best.score };
    } else {
      result = { corners: fullImageCorners(W, H), method: 'none', score: best ? best.score : 0 };
    }
    return {
      ...result,
      candidates,
      dark,
      ms: performance.now() - t0,
      debug: debug ? { binary: debugBinary, scale } : null,
    };
  } finally {
    for (const m of mats) {
      try {
        m.delete();
      } catch {
        /* 二重解放などは無視 */
      }
    }
  }
}

function searchWithPolarity(cv, gray, invert, track) {
  const g = track(new cv.Mat());
  if (invert) cv.bitwise_not(gray, g);
  else gray.copyTo(g);
  const blur = track(new cv.Mat());
  cv.GaussianBlur(g, blur, new cv.Size(5, 5), 0);
  const minSide = Math.min(g.cols, g.rows);
  let block = Math.max(11, Math.round(minSide / 30));
  if (block % 2 === 0) block++;
  const bin = track(new cv.Mat());
  cv.adaptiveThreshold(blur, bin, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY_INV, block, 4);

  // 線の小さな切れ目をつなぐ
  const kernel = track(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
  const closed = track(new cv.Mat());
  cv.dilate(bin, closed, kernel);

  const contours = track(new cv.MatVector());
  const hierarchy = track(new cv.Mat());
  cv.findContours(closed, contours, hierarchy, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);

  const imgArea = g.cols * g.rows;
  const minArea = imgArea * 0.04;
  const big = [];
  for (let i = 0; i < contours.size(); i++) {
    const cnt = contours.get(i);
    try {
      const area = cv.contourArea(cnt);
      if (area >= minArea) big.push({ i, area });
    } finally {
      cnt.delete();
    }
  }
  big.sort((a, b) => b.area - a.area);

  const candidates = [];
  for (const { i } of big.slice(0, MAX_CANDIDATES)) {
    const cnt = contours.get(i);
    const hull = new cv.Mat();
    try {
      cv.convexHull(cnt, hull, false, true);
      const peri = cv.arcLength(hull, true);
      for (const eps of [0.02, 0.035, 0.05]) {
        const approx = new cv.Mat();
        try {
          cv.approxPolyDP(hull, approx, eps * peri, true);
          if (approx.rows === 4) {
            const pts = [];
            for (let k = 0; k < 4; k++) pts.push([approx.data32S[k * 2], approx.data32S[k * 2 + 1]]);
            const quad = orderCorners(pts);
            if (isConvexQuad(quad) && polygonArea(quad) >= minArea && squareness(quad) >= 0.5) {
              candidates.push({ corners: quad, source: 'contour' });
            }
            break;
          }
        } finally {
          approx.delete();
        }
      }
    } finally {
      hull.delete();
      cnt.delete();
    }
  }

  // 投影ヒストグラムによる候補(輪郭が閉じていない場合に備える)
  const lineQuad = findGridByProjection(bin);
  if (lineQuad && polygonArea(lineQuad) >= minArea) candidates.push({ corners: lineQuad, source: 'lines' });

  let best = null;
  for (const c of candidates) {
    c.score = gridScore(cv, bin, c.corners, track);
    // 格子らしさが同程度なら大きいほうを優先
    c.total = c.score + 0.1 * (polygonArea(c.corners) / imgArea);
    if (!best || c.total > best.total) best = c;
  }
  return { bin, candidates, best };
}

/**
 * 四角形の中を正方形に補正し、9等分の位置に線があるかを採点する(0〜1程度)。
 * 線の位置のインクの多さ − マスの中央の位置のインクの多さ。
 */
function gridScore(cv, bin, quad, track) {
  const S = SCORE_SIZE;
  const srcPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, quad.flat()));
  const dstPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, S, 0, S, S, 0, S]));
  const M = track(cv.getPerspectiveTransform(srcPts, dstPts));
  const warped = track(new cv.Mat());
  cv.warpPerspective(bin, warped, M, new cv.Size(S, S), cv.INTER_LINEAR, cv.BORDER_CONSTANT, new cv.Scalar(0));
  return gridScoreFromBinary(warped.data, S);
}

/** 二値画像(0/255、一辺 S)から格子らしさを計算する(テスト用に公開) */
export function gridScoreFromBinary(data, S) {
  const band = Math.max(2, Math.round(S * 0.012));
  const rowFrac = new Float32Array(S);
  const colFrac = new Float32Array(S);
  for (let y = 0; y < S; y++) {
    let cnt = 0;
    for (let x = 0; x < S; x++) if (data[y * S + x] > 127) cnt++;
    rowFrac[y] = cnt / S;
  }
  for (let x = 0; x < S; x++) {
    let cnt = 0;
    for (let y = 0; y < S; y++) if (data[y * S + x] > 127) cnt++;
    colFrac[x] = cnt / S;
  }
  const bandMax = (arr, pos) => {
    let m = 0;
    for (let k = Math.max(0, Math.round(pos) - band); k <= Math.min(S - 1, Math.round(pos) + band); k++) {
      if (arr[k] > m) m = arr[k];
    }
    return m;
  };
  let lines = 0;
  let mids = 0;
  for (let k = 1; k <= 8; k++) {
    const p = (k * S) / 9;
    lines += bandMax(rowFrac, p) + bandMax(colFrac, p);
  }
  for (let k = 0; k < 9; k++) {
    const p = ((k + 0.5) * S) / 9;
    mids += bandMax(rowFrac, p) + bandMax(colFrac, p);
  }
  return lines / 16 - mids / 18;
}

/**
 * 投影ヒストグラム:各行・各列の「最も長いインクの連続」を調べ、
 * 長い横線・縦線が並ぶ範囲を格子の範囲とする(画面のスクショのように傾きがない場合向け)。
 */
function findGridByProjection(bin) {
  const w = bin.cols;
  const h = bin.rows;
  const d = bin.data;
  const rowRun = new Int32Array(h);
  const colRun = new Int32Array(w);
  const colCur = new Int32Array(w);
  for (let y = 0; y < h; y++) {
    let cur = 0;
    let best = 0;
    for (let x = 0; x < w; x++) {
      if (d[y * w + x]) {
        cur++;
        if (cur > best) best = cur;
        colCur[x]++;
        if (colCur[x] > colRun[x]) colRun[x] = colCur[x];
      } else {
        cur = 0;
        colCur[x] = 0;
      }
    }
    rowRun[y] = best;
  }
  const span = (runs, len) => {
    let L = 0;
    for (const r of runs) if (r > L) L = r;
    if (L < len * 0.2) return null;
    let first = -1;
    let last = -1;
    for (let i = 0; i < runs.length; i++) {
      if (runs[i] >= L * 0.6) {
        if (first < 0) first = i;
        last = i;
      }
    }
    return first >= 0 && last - first > len * 0.1 ? [first, last] : null;
  };
  const ys = span(rowRun, w);
  const xs = span(colRun, h);
  if (!ys || !xs) return null;
  const [x0, x1] = xs;
  const [y0, y1] = ys;
  const ratio = (x1 - x0) / Math.max(1, y1 - y0);
  if (ratio < 0.6 || ratio > 1.67) return null;
  return [
    [x0, y0],
    [x1 + 1, y0],
    [x1 + 1, y1 + 1],
    [x0, y1 + 1],
  ];
}

function matToImageData(cv, gray, track) {
  const rgba = track(new cv.Mat());
  cv.cvtColor(gray, rgba, cv.COLOR_GRAY2RGBA);
  return new ImageData(new Uint8ClampedArray(rgba.data), rgba.cols, rgba.rows);
}

/**
 * 4隅で囲まれた範囲を size×size の正方形に補正する(OpenCV 版)。
 * @returns {ImageData}
 */
export function warpBoardCv(cv, canvas, corners, size) {
  const mats = [];
  const track = (m) => {
    mats.push(m);
    return m;
  };
  try {
    const src = track(cv.imread(canvas));
    const srcPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, corners.flat()));
    const dstPts = track(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, size, 0, size, size, 0, size]));
    const M = track(cv.getPerspectiveTransform(srcPts, dstPts));
    const dst = track(new cv.Mat());
    cv.warpPerspective(src, dst, M, new cv.Size(size, size), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
    return new ImageData(new Uint8ClampedArray(dst.data), size, size);
  } finally {
    for (const m of mats) {
      try {
        m.delete();
      } catch {
        /* 無視 */
      }
    }
  }
}
