// アプリ全体の状態管理と画面遷移
// 画面: edit(入力・手入力)→ [camera(カメラで撮る)→] review(画像の確認・修正)→ result(答え)
import { BoardEditor } from './input/manual.js';
import { installPasteHandler } from './input/paste.js';
import { installFileInput } from './input/file.js';
import { BoardView } from './render/board.js';
import { renderDebug } from './render/debug.js';
import { SolverClient, DEFAULT_TIMEOUT_MS } from './solver/client.js';
import { checkGrid, findConflicts, describeConflicts } from './solver/validate.js';
import { parseGridText, gridToText } from './solver/format.js';
import { toast } from './ui/toast.js';
import { copyText, readClipboardText } from './ui/clipboard.js';
import { CornerEditor } from './ui/cornerEditor.js';
import { CameraView } from './ui/cameraView.js';
import { cameraSupport, describeCameraError } from './input/camera.js';
import { loadImageFromBlob, releaseCanvas } from './vision/loadImage.js';
import { loadOpenCV, getCvIfReady, getOpenCVStatus, onOpenCVStatus } from './vision/opencv.js';
import { findBoard, readBoard } from './vision/pipeline.js';
import { fullImageCorners } from './vision/geometry.js';
import { loadClassifier, getClassifierIfReady } from './vision/classify.js';
import { buildReadGrid } from './vision/readResult.js';
import { splitGivenUser } from './vision/inkGroups.js';
import { findHint, describeHint } from './solver/hints.js';
import { drawAnswerOverlay, canvasToPng, timestampForFile } from './render/overlay.js';
import { installUpdateCheck } from './ui/update.js';

const STORAGE_KEY = 'sudoku-solver:board:v1';
const READ_MODE_KEY = 'sudoku-solver:read-mode:v1';
const ANSWER_MODE_KEY = 'sudoku-solver:answer-mode:v1';
const DEBUG = (() => {
  try {
    return new URLSearchParams(location.search).get('debug') === '1';
  } catch {
    return false;
  }
})();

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
  // ResizeObserver の通知の取りこぼしはブラウザの無害な通知なので無視する
  if (e && typeof e.message === 'string' && e.message.includes('ResizeObserver loop')) {
    e.preventDefault();
    return;
  }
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
  /** 画面の履歴(ブラウザの履歴と対応させる) */
  stack: ['edit'],
  pos: 0,
  solving: false,
  /**
   * 最後に解いた結果。overlay は画像から読み取ったときの元画像と4隅
   * @type {{puzzle: number[], solution: number[], from: string,
   *   hints: import('./solver/hints.js').Hint[],
   *   overlay: {source: HTMLCanvasElement, corners: number[][], cells: any[]|null} | null} | null}
   */
  lastResult: null,
  /** 画像の確認画面の状態 */
  review: null,
  jobSeq: 0,
};

/** @type {Record<string, HTMLElement>} */
const el = {};
/** @type {BoardEditor} */
let editor;
/** @type {BoardEditor} */
let reviewEditor;
/** @type {BoardView} */
let resultView;
/** @type {SolverClient} */
let solver;
/** @type {CornerEditor} */
let cornerEditor;
/** @type {CameraView} */
let cameraView;
let cameraOpening = false;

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

function errMessage(err) {
  return (err && err.message) || String(err);
}

// ---- 画面遷移(ブラウザの「戻る」にも対応)----
const SCREENS = { edit: 'screenEdit', camera: 'screenCamera', review: 'screenReview', result: 'screenResult' };
const HEADINGS = { edit: 'editHeading', camera: 'cameraHeading', review: 'reviewHeading', result: 'resultHeading' };

function screenAvailable(name) {
  if (name === 'review') return !!app.review;
  if (name === 'result') return !!app.lastResult;
  return name === 'edit' || name === 'camera';
}

function showScreen(name, { focus = true } = {}) {
  if (!screenAvailable(name)) name = 'edit';
  app.screen = name;
  for (const [key, id] of Object.entries(SCREENS)) el[id].hidden = key !== name;
  if (name === 'review' && cornerEditor) cornerEditor.layout();
  // カメラはカメラ画面にいる間だけ動かす(ほかの画面に移ったら必ず止める)
  if (name === 'camera') openCamera();
  else if (cameraView) cameraView.close();
  if (focus) {
    try {
      el[HEADINGS[name]].focus({ preventScroll: true });
    } catch {
      /* 何もしない */
    }
    window.scrollTo(0, 0);
  }
}

/** target の画面へ移る。履歴上で前にあればそこまで戻り、なければ新しく積む */
function navigate(target) {
  let idx = -1;
  for (let i = app.pos; i >= 0; i--) {
    if (app.stack[i] === target) {
      idx = i;
      break;
    }
  }
  if (idx >= 0) {
    const delta = idx - app.pos;
    app.pos = idx;
    if (delta === 0) {
      showScreen(target);
      return;
    }
    try {
      history.go(delta); // popstate で画面を切り替える
      setTimeout(() => {
        if (app.screen !== target && app.stack[app.pos] === target) showScreen(target);
      }, 600);
    } catch {
      showScreen(target);
    }
    return;
  }
  app.stack = app.stack.slice(0, app.pos + 1);
  app.stack.push(target);
  app.pos = app.stack.length - 1;
  try {
    history.pushState({ sudokuPos: app.pos }, '', location.href);
  } catch {
    /* 履歴が使えなくても画面は切り替える */
  }
  showScreen(target);
}

