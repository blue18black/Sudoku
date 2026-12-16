// ソルバー・検証・テキスト入出力の単体テスト(ブラウザ・Node 共通)
import { solve, normalizeGrid } from '../js/solver/solver.js';
import {
  findConflicts,
  checkGrid,
  countGivens,
  isValidSolution,
  describeConflicts,
} from '../js/solver/validate.js';
import { parseGridText, gridToText } from '../js/solver/format.js';
import { PUZZLES } from './puzzles.js';
import { assert, assertEqual, assertDeepEqual, assertThrows, seededRandom } from './harness.js';

const g = (s) => {
  const r = parseGridText(s);
  if (!r.ok) throw new Error(`テスト用データが不正: ${r.error}`);
  return r.grid;
};

// ---- 比較用の素朴な参照ソルバー(本体とは別実装) ----
function refCount(gridIn, limit = 2) {
  const grid = Array.from(gridIn);
  const ok = (i, d) => {
    const r = (i / 9) | 0;
    const c = i % 9;
    for (let k = 0; k < 9; k++) {
      if (grid[r * 9 + k] === d || grid[k * 9 + c] === d) return false;
    }
    const br = r - (r % 3);
    const bc = c - (c % 3);
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) if (grid[(br + y) * 9 + bc + x] === d) return false;
    return true;
  };
  let count = 0;
  const rec = () => {
    const i = grid.indexOf(0);
    if (i < 0) {
      count++;
      return;
    }
    for (let d = 1; d <= 9 && count < limit; d++) {
      if (ok(i, d)) {
        grid[i] = d;
        rec();
        grid[i] = 0;
      }
    }
  };
  // ヒント同士の重複は解なし扱い
  for (let i = 0; i < 81; i++) {
    if (grid[i]) {
      const d = grid[i];
      grid[i] = 0;
      const fine = ok(i, d);
      grid[i] = d;
      if (!fine) return 0;
    }
  }
  rec();
  return count;
}

// 完成盤面を変形して別の完成盤面を作る(数字の付け替え・行/列の入れ替え・転置)
function randomSolution(rand) {
  const base = g(PUZZLES.easy.solution);
  const perm = [1, 2, 3, 4, 5, 6, 7, 8, 9].sort(() => rand() - 0.5);
  const shuffleIdx = () => {
    const bands = [0, 1, 2].sort(() => rand() - 0.5);
    const out = [];
    for (const b of bands) for (const k of [0, 1, 2].sort(() => rand() - 0.5)) out.push(b * 3 + k);
    return out;
  };
  const rows = shuffleIdx();
  const cols = shuffleIdx();
  const transpose = rand() < 0.5;
  const out = new Array(81);
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      const [sr, sc] = transpose ? [cols[c], rows[r]] : [rows[r], cols[c]];
      out[r * 9 + c] = perm[base[sr * 9 + sc] - 1];
    }
  }
  return out;
}

