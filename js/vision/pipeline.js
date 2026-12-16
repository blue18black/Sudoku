// 画像認識の流れをまとめる:盤面の検出 → 正方形への補正 → 81マスの切り出し(→ 数字の分類はフェーズ3)
import { detectGrid, warpBoardCv } from './detectGrid.js';
import { extractCells, WARP_SIZE } from './extractCells.js';
import { warpQuadToSquare, fullImageCorners, isUsableQuad } from './geometry.js';
import { getCanvasImageData } from './loadImage.js';

/**
 * 盤面の4隅を探す。cv が無ければ画像全体を返す。
 * @returns {{corners: number[][], method: string, score: number, ms: number, detail: any}}
 */
export function findBoard(cv, image, { debug = false } = {}) {
  if (!cv) {
    return {
      corners: fullImageCorners(image.width, image.height),
      method: 'unavailable',
      score: 0,
      ms: 0,
      detail: null,
    };
  }
  try {
    const r = detectGrid(cv, image.canvas, { debug });
    return { corners: r.corners, method: r.method, score: r.score, ms: r.ms, detail: r };
  } catch (err) {
    console.warn('盤面の検出に失敗しました', err);
    return {
      corners: fullImageCorners(image.width, image.height),
      method: 'error',
      score: 0,
      ms: 0,
      detail: null,
    };
  }
}

/**
 * 4隅で囲まれた範囲を正方形に補正する。OpenCV が使えればそれを、だめなら JS 版を使う。
 * @returns {ImageData|{width:number,height:number,data:Uint8ClampedArray}}
 */
export function warpBoard(cv, image, corners, size = WARP_SIZE) {
  if (!isUsableQuad(corners)) throw new Error('4隅の位置が正しくありません。四角形になるように合わせてください。');
  if (cv) {
    try {
      return warpBoardCv(cv, image.canvas, corners, size);
    } catch (err) {
      console.warn('OpenCV での補正に失敗したため JS 版で補正します', err);
    }
  }
  if (!image.imageData) image.imageData = getCanvasImageData(image.canvas);
  return warpQuadToSquare(image.imageData, corners, size);
}

/**
 * 4隅から盤面を読み取る。
 * @returns {{warped: ImageData, cells: import('./extractCells.js').CellInfo[], meta: any, ms: number}}
 */
export function readBoard(cv, image, corners) {
  const t0 = performance.now();
  const warped = warpBoard(cv, image, corners);
  const { cells, meta } = extractCells(warped);
  return { warped, cells, meta, ms: performance.now() - t0 };
}
