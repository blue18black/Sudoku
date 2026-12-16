// テスト用の合成画像を作る(ブラウザ専用)
// 盤面を描いた画像を、スクショ風・写真風などの背景に射影変換で貼り付ける。
// 正解(4隅・各マスの数字・メモ書きのマス)も一緒に返す。
import { computeHomography, applyHomography } from '../js/vision/geometry.js';

export const SAMPLE_PUZZLE = '530070000600195000098000060800060003400803001700020006060000280000419005000080079';
export const SAMPLE_SOLUTION = '534678912672195348198342567859761423426853791713924856961537284287419635345286179';

/** 再現可能な乱数 */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const THEMES = {
  light: { bg: '#ffffff', page: '#f2f3f5', thin: '#b9bec7', thick: '#22252b', given: '#111111', user: '#2563eb', memo: '#6b7280', text: '#333' },
  dark: { bg: '#1e1f24', page: '#111214', thin: '#3d4048', thick: '#9aa0aa', given: '#e8e8e8', user: '#7aa7ff', memo: '#8b9099', text: '#ccc' },
  paper: { bg: '#efe9dc', page: '#d9d2c3', thin: '#3a3a3a', thick: '#111111', given: '#151515', user: '#151515', memo: '#555', text: '#222' },
};

/**
 * 盤面だけの画像を描く。
 * @returns {{canvas: HTMLCanvasElement, digits: number[], kinds: string[], memo: boolean[]}}
 */
export function drawBoard({
  size = 540,
  theme = 'light',
  font = 'sans-serif',
  userDigits = 6,
  memoCells = 0,
  highlight = false,
  thinWidth = 1,
  thickWidth = 3,
  digitScale = 0.62,
  seed = 1,
} = {}) {
  const T = THEMES[theme];
  const rand = rng(seed);
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = T.bg;
  ctx.fillRect(0, 0, size, size);
  const cs = size / 9;

  const digits = SAMPLE_PUZZLE.split('').map(Number);
  const kinds = digits.map((d) => (d ? 'given' : ''));
  // 記入した数字(答えの一部)
  const empties = digits.map((d, i) => (d ? -1 : i)).filter((i) => i >= 0);
  for (let k = 0; k < userDigits && empties.length; k++) {
    const i = empties.splice(Math.floor(rand() * empties.length), 1)[0];
    digits[i] = Number(SAMPLE_SOLUTION[i]);
    kinds[i] = 'user';
  }
  // メモ書き
  const memo = new Array(81).fill(false);
  for (let k = 0; k < memoCells && empties.length; k++) {
    const i = empties.splice(Math.floor(rand() * empties.length), 1)[0];
    memo[i] = true;
  }

  // ハイライト(選択中のマスの行・列・ブロック、同じ数字)
  if (highlight) {
    const sel = 40;
    const sr = 4;
    const sc = 4;
    for (let i = 0; i < 81; i++) {
      const r = Math.floor(i / 9);
      const col = i % 9;
      const same = r === sr || col === sc || (Math.floor(r / 3) === 1 && Math.floor(col / 3) === 1);
      if (same) {
        ctx.fillStyle = theme === 'dark' ? '#2b3550' : '#e2ebf8';
        ctx.fillRect(col * cs, r * cs, cs, cs);
      }
      if (digits[i] === 8) {
        ctx.fillStyle = theme === 'dark' ? '#3a4a78' : '#c3d7f7';
        ctx.fillRect(col * cs, r * cs, cs, cs);
      }
    }
    ctx.fillStyle = '#3b82f6';
    ctx.fillRect(sc * cs, sr * cs, cs, cs);
    if (!digits[sel]) {
      digits[sel] = Number(SAMPLE_SOLUTION[sel]);
      kinds[sel] = 'user';
      memo[sel] = false;
    }
    // ついでに黄色系の強いハイライトも1マス
    ctx.fillStyle = '#facc15';
    ctx.fillRect(0, 8 * cs, cs, cs);
  }

  // 細い線
  ctx.strokeStyle = T.thin;
  ctx.lineWidth = thinWidth;
  for (let k = 1; k < 9; k++) {
    if (k % 3 === 0) continue;
    const p = Math.round(k * cs) + 0.5;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }
  // 太い線(外枠は画像の端に内接させる)
  ctx.fillStyle = T.thick;
  for (let k = 0; k <= 9; k += 3) {
    let p = Math.round(k * cs - thickWidth / 2);
    p = Math.min(Math.max(p, 0), size - thickWidth);
    ctx.fillRect(p, 0, thickWidth, size);
    ctx.fillRect(0, p, size, thickWidth);
  }

  // 数字
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (let i = 0; i < 81; i++) {
    const r = Math.floor(i / 9);
    const col = i % 9;
    const x = (col + 0.5) * cs;
    const y = (r + 0.5) * cs;
    if (digits[i]) {
      const isSel = highlight && i === 40;
      ctx.fillStyle = isSel ? '#ffffff' : kinds[i] === 'user' ? T.user : T.given;
      ctx.font = `${kinds[i] === 'user' ? 400 : 600} ${Math.round(cs * digitScale)}px ${font}`;
      ctx.fillText(String(digits[i]), x, y + cs * 0.04);
    } else if (memo[i]) {
      ctx.fillStyle = T.memo;
      ctx.font = `${Math.round(cs * 0.24)}px ${font}`;
      const cand = [1, 2, 3, 4, 5, 6, 7, 8, 9].filter(() => rand() < 0.45);
      if (!cand.length) cand.push(5);
      for (const d of cand) {
        const mr = Math.floor((d - 1) / 3);
        const mc = (d - 1) % 3;
        ctx.fillText(String(d), col * cs + (mc + 0.5) * (cs / 3), r * cs + (mr + 0.5) * (cs / 3) + 1);
      }
    }
  }
  return { canvas: c, digits, kinds, memo };
}