function goBack() {
  if (app.pos > 0) navigate(app.stack[app.pos - 1]);
  else showScreen('edit');
}

function onPopState(e) {
  const pos = e.state && typeof e.state.sudokuPos === 'number' ? e.state.sudokuPos : 0;
  if (pos < app.stack.length) {
    app.pos = pos;
    showScreen(app.stack[pos]);
  } else {
    app.pos = 0;
    showScreen('edit');
  }
}

// ---- ステータス表示 ----
function setStatus(box, message, type = 'info', action = null) {
  box.replaceChildren();
  if (!message) {
    box.className = 'status';
    return;
  }
  box.className = `status status-${type}`;
  const p = document.createElement('p');
  p.textContent = message;
  box.appendChild(p);
  if (action) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = action.label;
    btn.addEventListener('click', () => {
      try {
        action.onClick();
      } catch (err) {
        reportUnexpected(err);
      }
    });
    box.appendChild(btn);
  }
}

/** ステータス表示が画面内(スマホでは数字パッドの上)に見えるようにスクロールする */
function revealStatus(box) {
  try {
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  } catch {
    /* 古いブラウザ */
  }
}

function setBusy(message) {
  if (message) {
    el.busyText.textContent = message;
    el.busy.hidden = false;
  } else {
    el.busy.hidden = true;
  }
}

function conflictMessage(grid) {
  const { details } = findConflicts(grid);
  if (!details.length) return '';
  return `同じ数字が重複しています(赤いマス):${describeConflicts(details)}。`;
}

function countFilled(grid) {
  let n = 0;
  for (const v of grid) if (v) n++;
  return n;
}

// ---- 手入力画面 ----
function onEditorChange(ed) {
  try {
    localStorage.setItem(STORAGE_KEY, gridToText(ed.getGrid()));
  } catch {
    /* プライベートモードなど。保存できなくても動作は続ける */
  }
  el.givensCount.textContent = `ヒント: ${countFilled(ed.getGrid())}個`;
  el.btnUndo.disabled = !ed.canUndo();
  el.btnRedo.disabled = !ed.canRedo();
  setStatus(el.editStatus, conflictMessage(ed.getGrid()), 'error');
}

// ---- 確認画面の盤面 ----
function onReviewEditorChange(ed) {
  const grid = ed.getGrid();
  el.reviewGivens.textContent = `ヒント: ${countFilled(grid)}個`;
  el.btnReviewUndo.disabled = !ed.canUndo();
  el.btnReviewRedo.disabled = !ed.canRedo();
  const conflict = conflictMessage(grid);
  if (conflict) setStatus(el.reviewStatus, conflict, 'error');
  else if (app.review && app.review.reading) setStatus(el.reviewStatus, '数字を読み取っています…', 'info');
  else {
    const notes = [];
    const note = app.review && app.review.classifierNote;
    if (ed.hasLowConfidence()) {
      notes.push(
        `黄色のマス(${ed.low.size}個)は読み取りに自信がありません。画像と見比べて確認してください(正しければそのまま、違えば入力し直すと黄色が消えます)。`
      );
    }
    if (note) notes.push(note);
    if (notes.length) setStatus(el.reviewStatus, notes.join(' '), 'warning');
    else if (app.review && app.review.predictions) {
      setStatus(el.reviewStatus, '読み取りました。画像と見比べて、違うところがあれば直してから「解く」を押してください。', 'info');
    } else setStatus(el.reviewStatus, '');
  }
}

function activeEditor() {
  return app.screen === 'review' ? reviewEditor : editor;
}

// ---- 解く ----
function misreadHint(ed) {
  return ed.hasLowConfidence()
    ? '読み取りミスの可能性があります。黄色のマスを確認してください。'
    : '入力した数字に間違いがないか確認してください。';
}

function setSolving(on) {
  app.solving = on;
  for (const btn of [el.btnSolve, el.btnReviewSolve]) {
    btn.disabled = on;
    btn.textContent = on ? '解いています…' : '解く';
    btn.setAttribute('aria-busy', on ? 'true' : 'false');
  }
}

