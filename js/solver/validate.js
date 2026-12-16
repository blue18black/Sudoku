// 盤面の検証(重複チェック・ヒント数・解の正しさ)
import { normalizeGrid, CELLS } from './solver.js';

/** 最小ヒント数。これ未満だと唯一解にならないことが知られている */
export const MIN_GIVENS_FOR_UNIQUE = 17;

const BOX_NAMES = ['左上', '上', '右上', '左', '中央', '右', '左下', '下', '右下'];

/** 27個のユニット(行9・列9・ブロック9) */
export const UNITS = (() => {
  const units = [];
  for (let k = 0; k < 9; k++) {
    const row = [];
    const col = [];
    const box = [];
    for (let j = 0; j < 9; j++) {
      row.push(k * 9 + j);
      col.push(j * 9 + k);
      const br = ((k / 3) | 0) * 3 + ((j / 3) | 0);
      const bc = (k % 3) * 3 + (j % 3);
      box.push(br * 9 + bc);
    }
    units.push({ type: 'row', index: k, cells: row });
    units.push({ type: 'col', index: k, cells: col });
    units.push({ type: 'box', index: k, cells: box });
  }
  return units;
})();

/** ユニットを日本語で表す(例:「3行目」「5列目」「左上のブロック」) */
export function describeUnit(type, index) {
  if (type === 'row') return `${index + 1}行目`;
  if (type === 'col') return `${index + 1}列目`;
  return `${BOX_NAMES[index] ?? index + 1}のブロック`;
}

/**
 * 行・列・ブロック内の重複を探す。
 * @returns {{cells: number[], details: {type: string, index: number, digit: number, cells: number[]}[]}}
 */
export function findConflicts(input) {
  const grid = normalizeGrid(input);
  const cellSet = new Set();
  const details = [];
  for (const unit of UNITS) {
    const byDigit = new Map();
    for (const i of unit.cells) {
      const v = grid[i];
      if (v === 0) continue;
      const list = byDigit.get(v);
      if (list) list.push(i);
      else byDigit.set(v, [i]);
    }
    for (const [digit, cells] of byDigit) {
      if (cells.length > 1) {
        details.push({ type: unit.type, index: unit.index, digit, cells });
        for (const i of cells) cellSet.add(i);
      }
    }
  }
  return { cells: [...cellSet].sort((a, b) => a - b), details };
}

/** 埋まっているマスの数 */
export function countGivens(input) {
  const grid = normalizeGrid(input);
  let n = 0;
  for (let i = 0; i < CELLS; i++) if (grid[i] !== 0) n++;
  return n;
}

/**
 * 解く前の総合チェック。
 * @returns {{ok: boolean, conflicts: ReturnType<typeof findConflicts>, givens: number, warnings: string[]}}
 */
export function checkGrid(input) {
  const conflicts = findConflicts(input);
  const givens = countGivens(input);
  const warnings = [];
  if (givens > 0 && givens < MIN_GIVENS_FOR_UNIQUE) {
    warnings.push(
      `ヒントが${givens}個しかありません(${MIN_GIVENS_FOR_UNIQUE}個未満の問題は答えが1つに決まりません)。読み取り漏れがないか確認してください。`
    );
  }
  return { ok: conflicts.cells.length === 0, conflicts, givens, warnings };
}

/** 重複の内容を日本語の文にする(最大 limit 件) */
export function describeConflicts(details, limit = 3) {
  const parts = details
    .slice(0, limit)
    .map((d) => `${describeUnit(d.type, d.index)}に「${d.digit}」が${d.cells.length}つ`);
  const more = details.length > limit ? ` ほか${details.length - limit}件` : '';
  return parts.join('、') + more;
}

/** solution が完成した正しい盤面で、puzzle のヒントと一致しているか */
export function isValidSolution(solution, puzzle = null) {
  let sol;
  try {
    sol = normalizeGrid(solution);
  } catch {
    return false;
  }
  for (let i = 0; i < CELLS; i++) if (sol[i] === 0) return false;
  for (const unit of UNITS) {
    let mask = 0;
    for (const i of unit.cells) mask |= 1 << (sol[i] - 1);
    if (mask !== 0x1ff) return false;
  }
  if (puzzle) {
    let p;
    try {
      p = normalizeGrid(puzzle);
    } catch {
      return false;
    }
    for (let i = 0; i < CELLS; i++) if (p[i] !== 0 && p[i] !== sol[i]) return false;
  }
  return true;
}
