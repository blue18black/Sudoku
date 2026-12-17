// 元の画像に答えの数字を重ねて描く(射影変換の逆変換で、盤面のマスの位置に合わせる)
// canvas 2D は射影変換で文字を描けないので、マスごとに射影変換を近似したアフィン変換を使う。
// マスは小さいので、見た目の違いはほとんどない。
import { squareToQuad, applyHomography, isUsableQuad } from '../vision/geometry.js';

/** 1マスを何単位として文字を描くか(小さすぎるフォントサイズを避けるため) */
const UNIT = 100;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", Meiryo, sans-serif';

/**
 * 盤面座標(1マス = 1)から画像座標への、マスの中心での局所的なアフィン変換。
 * @param {number[]} H squareToQuad(corners, 9) の結果
 * @param {number} index マス番号
 * @returns {{a: number, b: number, c: number, d: number, e: number, f: number} | null}
 *   canvas の setTransform(a, b, c, d, e, f) にそのまま渡せる形(1マス = 1)
 */
export function cellTransform(H, index) {
  const r = (index / 9) | 0;
  const c = index % 9;
  const cx = c + 0.5;
  const cy = r + 0.5;
  const h = 0.25;
  const [x0, y0] = applyHomography(H, cx, cy);
  const [xr, yr] = applyHomography(H, cx + h, cy);
  const [xl, yl] = applyHomography(H, cx - h, cy);
  const [xd, yd] = applyHomography(H, cx, cy + h);
  const [xu, yu] = applyHomography(H, cx, cy - h);
  const t = {
    a: (xr - xl) / (2 * h),
    b: (yr - yl) / (2 * h),
    c: (xd - xu) / (2 * h),
    d: (yd - yu) / (2 * h),
    e: x0,
    f: y0,
  };
  for (const v of Object.values(t)) if (!isFinite(v)) return null;
  // 面積がほぼ 0(潰れた四角形)や裏返しは描かない
  const det = t.a * t.d - t.b * t.c;
  if (!(det > 1e-6)) return null;
  return t;
}

function luminance(rgb) {
  if (!rgb) return 255;
  return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}

/**
 * @typedef {object} OverlayOptions
 * @property {CanvasImageSource & {width: number, height: number}} source 元の画像(canvas)
 * @property {number[][]} corners 盤面の4隅(source の座標。左上・右上・右下・左下)
 * @property {ArrayLike<number>} puzzle 問題(0 = 空き)
 * @property {ArrayLike<number>} solution 答え
 * @property {(index: number) => boolean} [show] そのマスの答えを描くか(ヒントモード用)。省略するとすべて
 * @property {Array<{bgColor?: number[]}>|null} [cells] マスの読み取り情報(背景色)
 */

/**
 * canvas に元の画像と答えの数字を描く。
 * @param {HTMLCanvasElement} canvas
 * @param {OverlayOptions} options
 * @returns {number} 描いた数字の数
 */
export function drawAnswerOverlay(canvas, { source, corners, puzzle, solution, show = () => true, cells = null }) {
  if (!source || !source.width || !source.height) throw new Error('元の画像がありません');
  if (!isUsableQuad(corners)) throw new Error('盤面の4隅の位置が正しくありません');
  const H = squareToQuad(corners, 9);
  if (!H) throw new Error('盤面の4隅の位置が正しくありません');

  if (canvas.width !== source.width) canvas.width = source.width;
  if (canvas.height !== source.height) canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('画像を描けませんでした(メモリ不足の可能性があります)');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0);

  ctx.font = `600 ${Math.round(UNIT * 0.66)}px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.lineJoin = 'round';
  // 数字の縦の中心を、文字の実際の形から合わせる(測れないブラウザでは middle)
  let baselineShift = 0;
  try {
    const m = ctx.measureText('8');
    if (isFinite(m.actualBoundingBoxAscent) && isFinite(m.actualBoundingBoxDescent) && m.actualBoundingBoxAscent > 0) {
      ctx.textBaseline = 'alphabetic';
      baselineShift = (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    } else {
      ctx.textBaseline = 'middle';
    }
  } catch {
    ctx.textBaseline = 'middle';
  }

  let drawn = 0;
  for (let i = 0; i < 81; i++) {
    if (Number(puzzle[i])) continue;
    const digit = Number(solution[i]) || 0;
    if (!digit || !show(i)) continue;
    const t = cellTransform(H, i);
    if (!t) continue;
    const info = cells && cells[i] ? cells[i] : null;
    const bg = info && Array.isArray(info.bgColor) ? info.bgColor : null;
    const dark = luminance(bg) < 110;

    ctx.setTransform(t.a / UNIT, t.b / UNIT, t.c / UNIT, t.d / UNIT, t.e, t.f);
    // マスの背景色で覆ってから描く(記入した数字やメモ書きが答えと重ならないように。
    // 何も書かれていないマスでは背景と同じ色なので目立たない)
    if (bg) {
      ctx.fillStyle = `rgba(${bg[0] | 0}, ${bg[1] | 0}, ${bg[2] | 0}, 0.92)`;
      ctx.fillRect(-UNIT * 0.45, -UNIT * 0.45, UNIT * 0.9, UNIT * 0.9);
    }
    const text = String(digit);
    ctx.lineWidth = UNIT * 0.12;
    ctx.strokeStyle = dark ? 'rgba(0, 0, 0, 0.7)' : 'rgba(255, 255, 255, 0.85)';
    ctx.strokeText(text, 0, baselineShift);
    ctx.fillStyle = dark ? '#8ab4ff' : '#1a56db';
    ctx.fillText(text, 0, baselineShift);
    drawn++;
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return drawn;
}

/** canvas を PNG にする(失敗したら reject) */
export function canvasToPng(canvas) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob && blob.size > 0) resolve(blob);
        else reject(new Error('画像を作れませんでした(メモリ不足の可能性があります)'));
      }, 'image/png');
    } catch (err) {
      reject(err);
    }
  });
}

/** ファイル名に使う日時(例: 20261217-153045) */
export function timestampForFile(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}