/** @param {'edit'|'review'} from */
async function solveFrom(from) {
  if (app.solving) return;
  const ed = from === 'review' ? reviewEditor : editor;
  const box = from === 'review' ? el.reviewStatus : el.editStatus;
  const grid = ed.getGrid();

  let check;
  try {
    check = checkGrid(grid);
  } catch (err) {
    setStatus(box, `盤面のデータが不正です:${errMessage(err)}`, 'error');
    return;
  }
  if (check.givens === 0) {
    setStatus(box, '数字が1つも入力されていません。問題の数字を入力してください。', 'error');
    revealStatus(box);
    return;
  }
  if (!check.ok) {
    setStatus(box, `${conflictMessage(grid)}修正してから「解く」を押してください。`, 'error');
    ed.select(check.conflicts.cells[0], { focus: true });
    revealStatus(box);
    return;
  }

  setSolving(true);
  setStatus(box, '解いています…', 'info');
  let res;
  try {
    res = await solver.solve(grid);
  } catch (err) {
    res = { status: 'error', error: errMessage(err), solution: null };
  } finally {
    setSolving(false);
  }

  switch (res.status) {
    case 'unique':
      setStatus(box, '');
      showResult(grid, res, { warnings: check.warnings, from });
      break;
    case 'multiple':
      setStatus(box, `答えが複数あります。${misreadHint(ed)}`, 'warning', {
        label: '答えの一例を見る',
        onClick: () =>
          showResult(grid, res, {
            warnings: ['答えが複数あるため、そのうちの1つを表示しています。', ...check.warnings],
            from,
          }),
      });
      break;
    case 'none':
      setStatus(box, `この盤面には答えがありません。${misreadHint(ed)}`, 'error');
      break;
    case 'timeout':
    case 'aborted':
      setStatus(box, `時間内(${DEFAULT_TIMEOUT_MS / 1000}秒)に解けませんでした。${misreadHint(ed)}`, 'error');
      break;
    case 'invalid':
      setStatus(box, `${conflictMessage(grid) || '盤面に矛盾があります。'}修正してください。`, 'error');
      break;
    case 'cancelled':
      setStatus(box, '');
      break;
    default:
      setStatus(box, `解く処理でエラーが発生しました(${res.error || '不明'})。もう一度お試しください。`, 'error');
  }
  if (res.status !== 'unique' && res.status !== 'cancelled') revealStatus(box);
}

function showResult(puzzle, res, { warnings = [], from = 'edit' } = {}) {
  if (!res.solution) return;
  const review = from === 'review' ? app.review : null;
  const overlay =
    review && review.image && review.corners
      ? { source: review.image.canvas, corners: review.corners.map((p) => p.slice()), cells: review.read ? review.read.cells : null }
      : null;
  app.lastResult = { puzzle: puzzle.slice(), solution: res.solution.slice(), from, hints: [], overlay };
  renderAnswer();

  el.resultNote.replaceChildren();
  el.resultNote.className = warnings.length ? 'status status-warning' : 'status';
  for (const w of warnings) {
    const p = document.createElement('p');
    p.textContent = w;
    el.resultNote.appendChild(p);
  }

  const engine = res.engine === 'worker' ? 'Web Worker' : 'メインスレッド';
  const parts = [];
  if (from === 'review' && app.review && typeof app.review.recognizeMs === 'number') {
    parts.push(`認識: ${formatMs(app.review.recognizeMs)}`);
  }
  parts.push(`解く処理: ${formatMs(res.solveMs)}(待ち時間込み ${formatMs(res.totalMs)}、${engine})`);
  el.resultTiming.textContent = parts.join(' / ');
  el.btnBack.textContent = from === 'review' ? '← 読み取り結果に戻る' : '← 戻って修正';

  navigate('result');
}

// ---- 答えの表示(全部表示 / ヒント1マスずつ)と、元画像への重ね表示 ----
function getAnswerMode() {
  return el.answerModeHint.checked ? 'hint' : 'all';
}

/** 今表示している盤面(ヒントモードでは、問題 + 表示したヒント) */
function shownGrid(result) {
  if (getAnswerMode() === 'all') return result.solution.slice();
  const grid = result.puzzle.slice();
  for (const h of result.hints) grid[h.index] = h.digit;
  return grid;
}

function renderAnswer() {
  const result = app.lastResult;
  if (!result) return;
  const hintMode = getAnswerMode() === 'hint';
  const values = shownGrid(result);
  const kinds = values.map((v, i) => (result.puzzle[i] ? 'given' : v ? 'solved' : ''));
  const last = hintMode && result.hints.length ? result.hints[result.hints.length - 1] : null;
  resultView.render({
    values,
    kinds,
    hintTarget: last ? last.index : -1,
    hintArea: last ? new Set(last.area) : undefined,
  });

  el.hintPanel.hidden = !hintMode;
  if (hintMode) {
    const total = result.puzzle.filter((v) => !v).length;
    const remaining = values.filter((v) => !v).length;
    el.btnHintPrev.disabled = result.hints.length === 0;
    el.btnHintNext.disabled = remaining === 0;
    el.hintCount.textContent = `表示したマス: ${total - remaining} / ${total}`;
    let text;
    if (last) text = describeHint(last);
    else text = '「次のヒント」を押すと、次に埋められるマスを1つずつ表示します。';
    if (remaining === 0) text += ' すべてのマスを表示しました。';
    el.hintText.textContent = text;
    el.hintText.classList.toggle('hint-guess', !!last && last.technique === 'answer');
  }
  renderOverlay();
}

function onAnswerModeChange() {
  try {
    localStorage.setItem(ANSWER_MODE_KEY, getAnswerMode());
  } catch {
    /* 保存できなくても続ける */
  }
  renderAnswer();
}

