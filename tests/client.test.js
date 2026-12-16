// SolverClient(Web Worker 経由で解く処理)のテスト。ブラウザ専用。
import { SolverClient } from '../js/solver/client.js';
import { parseGridText, gridToText } from '../js/solver/format.js';
import { PUZZLES } from './puzzles.js';
import { assert, assertEqual } from './harness.js';

const g = (s) => parseGridText(s).grid;

export const clientTests = [
  {
    name: 'Worker: 最難級の問題を Web Worker で解ける',
    async fn() {
      const client = new SolverClient();
      try {
        const r = await client.solve(g(PUZZLES.inkala.puzzle));
        assertEqual(r.status, 'unique');
        assertEqual(gridToText(r.solution), PUZZLES.inkala.solution);
        assertEqual(r.engine, 'worker', 'このブラウザでは module worker が使えず、メインスレッドで解きました');
      } finally {
        client.dispose();
      }
    },
  },
  {
    name: 'Worker: タイムアウトで terminate し、その後も解ける',
    async fn() {
      const client = new SolverClient();
      try {
        // 空盤面の解を全部数えさせる(終わらない)→ 300ms でタイムアウト
        const r = await client.solve(g(PUZZLES.empty.puzzle), { maxSolutions: 1e12, timeoutMs: 300 });
        assertEqual(r.status, 'timeout');
        assertEqual(client.worker, null, 'Worker は止められているはず');
        const r2 = await client.solve(g(PUZZLES.easy.puzzle));
        assertEqual(r2.status, 'unique', 'タイムアウト後も新しい Worker で解ける');
      } finally {
        client.dispose();
      }
    },
  },
  {
    name: 'Worker: 新しい依頼で古い依頼は取り消される',
    async fn() {
      const client = new SolverClient();
      try {
        const p1 = client.solve(g(PUZZLES.empty.puzzle), { maxSolutions: 1e12, timeoutMs: 5000 });
        const p2 = client.solve(g(PUZZLES.hard.puzzle));
        const [r1, r2] = await Promise.all([p1, p2]);
        assertEqual(r1.status, 'cancelled');
        assertEqual(r2.status, 'unique');
      } finally {
        client.dispose();
      }
    },
  },
  {
    name: 'Worker: Worker を読み込めなくてもメインスレッドで解ける',
    async fn() {
      const client = new SolverClient({ workerUrl: new URL('./does-not-exist.worker.js', import.meta.url) });
      try {
        const r = await client.solve(g(PUZZLES.easy.puzzle));
        assertEqual(r.status, 'unique');
        assertEqual(r.engine, 'main');
        assert(client.workerBroken, '以降はメインスレッドを使うはず');
        const r2 = await client.solve(g(PUZZLES.multiple.puzzle));
        assertEqual(r2.status, 'multiple');
      } finally {
        client.dispose();
      }
    },
  },
  {
    name: 'Worker: 不正な盤面でも reject せず error を返す',
    async fn() {
      const client = new SolverClient();
      try {
        const r = await client.solve([1, 2, 3]);
        assertEqual(r.status, 'error');
        assert(typeof r.error === 'string' && r.error.length > 0, 'エラーメッセージがあるはず');
      } finally {
        client.dispose();
      }
    },
  },
];
