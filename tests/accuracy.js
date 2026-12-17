// 読み取り精度の確認ページ(tests/accuracy.html)
// - 合成画像(tests/synth.js)
// - tests/images/manifest.json に書いた実際の画像
// - その場でドロップした画像と正解テキスト
import { parseGridText } from '../js/solver/format.js';
import { makeScenario, SCENARIOS } from './synth.js';
import { recognizeBlob, compareGrid, describeErrors, resultFigure } from './recognize.js';

const $ = (id) => document.getElementById(id);
const rows = [];

function td(text, cls) {
  const e = document.createElement('td');
  e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

function addRow(name, note, res, checks) {
  const tr = document.createElement('tr');
  tr.appendChild(td(name));
  tr.appendChild(td(res ? `${res.det.method}` : '-'));
  let silent = 0;
  let flagged = 0;
  let correct = 0;
  let cells = 0;
  let exact = 0;
  const texts = [];
  for (const c of checks) {
    silent += c.cmp.silent.length;
    flagged += c.cmp.flagged.length;
    correct += c.cmp.cellsCorrect;
    cells += 81;
    if (!c.cmp.silent.length && !c.cmp.flagged.length) exact++;
    if (c.cmp.silent.length) texts.push(`[${c.label}] ${describeErrors(c.cmp.silent)}`);
    if (c.cmp.flagged.length) texts.push(`[${c.label} 要確認] ${describeErrors(c.cmp.flagged)}`);
  }
  tr.appendChild(td(checks.map((c) => `${c.label}: ${!c.cmp.silent.length && !c.cmp.flagged.length ? '一致' : '不一致'}`).join(' / '), exact === checks.length ? 'good' : 'bad'));
  tr.appendChild(td(String(silent), silent ? 'bad' : 'good'));
  tr.appendChild(td(String(flagged), flagged ? 'warn' : ''));
  tr.appendChild(td(res ? String(res.low.length) : '-'));
  tr.appendChild(td(res && res.groups ? res.groups.method : '-'));
  tr.appendChild(td(res ? `${res.totalMs.toFixed(0)} ms` : '-'));
  tr.appendChild(td([note, ...texts].filter(Boolean).join(' / ')));
  $('rows').appendChild(tr);
  rows.push({ silent, flagged, correct, cells, exact, boards: checks.length });
  renderSummary();
}

function renderSummary() {
  const t = rows.reduce(
    (a, r) => ({
      silent: a.silent + r.silent,
      flagged: a.flagged + r.flagged,
      correct: a.correct + r.correct,
      cells: a.cells + r.cells,
      exact: a.exact + r.exact,
      boards: a.boards + r.boards,
    }),
    { silent: 0, flagged: 0, correct: 0, cells: 0, exact: 0, boards: 0 }
  );
  if (!t.boards) return;
  $('summary').textContent =
    `盤面の完全一致: ${t.exact}/${t.boards}(${((t.exact / t.boards) * 100).toFixed(1)}%) / ` +
    `マスの正解率: ${((t.correct / t.cells) * 100).toFixed(2)}% / ` +
    `黄色にならなかった間違い: ${t.silent} 件 / 黄色になった間違い: ${t.flagged} 件`;
}

function addError(name, err) {
  const tr = document.createElement('tr');
  tr.appendChild(td(name));
  const e = td(`エラー: ${(err && err.message) || err}`, 'bad');
  e.colSpan = 8;
  tr.appendChild(e);
  $('rows').appendChild(tr);
}

/**
 * 1枚を読んで正解と比べる
 * @param {string} name
 * @param {Blob} blob
 * @param {{givens?: number[]|null, all?: number[]|null, note?: string, corners?: number[][]|null}} truth
 */
async function measure(name, blob, truth) {
  try {
    const checks = [];
    let shown = null;
    for (const [mode, expected, label] of [
      ['givens', truth.givens, '問題だけ'],
      ['all', truth.all, 'すべて'],
    ]) {
      if (!expected) continue;
      const res = await recognizeBlob(blob, { mode, corners: truth.corners || null });
      const cmp = compareGrid(res.values, res.low, expected);
      checks.push({ label, cmp });
      if (!shown) shown = { res, expected, cmp };
    }
    if (!shown) {
      addError(name, new Error('正解がありません'));
      return;
    }
    addRow(name, truth.note || '', shown.res, checks);
    $('figures').appendChild(
      resultFigure(shown.res, shown.expected, `${name}: 間違い ${shown.cmp.silent.length} / 要確認の間違い ${shown.cmp.flagged.length} / 黄色 ${shown.res.low.length}`)
    );
  } catch (err) {
    addError(name, err);
  }
}

function parseAnswer(text, what) {
  if (!text) return null;
  const r = parseGridText(text);
  if (!r.ok) throw new Error(`${what}の正解が読めません: ${r.error}`);
  return r.grid;
}

async function runSynthetic() {
  $('btn-synth').disabled = true;
  for (const name of SCENARIOS) {
    const sc = await makeScenario(name);
    await measure(`合成: ${name}`, sc.blob, {
      givens: sc.digits.map((d, i) => (sc.kinds[i] === 'given' ? d : 0)),
      all: sc.digits,
    });
  }
  $('btn-synth').disabled = false;
}

async function runManifest() {
  const status = $('manifest-status');
  let list;
  try {
    const res = await fetch('images/manifest.json', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    list = await res.json();
    if (!Array.isArray(list)) throw new Error('配列ではありません');
  } catch (err) {
    status.textContent = `tests/images/manifest.json を読めませんでした(${err.message})。画像を置いたら tests/images/README.md の形式で一覧を作ってください。`;
    return;
  }
  status.textContent = `${list.length} 枚を読み取っています…`;
  for (const item of list) {
    try {
      const res = await fetch(`images/${encodeURIComponent(item.file)}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`画像を読めません(HTTP ${res.status})`);
      const blob = await res.blob();
      await measure(item.file, blob, {
        givens: parseAnswer(item.givens, '問題の数字'),
        all: parseAnswer(item.all, 'すべての数字'),
        note: item.note,
        corners: item.corners || null,
      });
    } catch (err) {
      addError(item.file, err);
    }
  }
  status.textContent = `${list.length} 枚を読み取りました。`;
}

/** ドロップされたファイル:画像と、同じ名前の .txt(1行目 = 問題の数字、2行目 = すべての数字(任意)) */
async function runFiles(files) {
  const byBase = new Map();
  const baseOf = (n) => n.replace(/\.[^.]+$/, '');
  for (const f of files) {
    const key = baseOf(f.name);
    if (!byBase.has(key)) byBase.set(key, {});
    const entry = byBase.get(key);
    if (/\.txt$/i.test(f.name)) entry.txt = f;
    else entry.image = f;
  }
  for (const [key, entry] of byBase) {
    if (!entry.image) continue;
    if (!entry.txt) {
      addError(entry.image.name, new Error(`正解のテキスト(${key}.txt)がありません`));
      continue;
    }
    try {
      const lines = (await entry.txt.text()).split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      await measure(entry.image.name, entry.image, {
        givens: parseAnswer(lines[0], '問題の数字'),
        all: parseAnswer(lines[1], 'すべての数字'),
      });
    } catch (err) {
      addError(entry.image.name, err);
    }
  }
}

$('btn-synth').addEventListener('click', () => runSynthetic().catch((e) => addError('合成', e)));
$('btn-manifest').addEventListener('click', () => runManifest().catch((e) => addError('manifest', e)));
$('file-input').addEventListener('change', (e) => {
  runFiles([...e.target.files]).catch((err) => addError('ファイル', err));
  e.target.value = '';
});
const drop = $('drop');
drop.addEventListener('dragover', (e) => {
  e.preventDefault();
  drop.classList.add('over');
});
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  runFiles([...e.dataTransfer.files]).catch((err) => addError('ファイル', err));
});
if (new URLSearchParams(location.search).get('auto') === '1') {
  runSynthetic()
    .then(() => runManifest())
    .finally(() => {
      window.__accuracyDone = true;
    });
}
