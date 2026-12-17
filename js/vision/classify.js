// マスの数字(28×28)を分類する。
// - 通常:TensorFlow.js(CDN)+ 学習済みモデル(model/)
// - 予備:TensorFlow.js かモデルを読み込めないときは、ブラウザのフォントで作った見本との照合(kNN)
// どちらになっても loadClassifier() は reject しない(アプリを止めない)。
import { injectScript, removeScripts, withTimeout } from './scriptLoader.js';
import { extractSingleCell, TENSOR_SIZE } from './extractCells.js';
import { APP_VERSION } from '../version.js';

const TF_VERSION = '4.22.0';
const TF_INTEGRITY = 'sha384-vE8hbVJ4lezako5rlvE7bY0BVzWlFhZncPlckrqNwcUQpVtgbENTgZ8TBbnPjZre';
const TF_SOURCES = [
  `https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@${TF_VERSION}/dist/tf.min.js`,
  `https://unpkg.com/@tensorflow/tfjs@${TF_VERSION}/dist/tf.min.js`,
];
// 古いキャッシュのモデルが使われないように、URL にバージョンを付ける
// (TensorFlow.js は model.json の URL の ?v=... を重みファイルの URL にも付ける)
const MODEL_URL = (() => {
  const url = new URL('../../model/model.json', import.meta.url);
  url.searchParams.set('v', APP_VERSION);
  return url.href;
})();
const SCRIPT_TIMEOUT_MS = 60000;
const MODEL_TIMEOUT_MS = 30000;

/** これ未満の確信度のマスは黄色(要確認)にする */
export const LOW_CONFIDENCE = 0.8;

/**
 * @typedef {object} Prediction
 * @property {number} digit 1〜9。0 は「数字ではない」
 * @property {number} confidence 0〜1
 * @property {Float32Array|null} [probs] 10クラスの確率(モデルのときだけ)
 */

/**
 * @typedef {object} Classifier
 * @property {'model'|'template'} kind
 * @property {string} [note] 予備に切り替えた理由など(利用者向けの日本語)
 * @property {(tensors: (Float32Array|null)[]) => Promise<Prediction[]>} predict
 */

/** @type {'idle'|'loading'|'model'|'template'} */
let status = 'idle';
/** @type {Promise<Classifier>|null} */
let promise = null;
/** @type {Classifier|null} */
let current = null;
let lastError = null;
const listeners = new Set();

function setStatus(s) {
  status = s;
  for (const fn of listeners) {
    try {
      fn(s);
    } catch {
      /* 何もしない */
    }
  }
}

export function getClassifierStatus() {
  return status;
}

export function getClassifierError() {
  return lastError;
}

export function onClassifierStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * 分類器を用意する(何度呼んでも準備は1回)。reject しない。
 * 予備(見本との照合)になったあとに retry: true で呼ぶと、モデルの読み込みをやり直す。
 * @returns {Promise<Classifier>}
 */
export function loadClassifier({ retry = false } = {}) {
  if (promise && retry && status === 'template') {
    promise = null;
    if (!(typeof window !== 'undefined' && window.tf && window.tf.loadLayersModel)) removeScripts('tfjs');
  }
  if (promise) return promise;
  setStatus('loading');
  promise = (async () => {
    try {
      const c = await loadModelClassifier();
      lastError = null;
      return c;
    } catch (err) {
      lastError = err;
      console.warn('数字の分類モデルを読み込めませんでした。見本との照合に切り替えます:', err);
      const c = createTemplateClassifier();
      c.note =
        '数字の分類モデルを読み込めなかったため、簡易的な方法で読み取っています。読み間違いが多くなることがあるので、結果をよく確認してください。';
      return c;
    }
  })().then((c) => {
    current = c;
    setStatus(c.kind);
    return c;
  });
  return promise;
}

/** 用意ができていれば分類器を返す(未完了なら null) */
export function getClassifierIfReady() {
  return status === 'model' || status === 'template' ? current : null;
}

// ---------------------------------------------------------------------------
// TensorFlow.js + 学習済みモデル
// ---------------------------------------------------------------------------

