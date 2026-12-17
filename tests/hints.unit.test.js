// ヒントと、元画像への重ね表示の計算のテスト(ブラウザ・Node 共通)
import { findHint, describeHint, computeCandidates, peersOf } from '../js/solver/hints.js';
import { cellTransform } from '../js/render/overlay.js';
import { squareToQuad, applyHomography } from '../js/vision/geometry.js';
import { parseGridText } from '../js/solver/format.js';
import { PUZZLES } from './puzzles.js';
import { assert, assertEqual } from './harness.js';

const g = (s) => {
  const r = parseGridText(s);
  if (!r.ok) throw new Error(`テスト用データが不正: ${r.error}`);
  return r.grid;
};

const UNIT_CELLS = {
  row: (i) => Array.from({ length: 9 }, (_, k) => ((i / 9) | 0) * 9 + k),
  col: (i) => Array.from({ length: 9 }, (_, k) => k * 9 + (i % 9)),
  box: (i) => {
    const br = ((i / 9) | 0) - (((i / 9) | 0) % 3);
    const bc = (i % 9) - ((i % 9) % 3);
    const out = [];
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) out.push((br + y) * 9 + bc + x);
    return out;
  },
};

/** ヒントの理由が、本当にその盤面で成り立っているかを確かめる */
function checkHintLogic(grid, h) {
  const cand = computeCandidates(grid);
  const bit = 1 << (h.digit - 1);
  assertEqual(grid[h.index], 0, '空きマスのヒント');
  if (h.technique === 'naked') {
    assertEqual(cand[h.index], bit, '候補が1つだけ');
  } else if (h.technique === 'hidden') {
    const cells = UNIT_CELLS[h.unit](h.index);
    const places = cells.filter((i) => cand[i] & bit);
    assertEqual(places.length, 1, `${h.unit} で ${h.digit} が入るのは1マス`);
    assertEqual(places[0], h.index);
  } else if (h.technique === 'last') {
    const cells = UNIT_CELLS[h.unit](h.index);
    assertEqual(cells.filter((i) => !grid[i]).length, 1, '空きが1マスだけ');
  }
}

/** ヒントだけで最後まで埋め、使った手筋を数える */
function playHints(puzzle, solution) {
  const grid = puzzle.slice();
  const used = { last: 0, hidden: 0, naked: 0, answer: 0 };
  for (let step = 0; step < 81; step++) {
    const h = findHint(grid, solution);
    if (!h) break;
    checkHintLogic(grid, h);
    assertEqual(h.digit, solution[h.index], `${h.index} のヒントが答えと一致`);
    assert(describeHint(h).length > 0, '説明がある');
    used[h.technique]++;
    grid[h.index] = h.digit;
  }
  assert(grid.every((v, i) => v === solution[i]), 'ヒントで最後まで埋まる');
  return used;
}

