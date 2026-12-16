// アプリ全体の状態管理と画面遷移
// 画面: edit(入力・修正)→ result(答え)
import { BoardEditor } from './input/manual.js';
import { installPasteHandler } from './input/paste.js';
import { BoardView } from './render/board.js';
import { SolverClient, DEFAULT_TIMEOUT_MS } from './solver/client.js';
import { checkGrid, findConflicts, describeConflicts } from './solver/validate.js';
import { parseGridText, gridToText } from './solver/format.js';
import { toast } from './ui/toast.js';
import { copyText, readClipboardText } from './ui/clipboard.js';

const STORAGE_KEY = 'sudoku-solver:board:v1';

// ---- 予期しないエラーで止まらないように ----
let lastUnexpectedAt = 0;
function reportUnexpected(err) {
  console.warn('予期しないエラー:', err);
  const t = Date.now();
  if (t - lastUnexpectedAt < 3000) return; // 連続表示を抑える
  lastUnexpectedAt = t;
  toast('予期しないエラーが発生しました。手入力と「解く」はそのまま使えます。おかしい場合はページを再読み込みしてください。', {
    type: 'error',
  });
}
window.addEventListener('error', (e) => {
  // 画像などの読み込み失敗(capture でしか来ない)はここに来ない
  if (e && (e.error || e.message)) {
    e.preventDefault();
    reportUnexpected(e.error || e.message);
  }
});
window.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  reportUnexpected(e.reason);
});

// ---- 状態 ----
const app = {
  screen: 'edit',
  solving: false,
  resultInHistory: false,
  /** @type {{puzzle: number[], solution: number[]} | null} */
  lastResult: null,
};

/** @type {Record<string, HTMLElement>} */
const el = {};
/** @type {BoardEditor} */
let editor;
/** @type {BoardView} */
let resultView;
/** @type {SolverClient} */
let solver;

function byId(id) {
  const e = document.getElementById(id);
  if (!e) throw new Error(`#${id} が見つかりません`);
  return e;
}

