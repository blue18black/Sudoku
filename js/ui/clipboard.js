// クリップボード操作(使えない環境では false / null を返す。例外は投げない)

/** @returns {Promise<boolean>} コピーできたか */
export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 下の方法を試す */
  }
  const active = document.activeElement;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.left = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  } catch {
    return false;
  } finally {
    if (active instanceof HTMLElement) {
      try {
        active.focus({ preventScroll: true });
      } catch {
        /* 何もしない */
      }
    }
  }
}

/** @returns {Promise<string|null>} 読めなければ null */
export async function readClipboardText() {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function' && window.isSecureContext) {
      return await navigator.clipboard.readText();
    }
  } catch {
    /* 権限拒否など */
  }
  return null;
}
