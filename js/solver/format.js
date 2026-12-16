// 81文字形式のテキストと盤面の相互変換
import { CELLS } from './solver.js';

/**
 * テキストを盤面として解釈する。
 * 受け付ける形式:
 *   - 数字1〜9、空きマスは 0 か .(81文字)
 *   - 空白・改行は無視(9行×9文字や、スペース区切りでもよい)
 *   - 全角数字・全角ピリオドも可
 *   - 罫線(| + -)入りの表形式も可
 *   - 空きマスを - _ * で表した形式も可
 * @returns {{ok: true, grid: number[]} | {ok: false, error: string}}
 */
export function parseGridText(text) {
  if (typeof text !== 'string') {
    return { ok: false, error: 'テキストではありません。' };
  }
  let s = text;
  try {
    s = s.normalize('NFKC'); // 全角 → 半角
  } catch {
    /* normalize 非対応でも続行 */
  }
  s = s.replace(/^﻿/, '').replace(/[\s　]+/g, '');

  if (s.length === 0) {
    return { ok: false, error: 'テキストが空です。' };
  }

  const strict = /^[0-9.]{81}$/;
  let body = null;
  if (strict.test(s)) {
    body = s;
  } else {
    const noRules = s.replace(/[|+\-,;:=]/g, '');
    if (strict.test(noRules)) {
      body = noRules;
    } else if (/^[0-9.\-_*]{81}$/.test(s)) {
      body = s.replace(/[\-_*]/g, '0');
    }
  }

  if (body === null) {
    const counted = (s.replace(/[|+\-,;:=]/g, '').match(/[0-9.]/g) || []).length;
    const bad = s.replace(/[0-9.|+\-,;:=_*]/g, '');
    if (bad.length > 0) {
      const sample = [...new Set(bad)].slice(0, 5).join(' ');
      return {
        ok: false,
        error: `盤面として使えない文字が含まれています(${sample})。数字1〜9と、空きマスの 0 か . だけで81文字にしてください。`,
      };
    }
    return {
      ok: false,
      error: `マスの数が${counted}個でした。81個(9×9)必要です。`,
    };
  }

  const grid = new Array(CELLS);
  for (let i = 0; i < CELLS; i++) {
    const ch = body[i];
    grid[i] = ch === '.' ? 0 : ch.charCodeAt(0) - 48;
  }
  return { ok: true, grid };
}

/** 盤面を81文字に変換する(空きマスは emptyChar) */
export function gridToText(grid, emptyChar = '0') {
  let out = '';
  for (let i = 0; i < CELLS; i++) {
    const v = Number(grid[i]) || 0;
    out += v >= 1 && v <= 9 ? String(v) : emptyChar;
  }
  return out;
}
