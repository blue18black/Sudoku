// 新しいバージョンの公開や、古いファイルの混在に気づいて知らせる
// (GitHub Pages などでは、ブラウザのキャッシュに古いファイルが残ることがあるため)
// 確かめるのは同じサイトの version.json だけで、利用者のデータは送らない。
import { APP_VERSION } from '../version.js';

const CHECK_DELAY_MS = 5000;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

/**
 * @param {{banner: HTMLElement, text: HTMLElement, updateButton: HTMLButtonElement, closeButton: HTMLButtonElement}} els
 */
export function installUpdateCheck({ banner, text, updateButton, closeButton }) {
  let lastCheck = 0;
  let dismissed = false;

  const show = (message) => {
    if (dismissed) return;
    text.textContent = message;
    banner.hidden = false;
  };
  updateButton.addEventListener('click', () => {
    updateButton.disabled = true;
    updateButton.textContent = '更新しています…';
    hardReload();
  });
  closeButton.addEventListener('click', () => {
    dismissed = true;
    banner.hidden = true;
  });

  // 1. index.html と JavaScript のバージョンが違う = 古いファイルが混ざっている
  const meta = document.querySelector('meta[name="app-version"]');
  const pageVersion = meta ? meta.getAttribute('content') : null;
  if (pageVersion && pageVersion !== APP_VERSION) {
    show('ページの一部が古いまま読み込まれています。正しく動かないことがあるため、「更新する」を押してください。');
  }

  // 2. 公開中のバージョンと比べる(開いたまま新しいバージョンが公開された場合)
  if (!/^https?:$/.test(location.protocol)) return;
  const check = async () => {
    lastCheck = Date.now();
    try {
      const res = await fetch(new URL('version.json', document.baseURI), { cache: 'no-store' });
      if (!res.ok) return;
      const info = await res.json();
      if (info && typeof info.version === 'string' && info.version !== APP_VERSION) {
        show('新しいバージョンが公開されています。「更新する」を押すと、最新の状態で読み込み直します。');
      }
    } catch {
      /* オフラインなど。確かめられなくても何もしない */
    }
  };
  setTimeout(check, CHECK_DELAY_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - lastCheck > CHECK_INTERVAL_MS) check();
  });
}

/** キャッシュを読み直してから再読み込みする(index.html に用意した処理を使う) */
export function hardReload() {
  try {
    if (typeof window.__sudokuHardReload === 'function') {
      window.__sudokuHardReload();
      return;
    }
  } catch {
    /* 下の通常の再読み込みにする */
  }
  location.reload();
}
