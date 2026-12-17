// 数字の読み取り(分類)と、問題の数字/記入した数字の区別のテスト(ブラウザ専用)
// 合成した盤面画像を、アプリと同じ手順(検出 → 切り出し → 分類)で読み、正解と比べる。
import { loadClassifier, createTemplateClassifier } from '../js/vision/classify.js';
import { makeScenario, SCENARIOS } from './synth.js';
import { recognizeBlob, compareGrid, describeErrors } from './recognize.js';
import { assert, assertEqual } from './harness.js';

function expectedGrid(sc, mode) {
  return sc.digits.map((d, i) => (mode === 'all' || sc.kinds[i] === 'given' ? d : 0));
}

export function recognitionTests(onDetail = () => {}) {
  const tests = [];
  tests.push({
    name: '分類: 学習済みモデルを読み込める(見本との照合に切り替わっていない)',
    async fn() {
      const clf = await loadClassifier();
      assertEqual(clf.kind, 'model', '分類器の種類');
    },
  });

  for (const name of SCENARIOS) {
    tests.push({
      name: `読み取り: ${name} の数字をすべて読める(記入した数字も含む)`,
      async fn() {
        const sc = await makeScenario(name);
        const res = await recognizeBlob(sc.blob, { mode: 'all' });
        const expected = expectedGrid(sc, 'all');
        const cmp = compareGrid(res.values, res.low, expected);
        onDetail({ name: `${name}(すべて)`, res, expected, cmp });
        assert(cmp.silent.length === 0, `黄色になっていない間違い ${cmp.silent.length}件: ${describeErrors(cmp.silent)}`);
        assert(cmp.flagged.length <= 1, `要確認の間違い ${cmp.flagged.length}件: ${describeErrors(cmp.flagged)}`);
        assert(res.low.length <= 3, `黄色のマスが多すぎる: ${res.low.length}個`);
      },
    });
  }

  for (const name of SCENARIOS) {
    tests.push({
      name: `区別: ${name} で「問題の数字だけ」を正しく読める`,
      async fn() {
        const sc = await makeScenario(name);
        const res = await recognizeBlob(sc.blob, { mode: 'givens' });
        const users = sc.kinds.filter((k) => k === 'user').length;
        const expected = expectedGrid(sc, 'givens');
        const cmp = compareGrid(res.values, res.low, expected);
        onDetail({ name: `${name}(問題だけ)`, res, expected, cmp });
        if (users === 0) {
          // 記入した数字がない盤面を、誤って2グループに分けないこと
          assertEqual(res.groups.method, 'none', '記入がないのに区別した');
        }
        assert(cmp.silent.length === 0, `黄色になっていない間違い ${cmp.silent.length}件: ${describeErrors(cmp.silent)}(区別: ${res.groups.method})`);
      },
    });
  }

  tests.push({
    name: '予備: 見本との照合(モデルなし)でも大部分を読める',
    async fn() {
      const clf = createTemplateClassifier();
      let correct = 0;
      let total = 0;
      for (const name of ['phone-light', 'pc-screen', 'phone-dark']) {
        const sc = await makeScenario(name);
        const res = await recognizeBlob(sc.blob, { mode: 'all', classifier: clf });
        const expected = expectedGrid(sc, 'all');
        for (let i = 0; i < 81; i++) {
          if (!expected[i]) continue;
          total++;
          if (res.values[i] === expected[i]) correct++;
        }
      }
      const rate = correct / total;
      assert(rate >= 0.85, `正解率 ${(rate * 100).toFixed(1)}%(${correct}/${total})`);
    },
  });

  tests.push({
    name: '速さ: 81マスの分類が1.5秒以内',
    async fn() {
      const clf = await loadClassifier();
      const tensors = [];
      for (let i = 0; i < 81; i++) {
        const t = new Float32Array(784);
        for (let k = 0; k < 784; k++) t[k] = ((k * 7 + i * 13) % 17) / 17 > 0.7 ? 1 : 0;
        tensors.push(t);
      }
      await clf.predict(tensors);
      const t0 = performance.now();
      const out = await clf.predict(tensors);
      const ms = performance.now() - t0;
      assertEqual(out.length, 81);
      assert(ms < 1500, `${ms.toFixed(0)} ms かかった`);
    },
  });
  return tests;
}
