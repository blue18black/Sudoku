// 画像処理のうち DOM・OpenCV に依存しない部分のテスト(ブラウザ・Node 共通)
import {
  orderCorners,
  computeHomography,
  applyHomography,
  invertHomography,
  isConvexQuad,
  isUsableQuad,
  warpQuadToSquare,
  squareToQuad,
} from '../js/vision/geometry.js';
import { extractCells, normalizeDigit, otsu } from '../js/vision/extractCells.js';
import { gridScoreFromBinary } from '../js/vision/detectGrid.js';
import { assert, assertEqual, assertThrows } from './harness.js';

const near = (a, b, eps, msg) => assert(Math.abs(a - b) <= eps, `${msg} 期待 ${b} / 実際 ${a}`);

// ---- 画像を作る小さな道具(ImageData の代わり)----
function makeImage(w, h, rgb) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { width: w, height: h, data };
}
function fillRect(img, x, y, w, h, rgb) {
  for (let yy = Math.max(0, y); yy < Math.min(img.height, y + h); yy++) {
    for (let xx = Math.max(0, x); xx < Math.min(img.width, x + w); xx++) {
      const o = (yy * img.width + xx) * 4;
      img.data[o] = rgb[0];
      img.data[o + 1] = rgb[1];
      img.data[o + 2] = rgb[2];
    }
  }
}
/** 数字の代わりの図形(「0」のような枠)。高さ h、太さ t、マス(r, c)の中央に置く */
function drawGlyph(img, r, c, h, t, rgb, cs = 50) {
  const w = Math.round(h * 0.6);
  const x = Math.round(c * cs + (cs - w) / 2);
  const y = Math.round(r * cs + (cs - h) / 2);
  fillRect(img, x, y, w, t, rgb);
  fillRect(img, x, y + h - t, w, t, rgb);
  fillRect(img, x, y, t, h, rgb);
  fillRect(img, x + w - t, y, t, h, rgb);
}
function drawGrid(img, rgb, thick = 3) {
  for (let k = 0; k <= 9; k++) {
    const p = Math.min(img.width - thick, Math.round(k * 50 - thick / 2));
    const t = k % 3 === 0 ? thick : 1;
    fillRect(img, Math.max(0, p), 0, t, img.height, rgb);
    fillRect(img, 0, Math.max(0, p), img.width, t, rgb);
  }
}

