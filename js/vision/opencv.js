// OpenCV.js を CDN から非同期に読み込む。
// - 2つの CDN を順に試す(同じファイル。SRI で改ざんを検出)
// - 読み込み・初期化にタイムアウトを付ける
// - 失敗しても例外はこのモジュールの Promise に閉じ込め、アプリ全体は止めない

const VERSION = '4.10.0-release.1';
const INTEGRITY = 'sha384-XsTfGA62I8LzqS3D7IcgiSOCrJuECWLcg4s1M0AnrkDCcJ8lXX+j+qdg+o6t7KZa';
const SOURCES = [
  `https://cdn.jsdelivr.net/npm/@techstark/opencv-js@${VERSION}/dist/opencv.js`,
  `https://unpkg.com/@techstark/opencv-js@${VERSION}/dist/opencv.js`,
];
/** 1つの CDN あたりの待ち時間(約10MBのダウンロードと初期化を含む) */
const PER_SOURCE_TIMEOUT_MS = 90000;

/** @type {'idle'|'loading'|'ready'|'failed'} */
let status = 'idle';
let promise = null;
let cvInstance = null;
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

export function getOpenCVStatus() {
  return status;
}

export function getOpenCVError() {
  return lastError;
}

/** 読み込み済みなら cv を返す(未完了なら null) */
export function getCvIfReady() {
  return status === 'ready' ? cvInstance : null;
}

/** 状態が変わったら呼ばれる。解除する関数を返す */
export function onOpenCVStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * OpenCV.js を読み込む(何度呼んでも読み込みは1回)。
 * @returns {Promise<any>} cv。失敗したら日本語メッセージの Error で reject
 */
export function loadOpenCV() {
  if (promise && status === 'failed') {
    // 失敗後に呼ばれたら最初からやり直す
    promise = null;
    try {
      delete window.cv;
    } catch {
      window.cv = undefined;
    }
    for (const s of document.querySelectorAll('script[data-opencv]')) s.remove();
  }
  if (promise) return promise;
  setStatus('loading');
  promise = (async () => {
    // すでにページ上にあれば(テストなどで)それを使う
    const existing = typeof window !== 'undefined' ? window.cv : undefined;
    if (existing) {
      try {
        return await withTimeout(waitForRuntime(existing), PER_SOURCE_TIMEOUT_MS);
      } catch {
        /* 下で読み込み直す */
      }
    }
    let lastErr = null;
    for (const url of SOURCES) {
      try {
        await withTimeout(injectScript(url), PER_SOURCE_TIMEOUT_MS);
        const cv = await withTimeout(waitForRuntime(window.cv), PER_SOURCE_TIMEOUT_MS);
        return cv;
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('読み込みに失敗しました');
  })().then(
    (cv) => {
      cvInstance = cv;
      setStatus('ready');
      return cv;
    },
    (err) => {
      lastError = err;
      setStatus('failed');
      throw new Error(
        '画像認識ライブラリ(OpenCV.js)を読み込めませんでした。通信環境を確認してページを再読み込みしてください。4隅を手動で合わせれば画像は読み込めます。'
      );
    }
  );
  return promise;
}

function injectScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.crossOrigin = 'anonymous';
    s.integrity = INTEGRITY;
    s.dataset.opencv = 'true';
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      reject(new Error(`読み込み失敗: ${url}`));
    };
    document.head.appendChild(s);
  });
}

function isReady(cv) {
  return !!(cv && typeof cv.Mat === 'function' && typeof cv.imread === 'function');
}

/**
 * cv オブジェクトから then を取り除く。
 * then を持つオブジェクトを Promise の resolve に渡すと、Promise がそれを再び then で
 * 展開しようとして無限ループになる(Emscripten の既知の問題)。
 */
function stripThen(cv) {
  try {
    if (typeof cv.then === 'function') {
      delete cv.then;
      if (typeof cv.then === 'function') cv.then = undefined;
    }
  } catch {
    /* 何もしない */
  }
  return cv;
}

/** Emscripten の初期化完了を待つ(版によって Promise / thenable / onRuntimeInitialized の違いがある) */
function waitForRuntime(cvArg) {
  return new Promise((rawResolve, reject) => {
    const resolve = (m) => rawResolve(stripThen(m));
    const cv = cvArg;
    if (!cv) {
      reject(new Error('cv が見つかりません'));
      return;
    }
    if (isReady(cv)) {
      resolve(cv);
      return;
    }
    // thenable をそのまま resolve に渡すと無限ループになる版があるので、包んで受け取る
    if (typeof cv.then === 'function') {
      try {
        cv.then((mod) => {
          const m = mod || cv;
          if (isReady(m)) resolve(m);
          else reject(new Error('初期化に失敗しました'));
        });
      } catch (err) {
        reject(err);
      }
      return;
    }
    const prev = cv.onRuntimeInitialized;
    cv.onRuntimeInitialized = () => {
      try {
        if (typeof prev === 'function') prev();
      } catch {
        /* 何もしない */
      }
      if (isReady(cv)) resolve(cv);
      else reject(new Error('初期化に失敗しました'));
    };
    // 登録前に初期化が終わっていた場合に備えて少し後にも確認する
    setTimeout(() => {
      if (isReady(cv)) resolve(cv);
    }, 0);
  });
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('時間切れ')), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}
