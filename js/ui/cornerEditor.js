// 元画像の上に盤面の4隅のハンドルを表示し、ドラッグ(またはキーボード)で調整する部品。
// 4隅の内側には 9×9 の格子を射影変換で重ねて表示するので、合っているかが目で確認できる。
import { squareToQuad, applyHomography, isUsableQuad, orderCorners } from '../vision/geometry.js';

const NAMES = ['左上', '右上', '右下', '左下'];
const LOUPE_SIZE = 120;
const LOUPE_ZOOM = 3;

export class CornerEditor {
  /**
   * @param {HTMLElement} container
   * @param {{onCommit?: (corners: number[][]) => void, onInvalid?: () => void, maxHeight?: () => number}} [options]
   */
  constructor(container, { onCommit = null, onInvalid = null, maxHeight = null } = {}) {
    this.onCommit = onCommit;
    this.onInvalid = onInvalid;
    this.maxHeight = maxHeight || (() => Math.max(240, Math.min(window.innerHeight * 0.6, 640)));
    this.image = null;
    this.corners = null;
    this.scale = 1;
    this.drag = null;
    this.keyTimer = 0;

    this.root = document.createElement('div');
    this.root.className = 'corner-editor';
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'corner-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', '読み込んだ画像と、盤面の4隅の位置');
    this.root.appendChild(this.canvas);

    this.loupe = document.createElement('canvas');
    this.loupe.className = 'corner-loupe';
    this.loupe.hidden = true;
    this.loupe.setAttribute('aria-hidden', 'true');
    this.root.appendChild(this.loupe);

    this.handles = NAMES.map((name, i) => {
      const h = document.createElement('button');
      h.type = 'button';
      h.className = 'corner-handle';
      h.dataset.index = String(i);
      h.setAttribute('aria-label', `盤面の${name}の角(矢印キーで移動、Shift で大きく移動)`);
      h.addEventListener('pointerdown', (e) => this._onPointerDown(e, i));
      h.addEventListener('keydown', (e) => this._onKeyDown(e, i));
      this.root.appendChild(h);
      return h;
    });
    this.root.addEventListener('pointermove', (e) => this._onPointerMove(e));
    this.root.addEventListener('pointerup', (e) => this._onPointerUp(e));
    this.root.addEventListener('pointercancel', (e) => this._onPointerUp(e));
    // 長押しメニューやスクロールを防ぐ
    this.root.addEventListener('contextmenu', (e) => {
      if (this.drag) e.preventDefault();
    });

    this.container = container;
    container.replaceChildren(this.root);

