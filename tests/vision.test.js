// 画像の読み込み・盤面検出・マスの切り出しのテスト(ブラウザ専用)
import { loadImageFromBlob, ImageLoadError } from '../js/vision/loadImage.js';
import { loadOpenCV } from '../js/vision/opencv.js';
import { findBoard, readBoard } from '../js/vision/pipeline.js';
import { makeScenario, SCENARIOS } from './synth.js';
import { assert, assertEqual } from './harness.js';

// ---- 画像の読み込み ----

function canvasBlob(w, h, draw, type = 'image/png', q) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'));
  return new Promise((res) => c.toBlob(res, type, q));
}

/** JPEG に EXIF の向き(Orientation)を書き込む */
async function withExifOrientation(jpegBlob, orientation) {
  const src = new Uint8Array(await jpegBlob.arrayBuffer());
  const tiff = [0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0];
  const payload = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  const len = payload.length + 2;
  const app1 = [0xff, 0xe1, len >> 8, len & 0xff, ...payload];
  // SOI の直後(APP0 があればその後)に入れる
  let pos = 2;
  if (src[2] === 0xff && src[3] === 0xe0) pos = 4 + ((src[4] << 8) | src[5]);
  const out = new Uint8Array(src.length + app1.length);
  out.set(src.subarray(0, pos), 0);
  out.set(app1, pos);
  out.set(src.subarray(pos), pos + app1.length);
  return new Blob([out], { type: 'image/jpeg' });
}

function pixel(canvas, x, y) {
  return Array.from(canvas.getContext('2d').getImageData(x, y, 1, 1).data);
}

export const loadImageTests = [
  {
    name: '読み込み: PNG を読み込める',
    async fn() {
      const blob = await canvasBlob(300, 200, (ctx) => {
        ctx.fillStyle = '#f00';
        ctx.fillRect(0, 0, 300, 200);
      });
      const img = await loadImageFromBlob(blob);
      assertEqual(img.width, 300);
      assertEqual(img.height, 200);
      assert(pixel(img.canvas, 10, 10)[0] > 200, '赤のはず');
    },
  },
  {
    name: '読み込み: EXIF の回転(Orientation=6)を反映する',
    async fn() {
      // 左半分が赤、右半分が青の横長画像 → 90°回転して縦長、上が赤になるはず
      const jpeg = await canvasBlob(
        200,
        100,
        (ctx) => {
          ctx.fillStyle = '#ff0000';
          ctx.fillRect(0, 0, 100, 100);
          ctx.fillStyle = '#0000ff';
          ctx.fillRect(100, 0, 100, 100);
        },
        'image/jpeg',
        0.95
      );
      const rotated = await withExifOrientation(jpeg, 6);
      const img = await loadImageFromBlob(rotated);
      assertEqual(img.width, 100, '幅');
      assertEqual(img.height, 200, '高さ');
      const top = pixel(img.canvas, 50, 20);
      const bottom = pixel(img.canvas, 50, 180);
      assert(top[0] > 150 && top[2] < 100, `上は赤のはず ${top}`);
      assert(bottom[2] > 150 && bottom[0] < 100, `下は青のはず ${bottom}`);
    },
  },
  {
    name: '読み込み: 長辺1600pxを超える画像は縮小する',
    async fn() {
      const blob = await canvasBlob(4000, 3000, (ctx) => {
        ctx.fillStyle = '#0a0';
        ctx.fillRect(0, 0, 4000, 3000);
      });
      const img = await loadImageFromBlob(blob);
      assertEqual(img.width, 1600);
      assertEqual(img.height, 1200);
      assertEqual(img.originalWidth, 4000);
    },
  },
  {
    name: '読み込み: 壊れた画像は日本語のエラー',
    async fn() {
      const bad = new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], { type: 'image/png' });
      try {
        await loadImageFromBlob(bad);
        assert(false, '例外になるはず');
      } catch (err) {
        assert(err instanceof ImageLoadError, 'ImageLoadError のはず');
        assertEqual(err.code, 'decode');
        assert(err.message.includes('PNG'), err.message);
      }
    },
  },
  {
    name: '読み込み: デコードできない HEIC は保存し直しを案内する',
    async fn() {
      const heic = new File([new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], 'IMG_0001.HEIC', { type: 'image/heic' });
      try {
        await loadImageFromBlob(heic);
        assert(false, '例外になるはず');
      } catch (err) {
        assertEqual(err.code, 'heic');
        assert(err.message.includes('PNG') && err.message.includes('JPEG'), err.message);
      }
    },
  },
  {
    name: '読み込み: 画像以外・空のファイルはエラー',
    async fn() {
      for (const [blob, code] of [
        [new Blob(['hello'], { type: 'text/plain' }), 'not-image'],
        [new Blob([], { type: 'image/png' }), 'empty'],
      ]) {
        try {
          await loadImageFromBlob(blob);
          assert(false, '例外になるはず');
        } catch (err) {
          assertEqual(err.code, code);
        }
      }
    },
  },
];