export const solverTests = [
  {
    name: 'ソルバー: 簡単な問題を唯一解として解ける',
    fn() {
      const r = solve(g(PUZZLES.easy.puzzle));
      assertEqual(r.status, 'unique');
      assertEqual(gridToText(r.solution), PUZZLES.easy.solution);
    },
  },
  {
    name: 'ソルバー: 難しい問題(Easter Monster)を解ける',
    fn() {
      const r = solve(g(PUZZLES.hard.puzzle));
      assertEqual(r.status, 'unique');
      assertEqual(gridToText(r.solution), PUZZLES.hard.solution);
    },
  },
  {
    name: 'ソルバー: 最難級(Arto Inkala)を解ける',
    fn() {
      const t0 = performance.now();
      const r = solve(g(PUZZLES.inkala.puzzle));
      const ms = performance.now() - t0;
      assertEqual(r.status, 'unique');
      assertEqual(gridToText(r.solution), PUZZLES.inkala.solution);
      assert(ms < 1000, `時間がかかりすぎています(${ms.toFixed(1)}ms)`);
    },
  },
  {
    name: 'ソルバー: 解なし(すぐわかるもの)',
    fn() {
      const grid = g(PUZZLES.noSolutionSimple.puzzle);
      assertEqual(findConflicts(grid).cells.length, 0, '重複はないはず');
      const r = solve(grid);
      assertEqual(r.status, 'none');
      assertEqual(r.solution, null);
    },
  },
  {
    name: 'ソルバー: 解なし(探索して初めてわかるもの)',
    fn() {
      const grid = g(PUZZLES.noSolutionDeep.puzzle);
      assertEqual(findConflicts(grid).cells.length, 0, '重複はないはず');
      assertEqual(refCount(grid), 0, '参照ソルバーでも解なしのはず');
      assertEqual(solve(grid).status, 'none');
    },
  },
  {
    name: 'ソルバー: 複数解を判定し、2つ目で打ち切る',
    fn() {
      const r = solve(g(PUZZLES.multiple.puzzle));
      assertEqual(r.status, 'multiple');
      assertEqual(r.solutionCount, 2);
      assert(isValidSolution(r.solution, g(PUZZLES.multiple.puzzle)), '返した解は正しいはず');
    },
  },
  {
    name: 'ソルバー: 空盤面は複数解(すぐ終わる)',
    fn() {
      const t0 = performance.now();
      const r = solve(g(PUZZLES.empty.puzzle));
      assertEqual(r.status, 'multiple');
      assert(isValidSolution(r.solution), '解の例は正しいはず');
      assert(performance.now() - t0 < 200, '空盤面に時間がかかりすぎています');
    },
  },
  {
    name: 'ソルバー: 完成済みの盤面は唯一解',
    fn() {
      const r = solve(g(PUZZLES.easy.solution));
      assertEqual(r.status, 'unique');
      assertEqual(gridToText(r.solution), PUZZLES.easy.solution);
    },
  },
  {
    name: 'ソルバー: ヒント同士が重複していれば invalid',
    fn() {
      const grid = g(PUZZLES.easy.puzzle);
      grid[2] = 5; // 1行目に 5 が2つ
      assertEqual(solve(grid).status, 'invalid');
    },
  },
  {
    name: 'ソルバー: 入力を書き換えない',
    fn() {
      const grid = g(PUZZLES.inkala.puzzle);
      const before = grid.join('');
      solve(grid);
      assertEqual(grid.join(''), before);
    },
  },
  {
    name: 'ソルバー: maxNodes に達したら aborted を返す',
    fn() {
      const r = solve(g(PUZZLES.empty.puzzle), { maxSolutions: 1e9, maxNodes: 1000 });
      assertEqual(r.status, 'multiple', '空盤面は打ち切り前に2解以上見つかる');
      const r2 = solve(g(PUZZLES.inkala.puzzle), { maxNodes: 10 });
      assertEqual(r2.status, 'aborted');
    },
  },
  {
    name: 'ソルバー: 不正な入力は例外',
    fn() {
      assertThrows(() => solve([1, 2, 3]));
      assertThrows(() => solve(null));
      const bad = new Array(81).fill(0);
      bad[5] = 10;
      assertThrows(() => solve(bad));
      bad[5] = 1.5;
      assertThrows(() => solve(bad));
      bad[5] = -1;
      assertThrows(() => solve(bad));
    },
  },
  {
    name: 'ソルバー: 文字列の配列や Uint8Array も受け付ける',
    fn() {
      const strs = PUZZLES.easy.puzzle.split('');
      assertEqual(solve(strs).status, 'unique');
      assertEqual(solve(Uint8Array.from(g(PUZZLES.easy.puzzle))).status, 'unique');
      assertEqual(normalizeGrid(strs).length, 81);
    },
  },
  {
    name: 'ソルバー: ランダムな問題300個で参照ソルバーと判定が一致する',
    fn() {
      const rand = seededRandom(20261216);
      const tally = { unique: 0, multiple: 0, none: 0 };
      for (let n = 0; n < 300; n++) {
        const sol = randomSolution(rand);
        const puzzle = sol.slice();
        const keep = 30 + Math.floor(rand() * 25);
        const order = [...Array(81).keys()].sort(() => rand() - 0.5);
        for (const i of order.slice(keep)) puzzle[i] = 0;
        // 3割は誤った数字を1つ入れる(重複しないもの)
        if (rand() < 0.3) {
          const empties = order.slice(keep);
          const i = empties[Math.floor(rand() * empties.length)];
          for (let d = 1; d <= 9; d++) {
            if (d === sol[i]) continue;
            puzzle[i] = d;
            if (findConflicts(puzzle).cells.length === 0) break;
            puzzle[i] = 0;
          }
        }
        const expectedCount = refCount(puzzle);
        const expected = expectedCount === 0 ? 'none' : expectedCount === 1 ? 'unique' : 'multiple';
        const r = solve(puzzle);
        assertEqual(r.status, expected, `問題 ${gridToText(puzzle)}:`);
        if (r.solution) assert(isValidSolution(r.solution, puzzle), `解が不正: ${gridToText(puzzle)}`);
        tally[expected]++;
      }
      assert(tally.unique > 0 && tally.multiple > 0 && tally.none > 0, `判定の種類が偏っています ${JSON.stringify(tally)}`);
    },
  },
];

