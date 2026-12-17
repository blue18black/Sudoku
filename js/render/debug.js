// デバッグモード(?debug=1)の表示:二値化画像・検出した輪郭・補正後の盤面・81マスのサムネイル
import { TENSOR_SIZE } from '../vision/extractCells.js';

const KIND_LABEL = { blank: '空', memo: 'メモ', noise: 'ゴミ', digit: '数字' };

function el(tag, attrs = {}, text = '') {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text) e.textContent = text;
  return e;
}

function figure(title, canvas) {
  const f = el('figure', { class: 'debug-figure' });
  f.appendChild(canvas);
  f.appendChild(el('figcaption', {}, title));
  return f;
}

function imageDataToCanvas(imageData, maxSide = 360) {
  const c = document.createElement('canvas');
  c.width = imageData.width;
  c.height = imageData.height;
  const ctx = c.getContext('2d');
  const id = imageData instanceof ImageData ? imageData : new ImageData(imageData.data, imageData.width, imageData.height);
  ctx.putImageData(id, 0, 0);
  const s = Math.min(1, maxSide / Math.max(c.width, c.height));
  c.style.width = `${Math.round(c.width * s)}px`;
  return c;
}

/**
 * @param {HTMLElement} container
 * @param {{image?: any, detection?: any, corners?: number[][], read?: any, predictions?: any[], groups?: any}} data
 */
