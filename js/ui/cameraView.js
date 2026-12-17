// カメラ画面:映像の表示、盤面のその場検出(見つかったら枠を緑に)、撮影
import { CameraSession } from '../input/camera.js';

const DETECT_MAX_SIDE = 640;
const MIN_INTERVAL_MS = 250;
const FOUND_SCORE = 0.4;
/** 続けてこの回数見つかったら「検出した」とする(ちらつき防止) */
const FOUND_STREAK = 2;

export class CameraView {
  /**
   * @param {object} o
   * @param {HTMLVideoElement} o.video
   * @param {HTMLCanvasElement} o.overlay
   * @param {HTMLElement} o.hint
   * @param {HTMLButtonElement} o.shutter
   * @param {() => any} o.getCv 読み込み済みの OpenCV(なければ null)
   * @param {(cv: any, image: {canvas: HTMLCanvasElement, width: number, height: number}) => {corners: number[][], method: string, score: number, ms: number}} o.findBoard
   * @param {(blob: Blob) => void} o.onCapture
   * @param {(err: any) => void} o.onCaptureError
   */
  constructor(o) {
    this.o = o;
    this.session = new CameraSession(o.video);
    this.frameCanvas = document.createElement('canvas');
    this.timer = null;
    this.running = false;
    this.streak = 0;
    this.lastQuad = null;
    this.capturing = false;
    o.shutter.addEventListener('click', () => this.capture());
  }

  get active() {
    return this.session.active;
  }

  /** カメラを起動する。失敗したら例外 */
  async open() {
    this.setShutter(false);
    this.setHint('カメラを起動しています…');
    const started = await this.session.start();
    if (!started) return false;
    this.running = true;
    this.streak = 0;
    this.lastQuad = null;
    this.setShutter(true);
    this.scheduleTick(0);
    return true;
  }

  /** カメラを止める(何度呼んでもよい) */
  close() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.session.cancel();
    this.setShutter(false);
    this.setHint('');
    this.clearOverlay();
    this.frameCanvas.width = 0;
    this.frameCanvas.height = 0;
  }

  setShutter(on) {
    this.o.shutter.disabled = !on;
  }

  setHint(text, found = false) {
    this.o.hint.textContent = text;
    this.o.hint.classList.toggle('found', found);
  }

  scheduleTick(delay) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.tick();
    }, delay);
  }

  tick() {
    if (!this.running) return;
    let spent = 0;
    try {
      const cv = this.o.getCv();
      const frame = this.session.grabFrame(DETECT_MAX_SIDE, this.frameCanvas);
      let quad = null;
      if (cv && frame) {
        const det = this.o.findBoard(cv, { canvas: frame, width: frame.width, height: frame.height });
        spent = det.ms || 0;
        if ((det.method === 'contour' || det.method === 'lines') && det.score >= FOUND_SCORE) quad = det.corners;
      }
      this.streak = quad ? this.streak + 1 : 0;
      this.lastQuad = quad;
      const found = this.streak >= FOUND_STREAK;
      if (!cv) this.setHint('画像認識を準備中です(撮影はできます)');
      else if (found) this.setHint('盤面を検出しました。撮影してください', true);
      else this.setHint('盤面全体が枠に入るように写してください');
      this.draw(frame, found ? quad : null);
    } catch (err) {
      console.warn('カメラ映像での検出に失敗しました', err);
    }
    // 検出に時間がかかる端末では間隔を広げる
    this.scheduleTick(Math.max(MIN_INTERVAL_MS, spent * 3));
  }

  clearOverlay() {
    const c = this.o.overlay;
    const ctx = c.getContext('2d');
    if (ctx) ctx.clearRect(0, 0, c.width, c.height);
  }

  /** 映像の表示位置(object-fit: contain)に合わせて、ガイド枠と検出した盤面を描く */
  draw(frame, quad) {
    const c = this.o.overlay;
    const rect = c.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const W = Math.round(rect.width * dpr);
    const H = Math.round(rect.height * dpr);
    if (!W || !H) return;
    if (c.width !== W) c.width = W;
    if (c.height !== H) c.height = H;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, W, H);
    const v = this.o.video;
    const vw = v.videoWidth || W;
    const vh = v.videoHeight || H;
    const s = Math.min(W / vw, H / vh);
    const ox = (W - vw * s) / 2;
    const oy = (H - vh * s) / 2;
    const found = !!quad;

    // ガイド枠(映像の中央の正方形)
    const side = Math.min(vw, vh) * s * 0.82;
    const gx = (W - side) / 2;
    const gy = (H - side) / 2;
    ctx.lineWidth = 3 * dpr;
    ctx.setLineDash(found ? [] : [12 * dpr, 8 * dpr]);
    ctx.strokeStyle = found ? 'rgba(34, 197, 94, 0.9)' : 'rgba(255, 255, 255, 0.85)';
    ctx.strokeRect(gx, gy, side, side);
    ctx.setLineDash([]);

    if (quad && frame) {
      const fs = vw / frame.width; // 検出用に縮小した映像 → 元の映像
      ctx.beginPath();
      quad.forEach(([x, y], i) => {
        const px = ox + x * fs * s;
        const py = oy + y * fs * s;
        if (i) ctx.lineTo(px, py);
        else ctx.moveTo(px, py);
      });
      ctx.closePath();
      ctx.fillStyle = 'rgba(34, 197, 94, 0.18)';
      ctx.fill();
      ctx.lineWidth = 4 * dpr;
      ctx.strokeStyle = 'rgb(34, 197, 94)';
      ctx.stroke();
    }
  }

  async capture() {
    if (this.capturing || !this.session.active) return;
    this.capturing = true;
    this.setShutter(false);
    try {
      const blob = await this.session.captureBlob();
      this.close();
      this.o.onCapture(blob);
    } catch (err) {
      this.setShutter(this.session.active);
      this.o.onCaptureError(err);
    } finally {
      this.capturing = false;
    }
  }
}
