// ソルバーの呼び出し口(UI側から使う)
// - 通常は Web Worker で解き、タイムアウトしたら terminate する
// - Worker が作れない・読み込めない環境では、ノード数に上限を付けてメインスレッドで解く
// - Promise は決して reject しない(結果の status で成否を返す)
import { solve as solveSync } from './solver.js';
import { APP_VERSION } from '../version.js';

export const DEFAULT_TIMEOUT_MS = 3000;
/** メインスレッドで解くときの探索ノード上限(画面が固まり続けないための安全弁) */
const FALLBACK_MAX_NODES = 400000;

/** 古いキャッシュの Worker が使われないように、URL にバージョンを付ける */
function versionedUrl(path) {
  const url = new URL(path, import.meta.url);
  url.searchParams.set('v', APP_VERSION);
  return url;
}

function now() {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

export class SolverClient {
  constructor({ timeoutMs = DEFAULT_TIMEOUT_MS, workerUrl = null } = {}) {
    this.timeoutMs = timeoutMs;
    this.workerUrl = workerUrl || versionedUrl('./solver.worker.js');
    this.worker = null;
    this.workerBroken = false; // 一度でも読み込みに失敗したら以降はメインスレッド
    this.workerVerified = false; // 一度でも正常に応答したか
    this.pending = null;
    this.seq = 0;
  }

  /**
   * @param {ArrayLike<number>} grid
   * @param {{maxSolutions?: number, timeoutMs?: number}} [options]
   * @returns {Promise<{status: string, solution: number[]|null, solutionCount?: number,
   *   nodes?: number, solveMs?: number, totalMs: number, engine: 'worker'|'main', error?: string}>}
   */
  solve(grid, options = {}) {
    // 前の依頼がまだ終わっていなければ取り消す
    this._cancelPending();

    return new Promise((resolve) => {
      const t0 = now();
      let gridCopy;
      try {
        gridCopy = Array.from(grid);
      } catch (err) {
        resolve({ status: 'error', error: '盤面のデータが不正です。', solution: null, totalMs: 0, engine: 'main' });
        return;
      }

      const worker = this._ensureWorker();
      if (!worker) {
        resolve(this._solveOnMainThread(gridCopy, options, t0));
        return;
      }

      const id = ++this.seq;
      const timeoutMs = typeof options.timeoutMs === 'number' ? options.timeoutMs : this.timeoutMs;
      const timer = setTimeout(() => {
        if (!this.pending || this.pending.id !== id) return;
        this.pending = null;
        this._terminate();
        if (!this.workerVerified) {
          // 一度も応答のない Worker(読み込み失敗を error で知らせないブラウザ)→ メインスレッドで解き直す
          this.workerBroken = true;
          resolve(this._solveOnMainThread(gridCopy, options, t0));
          return;
        }
        resolve({
          status: 'timeout',
          solution: null,
          totalMs: now() - t0,
          engine: 'worker',
          timeoutMs,
        });
      }, timeoutMs);

      this.pending = { id, resolve, timer, grid: gridCopy, options, t0 };
      try {
        worker.postMessage({ id, grid: gridCopy, maxSolutions: options.maxSolutions ?? 2 });
      } catch {
        clearTimeout(timer);
        this.pending = null;
        this._terminate();
        this.workerBroken = true;
        resolve(this._solveOnMainThread(gridCopy, options, t0));
      }
    });
  }

  /** Worker を止めて後片付けする */
  dispose() {
    this._cancelPending();
    this._terminate();
  }

  _ensureWorker() {
    if (this.worker) return this.worker;
    if (this.workerBroken || typeof Worker === 'undefined') return null;
    try {
      const w = new Worker(this.workerUrl, { type: 'module' });
      w.addEventListener('message', (e) => this._onMessage(w, e));
      w.addEventListener('error', (e) => {
        if (e && typeof e.preventDefault === 'function') e.preventDefault();
        this._onWorkerFailure(w);
      });
      w.addEventListener('messageerror', () => this._onWorkerFailure(w));
      this.worker = w;
      return w;
    } catch {
      this.workerBroken = true;
      return null;
    }
  }

  _onMessage(worker, event) {
    if (worker !== this.worker) return;
    const data = event.data || {};
    if (data.type === 'ready') {
      this.workerVerified = true;
      return;
    }
    const p = this.pending;
    if (!p || data.id !== p.id) return;
    clearTimeout(p.timer);
    this.pending = null;
    this.workerVerified = true;
    const totalMs = now() - p.t0;
    if (data.ok && data.result) {
      p.resolve({ ...data.result, totalMs, engine: 'worker' });
    } else {
      p.resolve({ status: 'error', error: data.error || '不明なエラー', solution: null, totalMs, engine: 'worker' });
    }
  }

  // Worker の読み込み失敗(module worker 非対応など)やクラッシュ
  _onWorkerFailure(worker) {
    if (worker !== this.worker) return;
    const p = this.pending;
    this._terminate();
    if (!this.workerVerified) this.workerBroken = true;
    if (p) {
      clearTimeout(p.timer);
      this.pending = null;
      p.resolve(this._solveOnMainThread(p.grid, p.options, p.t0));
    }
  }

  _solveOnMainThread(grid, options, t0) {
    try {
      const s0 = now();
      const result = solveSync(grid, {
        maxSolutions: options.maxSolutions ?? 2,
        maxNodes: FALLBACK_MAX_NODES,
      });
      const end = now();
      return { ...result, solveMs: end - s0, totalMs: end - t0, engine: 'main' };
    } catch (err) {
      return {
        status: 'error',
        error: (err && err.message) || String(err),
        solution: null,
        totalMs: now() - t0,
        engine: 'main',
      };
    }
  }

  _cancelPending() {
    const p = this.pending;
    if (!p) return;
    clearTimeout(p.timer);
    this.pending = null;
    // 計算中の Worker は止めて作り直す(古い結果が届かないように)
    this._terminate();
    p.resolve({ status: 'cancelled', solution: null, totalMs: now() - p.t0, engine: 'worker' });
  }

  _terminate() {
    const w = this.worker;
    this.worker = null;
    if (w) {
      try {
        w.terminate();
      } catch {
        /* 何もしない */
      }
    }
  }
}
