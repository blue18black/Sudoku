// 「問題の数字」と「自分で記入した数字」を見分ける(できる範囲で)。
// 1. 数字の色で2つのグループに分かれるか(例:問題は黒、記入は青)
// 2. 分かれなければ、線の太さで分かれるか(例:問題は太字、記入は細字)
// どちらでもはっきり分かれないときは「区別できない」とし、すべて問題の数字として扱う。
// DOM に依存しない(Node でもテストできる)。

/** 問題の数字はふつう17個以上ある。少なすぎるグループ分けは誤りとみなす */
const MIN_GIVENS = 10;
/** 背景がこれより鮮やかなマス(選択中のマスなど)は、数字の色が変えられていることがあるので色の判断に使わない */
const VIVID_BG_CHROMA = 90;
const MIN_COLOR_DISTANCE = 60;
const MAX_COLOR_SPREAD = 0.3;
const MIN_STROKE_RATIO = 1.3;

/**
 * @typedef {object} InkGroups
 * @property {'color'|'stroke'|'none'} method
 * @property {Set<number>} user 記入した数字と判断したマス
 * @property {Set<number>} uncertain どちらか判断できなかったマス(要確認)
 * @property {number} givens 問題の数字と判断したマスの数
 */

function chroma(c) {
  return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
}

function dist(a, b) {
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

function mean(list) {
  const m = [0, 0, 0];
  for (const c of list) for (let k = 0; k < 3; k++) m[k] += c[k];
  return m.map((v) => v / Math.max(1, list.length));
}

/**
 * @param {Array<{index: number, inkColor: number[]|null, bgColor: number[], strokeRatio: number}>} cells 数字のあるマスだけ
 * @returns {InkGroups}
 */
export function splitGivenUser(cells) {
  const none = { method: 'none', user: new Set(), uncertain: new Set(), givens: cells.length };
  const items = cells.filter((c) => c && c.inkColor && c.bgColor);
  if (items.length < MIN_GIVENS + 1) return none;
  const reliable = items.filter((c) => chroma(c.bgColor) < VIVID_BG_CHROMA);
  const vivid = items.filter((c) => chroma(c.bgColor) >= VIVID_BG_CHROMA);

  const byColor = splitByColor(reliable, vivid);
  if (byColor) return byColor;
  const byStroke = splitByStroke(reliable, vivid);
  if (byStroke) return byStroke;
  return none;
}

function splitByColor(reliable, vivid) {
  if (reliable.length < MIN_GIVENS + 1) return null;
  const colors = reliable.map((c) => c.inkColor);
  // 初期値:いちばん無彩色に近い色と、それから最も遠い色
  let a = colors.reduce((p, c) => (chroma(c) < chroma(p) ? c : p));
  let b = colors.reduce((p, c) => (dist(c, a) > dist(p, a) ? c : p));
  let assign = [];
  for (let iter = 0; iter < 12; iter++) {
    assign = colors.map((c) => (dist(c, a) <= dist(c, b) ? 0 : 1));
    const ga = colors.filter((_, i) => assign[i] === 0);
    const gb = colors.filter((_, i) => assign[i] === 1);
    if (!ga.length || !gb.length) return null;
    a = mean(ga);
    b = mean(gb);
  }
  const d = dist(a, b);
  if (d < MIN_COLOR_DISTANCE) return null;
  // それぞれのグループがまとまっているか
  let spread = 0;
  colors.forEach((c, i) => (spread += dist(c, assign[i] === 0 ? a : b)));
  spread /= colors.length;
  if (spread > d * MAX_COLOR_SPREAD) return null;

  // どちらが問題の数字か:彩度の差がはっきりしていれば無彩色の方、そうでなければ背景との差が大きい方
  const bgMean = mean(reliable.map((c) => c.bgColor));
  let givenGroup;
  if (Math.abs(chroma(a) - chroma(b)) >= 30) givenGroup = chroma(a) < chroma(b) ? 0 : 1;
  else givenGroup = dist(a, bgMean) >= dist(b, bgMean) ? 0 : 1;
  const givenCenter = givenGroup === 0 ? a : b;
  const userCenter = givenGroup === 0 ? b : a;

  const user = new Set();
  const uncertain = new Set();
  let givens = 0;
  reliable.forEach((c, i) => {
    if (assign[i] === givenGroup) givens++;
    else user.add(c.index);
  });
  if (givens < MIN_GIVENS || user.size === 0) return null;
  // 背景が鮮やかなマスは、はっきり近い方があるときだけ決める
  for (const c of vivid) {
    const dg = dist(c.inkColor, givenCenter);
    const du = dist(c.inkColor, userCenter);
    if (du < d * 0.25 && du < dg) user.add(c.index);
    else if (dg < d * 0.25 && dg < du) givens++;
    else uncertain.add(c.index);
  }
  return { method: 'color', user, uncertain, givens };
}

function splitByStroke(reliable, vivid) {
  const all = reliable.concat(vivid).filter((c) => c.strokeRatio > 0);
  if (all.length < MIN_GIVENS + 3) return null;
  const sorted = all.slice().sort((p, q) => p.strokeRatio - q.strokeRatio);
  // いちばん大きな切れ目で2つに分ける(両側に3つ以上)
  let bestGap = 0;
  let cut = -1;
  for (let i = 2; i < sorted.length - 3; i++) {
    const gap = sorted[i + 1].strokeRatio - sorted[i].strokeRatio;
    if (gap > bestGap) {
      bestGap = gap;
      cut = i;
    }
  }
  if (cut < 0) return null;
  const thin = sorted.slice(0, cut + 1);
  const thick = sorted.slice(cut + 1);
  const mThin = thin.reduce((s, c) => s + c.strokeRatio, 0) / thin.length;
  const mThick = thick.reduce((s, c) => s + c.strokeRatio, 0) / thick.length;
  if (mThin <= 0 || mThick / mThin < MIN_STROKE_RATIO) return null;
  // 切れ目が、それぞれのグループのばらつきより十分に大きいこと
  const spreadThin = thin[thin.length - 1].strokeRatio - thin[0].strokeRatio;
  const spreadThick = thick[thick.length - 1].strokeRatio - thick[0].strokeRatio;
  if (bestGap < 0.5 * Math.max(spreadThin, spreadThick) || bestGap < 0.15 * mThick) return null;
  if (thick.length < MIN_GIVENS) return null;
  return { method: 'stroke', user: new Set(thin.map((c) => c.index)), uncertain: new Set(), givens: thick.length };
}
