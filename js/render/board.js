// 9×9 盤面の DOM 描画(入力用・結果表示用で共通)
// 状態は持たず、render() に渡された内容をそのまま表示する。

/**
 * @typedef {object} BoardState
 * @property {ArrayLike<number>} values 81マス(0 = 空き)
 * @property {ArrayLike<string>} [kinds] 'given'(問題の数字)| 'solved'(答え)| 'user'(記入した数字)| ''
 * @property {Set<number>} [conflicts] 重複しているマス(赤)
 * @property {Set<number>} [low] 確信度が低いマス(黄)
 * @property {number} [selected] 選択中のマス(-1 = なし)
 * @property {number} [hintTarget] ヒントで表示したマス(-1 = なし)
 * @property {Set<number>} [hintArea] ヒントの根拠になる範囲(行・列・ブロック)
 */

export class BoardView {
  /**
   * @param {HTMLElement} container
   * @param {{label?: string, interactive?: boolean}} [options]
   */
  constructor(container, { label = '数独の盤面', interactive = false } = {}) {
    this.interactive = interactive;
    this.root = document.createElement('div');
    this.root.className = 'board' + (interactive ? ' board-interactive' : '');
    this.root.setAttribute('role', 'grid');
    this.root.setAttribute('aria-label', label);
    if (!interactive) this.root.setAttribute('aria-readonly', 'true');

    /** @type {HTMLElement[]} */
    this.cells = [];
    for (let r = 0; r < 9; r++) {
      const row = document.createElement('div');
      row.className = 'board-row';
      row.setAttribute('role', 'row');
      for (let c = 0; c < 9; c++) {
        const i = r * 9 + c;
        const cell = document.createElement('div');
        cell.className = 'cell';
        if (c === 2 || c === 5) cell.classList.add('b-right');
        if (r === 2 || r === 5) cell.classList.add('b-bottom');
        cell.dataset.index = String(i);
        cell.setAttribute('role', 'gridcell');
        if (interactive) cell.tabIndex = i === 0 ? 0 : -1;
        row.appendChild(cell);
        this.cells.push(cell);
      }
      this.root.appendChild(row);
    }
    container.replaceChildren(this.root);
  }

  /** @param {BoardState} state */
  render(state) {
    const values = state.values;
    const kinds = state.kinds || null;
    const conflicts = state.conflicts || new Set();
    const low = state.low || new Set();
    const selected = typeof state.selected === 'number' ? state.selected : -1;
    const hintTarget = typeof state.hintTarget === 'number' ? state.hintTarget : -1;
    const hintArea = state.hintArea || new Set();
    const selValue = selected >= 0 ? Number(values[selected]) || 0 : 0;
    const sr = selected >= 0 ? (selected / 9) | 0 : -1;
    const sc = selected >= 0 ? selected % 9 : -1;
    const sb = selected >= 0 ? ((sr / 3) | 0) * 3 + ((sc / 3) | 0) : -1;

    for (let i = 0; i < 81; i++) {
      const cell = this.cells[i];
      const v = Number(values[i]) || 0;
      const kind = v ? (kinds ? kinds[i] || 'given' : 'given') : '';
      const r = (i / 9) | 0;
      const c = i % 9;
      const b = ((r / 3) | 0) * 3 + ((c / 3) | 0);

      const text = v ? String(v) : '';
      if (cell.textContent !== text) cell.textContent = text;

      cell.classList.toggle('given', kind === 'given');
      cell.classList.toggle('solved', kind === 'solved');
      cell.classList.toggle('user', kind === 'user');
      cell.classList.toggle('conflict', conflicts.has(i));
      cell.classList.toggle('low', low.has(i));
      cell.classList.toggle('selected', i === selected);
      cell.classList.toggle('peer', selected >= 0 && i !== selected && (r === sr || c === sc || b === sb));
      cell.classList.toggle('same-digit', selValue !== 0 && i !== selected && v === selValue);
      cell.classList.toggle('hint-target', i === hintTarget);
      cell.classList.toggle('hint-area', i !== hintTarget && hintArea.has(i));

      if (this.interactive) {
        cell.tabIndex = i === selected || (selected < 0 && i === 0) ? 0 : -1;
        cell.setAttribute('aria-selected', i === selected ? 'true' : 'false');
      }

      let label = `${r + 1}行${c + 1}列 `;
      label += v ? String(v) : '空き';
      if (kind === 'solved') label += '(答え)';
      if (kind === 'user') label += '(記入)';
      if (conflicts.has(i)) label += '、重複';
      if (low.has(i)) label += '、要確認';
      if (i === hintTarget) label += '、今のヒント';
      if (cell.getAttribute('aria-label') !== label) cell.setAttribute('aria-label', label);
    }
  }

  focusCell(i) {
    const cell = this.cells[i];
    if (cell) {
      try {
        cell.focus({ preventScroll: false });
      } catch {
        cell.focus();
      }
    }
  }
}