function isEditableTarget(t) {
  return (
    t instanceof HTMLElement &&
    (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t.isContentEditable)
  );
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !isFinite(ms)) return '-';
  return ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`;
}

// ---- 画面切り替え ----
function showScreen(name, { focus = true } = {}) {
  app.screen = name;
  el.screenEdit.hidden = name !== 'edit';
  el.screenResult.hidden = name !== 'result';
  if (focus) {
    const heading = name === 'edit' ? el.editHeading : el.resultHeading;
    try {
      heading.focus({ preventScroll: true });
    } catch {
      /* 何もしない */
    }
    window.scrollTo(0, 0);
  }
}

function goBackToEdit() {
  if (app.screen !== 'result') return;
  if (app.resultInHistory) {
    app.resultInHistory = false;
    try {
      history.back(); // popstate で edit に戻る
      setTimeout(() => {
        if (app.screen === 'result') showScreen('edit');
      }, 400);
      return;
    } catch {
      /* 下で直接戻す */
    }
  }
  showScreen('edit');
}

// ---- 入力画面のステータス表示 ----
function setEditStatus(message, type = 'info', action = null) {
  const box = el.editStatus;
  box.replaceChildren();
  box.className = `status status-${type}`;
  if (!message) {
    box.className = 'status';
    return;
  }
  const p = document.createElement('p');
  p.textContent = message;
  box.appendChild(p);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = action.label;
    btn.addEventListener('click', action.onClick);
    box.appendChild(btn);
  }
}

/** ステータス表示が画面内(スマホでは数字パッドの上)に見えるようにスクロールする */
function revealEditStatus() {
  try {
    el.editStatus.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch {
    /* 古いブラウザ */
  }
}

function updateEditMeta() {
  let givens = 0;
  for (const v of editor.getGrid()) if (v) givens++;
  el.givensCount.textContent = `ヒント: ${givens}個`;
  el.btnUndo.disabled = !editor.canUndo();
  el.btnRedo.disabled = !editor.canRedo();
}

function conflictMessage(grid) {
  const { details } = findConflicts(grid);
  if (!details.length) return '';
  return `同じ数字が重複しています(赤いマス):${describeConflicts(details)}。`;
}

function onEditorChange(ed) {
  try {
    localStorage.setItem(STORAGE_KEY, gridToText(ed.getGrid()));
  } catch {
    /* プライベートモードなど。保存できなくても動作は続ける */
  }
  updateEditMeta();
  const msg = conflictMessage(ed.getGrid());
  if (msg) setEditStatus(msg, 'error');
  else setEditStatus('');
}

// ---- 解く ----
function misreadHint() {
  return editor.hasLowConfidence()
    ? '読み取りミスの可能性があります。黄色のマスを確認してください。'
    : '入力した数字に間違いがないか確認してください。';
}

function setSolving(on) {
  app.solving = on;
  el.btnSolve.disabled = on;
  el.btnSolve.textContent = on ? '解いています…' : '解く';
  el.btnSolve.setAttribute('aria-busy', on ? 'true' : 'false');
}

async function onSolve() {
  if (app.solving) return;
  const grid = editor.getGrid();

  let check;
  try {
    check = checkGrid(grid);
  } catch (err) {
    setEditStatus(`盤面のデータが不正です:${(err && err.message) || err}`, 'error');
    return;
  }
  if (check.givens === 0) {
    setEditStatus('数字が1つも入力されていません。問題の数字を入力してください。', 'error');
    revealEditStatus();
    return;
  }
  if (!check.ok) {
    setEditStatus(`${conflictMessage(grid)}修正してから「解く」を押してください。`, 'error');
    editor.select(check.conflicts.cells[0], { focus: true });
    revealEditStatus();
    return;
  }

  setSolving(true);
  setEditStatus('解いています…', 'info');
  let res;
  try {
    res = await solver.solve(grid);
  } catch (err) {
    res = { status: 'error', error: (err && err.message) || String(err), solution: null };
  } finally {
    setSolving(false);
  }

  switch (res.status) {
    case 'unique':
      setEditStatus('');
      showResult(grid, res, { warnings: check.warnings });
      break;
    case 'multiple':
      setEditStatus(`答えが複数あります。${misreadHint()}`, 'warning', {
        label: '答えの一例を見る',
        onClick: () =>
          showResult(grid, res, {
            warnings: ['答えが複数あるため、そのうちの1つを表示しています。', ...check.warnings],
          }),
      });
      break;
    case 'none':
      setEditStatus(`この盤面には答えがありません。${misreadHint()}`, 'error');
      break;
    case 'timeout':
    case 'aborted':
      setEditStatus(
        `時間内(${DEFAULT_TIMEOUT_MS / 1000}秒)に解けませんでした。${misreadHint()}`,
        'error'
      );
      break;
    case 'invalid':
      setEditStatus(`${conflictMessage(grid) || '盤面に矛盾があります。'}修正してください。`, 'error');
      break;
    case 'cancelled':
      setEditStatus('');
      break;
    default:
      setEditStatus(`解く処理でエラーが発生しました(${res.error || '不明'})。もう一度お試しください。`, 'error');
  }
  if (res.status !== 'unique' && res.status !== 'cancelled') revealEditStatus();
}

function showResult(puzzle, res, { warnings = [] } = {}) {
  if (!res.solution) return;
  const kinds = puzzle.map((v) => (v ? 'given' : 'solved'));
  resultView.render({ values: res.solution, kinds });
  app.lastResult = { puzzle: puzzle.slice(), solution: res.solution.slice() };

  el.resultNote.replaceChildren();
  el.resultNote.className = warnings.length ? 'status status-warning' : 'status';
  for (const w of warnings) {
    const p = document.createElement('p');
    p.textContent = w;
    el.resultNote.appendChild(p);
  }

  const engine = res.engine === 'worker' ? 'Web Worker' : 'メインスレッド';
  el.resultTiming.textContent = `解く処理: ${formatMs(res.solveMs)}(待ち時間込み ${formatMs(res.totalMs)}、${engine})`;

  showScreen('result');
  try {
    history.pushState({ sudokuScreen: 'result' }, '', location.href);
    app.resultInHistory = true;
  } catch {
    app.resultInHistory = false;
  }
}

// ---- テキスト入出力 ----
/** トーストの「元に戻す」:結果画面にいるときは入力画面に戻ってから戻す */
function undoFromToast() {
  goBackToEdit();
  editor.undo();
}

function loadGrid(grid) {
  goBackToEdit();
  editor.setGrid(grid);
  toast('盤面を読み込みました。', {
    type: 'success',
    action: { label: '元に戻す', onClick: undoFromToast },
  });
}

function loadText(text) {
  const r = parseGridText(text);
  if (!r.ok) {
    toast(`盤面として読み取れませんでした。${r.error}`, { type: 'error' });
    return false;
  }
  loadGrid(r.grid);
  return true;
}

async function onCopyBoard(grid, what) {
  const text = gridToText(grid);
  const ok = await copyText(text);
  if (ok) {
    toast(`${what}を81文字でコピーしました。`, { type: 'success' });
  } else {
    el.textInput.value = text;
    if (app.screen !== 'edit') goBackToEdit();
    el.textInput.focus();
    el.textInput.select();
    toast('自動でコピーできませんでした。テキスト欄から手動でコピーしてください。', { type: 'warning' });
  }
}

async function onPasteButton() {
  const text = await readClipboardText();
  if (text === null) {
    el.textInput.focus();
    toast('ブラウザの制限でクリップボードを読めませんでした。下のテキスト欄に貼り付けて「読み込む」を押してください。', {
      type: 'warning',
    });
    return;
  }
  loadText(text);
}

// ---- 初期化 ----
function restoreSaved() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return;
    const r = parseGridText(saved);
    if (r.ok) editor.setGrid(r.grid, { record: false });
  } catch {
    /* 読めなければ空の盤面で始める */
  }
}

function bindEvents() {
  el.btnSolve.addEventListener('click', () => {
    onSolve().catch(reportUnexpected);
  });
  el.btnUndo.addEventListener('click', () => editor.undo());
  el.btnRedo.addEventListener('click', () => editor.redo());
  el.btnClear.addEventListener('click', () => {
    if (editor.getGrid().some((v) => v)) {
      editor.clearAll();
      toast('全消去しました。', { action: { label: '元に戻す', onClick: undoFromToast } });
    }
    editor.select(0);
  });
  el.btnCopy.addEventListener('click', () => {
    onCopyBoard(editor.getGrid(), '盤面').catch(reportUnexpected);
  });
  el.btnPaste.addEventListener('click', () => {
    onPasteButton().catch(reportUnexpected);
  });
  el.textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (loadText(el.textInput.value)) el.textInput.value = '';
  });

  el.btnBack.addEventListener('click', () => goBackToEdit());
  el.btnCopySolution.addEventListener('click', () => {
    if (app.lastResult) onCopyBoard(app.lastResult.solution, '答え').catch(reportUnexpected);
  });

  window.addEventListener('popstate', (e) => {
    if (app.screen === 'result') {
      app.resultInHistory = false;
      showScreen('edit');
    } else if (e.state && e.state.sudokuScreen === 'result' && app.lastResult) {
      app.resultInHistory = true;
      showScreen('result');
    }
  });

  // キーボードショートカット(入力欄の中ではブラウザ標準の動作に任せる)
  document.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    const key = (e.key || '').toLowerCase();
    if (app.screen === 'edit' && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) editor.redo();
      else editor.undo();
    } else if (app.screen === 'edit' && key === 'y') {
      e.preventDefault();
      editor.redo();
    } else if (app.screen === 'edit' && key === 'enter') {
      e.preventDefault();
      onSolve().catch(reportUnexpected);
    }
  });

  installPasteHandler({
    onText: (text) => loadText(text),
    onImage: () => {
      toast('画像からの読み取りは次の段階(フェーズ2)で対応予定です。今は手入力か81文字のテキストを使ってください。', {
        type: 'info',
      });
    },
    onUnsupported: () => {
      toast('貼り付けたデータには対応していません。画像か、81文字の盤面テキストを貼り付けてください。', {
        type: 'warning',
      });
    },
    onError: reportUnexpected,
  });
}

function init() {
  const ids = {
    bootMessage: 'boot-message',
    screenEdit: 'screen-edit',
    screenResult: 'screen-result',
    editHeading: 'edit-heading',
    resultHeading: 'result-heading',
    editBoard: 'edit-board',
    numpad: 'numpad',
    givensCount: 'givens-count',
    editStatus: 'edit-status',
    btnSolve: 'btn-solve',
    btnUndo: 'btn-undo',
    btnRedo: 'btn-redo',
    btnClear: 'btn-clear',
    btnCopy: 'btn-copy',
    btnPaste: 'btn-paste',
    textForm: 'text-form',
    textInput: 'text-input',
    resultBoard: 'result-board',
    resultNote: 'result-note',
    resultTiming: 'result-timing',
    btnBack: 'btn-back',
    btnCopySolution: 'btn-copy-solution',
  };
  for (const [key, id] of Object.entries(ids)) el[key] = byId(id);

  solver = new SolverClient();
  editor = new BoardEditor({
    boardContainer: el.editBoard,
    numpadContainer: el.numpad,
    onChange: onEditorChange,
  });
  resultView = new BoardView(el.resultBoard, { label: '答えの盤面' });

  restoreSaved();
  bindEvents();
  updateEditMeta();
  onEditorChange(editor);

  el.bootMessage.hidden = true;
  showScreen('edit', { focus: false });
  window.__sudokuBooted = true;
}

try {
  init();
} catch (err) {
  console.warn('初期化に失敗しました:', err);
  window.__sudokuBooted = true;
  const box = document.getElementById('boot-message');
  if (box) {
    box.hidden = false;
    box.className = 'notice notice-error';
    box.textContent = `アプリの初期化に失敗しました(${(err && err.message) || err})。ページを再読み込みしてください。`;
  }
}