export const hintUnitTests = [
  {
    name: 'ヒント: 簡単な問題は論理だけ(答えの表示なし)で最後まで埋まる',
    fn() {
      const used = playHints(g(PUZZLES.easy.puzzle), g(PUZZLES.easy.solution));
      assertEqual(used.answer, 0, '答えをそのまま見せたヒントの数');
    },
  },
  {
    name: 'ヒント: 最難級の問題でも、答えと食い違わずに最後まで埋まる',
    fn() {
      const used = playHints(g(PUZZLES.inkala.puzzle), g(PUZZLES.inkala.solution));
      assert(used.answer >= 1, '論理だけでは進めない場面で答えを表示する');
      assert(used.hidden + used.naked + used.last > 0, '論理のヒントも使う');
    },
  },
  {
    name: 'ヒント: 最初のヒントは見つけやすいもの(空き1マス・ブロック内)を優先する',
    fn() {
      // 1行目の最後のマスだけが空き → その行の「最後の1マス」
      const sol = g(PUZZLES.easy.solution);
      const grid = sol.slice();
      grid[8] = 0;
      const h = findHint(grid, sol);
      assertEqual(h.index, 8);
      assertEqual(h.digit, sol[8]);
      assertEqual(h.technique, 'last');
      assertEqual(h.area.length, 9);
      assert(h.area.includes(8), '根拠の範囲にマス自身を含む');
    },
  },
  {
    name: 'ヒント: 埋まった盤面では null',
    fn() {
      assertEqual(findHint(g(PUZZLES.easy.solution), g(PUZZLES.easy.solution)), null);
    },
  },
  {
    name: 'ヒント: 答えを渡さなければ、論理で確定できないときは null',
    fn() {
      const h = findHint(g(PUZZLES.inkala.puzzle));
      // 最難級でも最初の数手は論理で進められるかもしれないが、答えなしで「答えの表示」は返さない
      assert(h === null || h.technique !== 'answer', '答えなしでは answer を返さない');
    },
  },
  {
    name: 'ヒント: 矛盾した盤面(候補のないマスがある)では論理を使わず答えを表示する',
    fn() {
      const sol = g(PUZZLES.easy.solution);
      // 1行目1列目を空け、同じ行に答えの数字の代わりに別の数字を置いて候補をなくす
      const grid = g(PUZZLES.noSolutionSimple.puzzle);
      const h = findHint(grid, sol);
      assertEqual(h.technique, 'answer');
      assertEqual(h.digit, sol[h.index]);
    },
  },
  {
    name: 'ヒント: 複数解の問題でも、表示する答えと食い違わない',
    fn() {
      const puzzle = g(PUZZLES.multiple.puzzle);
      const sol = g(PUZZLES.easy.solution);
      const used = playHints(puzzle, sol);
      assert(used.answer >= 1, '決められないマスは答えを表示する');
    },
  },
  {
    name: 'ヒント: 仲間のマスは20個',
    fn() {
      for (const i of [0, 40, 80, 13]) {
        const p = peersOf(i);
        assertEqual(p.length, 20);
        assert(!p.includes(i));
      }
    },
  },
  {
    name: '重ね表示: 正方形の盤面ではマスの中心と大きさがそのまま',
    fn() {
      const corners = [
        [10, 20],
        [460, 20],
        [460, 470],
        [10, 470],
      ];
      const H = squareToQuad(corners, 9);
      const t = cellTransform(H, 0);
      assert(Math.abs(t.e - 35) < 1e-6 && Math.abs(t.f - 45) < 1e-6, '左上マスの中心');
      assert(Math.abs(t.a - 50) < 1e-6 && Math.abs(t.d - 50) < 1e-6, '1マス = 50px');
      assert(Math.abs(t.b) < 1e-6 && Math.abs(t.c) < 1e-6, '回転なし');
      const t80 = cellTransform(H, 80);
      assert(Math.abs(t80.e - 435) < 1e-6 && Math.abs(t80.f - 445) < 1e-6, '右下マスの中心');
    },
  },
  {
    name: '重ね表示: 斜めの盤面ではマスの中心が射影変換と一致し、向きも合う',
    fn() {
      const corners = [
        [120, 80],
        [900, 140],
        [860, 920],
        [60, 860],
      ];
      const H = squareToQuad(corners, 9);
      for (const i of [0, 8, 40, 72, 80]) {
        const t = cellTransform(H, i);
        const [x, y] = applyHomography(H, (i % 9) + 0.5, ((i / 9) | 0) + 0.5);
        assert(Math.abs(t.e - x) < 1e-6 && Math.abs(t.f - y) < 1e-6, `マス ${i} の中心`);
        assert(t.a > 0 && t.d > 0, `マス ${i} は裏返っていない`);
        // 右隣のマスの中心 ≒ 中心 + a,b
        if (i % 9 < 8) {
          const [xr, yr] = applyHomography(H, (i % 9) + 1.5, ((i / 9) | 0) + 0.5);
          assert(Math.hypot(t.e + t.a - xr, t.f + t.b - yr) < 3, `マス ${i} の右隣`);
        }
      }
    },
  },
  {
    name: '重ね表示: 潰れた四角形ではマスを描かない(null)',
    fn() {
      const H = squareToQuad(
        [
          [0, 0],
          [100, 0],
          [100, 1e-9],
          [0, 1e-9],
        ],
        9
      );
      assert(!H || cellTransform(H, 40) === null, '潰れた盤面');
    },
  },
];
