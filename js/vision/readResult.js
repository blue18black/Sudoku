// マスの切り出し・分類・問題/記入の区別の結果から、確認画面に出す盤面を作る。
// DOM に依存しない(アプリとテストの両方で使う)。
import { LOW_CONFIDENCE } from './classify.js';

/**
 * @param {object} args
 * @param {Array<{index: number, empty: boolean}>} args.cells 81マス
 * @param {Array<{digit: number, confidence: number}>} args.predictions 81マス
 * @param {{user: Set<number>, uncertain: Set<number>}|null} args.groups
 * @param {'givens'|'all'} args.mode givens = 問題の数字だけ、all = 記入した数字も
 * @returns {{values: number[], low: number[], excluded: number}}
 */
export function buildReadGrid({ cells, predictions, groups, mode }) {
  const values = new Array(81).fill(0);
  const low = [];
  let excluded = 0;
  for (let i = 0; i < 81; i++) {
    const cell = cells[i];
    const p = predictions[i];
    if (!cell || cell.empty || !p) continue;
    if (p.digit === 0) {
      // 数字ではない(ゴミ・線の切れ端)。自信がなければ確認してもらう
      if (p.confidence < LOW_CONFIDENCE) low.push(i);
      continue;
    }
    if (mode === 'givens' && groups && groups.user.has(i)) {
      excluded++;
      continue;
    }
    values[i] = p.digit;
    if (p.confidence < LOW_CONFIDENCE || (mode === 'givens' && groups && groups.uncertain.has(i))) low.push(i);
  }
  return { values, low, excluded };
}
