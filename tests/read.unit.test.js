// 問題の数字/記入した数字の区別と、確認画面の盤面の組み立てのテスト(ブラウザ・Node 共通)
import { splitGivenUser } from '../js/vision/inkGroups.js';
import { buildReadGrid } from '../js/vision/readResult.js';
import { extractSingleCell } from '../js/vision/extractCells.js';
import { assert, assertEqual, seededRandom } from './harness.js';

/** 数字のあるマスの情報(テスト用) */
function cell(index, inkColor, { bg = [255, 255, 255], stroke = 0.12 } = {}) {
  return { index, empty: false, inkColor, bgColor: bg, strokeRatio: stroke };
}

function jitter(rand, c, amount = 10) {
  return c.map((v) => Math.max(0, Math.min(255, v + (rand() - 0.5) * amount)));
}

export const readUnitTests = [
  {
    name: '区別: 黒い問題の数字と青い記入を色で分ける',
    fn() {
      const rand = seededRandom(1);
      const cells = [];
      for (let i = 0; i < 25; i++) cells.push(cell(i, jitter(rand, [20, 20, 20])));
      for (let i = 25; i < 33; i++) cells.push(cell(i, jitter(rand, [37, 99, 235])));
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'color');
      assertEqual([...g.user].sort((a, b) => a - b).join(','), '25,26,27,28,29,30,31,32');
      assertEqual(g.givens, 25);
    },
  },
  {
    name: '区別: ダークモード(白い問題・水色の記入)でも分ける',
    fn() {
      const rand = seededRandom(2);
      const bg = [30, 31, 36];
      const cells = [];
      for (let i = 0; i < 20; i++) cells.push(cell(i, jitter(rand, [232, 232, 232]), { bg }));
      for (let i = 20; i < 26; i++) cells.push(cell(i, jitter(rand, [122, 167, 255]), { bg }));
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'color');
      assertEqual(g.user.size, 6);
      assert([...g.user].every((i) => i >= 20));
    },
  },
  {
    name: '区別: 色が1種類なら区別しない(すべて問題の数字)',
    fn() {
      const rand = seededRandom(3);
      const cells = [];
      for (let i = 0; i < 30; i++) cells.push(cell(i, jitter(rand, [25, 25, 25], 30), { stroke: 0.1 + rand() * 0.04 }));
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'none');
      assertEqual(g.user.size, 0);
    },
  },
  {
    name: '区別: 色が同じで太さがはっきり違えば太さで分ける',
    fn() {
      const rand = seededRandom(4);
      const cells = [];
      for (let i = 0; i < 22; i++) cells.push(cell(i, jitter(rand, [20, 20, 20]), { stroke: 0.16 + rand() * 0.02 }));
      for (let i = 22; i < 30; i++) cells.push(cell(i, jitter(rand, [20, 20, 20]), { stroke: 0.08 + rand() * 0.015 }));
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'stroke');
      assertEqual(g.user.size, 8);
      assert([...g.user].every((i) => i >= 22));
    },
  },
  {
    name: '区別: 鮮やかな背景のマス(選択中など)は、色がはっきり近くなければ「不明」',
    fn() {
      const rand = seededRandom(5);
      const cells = [];
      for (let i = 0; i < 20; i++) cells.push(cell(i, jitter(rand, [20, 20, 20])));
      for (let i = 20; i < 26; i++) cells.push(cell(i, jitter(rand, [37, 99, 235])));
      cells.push(cell(40, [255, 255, 255], { bg: [59, 130, 246] })); // 青い背景に白い数字
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'color');
      assert(g.uncertain.has(40), '不明になっていない');
      assert(!g.user.has(40));
    },
  },
  {
    name: '区別: 問題の数字の候補が少なすぎる分け方はしない',
    fn() {
      const rand = seededRandom(6);
      const cells = [];
      for (let i = 0; i < 5; i++) cells.push(cell(i, jitter(rand, [20, 20, 20])));
      for (let i = 5; i < 30; i++) cells.push(cell(i, jitter(rand, [37, 99, 235])));
      const g = splitGivenUser(cells);
      assertEqual(g.method, 'none');
    },
  },
  {
    name: '盤面の組み立て: 自信のない数字・数字でないものの扱いと、記入した数字の除外',
    fn() {
      const cells = Array.from({ length: 81 }, (_, i) => ({ index: i, empty: i > 5 }));
      const predictions = Array.from({ length: 81 }, () => ({ digit: 0, confidence: 1 }));
      predictions[0] = { digit: 5, confidence: 0.99 };
      predictions[1] = { digit: 3, confidence: 0.5 }; // 自信なし → 黄色
      predictions[2] = { digit: 0, confidence: 0.95 }; // 数字ではない → 空き
      predictions[3] = { digit: 0, confidence: 0.4 }; // 数字ではない(自信なし) → 空きで黄色
      predictions[4] = { digit: 7, confidence: 0.99 }; // 記入 → 「問題だけ」なら除外
      predictions[5] = { digit: 2, confidence: 0.99 }; // 不明 → 「問題だけ」なら黄色
      const groups = { user: new Set([4]), uncertain: new Set([5]) };
      const a = buildReadGrid({ cells, predictions, groups, mode: 'givens' });
      assertEqual(a.values.slice(0, 6).join(''), '530002');
      assertEqual(a.low.join(','), '1,3,5');
      assertEqual(a.excluded, 1);
      const b = buildReadGrid({ cells, predictions, groups, mode: 'all' });
      assertEqual(b.values.slice(0, 6).join(''), '530072');
      assertEqual(b.low.join(','), '1,3');
      assertEqual(b.excluded, 0);
    },
  },
  {
    name: '1マスの切り出し: 画像全体を1マスとして処理できる',
    fn() {
      const W = 50;
      const data = new Uint8ClampedArray(W * W * 4).fill(255);
      // 中央に縦棒(1 のような形)
      for (let y = 12; y < 38; y++) {
        for (let x = 23; x < 28; x++) {
          const o = (y * W + x) * 4;
          data[o] = data[o + 1] = data[o + 2] = 0;
        }
      }
      const c = extractSingleCell({ width: W, height: W, data });
      assertEqual(c.kind, 'digit');
      assert(c.tensor && c.tensor.length === 784);
      assert(Math.abs(c.inkColor[0]) < 1, 'インクの色は黒');
    },
  },
];
