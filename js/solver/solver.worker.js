// ソルバーを Web Worker で実行する(module worker)
import { solve } from './solver.js';

self.addEventListener('message', (event) => {
  const data = event.data || {};
  const id = data.id;
  try {
    const t0 = performance.now();
    const result = solve(data.grid, { maxSolutions: data.maxSolutions });
    result.solveMs = performance.now() - t0;
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: (err && err.message) || String(err) });
  }
});

// 読み込み完了の合図(テスト・診断用)
self.postMessage({ type: 'ready' });