    // 親要素の幅に合わせて描き直す(自分自身を監視すると大きさの変更がループするため親を監視)
    if (typeof ResizeObserver === 'function') {
      let lastWidth = -1;
      let raf = 0;
      this.resizeObserver = new ResizeObserver(() => {
        // 監視中の要素の大きさを同じフレーム内で変えないよう、次のフレームで描き直す
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => {
          const w = container.clientWidth;
          if (w !== lastWidth) {
            lastWidth = w;
            this.layout();
          }
        });
      });
      this.resizeObserver.observe(container);
    } else {
      window.addEventListener('resize', () => this.layout());
    }
  }

  /** @param {{canvas: HTMLCanvasElement, width: number, height: number}} image */
  setImage(image) {
    this.image = image;
    this.layout();
  }

  setCorners(corners) {
    this.corners = corners.map((p) => [p[0], p[1]]);
    this.draw();
  }

  getCorners() {
    return this.corners ? this.corners.map((p) => [p[0], p[1]]) : null;
  }

  clear() {
    this.image = null;
    this.corners = null;
    const ctx = this.canvas.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  layout() {
    if (!this.image) return;
    const avail = this.container.clientWidth || 320;
    const maxH = this.maxHeight();
    this.scale = Math.min(avail / this.image.width, maxH / this.image.height);
    if (!isFinite(this.scale) || this.scale <= 0) this.scale = 1;
    const cssW = Math.max(1, Math.round(this.image.width * this.scale));
    const cssH = Math.max(1, Math.round(this.image.height * this.scale));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.canvas.width = Math.round(cssW * dpr);
    this.canvas.height = Math.round(cssH * dpr);
    this.dpr = dpr;
    this.cssW = cssW;
    this.cssH = cssH;
    this.draw();
  }

  draw() {
    if (!this.image) return;
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const s = this.scale * this.dpr;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    ctx.drawImage(this.image.canvas, 0, 0, this.canvas.width, this.canvas.height);
    if (!this.corners) return;

    const q = this.corners.map(([x, y]) => [x * s, y * s]);
    const ok = isUsableQuad(this.corners);

    // 盤面の外側を少し暗くする
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, this.canvas.width, this.canvas.height);
    ctx.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.fill('evenodd');
    ctx.restore();

    // 格子(射影変換で重ねる)
    const H = ok ? squareToQuad(q, 9) : null;
    ctx.lineCap = 'round';
    if (H) {
      for (let k = 1; k < 9; k++) {
        const major = k % 3 === 0;
        ctx.strokeStyle = major ? 'rgba(34, 197, 94, 0.95)' : 'rgba(34, 197, 94, 0.6)';
        ctx.lineWidth = (major ? 2 : 1) * this.dpr;
        const a = applyHomography(H, k, 0);
        const b = applyHomography(H, k, 9);
        const c = applyHomography(H, 0, k);
        const d = applyHomography(H, 9, k);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.moveTo(c[0], c[1]);
        ctx.lineTo(d[0], d[1]);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = ok ? 'rgb(34, 197, 94)' : 'rgb(239, 68, 68)';
    ctx.lineWidth = 3 * this.dpr;
    ctx.beginPath();
    ctx.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < 4; i++) ctx.lineTo(q[i][0], q[i][1]);
    ctx.closePath();
    ctx.stroke();

    // ハンドルの位置
    for (let i = 0; i < 4; i++) {
      const [x, y] = this.corners[i];
      const h = this.handles[i];
      h.style.left = `${x * this.scale}px`;
      h.style.top = `${y * this.scale}px`;
      h.classList.toggle('invalid', !ok);
      h.setAttribute('aria-valuetext', `x ${Math.round(x)}、y ${Math.round(y)}`);
    }
  }

  _toImage(e) {
    const rect = this.canvas.getBoundingClientRect();
    const x = (e.clientX - rect.left) / this.scale;
    const y = (e.clientY - rect.top) / this.scale;
    return [Math.min(Math.max(x, 0), this.image.width), Math.min(Math.max(y, 0), this.image.height)];
  }

  _onPointerDown(e, i) {
    if (!this.image || !this.corners) return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    const [px, py] = this._toImage(e);
    // 押した位置とハンドル中心のずれを保つ(指で隠れないように少しずらして持てる)
    this.drag = { index: i, pointerId: e.pointerId, dx: this.corners[i][0] - px, dy: this.corners[i][1] - py, moved: false };
    try {
      this.root.setPointerCapture(e.pointerId);
    } catch {
      /* 何もしない */
    }
    this.handles[i].classList.add('dragging');
    this.handles[i].focus({ preventScroll: true });
    this._drawLoupe();
  }

  _onPointerMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    e.preventDefault();
    const [px, py] = this._toImage(e);
    this.corners[d.index] = [
      Math.min(Math.max(px + d.dx, 0), this.image.width),
      Math.min(Math.max(py + d.dy, 0), this.image.height),
    ];
    d.moved = true;
    this.draw();
    this._drawLoupe();
  }

  _onPointerUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.pointerId) return;
    this.drag = null;
    this.handles[d.index].classList.remove('dragging');
    this.loupe.hidden = true;
    try {
      this.root.releasePointerCapture(e.pointerId);
    } catch {
      /* 何もしない */
    }
    if (d.moved) this._commit();
  }

  _onKeyDown(e, i) {
    if (!this.corners) return;
    const step = (e.shiftKey ? 10 : 1) / this.scale;
    const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (!delta) return;
    e.preventDefault();
    const [x, y] = this.corners[i];
    this.corners[i] = [
      Math.min(Math.max(x + delta[0], 0), this.image.width),
      Math.min(Math.max(y + delta[1], 0), this.image.height),
    ];
    this.draw();
    clearTimeout(this.keyTimer);
    this.keyTimer = setTimeout(() => this._commit(), 350);
  }

  _commit() {
    let c = this.corners;
    // 角を入れ替えるように動かした場合は並べ直す
    try {
      const ordered = orderCorners(c);
      if (isUsableQuad(ordered)) c = ordered;
    } catch {
      /* そのまま */
    }
    if (!isUsableQuad(c)) {
      this.draw();
      if (this.onInvalid) this.onInvalid();
      return;
    }
    this.corners = c;
    this.draw();
    if (this.onCommit) this.onCommit(this.getCorners());
  }

  /** ドラッグ中に、指の位置を拡大して表示する */
  _drawLoupe() {
    const d = this.drag;
    if (!d || !this.image) return;
    const [cx, cy] = this.corners[d.index];
    const dpr = this.dpr || 1;
    const size = LOUPE_SIZE;
    this.loupe.width = size * dpr;
    this.loupe.height = size * dpr;
    this.loupe.style.width = `${size}px`;
    this.loupe.style.height = `${size}px`;
    // 角と反対側の上の隅に表示する
    const leftSide = cx * this.scale > this.cssW / 2;
    this.loupe.style.left = leftSide ? '8px' : `${Math.max(8, this.cssW - size - 8)}px`;
    this.loupe.style.top = '8px';
    const ctx = this.loupe.getContext('2d');
    if (!ctx) return;
    const srcSize = size / (this.scale * LOUPE_ZOOM);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, this.loupe.width, this.loupe.height);
    ctx.imageSmoothingEnabled = false;
    // 元画像の範囲外を指定すると何も描かないブラウザがあるので、範囲内に切り詰める
    const k = this.loupe.width / srcSize;
    const sx0 = Math.max(0, cx - srcSize / 2);
    const sy0 = Math.max(0, cy - srcSize / 2);
    const sx1 = Math.min(this.image.width, cx + srcSize / 2);
    const sy1 = Math.min(this.image.height, cy + srcSize / 2);
    if (sx1 > sx0 && sy1 > sy0) {
      ctx.drawImage(
        this.image.canvas,
        sx0,
        sy0,
        sx1 - sx0,
        sy1 - sy0,
        (sx0 - (cx - srcSize / 2)) * k,
        (sy0 - (cy - srcSize / 2)) * k,
        (sx1 - sx0) * k,
        (sy1 - sy0) * k
      );
    }
    const m = this.loupe.width / 2;
    ctx.strokeStyle = 'rgb(34, 197, 94)';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath();
    ctx.moveTo(m, 0);
    ctx.lineTo(m, this.loupe.height);
    ctx.moveTo(0, m);
    ctx.lineTo(this.loupe.width, m);
    ctx.stroke();
    this.loupe.hidden = false;
  }
}
