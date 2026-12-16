// ごく小さなテストハーネス(ブラウザ・Node 共通)

export class AssertionError extends Error {}

export function assert(cond, message = 'assert に失敗しました') {
  if (!cond) throw new AssertionError(message);
}

export function assertEqual(actual, expected, message = '') {
  if (actual !== expected) {
    throw new AssertionError(`${message} 期待値: ${JSON.stringify(expected)} / 実際: ${JSON.stringify(actual)}`.trim());
  }
}

export function assertDeepEqual(actual, expected, message = '') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new AssertionError(`${message} 期待値: ${e} / 実際: ${a}`.trim());
}

export function assertThrows(fn, message = '例外が発生しませんでした') {
  try {
    fn();
  } catch {
    return;
  }
  throw new AssertionError(message);
}

/**
 * テストを順に実行する。
 * @param {{name: string, fn: () => any}[]} tests
 * @param {(r: {name: string, ok: boolean, error?: string, ms: number}) => void} [onResult]
 */
export async function runTests(tests, onResult = () => {}) {
  const results = [];
  for (const t of tests) {
    const t0 = performance.now();
    let r;
    try {
      await t.fn();
      r = { name: t.name, ok: true, ms: performance.now() - t0 };
    } catch (err) {
      r = { name: t.name, ok: false, error: (err && err.message) || String(err), ms: performance.now() - t0 };
    }
    results.push(r);
    onResult(r);
  }
  return results;
}

/** 再現可能な疑似乱数(mulberry32) */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