export const visionUnitTests = [
  {
    name: '幾何: orderCorners が [左上, 右上, 右下, 左下] に並べる',
    fn() {
      const q = orderCorners([
        [100, 110],
        [10, 5],
        [12, 100],
        [95, 8],
      ]);
      assertEqual(JSON.stringify(q), JSON.stringify([[10, 5], [95, 8], [100, 110], [12, 100]]));
      // 30°回転した正方形
      const a = Math.PI / 6;
      const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
      const shuffled = [pts[2], pts[0], pts[3], pts[1]];
      const o = orderCorners(shuffled);
      assert(isConvexQuad(o), '並べ替えた結果は凸のはず');
      assertThrows(() => orderCorners([[0, 0]]));
    },
  },
  {
    name: '幾何: 射影変換と逆変換が往復で一致する',
    fn() {
      const src = [[0, 0], [100, 0], [100, 100], [0, 100]];
      const dst = [[12, 30], [210, 18], [240, 260], [5, 230]];
      const H = computeHomography(src, dst);
      for (let i = 0; i < 4; i++) {
        const [u, v] = applyHomography(H, src[i][0], src[i][1]);
        near(u, dst[i][0], 1e-6, 'u');
        near(v, dst[i][1], 1e-6, 'v');
      }
      const inv = invertHomography(H);
      const [x, y] = applyHomography(inv, ...applyHomography(H, 37, 81));
      near(x, 37, 1e-6, 'x');
      near(y, 81, 1e-6, 'y');
      assertEqual(computeHomography(src, [[0, 0], [1, 1], [2, 2], [3, 3]]), null, '一直線上なら null');
    },
  },
  {
    name: '幾何: isUsableQuad は自己交差・小さすぎ・NaN を拒否する',
    fn() {
      assert(isUsableQuad([[0, 0], [100, 0], [100, 100], [0, 100]]));
      assert(!isUsableQuad([[0, 0], [100, 100], [100, 0], [0, 100]]), '自己交差');
      assert(!isUsableQuad([[0, 0], [5, 0], [5, 5], [0, 5]]), '小さすぎ');
      assert(!isUsableQuad([[0, 0], [NaN, 0], [100, 100], [0, 100]]), 'NaN');
      assert(!isUsableQuad(null));
    },
  },
  {
    name: '幾何: JS の射影変換で四角形を正方形に切り出せる',
    fn() {
      const img = makeImage(300, 300, [255, 255, 255]);
      fillRect(img, 50, 50, 100, 100, [255, 0, 0]); // 左上の赤い領域
      fillRect(img, 150, 150, 100, 100, [0, 0, 255]); // 右下の青い領域
      const out = warpQuadToSquare(img, [[50, 50], [250, 50], [250, 250], [50, 250]], 100);
      const px = (x, y) => Array.from(out.data.slice((y * 100 + x) * 4, (y * 100 + x) * 4 + 3));
      assertEqual(JSON.stringify(px(20, 20)), JSON.stringify([255, 0, 0]));
      assertEqual(JSON.stringify(px(80, 80)), JSON.stringify([0, 0, 255]));
      assertEqual(JSON.stringify(px(80, 20)), JSON.stringify([255, 255, 255]));
      const H = squareToQuad([[50, 50], [250, 50], [250, 250], [50, 250]], 100);
      const [x, y] = applyHomography(H, 50, 50);
      near(x, 150, 1e-6, 'x');
      near(y, 150, 1e-6, 'y');
    },
  },
  {
    name: '切り出し: 数字・空き・メモ書き・格子線の残りを区別する',
    fn() {
      const img = makeImage(450, 450, [255, 255, 255]);
      drawGrid(img, [30, 30, 30]);
      drawGlyph(img, 0, 0, 30, 4, [0, 0, 0]); // 数字
      drawGlyph(img, 0, 1, 28, 3, [37, 99, 235]); // 青い数字(記入)
      drawGlyph(img, 4, 4, 32, 5, [0, 0, 0]); // 太い数字
      // メモ書き(小さい図形が複数)
      drawGlyph(img, 2, 2, 9, 2, [100, 100, 100], 50);
      fillRect(img, 2 * 50 + 10, 2 * 50 + 30, 6, 8, [100, 100, 100]);
      // 格子線の残り(マスの端に沿った線)
      fillRect(img, 3 * 50 + 6, 7 * 50 + 6, 38, 3, [30, 30, 30]);
      // マスの高さの8割もある背の高い数字(0 のような枠と、1 のような縦線)
      drawGlyph(img, 6, 6, 40, 4, [0, 0, 0]);
      fillRect(img, 8 * 50 + 23, 8 * 50 + 5, 4, 40, [0, 0, 0]);
      const { cells, meta } = extractCells(img);
      assertEqual(cells[60].kind, 'digit', '(7,7) 背の高い 0');
      assertEqual(cells[80].kind, 'digit', '(9,9) 背の高い 1');
      assertEqual(cells[0].kind, 'digit', '(1,1)');
      assertEqual(cells[1].kind, 'digit', '(1,2) 青い数字');
      assertEqual(cells[40].kind, 'digit', '(5,5)');
      assert(cells[20].empty, `(3,3) メモ書きは空き扱い: ${cells[20].kind}`);
      assert(cells[66].empty, `(8,4) 線の残りは空き扱い: ${cells[66].kind}`);
      assertEqual(cells.filter((c) => !c.empty).length, 5, '数字は5つ');
      assert(meta.memoThreshold > 0.2, 'メモ書きのしきい値');
      // 28×28 に正規化されている
      assertEqual(cells[0].tensor.length, 784);
      const maxV = Math.max(...cells[0].tensor);
      assert(maxV > 0.8 && maxV <= 1.0001, `インクの最大値 ${maxV}`);
      // 青い数字は色の情報を持つ
      assert(cells[1].inkColor[2] > cells[1].inkColor[0] + 50, '青い色');
    },
  },
  {
    name: '切り出し: 色付きハイライト・ダークモードでも同じ結果になる',
    fn() {
      // 背景が濃い青(選択中のマス)で数字が白、背景が黄色、ダークモード
      const img = makeImage(450, 450, [255, 255, 255]);
      fillRect(img, 50, 0, 50, 50, [59, 130, 246]);
      fillRect(img, 100, 0, 50, 50, [250, 204, 21]);
      fillRect(img, 150, 0, 50, 50, [226, 235, 248]);
      drawGrid(img, [30, 30, 30]);
      drawGlyph(img, 0, 1, 30, 4, [255, 255, 255]);
      const { cells } = extractCells(img);
      assertEqual(cells[1].kind, 'digit', '青い背景に白い数字');
      assert(cells[2].empty, `黄色い背景だけのマスは空き: ${cells[2].kind}`);
      assert(cells[3].empty, `薄い青の背景だけのマスは空き: ${cells[3].kind}`);

      const dark = makeImage(450, 450, [30, 31, 36]);
      drawGrid(dark, [150, 155, 165]);
      drawGlyph(dark, 8, 8, 30, 4, [232, 232, 232]);
      const d = extractCells(dark).cells;
      assertEqual(d[80].kind, 'digit', 'ダークモードの数字');
      assertEqual(d.filter((c) => !c.empty).length, 1);
    },
  },
  {
    name: '切り出し: 背の低い数字が多くても、基準の高さから判定する',
    fn() {
      // 普通の高さの数字が5つ、背の低い数字(欧文書体の 1・2 のようなもの)が2つ、メモ書きが1つ
      const img = makeImage(450, 450, [255, 255, 255]);
      drawGrid(img, [30, 30, 30]);
      for (const c of [0, 1, 2, 3, 4]) drawGlyph(img, 0, c, 24, 3, [0, 0, 0]);
      drawGlyph(img, 1, 0, 16, 3, [0, 0, 0]); // 背の低い数字(0.32)
      drawGlyph(img, 1, 1, 15, 3, [0, 0, 0]);
      drawGlyph(img, 1, 2, 9, 2, [0, 0, 0]); // メモ書き(0.18)
      const { cells } = extractCells(img);
      assertEqual(cells[9].kind, 'digit', '背の低い数字1');
      assertEqual(cells[10].kind, 'digit', '背の低い数字2');
      assert(cells[11].empty, `メモ書き: ${cells[11].kind}`);
    },
  },
  {
    name: '切り出し: 小さすぎる画像は例外',
    fn() {
      assertThrows(() => extractCells(makeImage(20, 20, [255, 255, 255])));
      assertThrows(() => extractCells(null));
    },
  },
  {
    name: '正規化: 数字を28×28の中央に収める',
    fn() {
      const w = 40;
      const h = 40;
      const v = new Float32Array(w * h);
      for (let y = 5; y < 35; y++) for (let x = 15; x < 25; x++) v[y * w + x] = 1; // 縦長の棒
      const t = normalizeDigit(v, w, h, { x: 15, y: 5, w: 10, h: 30 });
      // 高さ30 → 20 に縮小、中央に配置
      let sum = 0;
      let cx = 0;
      let cy = 0;
      let top = 28;
      let bottom = -1;
      for (let y = 0; y < 28; y++) {
        for (let x = 0; x < 28; x++) {
          const val = t[y * 28 + x];
          sum += val;
          cx += x * val;
          cy += y * val;
          if (val > 0.5) {
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
      }
      near(cx / sum, 13.5, 0.3, '横の重心');
      near(cy / sum, 13.5, 0.3, '縦の重心');
      near(bottom - top + 1, 20, 1, '高さ');
    },
  },
  {
    name: '大津の方法: 2つの山の間にしきい値を置く',
    fn() {
      const hist = new Uint32Array(256);
      hist[20] = 500;
      hist[200] = 100;
      const t = otsu(hist, 600);
      assert(t >= 20 && t < 200, `しきい値 ${t}`);
    },
  },
  {
    name: '格子らしさ: 格子なら高く、空白や文字なら低い',
    fn() {
      const S = 180;
      const grid = new Uint8Array(S * S);
      for (let k = 0; k <= 9; k++) {
        const p = Math.min(S - 1, Math.round((k * S) / 9));
        for (let i = 0; i < S; i++) {
          grid[p * S + i] = 255;
          grid[i * S + p] = 255;
        }
      }
      const blank = new Uint8Array(S * S);
      const stripes = new Uint8Array(S * S);
      for (let y = 0; y < S; y += 6) for (let x = 0; x < S; x++) stripes[y * S + x] = x % 10 < 7 ? 255 : 0;
      assert(gridScoreFromBinary(grid, S) > 0.8, '格子');
      assert(gridScoreFromBinary(blank, S) < 0.05, '空白');
      assert(gridScoreFromBinary(stripes, S) < 0.3, '文章の行のような縞');
    },
  },
];
