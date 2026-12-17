// テスト・精度確認ページで使う「画像 → 盤面」の一連の処理(アプリと同じ部品を使う)
import { loadImageFromBlob, releaseCanvas } from '../js/vision/loadImage.js';
import { loadOpenCV } from '../js/vision/opencv.js';
import { findBoard, readBoard } from '../js/vision/pipeline.js';
import { loadClassifier } from '../js/vision/classify.js';
import { splitGivenUser } from '../js/vision/inkGroups.js';
import { buildReadGrid } from '../js/vision/readResult.js';

/**
 * @param {Blob} blob
 * @param {{mode?: 'givens'|'all', classifier?: any, corners?: number[][]}} [opts]
 */
export async function recognizeBlob(blob, { mode = 'all', classifier = null, corners = null } = {}) {
  let cv = null;
  try {
    cv = await loadOpenCV();
  } catch {
    cv = null;
  }
  const img = await loadImageFromBlob(blob);
  try {
    const det = corners ? { corners: corners.map(([x, y]) => [x * img.scale, y * img.scale]), method: 'given', score: 0, ms: 0 } : findBoard(cv, img);
    const read = readBoard(cv, img, det.corners);
    const clf = classifier || (await loadClassifier());
    const t0 = performance.now();
    const predictions = await clf.predict(read.cells.map((c) => (c.empty ? null : c.tensor)));
    const classifyMs = performance.now() - t0;
    const groups = splitGivenUser(read.cells.filter((c, i) => !c.empty && predictions[i].digit > 0));
    const grid = buildReadGrid({ cells: read.cells, predictions, groups, mode });
    return {
      width: img.width,
      height: img.height,
      det,
      read,
      predictions,
      groups,
      classifier: clf.kind,
      classifyMs,
      totalMs: det.ms + read.ms + classifyMs,
      ...grid,
    };
  } finally {
    releaseCanvas(img.canvas);
  }
}

/**
 * 読み取った盤面と正解を比べる
 * @returns {{silent: object[], flagged: object[], cellsCorrect: number}}
 *   silent  = 黄色になっていない間違い(利用者が気づきにくい。0 にしたい)
 *   flagged = 黄色(要確認)になったマスのうち、間違っていたもの
 */
export function compareGrid(values, low, expected) {
  const lowSet = new Set(low);
  const silent = [];
  const flagged = [];
  let cellsCorrect = 0;
  for (let i = 0; i < 81; i++) {
    if (values[i] === expected[i]) {
      cellsCorrect++;
      continue;
    }
    const item = {
      index: i,
      pos: `${Math.floor(i / 9) + 1}-${(i % 9) + 1}`,
      expected: expected[i],
      got: values[i],
      type: expected[i] === 0 ? '余分' : values[i] === 0 ? '見逃し' : '読み違い',
    };
    if (lowSet.has(i)) flagged.push(item);
    else silent.push(item);
  }
  return { silent, flagged, cellsCorrect };
}

export function describeErrors(list) {
  return list.map((e) => `${e.pos} ${e.type}(正解 ${e.expected || '空'} → ${e.got || '空'})`).join('、');
}

/** 補正後の盤面に読み取り結果を重ねた図(赤 = 間違い、黄 = 要確認) */
export function resultFigure(result, expected, caption) {
  const { read, values, low } = result;
  const w = read.warped;
  const c = document.createElement('canvas');
  c.width = w.width;
  c.height = w.height;
  const ctx = c.getContext('2d');
  ctx.putImageData(w instanceof ImageData ? w : new ImageData(w.data, w.width, w.height), 0, 0);
  const cs = w.width / 9;
  const lowSet = new Set(low);
  ctx.font = `bold ${Math.round(cs * 0.32)}px sans-serif`;
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';
  for (let i = 0; i < 81; i++) {
    const x = (i % 9) * cs;
    const y = Math.floor(i / 9) * cs;
    const wrong = expected && values[i] !== expected[i];
    if (lowSet.has(i)) {
      ctx.fillStyle = 'rgba(250, 204, 21, 0.35)';
      ctx.fillRect(x, y, cs, cs);
    }
    if (wrong) {
      ctx.strokeStyle = 'rgb(220, 38, 38)';
      ctx.lineWidth = 3;
      ctx.strokeRect(x + 2, y + 2, cs - 4, cs - 4);
    }
    if (values[i] || wrong) {
      ctx.fillStyle = wrong ? 'rgb(220, 38, 38)' : 'rgb(22, 163, 74)';
      ctx.fillText(values[i] ? String(values[i]) : '空', x + cs - 3, y + 2);
    }
  }
  const f = document.createElement('figure');
  c.style.width = '260px';
  f.appendChild(c);
  const cap = document.createElement('figcaption');
  cap.textContent = caption;
  f.appendChild(cap);
  return f;
}