export const validateTests = [
  {
    name: '検証: 正しい盤面には重複がない',
    fn() {
      assertEqual(findConflicts(g(PUZZLES.easy.puzzle)).cells.length, 0);
      assertEqual(findConflicts(g(PUZZLES.easy.solution)).cells.length, 0);
      assertEqual(findConflicts(g(PUZZLES.empty.puzzle)).cells.length, 0);
    },
  },
  {
    name: '検証: 行の重複を検出する',
    fn() {
      const grid = g(PUZZLES.empty.puzzle);
      grid[0] = 4;
      grid[8] = 4;
      const c = findConflicts(grid);
      assertDeepEqual(c.cells, [0, 8]);
      assertEqual(c.details.length, 1);
      assertEqual(c.details[0].type, 'row');
      assertEqual(c.details[0].digit, 4);
    },
  },
  {
    name: '検証: 列の重複を検出する',
    fn() {
      const grid = g(PUZZLES.empty.puzzle);
      grid[3] = 7;
      grid[75] = 7;
      const c = findConflicts(grid);
      assertDeepEqual(c.cells, [3, 75]);
      assertEqual(c.details[0].type, 'col');
      assertEqual(c.details[0].index, 3);
    },
  },
  {
    name: '検証: ブロックの重複を検出する',
    fn() {
      const grid = g(PUZZLES.empty.puzzle);
      grid[40] = 2; // 中央
      grid[30] = 2; // 4行目4列目(同じ中央ブロック、別の行・列)
      const c = findConflicts(grid);
      assertDeepEqual(c.cells, [30, 40]);
      assertEqual(c.details.length, 1);
      assertEqual(c.details[0].type, 'box');
      assertEqual(c.details[0].index, 4);
    },
  },
  {
    name: '検証: 行とブロックに同時に重複(3マス)',
    fn() {
      const grid = g(PUZZLES.empty.puzzle);
      grid[0] = 9;
      grid[1] = 9;
      grid[10] = 9;
      const c = findConflicts(grid);
      assertDeepEqual(c.cells, [0, 1, 10]);
      const types = c.details.map((d) => d.type).sort();
      assertDeepEqual(types, ['box', 'col', 'row']);
      assert(describeConflicts(c.details).includes('「9」'), '説明文に数字が入るはず');
    },
  },
  {
    name: '検証: checkGrid がヒント数17未満を警告する',
    fn() {
      const few = checkGrid(g(PUZZLES.noSolutionSimple.puzzle));
      assertEqual(few.givens, 9);
      assertEqual(few.warnings.length, 1);
      const enough = checkGrid(g(PUZZLES.inkala.puzzle));
      assertEqual(enough.givens, 21);
      assertEqual(enough.warnings.length, 0);
      assertEqual(checkGrid(g(PUZZLES.empty.puzzle)).warnings.length, 0, '空盤面は別メッセージで扱う');
      assertEqual(countGivens(g(PUZZLES.easy.puzzle)), 30);
    },
  },
  {
    name: '検証: isValidSolution',
    fn() {
      assert(isValidSolution(g(PUZZLES.easy.solution), g(PUZZLES.easy.puzzle)));
      const wrong = g(PUZZLES.easy.solution);
      [wrong[0], wrong[1]] = [wrong[1], wrong[0]];
      assert(!isValidSolution(wrong), '入れ替えた盤面は不正');
      assert(!isValidSolution(g(PUZZLES.easy.puzzle)), '未完成は不正');
      assert(!isValidSolution(g(PUZZLES.hard.solution), g(PUZZLES.easy.puzzle)), 'ヒント不一致は不正');
      assert(!isValidSolution('abc'), '壊れた入力は不正');
    },
  },
];