// ---- 盤面の検出と切り出し ----

function cornerError(found, truth) {
  const side = Math.hypot(truth[1][0] - truth[0][0], truth[1][1] - truth[0][1]);
  let worst = 0;
  for (let i = 0; i < 4; i++) {
    worst = Math.max(worst, Math.hypot(found[i][0] - truth[i][0], found[i][1] - truth[i][1]) / side);
  }
  return worst;
}

function emptinessMismatches(cells, scenario) {
  const wrong = [];
  for (let i = 0; i < 81; i++) {
    const hasDigit = scenario.digits[i] !== 0;
    if (hasDigit === cells[i].empty) wrong.push(`${Math.floor(i / 9) + 1}-${(i % 9) + 1}(${hasDigit ? '見逃し' : '誤検出'}:${cells[i].kind})`);
  }
  return wrong;
}

/** 検出のテスト。onDetail で結果の画像を表示できる */
export function detectionTests(onDetail = () => {}) {
  const tests = [];
  for (const name of SCENARIOS) {
    tests.push({
      name: `検出: ${name} の4隅を見つけ、数字のあるマスを判定できる`,
      async fn() {
        const cv = await loadOpenCV();
        const sc = await makeScenario(name);
        const img = await loadImageFromBlob(sc.blob);
        const truth = sc.corners.map(([x, y]) => [x * img.scale, y * img.scale]);
        const det = findBoard(cv, img);
        const err = cornerError(det.corners, truth);
        const read = readBoard(cv, img, det.corners);
        const wrong = emptinessMismatches(read.cells, sc);
        onDetail({ name, img, det, truth, read, err, wrong });
        assert(det.method === 'contour' || det.method === 'lines', `検出方法: ${det.method}(スコア ${det.score.toFixed(2)})`);
        assert(err < 0.03, `4隅のずれが大きい: ${(err * 100).toFixed(1)}%`);
        assert(wrong.length === 0, `数字の有無の判定ミス ${wrong.length}件: ${wrong.join(' ')}`);
      },
    });
  }
  tests.push({
    name: '検出: OpenCV なし(JS の射影変換)でも正しい4隅なら読める',
    async fn() {
      const sc = await makeScenario('tilted-photo');
      const img = await loadImageFromBlob(sc.blob);
      const truth = sc.corners.map(([x, y]) => [x * img.scale, y * img.scale]);
      const read = readBoard(null, img, truth);
      const wrong = emptinessMismatches(read.cells, sc);
      assert(wrong.length === 0, `判定ミス ${wrong.length}件: ${wrong.join(' ')}`);
    },
  });
  tests.push({
    name: '検出: 盤面のない画像は none(画像全体)になる',
    async fn() {
      const cv = await loadOpenCV();
      const blob = await canvasBlob(800, 600, (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 800, 600);
        ctx.fillStyle = '#000';
        ctx.font = '24px sans-serif';
        for (let k = 0; k < 12; k++) ctx.fillText('ただの文章の画像です。数独はありません。', 30, 50 + k * 45);
      });
      const img = await loadImageFromBlob(blob);
      const det = findBoard(cv, img);
      assertEqual(det.method, 'none');
      assertEqual(det.corners[2][0], 800);
    },
  });
  return tests;
}