export function renderDebug(container, { image, detection, corners, read, predictions = null, groups = null }) {
  try {
    container.replaceChildren();
    container.appendChild(el('h3', {}, 'デバッグ情報'));

    const info = [];
    if (image) info.push(`画像: ${image.width}×${image.height}(元 ${image.originalWidth}×${image.originalHeight})`);
    if (detection) {
      info.push(`検出方法: ${detection.method} / 格子スコア: ${detection.score.toFixed(3)} / 検出時間: ${detection.ms.toFixed(1)} ms`);
      if (detection.detail) {
        info.push(`暗い画像: ${detection.detail.dark ? 'はい(反転して処理)' : 'いいえ'} / 候補数: ${detection.detail.candidates.length}`);
      }
    }
    if (corners) info.push(`4隅: ${corners.map((p) => `(${Math.round(p[0])}, ${Math.round(p[1])})`).join(' ')}`);
    if (read) {
      const counts = {};
      for (const c of read.cells) counts[c.kind] = (counts[c.kind] || 0) + 1;
      info.push(`切り出し時間: ${read.ms.toFixed(1)} ms / ${Object.entries(counts).map(([k, v]) => `${KIND_LABEL[k] || k} ${v}`).join('、')}`);
      if (read.meta) {
        const t = read.meta.typicalHeight;
        info.push(`普通の数字の高さ: ${t ? `${(t * 100).toFixed(0)}%` : '不明'} / これ未満はメモ書き: ${(read.meta.memoThreshold * 100).toFixed(0)}%`);
      }
    }
    if (groups) {
      const how = { color: '色', stroke: '線の太さ', none: '区別できない' }[groups.method] || groups.method;
      info.push(`問題/記入の区別: ${how} / 問題 ${groups.givens} 個・記入 ${groups.user.size} 個・不明 ${groups.uncertain.size} 個`);
    }
    const pre = el('pre', { class: 'debug-info' }, info.join('\n'));
    container.appendChild(pre);

    const figs = el('div', { class: 'debug-figures' });
    // 二値化
    const binary = detection?.detail?.debug?.binary;
    if (binary) figs.appendChild(figure('二値化', imageDataToCanvas(binary)));

    // 輪郭の候補(灰)と採用したもの(緑)
    if (image) {
      const c = document.createElement('canvas');
      const s = Math.min(1, 480 / Math.max(image.width, image.height));
      c.width = Math.round(image.width * s);
      c.height = Math.round(image.height * s);
      const ctx = c.getContext('2d');
      ctx.drawImage(image.canvas, 0, 0, c.width, c.height);
      const quad = (q, color, width) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        q.forEach(([x, y], i) => (i ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s)));
        ctx.closePath();
        ctx.stroke();
      };
      for (const cand of detection?.detail?.candidates || []) {
        quad(cand.corners, 'rgba(59, 130, 246, 0.8)', 1.5);
        ctx.fillStyle = 'rgba(59, 130, 246, 1)';
        ctx.font = '11px sans-serif';
        ctx.fillText(`${cand.source} ${cand.score.toFixed(2)}`, cand.corners[0][0] * s + 3, cand.corners[0][1] * s + 12);
      }
      if (corners) quad(corners, 'rgb(34, 197, 94)', 3);
      figs.appendChild(figure('輪郭の候補(青)と採用した4隅(緑)', c));
    }

    // 補正後の盤面(切り出し範囲と数字の外接矩形)
    if (read?.warped) {
      const c = imageDataToCanvas(read.warped, 450);
      const ctx = c.getContext('2d');
      for (const cell of read.cells) {
        ctx.strokeStyle = 'rgba(59, 130, 246, 0.6)';
        ctx.lineWidth = 1;
        ctx.strokeRect(cell.rect.x + 0.5, cell.rect.y + 0.5, cell.rect.w - 1, cell.rect.h - 1);
        if (cell.bbox) {
          ctx.strokeStyle = 'rgba(239, 68, 68, 0.9)';
          ctx.strokeRect(cell.bbox.x + 0.5, cell.bbox.y + 0.5, cell.bbox.w - 1, cell.bbox.h - 1);
        }
      }
      figs.appendChild(figure('射影変換後の盤面(青=切り出し範囲、赤=数字)', c));
    }
    container.appendChild(figs);

    // 81マス
    if (read?.cells) {
      container.appendChild(el('h4', {}, '81マス(28×28に正規化した画像と判定)'));
      const grid = el('div', { class: 'debug-cells' });
      for (const cell of read.cells) {
        const tile = el('div', { class: `debug-cell debug-${cell.kind}` });
        const c = document.createElement('canvas');
        c.width = TENSOR_SIZE;
        c.height = TENSOR_SIZE;
        if (cell.tensor) {
          const ctx = c.getContext('2d');
          const id = ctx.createImageData(TENSOR_SIZE, TENSOR_SIZE);
          for (let i = 0; i < cell.tensor.length; i++) {
            const v = Math.round(255 - cell.tensor[i] * 255);
            id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v;
            id.data[i * 4 + 3] = 255;
          }
          ctx.putImageData(id, 0, 0);
        }
        tile.appendChild(c);
        const r = Math.floor(cell.index / 9) + 1;
        const col = (cell.index % 9) + 1;
        const lines = [`${r}-${col} ${KIND_LABEL[cell.kind] || cell.kind}`];
        if (!cell.empty) lines.push(`インク${(cell.inkRatio * 100).toFixed(0)}% 高さ${(cell.heightRatio * 100).toFixed(0)}%`);
        lines.push(`差${cell.contrast}`);
        const p = predictions?.[cell.index];
        if (p && !cell.empty) {
          const label = p.digit ? String(p.digit) : '数字でない';
          lines.push(`予測 ${label}(${(p.confidence * 100).toFixed(0)}%)`);
        }
        if (cell.inkColor) {
          const tag = groups?.user.has(cell.index) ? ' 記入' : groups?.uncertain.has(cell.index) ? ' 不明' : '';
          lines.push(`色${cell.inkColor.map((v) => Math.round(v)).join(',')} 太${(cell.strokeRatio * 100).toFixed(0)}${tag}`);
        }
        tile.appendChild(el('div', { class: 'debug-cell-text' }, lines.join('\n')));
        grid.appendChild(tile);
      }
      container.appendChild(grid);
    }
  } catch (err) {
    container.textContent = `デバッグ表示でエラー: ${(err && err.message) || err}`;
  }
}