/** 盤面画像を、背景画像の四角形 quad に射影変換で貼り付ける */
export function pasteBoard(scene, board, quad) {
  const sctx = scene.getContext('2d');
  const W = scene.width;
  const H = scene.height;
  const sd = sctx.getImageData(0, 0, W, H);
  const B = board.width;
  const bd = board.getContext('2d').getImageData(0, 0, B, board.height);
  // 背景 → 盤面 の変換で、背景の各画素がどこを写すかを求める
  const Hinv = computeHomography(quad, [
    [0, 0],
    [B, 0],
    [B, B],
    [0, B],
  ]);
  const xs = quad.map((p) => p[0]);
  const ys = quad.map((p) => p[1]);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
  const x1 = Math.min(W - 1, Math.ceil(Math.max(...xs)) + 1);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
  const y1 = Math.min(H - 1, Math.ceil(Math.max(...ys)) + 1);
  const SUB = [0.25, 0.75];
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let cover = 0;
      for (const oy of SUB) {
        for (const ox of SUB) {
          const [u, v] = applyHomography(Hinv, x + ox, y + oy);
          if (u < 0 || v < 0 || u >= B || v >= B) continue;
          const o = (Math.floor(v) * B + Math.floor(u)) * 4;
          r += bd.data[o];
          g += bd.data[o + 1];
          b += bd.data[o + 2];
          cover++;
        }
      }
      if (!cover) continue;
      const o = (y * W + x) * 4;
      const a = cover / 4;
      sd.data[o] = sd.data[o] * (1 - a) + (r / cover) * a;
      sd.data[o + 1] = sd.data[o + 1] * (1 - a) + (g / cover) * a;
      sd.data[o + 2] = sd.data[o + 2] * (1 - a) + (b / cover) * a;
    }
  }
  sctx.putImageData(sd, 0, 0);
}

function addNoise(canvas, amount, seed) {
  const rand = rng(seed);
  const ctx = canvas.getContext('2d');
  const id = ctx.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < id.data.length; i += 4) {
    const n = (rand() - 0.5) * amount;
    id.data[i] += n;
    id.data[i + 1] += n;
    id.data[i + 2] += n;
  }
  ctx.putImageData(id, 0, 0);
}

function blurCanvas(canvas, px) {
  const tmp = document.createElement('canvas');
  tmp.width = canvas.width;
  tmp.height = canvas.height;
  const t = tmp.getContext('2d');
  t.filter = `blur(${px}px)`;
  t.drawImage(canvas, 0, 0);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(tmp, 0, 0);
}

function uiClutter(ctx, W, H, T, rand, { top = 0, bottom = H } = {}) {
  ctx.fillStyle = T.text;
  ctx.font = '22px sans-serif';
  ctx.fillText('ナンプレ 上級 No.123', 24, top + 40);
  ctx.font = '16px sans-serif';
  ctx.fillText('ミス: 0/3   スコア: 1200   ⏱ 03:41', 24, top + 72);
  // 下部の数字ボタン(盤面と紛らわしい)
  const bw = (W - 48) / 9;
  ctx.font = `${Math.round(bw * 0.5)}px sans-serif`;
  ctx.textAlign = 'center';
  for (let d = 1; d <= 9; d++) ctx.fillText(String(d), 24 + (d - 0.5) * bw, bottom - 60);
  ctx.textAlign = 'start';
  ctx.strokeStyle = T.thin;
  ctx.lineWidth = 2;
  ctx.strokeRect(12, bottom - 110, W - 24, 90);
  // 小さな四角いアイコン
  for (let k = 0; k < 4; k++) {
    ctx.strokeRect(30 + k * (W / 4), bottom - 170, 40, 40);
  }
  void rand;
}

/**
 * テスト用の合成画像を1枚作る。
 * @returns {Promise<{name: string, blob: Blob, corners: number[][], digits: number[], kinds: string[], memo: boolean[]}>}
 */