function onNextHint() {
  const result = app.lastResult;
  if (!result) return;
  const hint = findHint(shownGrid(result), result.solution);
  if (!hint) {
    renderAnswer();
    return;
  }
  result.hints.push(hint);
  renderAnswer();
}

function onPrevHint() {
  const result = app.lastResult;
  if (!result || !result.hints.length) return;
  result.hints.pop();
  renderAnswer();
}

/** 元の画像に答えを重ねて描く(画像から読み取ったときだけ) */
function renderOverlay() {
  const result = app.lastResult;
  const ov = result && result.overlay;
  el.screenResult.classList.toggle('has-overlay', !!ov);
  el.overlayBox.hidden = !ov;
  if (!ov) {
    // 使わない大きな canvas のメモリを手放す
    el.overlayCanvas.width = 0;
    el.overlayCanvas.height = 0;
    return;
  }
  const shown = shownGrid(result);
  try {
    drawAnswerOverlay(el.overlayCanvas, {
      source: ov.source,
      corners: ov.corners,
      puzzle: result.puzzle,
      solution: result.solution,
      show: (i) => !!shown[i],
      cells: ov.cells,
    });
    el.btnSaveOverlay.disabled = false;
    setStatus(el.overlayStatus, '');
  } catch (err) {
    console.warn('答えを画像に重ねられませんでした:', err);
    el.btnSaveOverlay.disabled = true;
    setStatus(el.overlayStatus, `答えを画像に重ねられませんでした(${errMessage(err)})。上の盤面の答えをご覧ください。`, 'warning');
  }
}

