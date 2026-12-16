// 手入力の盤面エディタ(OCR結果の確認・修正にも同じものを使う)
// - PC:矢印キーで移動、1〜9で入力、0 / Delete / Backspace で消去
// - スマホ:数字パッド
// - Undo / Redo、全消去
import { BoardView } from '../render/board.js';
import { findConflicts } from '../solver/validate.js';
import { normalizeGrid } from '../solver/solver.js';

const HISTORY_LIMIT = 300;

export class BoardEditor {
  /**
   * @param {{boardContainer: HTMLElement, numpadContainer?: HTMLElement|null,
   *          label?: string, onChange?: (editor: BoardEditor) => void}} options
   */
  constructor({ boardContainer, numpadContainer = null, label = '数独の盤面(入力)', onChange = null }) {
    this.values = new Uint8Array(81);
    /** 確信度が低いマス(黄色) */
    this.low = new Set();
    /** 重複しているマス(赤) */
    this.conflicts = new Set();
    this.selected = 0;
    this.undoStack = [];
    this.redoStack = [];
    this.onChange = onChange;

    this.view = new BoardView(boardContainer, { interactive: true, label });
    this._bindBoard();
    if (numpadContainer) this._buildNumpad(numpadContainer);
    this._refresh(false);
  }

  // ---- 公開API ----

  getGrid() {
    return Array.from(this.values);
  }

  hasLowConfidence() {
    return this.low.size > 0;
  }

  getConflicts() {
    return [...this.conflicts].sort((a, b) => a - b);
  }

  canUndo() {
    return this.undoStack.length > 0;
  }

  canRedo() {
    return this.redoStack.length > 0;
  }

  /**
   * 盤面全体を置き換える(Undo で戻せる)。
   * @param {ArrayLike<number>} grid
   * @param {{lowConfidence?: Iterable<number>, record?: boolean}} [options]
   */
  setGrid(grid, { lowConfidence = [], record = true } = {}) {
    const next = normalizeGrid(grid); // 不正なら例外(呼び出し側で表示)
    const apply = () => {
      this.values = next;
      this.low = new Set([...lowConfidence].filter((i) => i >= 0 && i < 81));
    };
    if (record) {
      this._commit(apply);
    } else {
      apply();
      this._refresh();
    }
  }

  /** 盤面を置き換え、Undo の履歴も消す(新しい画像を読み込んだときなど) */
  reset(grid, { lowConfidence = [] } = {}) {
    this.values = normalizeGrid(grid);
    this.low = new Set([...lowConfidence].filter((i) => i >= 0 && i < 81));
    this.undoStack = [];
    this.redoStack = [];
    this.selected = 0;
    this._refresh();
  }

  /** 1マスに数字を入れる(0 で消去)。黄色の「要確認」も解除する */
  setCell(i, v) {
    if (!(i >= 0 && i < 81) || !(v >= 0 && v <= 9)) return;
    this._commit(() => {
      this.values[i] = v;
      this.low.delete(i);
    });
  }

  clearAll() {
    this._commit(() => {
      this.values = new Uint8Array(81);
      this.low = new Set();
    });
  }

  undo() {
    if (!this.undoStack.length) return false;
    this.redoStack.push(this._snapshot());
    this._restore(this.undoStack.pop());
    this._refresh();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    this.undoStack.push(this._snapshot());
    this._restore(this.redoStack.pop());
    this._refresh();
    return true;
  }

  /** 選択マスを変える */
  select(i, { focus = true } = {}) {
    if (!(i >= 0 && i < 81)) return;
    this.selected = i;
    this._render();
    if (focus) this.view.focusCell(i);
  }

  focus() {
    this.view.focusCell(this.selected);
  }

  // ---- 内部処理 ----

  _snapshot() {
    return { values: Uint8Array.from(this.values), low: [...this.low] };
  }