async function loadTf() {
  const existing = window.tf;
  if (existing && typeof existing.loadLayersModel === 'function') return existing;
  let lastErr = null;
  for (const url of TF_SOURCES) {
    try {
      await withTimeout(injectScript(url, { integrity: TF_INTEGRITY, tag: 'tfjs' }), SCRIPT_TIMEOUT_MS);
      const tf = window.tf;
      if (tf && typeof tf.loadLayersModel === 'function') return tf;
      lastErr = new Error('TensorFlow.js の初期化に失敗しました');
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('TensorFlow.js を読み込めませんでした');
}

async function loadModelClassifier() {
  const tf = await loadTf();
  // CPU で計算する(GPU の計算精度や初回のシェーダー作成の差に左右されないように)
  try {
    const ok = await tf.setBackend('cpu');
    if (ok === false) throw new Error('cpu バックエンドを使えません');
    await tf.ready();
  } catch (err) {
    throw new Error(`TensorFlow.js の準備に失敗しました: ${err && err.message}`);
  }
  const model = await withTimeout(tf.loadLayersModel(MODEL_URL), MODEL_TIMEOUT_MS, 'モデルの読み込みが時間切れになりました');
  // 形と出力の健全性を確認する(壊れたファイル・別のモデルを検出する)
  const shape = model.inputs && model.inputs[0] && model.inputs[0].shape;
  if (!shape || shape[1] !== TENSOR_SIZE || shape[2] !== TENSOR_SIZE) {
    model.dispose();
    throw new Error('モデルの入力の形が想定と違います');
  }
  const probe = tf.tidy(() => model.predict(tf.zeros([1, TENSOR_SIZE, TENSOR_SIZE, 1])));
  const probeData = await probe.data();
  const outShape = probe.shape;
  probe.dispose();
  let sum = 0;
  for (const v of probeData) sum += v;
  if (outShape[1] !== 10 || !Array.from(probeData).every(Number.isFinite) || Math.abs(sum - 1) > 0.01) {
    model.dispose();
    throw new Error('モデルの出力が想定と違います');
  }
  return {
    kind: 'model',
    async predict(tensors) {
      const out = tensors.map(() => ({ digit: 0, confidence: 1, probs: null }));
      const idx = [];
      for (let i = 0; i < tensors.length; i++) if (tensors[i]) idx.push(i);
      if (!idx.length) return out;
      const N = TENSOR_SIZE * TENSOR_SIZE;
      const buf = new Float32Array(idx.length * N);
      idx.forEach((i, k) => buf.set(tensors[i], k * N));
      const y = tf.tidy(() => model.predict(tf.tensor4d(buf, [idx.length, TENSOR_SIZE, TENSOR_SIZE, 1])));
      let data;
      try {
        data = await y.data();
      } finally {
        y.dispose();
      }
      idx.forEach((i, k) => {
        const probs = data.slice(k * 10, k * 10 + 10);
        let best = 0;
        for (let c = 1; c < 10; c++) if (probs[c] > probs[best]) best = c;
        out[i] = { digit: best, confidence: probs[best], probs };
      });
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// 予備:ブラウザのフォントで描いた 1〜9 の見本と照合する
// ---------------------------------------------------------------------------

const TEMPLATE_FONTS = [
  'sans-serif',
  'serif',
  'monospace',
  '"Helvetica Neue", Helvetica, Arial, sans-serif',
  'Georgia, serif',
  '"Times New Roman", Times, serif',
  'Verdana, Tahoma, sans-serif',
  '"Courier New", Courier, monospace',
  '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Yu Gothic", Meiryo, sans-serif',
  '"Hiragino Mincho ProN", "Yu Mincho", "MS Mincho", serif',
];
const TEMPLATE_CELL = 50;

let templates = null;

function buildTemplates() {
  const list = [];
  const canvas = document.createElement('canvas');
  canvas.width = TEMPLATE_CELL;
  canvas.height = TEMPLATE_CELL;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return list;
  for (const family of TEMPLATE_FONTS) {
    for (const weight of ['normal', 'bold']) {
      for (const size of [30, 38]) {
        for (let d = 1; d <= 9; d++) {
          ctx.fillStyle = '#fff';
          ctx.fillRect(0, 0, TEMPLATE_CELL, TEMPLATE_CELL);
          ctx.fillStyle = '#000';
          ctx.font = `${weight} ${size}px ${family}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(String(d), TEMPLATE_CELL / 2, TEMPLATE_CELL / 2);
          try {
            const cell = extractSingleCell(ctx.getImageData(0, 0, TEMPLATE_CELL, TEMPLATE_CELL));
            if (cell.tensor) list.push({ digit: d, vec: unit(cell.tensor) });
          } catch {
            /* この見本は使わない */
          }
        }
      }
    }
  }
  return list;
}

function unit(v) {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i] * v[i];
  const n = Math.sqrt(s) || 1;
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) out[i] = v[i] / n;
  return out;
}

/** 見本との照合で分類する(テストからも使う) */
export function createTemplateClassifier() {
  return {
    kind: 'template',
    async predict(tensors) {
      if (!templates) templates = buildTemplates();
      return tensors.map((t) => {
        if (!t) return { digit: 0, confidence: 1, probs: null };
        if (!templates.length) return { digit: 0, confidence: 0, probs: null };
        const q = unit(t);
        const best = new Float32Array(10).fill(-1);
        for (const tpl of templates) {
          let s = 0;
          for (let i = 0; i < q.length; i++) s += q[i] * tpl.vec[i];
          if (s > best[tpl.digit]) best[tpl.digit] = s;
        }
        let d1 = 1;
        for (let d = 2; d <= 9; d++) if (best[d] > best[d1]) d1 = d;
        let s2 = -1;
        for (let d = 1; d <= 9; d++) if (d !== d1 && best[d] > s2) s2 = best[d];
        const s1 = best[d1];
        // 見本との照合は確実ではないので、十分に似ていて2番目との差も大きいときだけ確信ありとする
        const confident = s1 >= 0.82 && s1 - s2 >= 0.06;
        const confidence = confident ? 0.85 : Math.max(0, Math.min(0.79, s1 - (s1 - s2 < 0.06 ? 0.3 : 0.1)));
        return { digit: d1, confidence, probs: null };
      });
    },
  };
}
