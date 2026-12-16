// トースト通知(画面下部に一時的に表示)
const MAX_TOASTS = 3;

function getContainer() {
  let el = document.getElementById('toasts');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toasts';
    el.className = 'toasts';
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

/**
 * @param {string} message
 * @param {{type?: 'info'|'success'|'error'|'warning', duration?: number,
 *          action?: {label: string, onClick: () => void}}} [options]
 */
export function toast(message, { type = 'info', duration, action } = {}) {
  try {
    const container = getContainer();
    // 同じ文面のトーストが残っていれば消して、新しいものだけを出す
    for (const old of [...container.children]) {
      if (old.querySelector('.toast-text')?.textContent === message) old.remove();
    }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');

    const text = document.createElement('span');
    text.className = 'toast-text';
    text.textContent = message;
    el.appendChild(text);

    let timer = 0;
    const close = () => {
      clearTimeout(timer);
      el.remove();
    };

    if (action) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'toast-action';
      btn.textContent = action.label;
      btn.addEventListener('click', () => {
        close();
        try {
          action.onClick();
        } catch (err) {
          console.warn(err);
        }
      });
      el.appendChild(btn);
    }

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'toast-close';
    closeBtn.setAttribute('aria-label', '通知を閉じる');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', close);
    el.appendChild(closeBtn);

    container.appendChild(el);
    while (container.children.length > MAX_TOASTS) container.firstElementChild?.remove();

    const ms = duration ?? (type === 'error' ? 7000 : action ? 6000 : 3500);
    if (ms > 0) timer = setTimeout(close, ms);
    return close;
  } catch {
    return () => {};
  }
}