  _restore(snap) {
    this.values = Uint8Array.from(snap.values);
    this.low = new Set(snap.low);
  }

  _sameAs(snap) {
    if (snap.low.length !== this.low.size) return false;
    for (const i of snap.low) if (!this.low.has(i)) return false;
    for (let i = 0; i < 81; i++) if (snap.values[i] !== this.values[i]) return false;
    return true;
  }

  _commit(mutate) {
    const before = this._snapshot();
    mutate();
    if (this._sameAs(before)) return false;
    this.undoStack.push(before);
    if (this.undoStack.length > HISTORY_LIMIT) this.undoStack.shift();
    this.redoStack.length = 0;
    this._refresh();
    return true;
  }

  _refresh(notify = true) {
    try {
      this.conflicts = new Set(findConflicts(this.values).cells);
    } catch {
      this.conflicts = new Set();
    }
    this._render();
    if (notify && this.onChange) {
      try {
        this.onChange(this);
      } catch (err) {
        console.warn('onChange でエラー', err);
      }
    }
  }

  _render() {
    this.view.render({
      values: this.values,
      conflicts: this.conflicts,
      low: this.low,
      selected: this.selected,
    });
  }

  _bindBoard() {
    const root = this.view.root;
    root.addEventListener('click', (e) => {
      const cell = e.target instanceof Element ? e.target.closest('.cell') : null;
      if (!cell || !root.contains(cell)) return;
      this.select(Number(cell.dataset.index), { focus: true });
    });
    root.addEventListener('focusin', (e) => {
      const cell = e.target instanceof Element ? e.target.closest('.cell') : null;
      if (!cell) return;
      const i = Number(cell.dataset.index);
      if (i !== this.selected) this.select(i, { focus: false });
    });
    root.addEventListener('keydown', (e) => this._onKeyDown(e));
  }

  _onKeyDown(e) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.isComposing) return;
    let key = e.key || '';
    if (key.length === 1) {
      try {
        key = key.normalize('NFKC'); // 全角数字も受け付ける
      } catch {
        /* そのまま */
      }
    }
    let r = (this.selected / 9) | 0;
    let c = this.selected % 9;
    let moved = true;
    switch (key) {
      case 'ArrowUp':
        r = Math.max(0, r - 1);
        break;
      case 'ArrowDown':
        r = Math.min(8, r + 1);
        break;
      case 'ArrowLeft':
        c = Math.max(0, c - 1);
        break;
      case 'ArrowRight':
        c = Math.min(8, c + 1);
        break;
      case 'Home':
        c = 0;
        break;
      case 'End':
        c = 8;
        break;
      default:
        moved = false;
    }
    if (moved) {
      e.preventDefault();
      this.select(r * 9 + c, { focus: true });
      return;
    }
    if (/^[1-9]$/.test(key)) {
      e.preventDefault();
      this.setCell(this.selected, Number(key));
      return;
    }
    if (key === '0' || key === 'Delete' || key === 'Backspace') {
      e.preventDefault();
      this.setCell(this.selected, 0);
    }
  }

  _buildNumpad(container) {
    const pad = document.createElement('div');
    pad.className = 'numpad';
    pad.setAttribute('role', 'group');
    pad.setAttribute('aria-label', '数字パッド');
    const make = (label, value, aria) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'numpad-btn' + (value === 0 ? ' numpad-erase' : '');
      btn.textContent = label;
      btn.setAttribute('aria-label', aria);
      // マウスやタッチで押してもマスのフォーカスを奪わない(キーボード操作を続けられる)
      btn.addEventListener('pointerdown', (e) => e.preventDefault());
      btn.addEventListener('click', () => this.setCell(this.selected, value));
      pad.appendChild(btn);
    };
    for (let d = 1; d <= 9; d++) make(String(d), d, `選択中のマスに${d}を入力`);
    make('消去', 0, '選択中のマスを消去');
    container.replaceChildren(pad);
  }
}