async function onSaveOverlay() {
  const result = app.lastResult;
  if (!result || !result.overlay) return;
  el.btnSaveOverlay.disabled = true;
  try {
    const blob = await canvasToPng(el.overlayCanvas);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sudoku-${getAnswerMode() === 'hint' ? 'hint' : 'answer'}-${timestampForFile()}.png`;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    // すぐに解放すると保存が始まらないブラウザがあるので、少し待つ
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    toast('画像を保存しました(ブラウザのダウンロード先に保存されます)。', { type: 'success' });
  } catch (err) {
    toast(`画像を保存できませんでした(${errMessage(err)})。`, { type: 'error' });
  } finally {
    el.btnSaveOverlay.disabled = false;
  }
}

// ---- 画像の読み込みと認識 ----
function showImageError(message) {
  if (app.screen !== 'edit') navigate('edit');
  setStatus(el.imageStatus, message, 'error', {
    label: '手入力で入力する',
    onClick: () => {
      setStatus(el.imageStatus, '');
      editor.focus();
    },
  });
  toast(message, { type: 'error' });
}

function disposeReview() {
  const r = app.review;
  if (!r) return;
  app.review = null;
  // 結果画面の重ね表示がこの画像を使っていれば、使わないようにする
  if (app.lastResult && app.lastResult.overlay && r.image && app.lastResult.overlay.source === r.image.canvas) {
    app.lastResult.overlay = null;
    renderOverlay();
  }
  if (r.image) releaseCanvas(r.image.canvas);
  cornerEditor.clear();
}

async function handleImageBlob(blob) {
  const job = ++app.jobSeq;
  setStatus(el.imageStatus, '');
  setBusy('画像を読み込んでいます…');
  let image;
  try {
    image = await loadImageFromBlob(blob);
  } catch (err) {
    if (job === app.jobSeq) {
      setBusy(null);
      showImageError(errMessage(err));
    }
    return;
  }
  if (job !== app.jobSeq) {
    releaseCanvas(image.canvas);
    return;
  }

  disposeReview();
  loadClassifier(); // 分類器の準備も並行して進める(reject しない)
  const review = {
    image,
    detection: null,
    corners: null,
    read: null,
    userAdjusted: false,
    recognizeMs: null,
    /** 分類の結果(マスごと) */
    predictions: null,
    /** 問題の数字と記入した数字の区別 */
    groups: null,
    classifierNote: '',
    reading: false,
    readSeq: 0,
  };
  app.review = review;
  setBusy(null);

  cornerEditor.setImage(image);
  const initial = fullImageCorners(image.width, image.height);
  cornerEditor.setCorners(initial);
  reviewEditor.reset(new Array(81).fill(0));
  setStatus(el.reviewStatus, '');
  el.debugPanel.replaceChildren();
  navigate('review');

  // 盤面の検出(OpenCV の読み込みを待つ)
  let cv = getCvIfReady();
  if (!cv && getOpenCVStatus() !== 'failed') {
    setStatus(el.reviewDetectStatus, '画像認識の準備中です…(初回は読み込みに数十秒かかることがあります。その間に4隅を手で合わせることもできます)', 'info');
    try {
      cv = await loadOpenCV();
    } catch {
      cv = null;
    }
  }
  if (job !== app.jobSeq || app.review !== review) return;
  if (review.userAdjusted) {
    // 待っている間に手で合わせた場合は、それを優先する
    setStatus(el.reviewDetectStatus, cv ? '画像認識の準備ができました。自動で合わせたいときは「自動検出をやり直す」を押してください。' : '', 'info');
    return;
  }
  runDetection(cv);
}

/** 盤面を自動検出して4隅を合わせ、読み取る */
function runDetection(cv) {
  const review = app.review;
  if (!review) return;
  const det = findBoard(cv, review.image, { debug: DEBUG });
  review.detection = det;
  cornerEditor.setCorners(det.corners);
  const messages = {
    contour: ['盤面を検出しました。緑の枠がずれていたら、角の丸をドラッグして合わせてください。', 'success'],
    lines: ['盤面を検出しました(格子線から推定)。緑の枠がずれていたら、角の丸をドラッグして合わせてください。', 'success'],
    none: ['盤面の枠を自動で見つけられませんでした。画像全体を仮の枠にしています。角の丸をドラッグして、盤面の四隅に合わせてください。', 'warning'],
    unavailable: ['画像認識ライブラリを読み込めなかったため、自動検出はできません。角の丸をドラッグして、盤面の四隅に合わせてください。', 'warning'],
    error: ['盤面の検出中にエラーが発生しました。角の丸をドラッグして、盤面の四隅に合わせてください。', 'warning'],
  };
  const [msg, type] = messages[det.method] || messages.none;
  setStatus(el.reviewDetectStatus, msg, type);
  readWithCorners(det.corners, { initial: true }).catch(reportUnexpected);
}

/** 4隅から盤面を読み取って、確認用の盤面に反映する(マスの切り出し → 数字の分類) */
async function readWithCorners(corners, { initial = false } = {}) {
  const review = app.review;
  if (!review) return;
  const seq = ++review.readSeq;
  let read;
  try {
    read = readBoard(getCvIfReady(), review.image, corners);
  } catch (err) {
    setStatus(el.reviewDetectStatus, `読み取りに失敗しました(${errMessage(err)})。4隅の位置を確認してください。`, 'error');
    return;
  }
  review.corners = corners;
  review.read = read;
  review.predictions = null;
  review.groups = null;
  drawWarpPreview(read.warped);

  // 分類器の準備を待つ(初回は TensorFlow.js とモデルの読み込みがある)
  let classifier = getClassifierIfReady();
  if (!classifier) {
    review.reading = true;
    onReviewEditorChange(reviewEditor);
    classifier = await loadClassifier();
  }
  if (app.review !== review || review.readSeq !== seq) return; // 新しい読み取りが始まった
  review.classifierNote = classifier.note || '';
  const t0 = performance.now();
  let predictions;
  try {
    predictions = await classifier.predict(read.cells.map((c) => (c.empty ? null : c.tensor)));
  } catch (err) {
    console.warn('数字の分類に失敗しました:', err);
    predictions = read.cells.map((c) => (c.empty ? { digit: 0, confidence: 1 } : { digit: 0, confidence: 0 }));
    review.classifierNote = `数字の分類でエラーが発生しました(${errMessage(err)})。黄色のマスに数字を入力してください。`;
  }
  if (app.review !== review || review.readSeq !== seq) return;
  const classifyMs = performance.now() - t0;
  review.reading = false;
  review.predictions = predictions;
  try {
    review.groups = splitGivenUser(read.cells.filter((c, i) => !c.empty && predictions[i].digit > 0));
  } catch (err) {
    console.warn('問題の数字と記入した数字の区別に失敗しました:', err);
    review.groups = null;
  }
  review.recognizeMs = (review.detection ? review.detection.ms : 0) + read.ms + classifyMs;
  review.classifyMs = classifyMs;
  applyReadResult(review, { initial });
}

function getReadMode() {
  return el.readModeAll.checked ? 'all' : 'givens';
}

/** 分類結果と「読み取る数字」の設定から、確認用の盤面を作る */
function applyReadResult(review, { initial = false } = {}) {
  const { read, predictions, groups } = review;
  if (!read || !predictions) return;
  const { values, low, excluded } = buildReadGrid({ cells: read.cells, predictions, groups, mode: getReadMode() });
  if (initial) reviewEditor.reset(values, { lowConfidence: low });
  else reviewEditor.setGrid(values, { lowConfidence: low });
  renderReadModeNote(review, excluded);
  onReviewEditorChange(reviewEditor);

  if (DEBUG) {
    renderDebug(el.debugPanel, {
      image: review.image,
      detection: review.detection,
      corners: review.corners,
      read,
      predictions,
      groups,
    });
  }
}

function renderReadModeNote(review, excluded) {
  const g = review.groups;
  let text = '';
  if (!g || g.method === 'none') {
    text = '問題の数字と記入した数字を色や太さで区別できなかったため、すべての数字を読み取っています。';
  } else {
    const how = g.method === 'color' ? '色' : '線の太さ';
    text =
      getReadMode() === 'givens'
        ? `${how}の違いから、記入した数字と判断した ${excluded} 個を除いています。`
        : `${how}の違いから、記入した数字が ${g.user.size} 個あると判断しました(すべて読み取っています)。`;
    if (g.uncertain.size && getReadMode() === 'givens') {
      text += `どちらか判断できなかった ${g.uncertain.size} 個は黄色で表示しています。`;
    }
  }
  el.readModeNote.textContent = text;
}

function onReadModeChange() {
  try {
    localStorage.setItem(READ_MODE_KEY, getReadMode());
  } catch {
    /* 保存できなくても続ける */
  }
  if (app.review && app.review.predictions) applyReadResult(app.review);
}

function drawWarpPreview(warped) {
  try {
    const c = el.warpPreview;
    c.width = warped.width;
    c.height = warped.height;
    const ctx = c.getContext('2d');
    const id = warped instanceof ImageData ? warped : new ImageData(warped.data, warped.width, warped.height);
    ctx.putImageData(id, 0, 0);
  } catch {
    /* プレビューが描けなくても続行 */
  }
}

// ---- カメラ ----
/** 端末のカメラアプリで撮る(<input capture>)。利用者の操作の中で呼ぶこと */
function openNativeCamera() {
  try {
    el.cameraInput.click();
  } catch (err) {
    reportUnexpected(err);
  }
}

function onCameraButton() {
  const support = cameraSupport();
  if (!support.ok) {
    // ページ内でカメラを使えないときは、端末のカメラアプリに切り替える
    setStatus(el.imageStatus, `${describeCameraError(support.reason)}代わりに端末のカメラアプリで撮影します。`, 'warning');
    openNativeCamera();
    return;
  }
  setStatus(el.imageStatus, '');
  navigate('camera');
}

async function openCamera() {
  if (!cameraView || cameraView.active || cameraOpening) return;
  cameraOpening = true;
  setStatus(el.cameraStatus, '');
  el.screenCamera.classList.remove('camera-failed');
  try {
    await cameraView.open();
    // 起動を待つ間にほかの画面へ移ったら止める
    if (app.screen !== 'camera' || document.hidden) cameraView.close();
  } catch (err) {
    cameraView.close();
    if (app.screen === 'camera') {
      el.screenCamera.classList.add('camera-failed');
      setStatus(el.cameraStatus, `${describeCameraError(err)}下のボタンから、端末のカメラアプリで撮影することもできます。`, 'error', {
        label: '端末のカメラアプリで撮る',
        onClick: openNativeCamera,
      });
    }
  } finally {
    cameraOpening = false;
  }
}

// ---- OpenCV の状態表示 ----
function renderCvStatus(status) {
  const box = el.cvStatus;
  box.replaceChildren();
  box.className = `cv-status cv-${status}`;
  const span = document.createElement('span');
  const texts = {
    idle: '画像認識の準備をしています…',
    loading: '画像認識を準備中です…(手入力はすぐに使えます)',
    ready: '画像から読み取る準備ができました。',
    failed: '画像認識ライブラリを読み込めませんでした。画像は読み込めますが、盤面の4隅は手で合わせる必要があります。',
  };
  span.textContent = texts[status] || '';
  box.appendChild(span);
  if (status === 'failed') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-small';
    btn.textContent = '再試行';
    btn.addEventListener('click', () => loadOpenCV().catch(() => {}));
    box.appendChild(btn);
  }
}

// ---- テキスト入出力 ----
/** トーストの「元に戻す」:入力画面に戻ってから戻す */
function undoFromToast() {
  if (app.screen !== 'edit') navigate('edit');
  editor.undo();
}

function loadGrid(grid) {
  if (app.screen !== 'edit') navigate('edit');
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
    if (app.screen !== 'edit') navigate('edit');
    el.textInput.value = text;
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

function onClick(btn, fn) {
  btn.addEventListener('click', () => {
    try {
      const r = fn();
      if (r && typeof r.catch === 'function') r.catch(reportUnexpected);
    } catch (err) {
      reportUnexpected(err);
    }
  });
}

function bindEvents() {
  // 手入力画面
  onClick(el.btnSolve, () => solveFrom('edit'));
  onClick(el.btnUndo, () => editor.undo());
  onClick(el.btnRedo, () => editor.redo());
  onClick(el.btnClear, () => {
    if (editor.getGrid().some((v) => v)) {
      editor.clearAll();
      toast('全消去しました。', { action: { label: '元に戻す', onClick: undoFromToast } });
    }
    editor.select(0);
  });
  onClick(el.btnCopy, () => onCopyBoard(editor.getGrid(), '盤面'));
  onClick(el.btnPaste, () => onPasteButton());
  el.textForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (loadText(el.textInput.value)) el.textInput.value = '';
  });
  onClick(el.btnPickImage, () => el.fileInput.click());
  onClick(el.btnCamera, () => onCameraButton());
  onClick(el.btnCameraBack, () => goBack());
  onClick(el.btnCameraRetry, () => openCamera());

  // 確認画面
  onClick(el.btnReviewBack, () => goBack());
  onClick(el.btnReviewSolve, () => solveFrom('review'));
  onClick(el.btnReviewUndo, () => reviewEditor.undo());
  onClick(el.btnReviewRedo, () => reviewEditor.redo());
  onClick(el.btnReviewClear, () => {
    if (reviewEditor.getGrid().some((v) => v) || reviewEditor.hasLowConfidence()) {
      reviewEditor.clearAll();
      toast('全消去しました。', { action: { label: '元に戻す', onClick: () => reviewEditor.undo() } });
    }
  });
  onClick(el.btnRedetect, async () => {
    if (!app.review) return;
    let cv = getCvIfReady();
    if (!cv) {
      setStatus(el.reviewDetectStatus, '画像認識の準備中です…', 'info');
      try {
        cv = await loadOpenCV();
      } catch {
        cv = null;
      }
    }
    if (app.review) {
      app.review.userAdjusted = false;
      runDetection(cv);
    }
  });
  onClick(el.btnFullImage, () => {
    if (!app.review) return;
    const c = fullImageCorners(app.review.image.width, app.review.image.height);
    app.review.userAdjusted = true;
    cornerEditor.setCorners(c);
    readWithCorners(c).catch(reportUnexpected);
  });

  for (const r of [el.readModeGivens, el.readModeAll]) {
    r.addEventListener('change', () => {
      try {
        onReadModeChange();
      } catch (err) {
        reportUnexpected(err);
      }
    });
  }

  // 結果画面
  onClick(el.btnBack, () => goBack());
  onClick(el.btnCopySolution, () => {
    if (app.lastResult) return onCopyBoard(app.lastResult.solution, '答え');
    return undefined;
  });
  onClick(el.btnHintNext, () => onNextHint());
  onClick(el.btnHintPrev, () => onPrevHint());
  onClick(el.btnSaveOverlay, () => onSaveOverlay());
  for (const r of [el.answerModeAll, el.answerModeHint]) {
    r.addEventListener('change', () => {
      try {
        onAnswerModeChange();
      } catch (err) {
        reportUnexpected(err);
      }
    });
  }

  window.addEventListener('popstate', onPopState);

  // キーボードショートカット(入力欄の中ではブラウザ標準の動作に任せる)
  document.addEventListener('keydown', (e) => {
    if (isEditableTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || e.altKey) return;
    if (app.screen !== 'edit' && app.screen !== 'review') return;
    const ed = activeEditor();
    const key = (e.key || '').toLowerCase();
    if (key === 'z') {
      e.preventDefault();
      if (e.shiftKey) ed.redo();
      else ed.undo();
    } else if (key === 'y') {
      e.preventDefault();
      ed.redo();
    } else if (key === 'enter') {
      e.preventDefault();
      solveFrom(app.screen === 'review' ? 'review' : 'edit').catch(reportUnexpected);
    }
  });

  const onImage = (file) => {
    handleImageBlob(file).catch((err) => {
      setBusy(null);
      showImageError(`画像の処理中にエラーが発生しました(${errMessage(err)})。`);
    });
  };
  const onUnsupported = () => {
    toast('対応していないデータです。画像(PNG・JPEGなど)か、81文字の盤面テキストを使ってください。', {
      type: 'warning',
    });
  };

  el.cameraInput.addEventListener('change', () => {
    const file = el.cameraInput.files && el.cameraInput.files[0];
    el.cameraInput.value = '';
    if (file) onImage(file);
  });
  // タブが隠れたらカメラを止め、戻ってきたら(カメラ画面なら)再開する
  document.addEventListener('visibilitychange', () => {
    if (!cameraView) return;
    if (document.hidden) cameraView.close();
    else if (app.screen === 'camera') openCamera();
  });
  window.addEventListener('pagehide', () => {
    if (cameraView) cameraView.close();
  });

  installPasteHandler({
    onText: (text) => loadText(text),
    onImage,
    onUnsupported,
    onError: reportUnexpected,
  });
  installFileInput({
    fileInput: el.fileInput,
    onFile: onImage,
    onText: (text) => loadText(text),
    onUnsupported,
    onDragState: (on) => {
      el.dropOverlay.hidden = !on;
    },
    onError: reportUnexpected,
  });

  onOpenCVStatus((status) => {
    renderCvStatus(status);
    // OpenCV の読み込みが終わったら、数字の分類器も裏で用意しておく
    if (status === 'ready') loadClassifier();
  });
}

function init() {
  const ids = {
    bootMessage: 'boot-message',
    screenEdit: 'screen-edit',
    screenReview: 'screen-review',
    screenResult: 'screen-result',
    editHeading: 'edit-heading',
    reviewHeading: 'review-heading',
    resultHeading: 'result-heading',
    // 手入力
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
    // 画像
    btnPickImage: 'btn-pick-image',
    btnCamera: 'btn-camera',
    cameraInput: 'camera-input',
    // カメラ
    screenCamera: 'screen-camera',
    cameraHeading: 'camera-heading',
    btnCameraBack: 'btn-camera-back',
    cameraVideo: 'camera-video',
    cameraOverlay: 'camera-overlay',
    cameraHint: 'camera-hint',
    cameraStatus: 'camera-status',
    btnShutter: 'btn-shutter',
    btnCameraRetry: 'btn-camera-retry',
    fileInput: 'file-input',
    cvStatus: 'cv-status',
    imageStatus: 'image-status',
    dropOverlay: 'drop-overlay',
    busy: 'busy',
    busyText: 'busy-text',
    // 確認画面
    cornerEditor: 'corner-editor',
    reviewDetectStatus: 'review-detect-status',
    btnRedetect: 'btn-redetect',
    btnFullImage: 'btn-full-image',
    warpPreview: 'warp-preview',
    reviewBoard: 'review-board',
    reviewNumpad: 'review-numpad',
    reviewGivens: 'review-givens',
    reviewStatus: 'review-status',
    btnReviewSolve: 'btn-review-solve',
    btnReviewBack: 'btn-review-back',
    btnReviewUndo: 'btn-review-undo',
    btnReviewRedo: 'btn-review-redo',
    btnReviewClear: 'btn-review-clear',
    debugPanel: 'debug-panel',
    readModeGivens: 'read-mode-givens',
    readModeAll: 'read-mode-all',
    readModeNote: 'read-mode-note',
    // 結果
    resultBoard: 'result-board',
    resultNote: 'result-note',
    resultTiming: 'result-timing',
    btnBack: 'btn-back',
    btnCopySolution: 'btn-copy-solution',
    answerModeAll: 'answer-mode-all',
    answerModeHint: 'answer-mode-hint',
    hintPanel: 'hint-panel',
    hintText: 'hint-text',
    hintCount: 'hint-count',
    btnHintNext: 'btn-hint-next',
    btnHintPrev: 'btn-hint-prev',
    overlayBox: 'overlay-box',
    overlayCanvas: 'overlay-canvas',
    overlayStatus: 'overlay-status',
    btnSaveOverlay: 'btn-save-overlay',
  };
  for (const [key, id] of Object.entries(ids)) el[key] = byId(id);

  solver = new SolverClient();
  editor = new BoardEditor({
    boardContainer: el.editBoard,
    numpadContainer: el.numpad,
    onChange: onEditorChange,
  });
  reviewEditor = new BoardEditor({
    boardContainer: el.reviewBoard,
    numpadContainer: el.reviewNumpad,
    label: '読み取った盤面(修正できます)',
    onChange: onReviewEditorChange,
  });
  resultView = new BoardView(el.resultBoard, { label: '答えの盤面' });
  cornerEditor = new CornerEditor(el.cornerEditor, {
    // 横向きで高さの小さい画面(スマホの横向き)では、画像を2列の片側に大きめに出す
    maxHeight: () => {
      const h = window.innerHeight || 600;
      const landscapeShort = window.innerWidth > h && h < 560;
      return Math.max(200, Math.min(h * (landscapeShort ? 0.8 : 0.6), 640));
    },
    onCommit: (corners) => {
      if (!app.review) return;
      app.review.userAdjusted = true;
      readWithCorners(corners).catch(reportUnexpected);
    },
    onInvalid: () =>
      setStatus(el.reviewDetectStatus, '4隅が四角形になっていません。角の丸を盤面の四隅に合わせてください。', 'error'),
  });

  cameraView = new CameraView({
    video: el.cameraVideo,
    overlay: el.cameraOverlay,
    hint: el.cameraHint,
    shutter: el.btnShutter,
    getCv: getCvIfReady,
    findBoard: (cv, image) => findBoard(cv, image),
    onCapture: (blob) => {
      handleImageBlob(blob).catch((err) => {
        setBusy(null);
        showImageError(`画像の処理中にエラーが発生しました(${errMessage(err)})。`);
      });
    },
    onCaptureError: (err) => setStatus(el.cameraStatus, `撮影できませんでした(${errMessage(err)})。もう一度お試しください。`, 'error'),
  });

  el.debugPanel.hidden = !DEBUG;
  try {
    if (localStorage.getItem(READ_MODE_KEY) === 'all') el.readModeAll.checked = true;
    if (localStorage.getItem(ANSWER_MODE_KEY) === 'hint') el.answerModeHint.checked = true;
  } catch {
    /* 既定のまま */
  }
  restoreSaved();
  bindEvents();
  onEditorChange(editor);
  onReviewEditorChange(reviewEditor);
  renderCvStatus(getOpenCVStatus());

  try {
    history.replaceState({ sudokuPos: 0 }, '', location.href);
  } catch {
    /* 何もしない */
  }
  el.bootMessage.hidden = true;
  showScreen('edit', { focus: false });
  window.__sudokuBooted = true;

  // 新しいバージョンの公開や、古いファイルの混在を知らせる(失敗してもアプリは止めない)
  try {
    installUpdateCheck({
      banner: byId('update-banner'),
      text: byId('update-text'),
      updateButton: byId('btn-update'),
      closeButton: byId('btn-update-close'),
    });
  } catch (err) {
    console.warn('更新の確認を準備できませんでした:', err);
  }

  // 画像認識ライブラリは裏で読み込んでおく(失敗しても手入力はそのまま使える)
  setTimeout(() => {
    loadOpenCV().catch(() => {});
  }, 300);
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
    box.textContent = `アプリの初期化に失敗しました(${errMessage(err)})。ページを再読み込みしてください。`;
  }
}