export async function makeScenario(name) {
  let scene;
  let quad;
  let board;
  const sceneCanvas = (w, h, color) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, w, h);
    return c;
  };
  let jpeg = false;

  switch (name) {
    case 'phone-light': {
      board = drawBoard({ size: 680, theme: 'light', userDigits: 8, seed: 11 });
      scene = sceneCanvas(720, 1560, THEMES.light.page);
      uiClutter(scene.getContext('2d'), 720, 1560, THEMES.light, rng(1), { top: 80, bottom: 1500 });
      quad = [[20, 300], [700, 300], [700, 980], [20, 980]];
      break;
    }
    case 'phone-dark': {
      board = drawBoard({ size: 680, theme: 'dark', userDigits: 8, seed: 12 });
      scene = sceneCanvas(720, 1560, THEMES.dark.page);
      uiClutter(scene.getContext('2d'), 720, 1560, THEMES.dark, rng(2), { top: 80, bottom: 1500 });
      quad = [[20, 300], [700, 300], [700, 980], [20, 980]];
      break;
    }
    case 'phone-highlight': {
      board = drawBoard({ size: 680, theme: 'light', userDigits: 5, highlight: true, seed: 13 });
      scene = sceneCanvas(720, 1560, THEMES.light.page);
      uiClutter(scene.getContext('2d'), 720, 1560, THEMES.light, rng(3), { top: 80, bottom: 1500 });
      quad = [[20, 300], [700, 300], [700, 980], [20, 980]];
      break;
    }
    case 'phone-memo': {
      board = drawBoard({ size: 680, theme: 'light', userDigits: 4, memoCells: 14, seed: 14 });
      scene = sceneCanvas(720, 1560, THEMES.light.page);
      uiClutter(scene.getContext('2d'), 720, 1560, THEMES.light, rng(4), { top: 80, bottom: 1500 });
      quad = [[20, 300], [700, 300], [700, 980], [20, 980]];
      break;
    }
    case 'pc-screen': {
      board = drawBoard({ size: 600, theme: 'light', font: 'Georgia, serif', userDigits: 0, seed: 15, thinWidth: 1, thickWidth: 2 });
      scene = sceneCanvas(1600, 900, '#ffffff');
      const ctx = scene.getContext('2d');
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(0, 0, 1600, 64);
      ctx.fillStyle = '#111';
      ctx.font = '20px sans-serif';
      for (let k = 0; k < 14; k++) ctx.fillText('今日の数独の解説テキストがここに入ります。'.slice(0, 10 + (k % 10)), 1000, 140 + k * 40);
      ctx.strokeStyle = '#d1d5db';
      ctx.strokeRect(980, 100, 560, 620);
      quad = [[200, 150], [800, 150], [800, 750], [200, 750]];
      break;
    }
    case 'newspaper-photo': {
      board = drawBoard({ size: 600, theme: 'paper', font: '"Times New Roman", serif', userDigits: 0, seed: 16, thinWidth: 1.5, thickWidth: 4 });
      scene = sceneCanvas(1200, 1600, '#cfc7b6');
      const ctx = scene.getContext('2d');
      ctx.fillStyle = '#3a3a3a';
      ctx.font = '18px serif';
      for (let k = 0; k < 30; k++) ctx.fillText('新聞の記事の文章が並んでいます。数独の答えは明日の朝刊に掲載します。', 40, 60 + k * 50);
      quad = [[260, 380], [960, 420], [1010, 1150], [200, 1110]];
      jpeg = true;
      break;
    }
    case 'tilted-photo': {
      board = drawBoard({ size: 560, theme: 'light', font: 'Arial, sans-serif', userDigits: 3, seed: 17 });
      scene = sceneCanvas(1000, 1000, '#8a8f98');
      const ctx = scene.getContext('2d');
      ctx.fillStyle = '#f8f8f6';
      ctx.fillRect(120, 100, 780, 820); // 紙
      const cx = 500;
      const cy = 510;
      const a = (10 * Math.PI) / 180;
      const h = 290;
      quad = [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)]);
      jpeg = true;
      break;
    }
    case 'phone-bigdigits': {
      board = drawBoard({ size: 680, theme: 'light', userDigits: 6, digitScale: 0.92, seed: 19 });
      scene = sceneCanvas(720, 1560, THEMES.light.page);
      uiClutter(scene.getContext('2d'), 720, 1560, THEMES.light, rng(5), { top: 80, bottom: 1500 });
      quad = [[20, 300], [700, 300], [700, 980], [20, 980]];
      break;
    }
    case 'small-board': {
      board = drawBoard({ size: 300, theme: 'light', userDigits: 3, seed: 18, thickWidth: 2 });
      scene = sceneCanvas(800, 600, '#ffffff');
      quad = [[250, 150], [550, 150], [550, 450], [250, 450]];
      break;
    }
    default:
      throw new Error(`unknown scenario ${name}`);
  }

  pasteBoard(scene, board.canvas, quad);
  if (name === 'newspaper-photo' || name === 'tilted-photo') {
    addNoise(scene, 18, 99);
    blurCanvas(scene, 0.8);
  }
  const blob = await new Promise((res) => scene.toBlob(res, jpeg ? 'image/jpeg' : 'image/png', 0.7));
  return { name, blob, corners: quad, digits: board.digits, kinds: board.kinds, memo: board.memo };
}

export const SCENARIOS = [
  'phone-light',
  'phone-dark',
  'phone-highlight',
  'phone-memo',
  'pc-screen',
  'newspaper-photo',
  'tilted-photo',
  'phone-bigdigits',
  'small-board',
];
