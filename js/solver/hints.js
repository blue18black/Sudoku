// ヒント:次に埋めるとよいマスを1つ選ぶ(DOM に依存しない)
// 人が解くときと同じように、論理的にすぐ確定できるマスを優先する。
//   1. 行・列・ブロックで空きが1マスだけ(last)
//   2. ブロック・行・列の中で、その数字が入るのが1マスだけ(hidden)
//   3. そのマスに入る数字が1つだけ(naked)
//   4. どれもなければ、候補の最も少ないマスに答えの数字を入れる(answer)

const ALL = 0x1ff;

/** units[kind][n] = その行・列・ブロックのマス番号 */
const UNITS = (() => {
  const row = [];
  const col = [];
  const box = [];
  for (let n = 0; n < 9; n++) {
    row.push([]);
    col.push([]);
    box.push([]);
  }
  for (let i = 0; i < 81; i++) {
    const r = (i / 9) | 0;
    const c = i % 9;
    row[r].push(i);
    col[c].push(i);
    box[((r / 3) | 0) * 3 + ((c / 3) | 0)].push(i);
  }
  return { row, col, box };
})();

function unitOf(kind, i) {
  const r = (i / 9) | 0;
  const c = i % 9;
  if (kind === 'row') return r;
  if (kind === 'col') return c;
  return ((r / 3) | 0) * 3 + ((c / 3) | 0);
}

function bitCount(m) {
  let n = 0;
  while (m) {
    m &= m - 1;
    n++;
  }
  return n;
}

function onlyDigit(m) {
  for (let d = 1; d <= 9; d++) if (m === 1 << (d - 1)) return d;
  return 0;
}

/** マスの仲間(同じ行・列・ブロック。自分は含まない) */
export function peersOf(i) {
  const set = new Set([
    ...UNITS.row[unitOf('row', i)],
    ...UNITS.col[unitOf('col', i)],
    ...UNITS.box[unitOf('box', i)],
  ]);
  set.delete(i);
  return [...set];
}

/**
 * 空きマスごとの候補(ビット d-1 が立っていれば d が入りうる)。埋まっているマスは 0。
 * @param {ArrayLike<number>} grid
 */
export function computeCandidates(grid) {
  const rows = new Uint16Array(9);
  const cols = new Uint16Array(9);
  const boxes = new Uint16Array(9);
  for (let i = 0; i < 81; i++) {
    const v = Number(grid[i]) || 0;
    if (!v) continue;
    const bit = 1 << (v - 1);
    rows[unitOf('row', i)] |= bit;
    cols[unitOf('col', i)] |= bit;
    boxes[unitOf('box', i)] |= bit;
  }
  const cand = new Uint16Array(81);
  for (let i = 0; i < 81; i++) {
    if (Number(grid[i])) continue;
    cand[i] = ALL & ~(rows[unitOf('row', i)] | cols[unitOf('col', i)] | boxes[unitOf('box', i)]);
  }
  return cand;
}

/**
 * @typedef {object} Hint
 * @property {number} index マス番号(0〜80)
 * @property {number} digit 入る数字
 * @property {'last'|'hidden'|'naked'|'answer'} technique
 * @property {'row'|'col'|'box'|null} unit 根拠になる行・列・ブロック(naked と answer は null)
 * @property {number[]} area 盤面で強調するマス(根拠の範囲)
 */

/**
 * 次のヒントを選ぶ。空きマスがなければ null。
 * @param {ArrayLike<number>} grid 今の盤面(問題の数字 + これまでに表示したヒント)
 * @param {ArrayLike<number>} [solution] 答え。与えると、答えと食い違うヒントは選ばない
 * @returns {Hint|null}
 */
export function findHint(grid, solution) {
  if (!grid || grid.length !== 81) throw new Error('盤面は81マス必要です');
  const empties = [];
  for (let i = 0; i < 81; i++) if (!Number(grid[i])) empties.push(i);
  if (!empties.length) return null;

  const cand = computeCandidates(grid);
  // 候補が1つもない空きマスがある = 盤面が矛盾している。論理のヒントは使わない
  const consistent = empties.every((i) => cand[i] !== 0);
  const agrees = (i, d) => !solution || Number(solution[i]) === d;

  if (consistent) {
    // 1. 行・列・ブロックで空きが1マスだけ
    for (const kind of ['box', 'row', 'col']) {
      for (let u = 0; u < 9; u++) {
        const open = UNITS[kind][u].filter((i) => !Number(grid[i]));
        if (open.length !== 1) continue;
        const i = open[0];
        const d = onlyDigit(cand[i]);
        if (d && agrees(i, d)) return { index: i, digit: d, technique: 'last', unit: kind, area: UNITS[kind][u].slice() };
      }
    }
    // 2. その数字が入るのが1マスだけ(ブロック → 行 → 列の順。ブロックが一番見つけやすい)
    for (const kind of ['box', 'row', 'col']) {
      for (let u = 0; u < 9; u++) {
        const cells = UNITS[kind][u];
        for (let d = 1; d <= 9; d++) {
          const bit = 1 << (d - 1);
          let pos = -1;
          let count = 0;
          for (const i of cells) {
            if (cand[i] & bit) {
              pos = i;
              count++;
            }
          }
          if (count === 1 && agrees(pos, d)) {
            return { index: pos, digit: d, technique: 'hidden', unit: kind, area: cells.slice() };
          }
        }
      }
    }
    // 3. 入る数字が1つだけ
    for (const i of empties) {
      const d = onlyDigit(cand[i]);
      if (d && agrees(i, d)) return { index: i, digit: d, technique: 'naked', unit: null, area: peersOf(i) };
    }
  }

  // 4. すぐに確定できるマスがない:候補の最も少ないマスに答えを入れる
  if (!solution) return null;
  let best = -1;
  let bestCount = 99;
  for (const i of empties) {
    const n = bitCount(cand[i]) || 10;
    if (n < bestCount) {
      best = i;
      bestCount = n;
    }
  }
  const d = Number(solution[best]) || 0;
  if (!d) return null;
  return { index: best, digit: d, technique: 'answer', unit: null, area: [] };
}

const UNIT_NAME = { row: '行', col: '列', box: 'ブロック' };

/** ヒントの理由を日本語で説明する */
export function describeHint(hint) {
  if (!hint) return '';
  const r = ((hint.index / 9) | 0) + 1;
  const c = (hint.index % 9) + 1;
  const where = `${r}行${c}列`;
  const d = hint.digit;
  switch (hint.technique) {
    case 'last':
      return `${where}は ${d}:この${UNIT_NAME[hint.unit]}で空いているのはこのマスだけで、残りの数字は ${d} です。`;
    case 'hidden':
      return `${where}は ${d}:この${UNIT_NAME[hint.unit]}の中で ${d} が入れるのはこのマスだけです。`;
    case 'naked':
      return `${where}は ${d}:同じ行・列・ブロックにない数字は ${d} だけです。`;
    default:
      return `${where}は ${d}:今の盤面からすぐに確定できるマスがないため、候補の少ないマスの答えを表示しました。`;
  }
}
