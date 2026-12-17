// CDN のスクリプトを読み込む共通処理(OpenCV.js と TensorFlow.js で使う)
// - integrity(SRI)で改ざんを検出する
// - 読み込みにタイムアウトを付ける

/**
 * <script> を追加して読み込みを待つ。失敗したら要素を取り除いて reject。
 * @param {string} url
 * @param {{integrity?: string, tag: string}} opts tag は data 属性の名前(後で取り除くため)
 */
export function injectScript(url, { integrity, tag }) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = url;
    s.async = true;
    s.crossOrigin = 'anonymous';
    if (integrity) s.integrity = integrity;
    s.dataset[tag] = 'true';
    s.onload = () => resolve();
    s.onerror = () => {
      s.remove();
      reject(new Error(`読み込み失敗: ${url}`));
    };
    document.head.appendChild(s);
  });
}

/** data 属性 tag の付いた <script> をすべて取り除く(再試行の前に) */
export function removeScripts(tag) {
  const attr = `data-${tag.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())}`;
  for (const s of document.querySelectorAll(`script[${attr}]`)) s.remove();
}

/** Promise にタイムアウトを付ける(元の Promise は止まらないので、結果は捨てる) */
export function withTimeout(p, ms, message = '時間切れ') {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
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
