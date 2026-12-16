// ファイル選択とドラッグ&ドロップ
// ページのどこにドロップしても受け付ける(ブラウザが画像を開いてアプリから離れてしまうのを防ぐ)

function hasFiles(dt) {
  try {
    return !!dt && Array.from(dt.types || []).includes('Files');
  } catch {
    return false;
  }
}

/**
 * @param {{fileInput: HTMLInputElement, onFile: (file: File) => void,
 *          onText?: (text: string) => void, onUnsupported?: () => void,
 *          onDragState?: (active: boolean) => void, onError?: (err: unknown) => void}} options
 */
export function installFileInput({ fileInput, onFile, onText = () => {}, onUnsupported = () => {}, onDragState = () => {}, onError = () => {} }) {
  fileInput.addEventListener('change', () => {
    try {
      const file = fileInput.files && fileInput.files[0];
      // 同じファイルを続けて選んでも change が起きるように空にしておく
      fileInput.value = '';
      if (file) onFile(file);
    } catch (err) {
      onError(err);
    }
  });

  let depth = 0;
  const setActive = (on) => {
    try {
      onDragState(on);
    } catch {
      /* 何もしない */
    }
  };

  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    depth++;
    setActive(true);
  });
  window.addEventListener('dragover', (e) => {
    // ファイル以外(ページ内の文字の移動など)は既定の動作のまま
    if (!hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'copy';
    } catch {
      /* 何もしない */
    }
  });
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e.dataTransfer)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) setActive(false);
  });
  window.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    depth = 0;
    setActive(false);
    if (!dt) return;
    try {
      const files = Array.from(dt.files || []);
      if (files.length) {
        e.preventDefault();
        const image = files.find((f) => (f.type || '').startsWith('image/')) || files.find((f) => !f.type);
        if (image) onFile(image);
        else if (files.some((f) => /\.(heic|heif)$/i.test(f.name))) onFile(files[0]);
        else onUnsupported();
        return;
      }
      // 入力欄へのテキストのドロップは既定の動作に任せる
      const target = e.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
      const text = dt.getData('text/plain');
      if (text && text.trim()) {
        e.preventDefault();
        onText(text);
      }
    } catch (err) {
      e.preventDefault();
      onError(err);
    }
  });
}
