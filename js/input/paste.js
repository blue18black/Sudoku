// ページ全体での貼り付け(Ctrl+V / Cmd+V)を受け付ける
// 画像 → onImage(file)、テキスト → onText(text)、それ以外 → onUnsupported()
// 入力欄にフォーカスがあるときのテキスト貼り付けは、通常どおり入力欄に任せる。

function isEditable(el) {
  if (!(el instanceof Element)) return false;
  if (el.closest('[contenteditable=""], [contenteditable="true"]')) return true;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
  if (el instanceof HTMLInputElement) {
    const textTypes = ['text', 'search', 'url', 'tel', 'email', 'password', 'number', ''];
    return textTypes.includes(el.type) && !el.readOnly && !el.disabled;
  }
  return false;
}

function findImage(cd) {
  try {
    if (cd.files && cd.files.length) {
      for (const f of cd.files) if (f && f.type && f.type.startsWith('image/')) return f;
    }
  } catch {
    /* 続行 */
  }
  try {
    if (cd.items) {
      for (const item of cd.items) {
        if (item.kind === 'file' && item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) return f;
        }
      }
    }
  } catch {
    /* 続行 */
  }
  return null;
}

/**
 * @param {{onText: (text: string) => void, onImage: (file: File) => void,
 *          onUnsupported: () => void, onError?: (err: unknown) => void}} handlers
 * @returns {() => void} 解除する関数
 */
export function installPasteHandler({ onText, onImage, onUnsupported, onError = () => {} }) {
  const handler = (e) => {
    try {
      const cd = e.clipboardData;
      if (!cd) return;

      const image = findImage(cd);
      if (image) {
        e.preventDefault();
        onImage(image);
        return;
      }

      if (isEditable(e.target)) return; // 入力欄への通常の貼り付け

      let text = '';
      try {
        text = cd.getData('text/plain') || '';
      } catch {
        text = '';
      }
      if (text.trim()) {
        e.preventDefault();
        onText(text);
        return;
      }

      e.preventDefault();
      onUnsupported();
    } catch (err) {
      onError(err);
    }
  };
  document.addEventListener('paste', handler);
  return () => document.removeEventListener('paste', handler);
}