export const formatTests = [
  {
    name: 'テキスト: 81文字(0 と .)を読める',
    fn() {
      assertEqual(gridToText(g(PUZZLES.easy.puzzle)), PUZZLES.easy.puzzle);
      assertEqual(gridToText(g(PUZZLES.inkala.puzzle)), PUZZLES.inkala.puzzle.replace(/\./g, '0'));
    },
  },
  {
    name: 'テキスト: 改行・空白・全角を許容する',
    fn() {
      const lines = PUZZLES.easy.puzzle.match(/.{9}/g).map((l) => l.split('').join(' ')).join('\r\n');
      assertEqual(gridToText(g(`  ${lines}\n`)), PUZZLES.easy.puzzle);
      const zenkaku = PUZZLES.inkala.puzzle.replace(/[0-9]/g, (d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0)).replace(/\./g, '．');
      assertEqual(gridToText(g(zenkaku)), PUZZLES.inkala.puzzle.replace(/\./g, '0'));
    },
  },
  {
    name: 'テキスト: 罫線入りの表形式を読める',
    fn() {
      const rows = PUZZLES.easy.puzzle.match(/.{9}/g).map((r) => r.replace(/0/g, '.'));
      const fmt = (r) => `${r.slice(0, 3)} | ${r.slice(3, 6)} | ${r.slice(6)}`;
      const sep = '------+-------+------';
      const text = [fmt(rows[0]), fmt(rows[1]), fmt(rows[2]), sep, fmt(rows[3]), fmt(rows[4]), fmt(rows[5]), sep, fmt(rows[6]), fmt(rows[7]), fmt(rows[8])].join('\n');
      assertEqual(gridToText(g(text)), PUZZLES.easy.puzzle);
    },
  },
  {
    name: 'テキスト: 空きマスが - _ * の形式を読める',
    fn() {
      const text = PUZZLES.easy.puzzle.replace(/0/g, '-');
      assertEqual(gridToText(g(text)), PUZZLES.easy.puzzle);
      assertEqual(gridToText(g(PUZZLES.easy.puzzle.replace(/0/g, '_'))), PUZZLES.easy.puzzle);
    },
  },
  {
    name: 'テキスト: 不正な文字や長さはエラーメッセージを返す',
    fn() {
      const short = parseGridText('123');
      assert(!short.ok && short.error.includes('3個'), short.error);
      const long = parseGridText('0'.repeat(82));
      assert(!long.ok && long.error.includes('82個'), long.error);
      const bad = parseGridText('a'.repeat(81));
      assert(!bad.ok && bad.error.includes('a'), bad.error);
      assert(!parseGridText('').ok);
      assert(!parseGridText(null).ok);
      assert(!parseGridText('https://example.com/').ok);
    },
  },
  {
    name: 'テキスト: gridToText の空きマス記号を指定できる',
    fn() {
      assertEqual(gridToText(g(PUZZLES.easy.puzzle), '.'), PUZZLES.easy.puzzle.replace(/0/g, '.'));
    },
  },
];

export const allPureTests = [...solverTests, ...validateTests, ...formatTests];
