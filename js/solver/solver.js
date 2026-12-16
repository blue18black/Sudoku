// 数独ソルバー本体(DOMに依存しない純粋なモジュール)
// ビットマスク + MRV(候補が最も少ないマスから試す)バックトラッキング。
// Web Worker・メインスレッド・Node(テスト)のどこからでも使える。

export const SIZE = 9;
export const CELLS = 81;
export const ALL_MASK = 0x1ff; // 1〜9 の9ビット

/** マス番号 → 行・列・ブロック番号 */
export const ROW = new Uint8Array(CELLS);
export const COL = new Uint8Array(CELLS);
export const BOX = new Uint8Array(CELLS);
for (let i = 0; i < CELLS; i++) {
  ROW[i] = (i / 9) | 0;
  COL[i] = i % 9;
  BOX[i] = ((ROW[i] / 3) | 0) * 3 + ((COL[i] / 3) | 0);
}

/** 9ビットマスクの立っているビット数 */
const POPCOUNT = new Uint8Array(512);
for (let m = 1; m < 512; m++) POPCOUNT[m] = POPCOUNT[m >> 1] + (m & 1);

/** 1ビットだけ立ったマスク → 数字(1〜9) */
export function bitToDigit(bit) {
  return 32 - Math.clz32(bit);
}

/**
 * 入力を検査して長さ81・各値0〜9の Uint8Array に変換する。
 * 不正な入力は例外(日本語メッセージ)にする。
 */
export function normalizeGrid(input) {
  if (input == null || typeof input.length !== 'number' || input.length !== CELLS) {
    throw new TypeError('盤面は81マスである必要があります。');
  }
  const grid = new Uint8Array(CELLS);
  for (let i = 0; i < CELLS; i++) {
    const raw = input[i];
    const v = typeof raw === 'string' ? Number(raw) : raw;
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 9) {
      throw new RangeError(`${i + 1}番目のマスの値が不正です(${String(raw)})。`);
    }
    grid[i] = v;
  }
  return grid;
}

/**
 * 数独を解く。
 * @param {ArrayLike<number>} input 81マス(0 = 空き)
 * @param {{maxSolutions?: number, maxNodes?: number}} [options]
 *   maxSolutions: この個数の解を見つけたら探索を打ち切る(既定 2 = 唯一解の判定用)
 *   maxNodes: 探索ノード数の上限(メインスレッドで固まらないための安全弁)
 * @returns {{status: 'unique'|'multiple'|'none'|'invalid'|'aborted'|'found',
 *            solution: number[]|null, solutionCount: number, nodes: number}}
 *   unique: 解がちょうど1つ / multiple: 2つ以上 / none: 解なし
 *   invalid: ヒント同士が重複している / aborted: 上限に達して判定できなかった
 *   found: maxSolutions=1 で解を1つ見つけた(唯一かどうかは未確認)
 */
export function solve(input, options = {}) {
  const grid = normalizeGrid(input);
  const maxSolutions =
    typeof options.maxSolutions === 'number' && options.maxSolutions >= 1 ? options.maxSolutions : 2;
  const maxNodes =
    typeof options.maxNodes === 'number' && options.maxNodes > 0 ? options.maxNodes : Infinity;

  const rows = new Uint16Array(9);
  const cols = new Uint16Array(9);
  const boxes = new Uint16Array(9);
  const empties = [];

  for (let i = 0; i < CELLS; i++) {
    const v = grid[i];
    if (v === 0) {
      empties.push(i);
      continue;
    }
    const bit = 1 << (v - 1);
    if ((rows[ROW[i]] | cols[COL[i]] | boxes[BOX[i]]) & bit) {
      return { status: 'invalid', solution: null, solutionCount: 0, nodes: 0 };
    }
    rows[ROW[i]] |= bit;
    cols[COL[i]] |= bit;
    boxes[BOX[i]] |= bit;
  }

  const emp = Int32Array.from(empties);
  const n = emp.length;
  let nodes = 0;
  let count = 0;
  let first = null;
  let aborted = false;

  // 再帰の深さは最大81なのでスタックの心配はない
  function search(depth) {
    if (depth === n) {
      count++;
      if (first === null) first = Array.from(grid);
      return;
    }
    if (++nodes > maxNodes) {
      aborted = true;
      return;
    }

    // MRV: 残りの空きマスのうち候補が最も少ないものを選ぶ
    let bestPos = -1;
    let bestMask = 0;
    let bestCount = 10;
    for (let p = depth; p < n; p++) {
      const i = emp[p];
      const m = ALL_MASK & ~(rows[ROW[i]] | cols[COL[i]] | boxes[BOX[i]]);
      const c = POPCOUNT[m];
      if (c < bestCount) {
        bestCount = c;
        bestMask = m;
        bestPos = p;
        if (c <= 1) break;
      }
    }
    if (bestCount === 0) return; // 行き止まり

    // 選んだマスを depth の位置へ移す(depth 以降の集合は変わらないので戻さなくてよい)
    const i = emp[bestPos];
    emp[bestPos] = emp[depth];
    emp[depth] = i;
    const r = ROW[i];
    const c = COL[i];
    const b = BOX[i];

    let m = bestMask;
    while (m) {
      const bit = m & -m;
      m ^= bit;
      rows[r] |= bit;
      cols[c] |= bit;
      boxes[b] |= bit;
      grid[i] = bitToDigit(bit);
      search(depth + 1);
      rows[r] ^= bit;
      cols[c] ^= bit;
      boxes[b] ^= bit;
      grid[i] = 0;
      if (count >= maxSolutions || aborted) break;
    }
  }

  search(0);

  let status;
  if (count >= 2) status = 'multiple';
  else if (aborted) status = 'aborted';
  else if (count === 0) status = 'none';
  else status = maxSolutions >= 2 ? 'unique' : 'found';

  return { status, solution: first, solutionCount: count, nodes };
}
