"""js/vision/extractCells.js の extractSingleCell と同じ計算を Python で行う。

学習データを、アプリ(ブラウザ)が推論のときに作る 28x28 と同じ手順で作るためのもの。
JS 側を変えたら、こちらも同じように変えること(check_parity.py で一致を確認できる)。

注意:
  - JS の Math.round は「0.5 を切り上げ」なので floor(x + 0.5) で再現する
  - 連結成分の番号は「左上から走査して最初に現れた順」(JS の実装と同じ順序)にそろえる
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field

import cv2
import numpy as np

TENSOR_SIZE = 28
FIT_SIZE = 20

DEFAULT_OPTIONS = dict(
    marginRatio=0.12,
    minContrast=40,
    minCandidateHeight=0.2,
    typicalHeight=0.36,
    memoRatio=0.55,
    minDigitHeight=0.36,
    maxDigitHeight=0.98,
    minInkRatio=0.012,
    centerTolerance=0.3,
    lineFillRatio=0.85,
)


def js_round(x: float) -> int:
    return int(math.floor(x + 0.5))


@dataclass
class CellResult:
    kind: str  # 'blank' | 'memo' | 'noise' | 'digit'
    empty: bool = True
    tensor: np.ndarray | None = None  # (28, 28) float32
    ink_ratio: float = 0.0
    height_ratio: float = 0.0
    contrast: int = 0
    bg_color: tuple = field(default_factory=tuple)
    ink_color: tuple | None = None
    stroke_ratio: float = 0.0


def _median_from_hist(hist: np.ndarray, count: int) -> int:
    half = count / 2
    cum = np.cumsum(hist)
    idx = np.nonzero(cum >= half)[0]
    return int(idx[0]) if len(idx) else 255


def otsu(hist: np.ndarray, total: int) -> int:
    """JS の otsu() と同じ逐次計算(浮動小数の誤差まで合わせるため、あえてループで書く)"""
    hist = [int(v) for v in hist]
    s = 0
    for v in range(256):
        s += v * hist[v]
    sum_b = 0
    w_b = 0
    best = 0.0
    best_t = 0
    for v in range(256):
        w_b += hist[v]
        if w_b == 0:
            continue
        w_f = total - w_b
        if w_f == 0:
            break
        sum_b += v * hist[v]
        m_b = sum_b / w_b
        m_f = (s - sum_b) / w_f
        between = w_b * w_f * (m_b - m_f) * (m_b - m_f)
        if between > best:
            best = between
            best_t = v
    return best_t


def _longest_runs(mask: np.ndarray) -> np.ndarray:
    """各行で 1 が途切れずに続く最長の長さ"""
    h, w = mask.shape
    out = np.zeros(h, dtype=np.int32)
    for y in range(h):
        row = mask[y]
        if not row.any():
            continue
        padded = np.concatenate(([0], row.astype(np.int8), [0]))
        diff = np.diff(padded)
        starts = np.nonzero(diff == 1)[0]
        ends = np.nonzero(diff == -1)[0]
        out[y] = int((ends - starts).max())
    return out


def _remove_lines(mask: np.ndarray, ratio: float) -> None:
    h, w = mask.shape
    edge_y = math.ceil(h * 0.25)
    edge_x = math.ceil(w * 0.25)
    row_runs = _longest_runs(mask)
    col_runs = _longest_runs(mask.T)
    rows = [y for y in range(h) if (y < edge_y or y >= h - edge_y) and row_runs[y] >= w * ratio]
    cols = [x for x in range(w) if (x < edge_x or x >= w - edge_x) and col_runs[x] >= h * ratio]
    for y in rows:
        mask[y, :] = 0
    for x in cols:
        mask[:, x] = 0


def _components(mask: np.ndarray):
    """8近傍の連結成分。番号は走査順で最初に現れた順にそろえる"""
    n, labels = cv2.connectedComponents(mask.astype(np.uint8), connectivity=8, ltype=cv2.CV_32S)
    if n <= 1:
        return [], np.zeros_like(labels)
    flat = labels.ravel()
    uniq, first = np.unique(flat, return_index=True)
    order = [int(u) for _, u in sorted(zip(first, uniq)) if u != 0]
    remap = np.zeros(n, dtype=np.int32)
    for new_id, old in enumerate(order, start=1):
        remap[old] = new_id
    labels = remap[labels]
    comps = []
    h, w = mask.shape
    ys, xs = np.nonzero(labels)
    lab = labels[ys, xs]
    for cid in range(1, len(order) + 1):
        sel = lab == cid
        cy = ys[sel]
        cx = xs[sel]
        comps.append(
            dict(id=cid, area=int(sel.sum()), minX=int(cx.min()), maxX=int(cx.max()), minY=int(cy.min()), maxY=int(cy.max()))
        )
    return comps, labels


def _bilinear_grid(m: np.ndarray, sx: np.ndarray, sy: np.ndarray) -> np.ndarray:
    h, w = m.shape
    cx = np.clip(sx, 0, w - 1)
    cy = np.clip(sy, 0, h - 1)
    x0 = np.floor(cx).astype(np.int64)
    y0 = np.floor(cy).astype(np.int64)
    x1 = np.minimum(x0 + 1, w - 1)
    y1 = np.minimum(y0 + 1, h - 1)
    fx = cx - x0
    fy = cy - y0
    mm = m.astype(np.float64)
    # 行(y)と列(x)の組み合わせ全体で計算する
    a = mm[np.ix_(y0, x0)]
    b = mm[np.ix_(y0, x1)]
    c = mm[np.ix_(y1, x0)]
    d = mm[np.ix_(y1, x1)]
    fxr = fx[None, :]
    fyc = fy[:, None]
    top = a * (1 - fxr) + b * fxr
    bot = c * (1 - fxr) + d * fxr
    return top * (1 - fyc) + bot * fyc


def normalize_digit(vmap: np.ndarray, box) -> np.ndarray:
    """JS の normalizeDigit と同じ。box = (x, y, w, h)"""
    bx, by, bw, bh = box
    S = TENSOR_SIZE
    SUB = 4
    scale = FIT_SIZE / max(bw, bh)
    ow = bw * scale
    oh = bh * scale
    ox = (S - ow) / 2
    oy = (S - oh) / 2
    k = np.arange(S * SUB)
    p = (k // SUB) + ((k % SUB) + 0.5) / SUB
    px = p
    py = p
    vx = (px >= ox) & (px < ox + ow)
    vy = (py >= oy) & (py < oy + oh)
    sx = bx + (px - ox) / scale - 0.5
    sy = by + (py - oy) / scale - 0.5
    vals = _bilinear_grid(vmap, sx, sy)
    vals = vals * vy[:, None] * vx[None, :]
    out = vals.reshape(S, SUB, S, SUB).sum(axis=(1, 3)) / (SUB * SUB)
    return out.astype(np.float32)


def extract_single_cell(rgb: np.ndarray, **options) -> CellResult:
    """rgb: (H, W, 3) uint8。画像全体を1マスとして処理する(JS の extractSingleCell と同じ)"""
    opt = {**DEFAULT_OPTIONS, **options}
    H, W = rgb.shape[:2]
    if H < 5 or W < 5:
        raise ValueError("cell image too small")
    csx = W
    csy = H
    cs = min(csx, csy)
    mx = js_round(csx * opt["marginRatio"])
    my = js_round(csy * opt["marginRatio"])
    x0, y0 = mx, my
    x1, y1 = W - mx, H - my
    w = max(1, x1 - x0)
    h = max(1, y1 - y0)
    n = w * h
    crop = rgb[y0 : y0 + h, x0 : x0 + w, :3].astype(np.int32)

    ring = max(2, js_round(min(w, h) * 0.1))
    ring_mask = np.zeros((h, w), dtype=bool)
    ring_mask[:ring, :] = True
    ring_mask[h - ring :, :] = True
    ring_mask[:, :ring] = True
    ring_mask[:, w - ring :] = True
    ring_px = crop[ring_mask]
    ring_count = len(ring_px)
    bg = tuple(
        _median_from_hist(np.bincount(ring_px[:, ch], minlength=256), ring_count) for ch in range(3)
    )

    d = np.abs(crop - np.array(bg, dtype=np.int32)[None, None, :]).max(axis=2).astype(np.int32)
    max_d = int(d.max())
    base = CellResult(kind="blank", contrast=max_d, bg_color=bg)
    if max_d < opt["minContrast"]:
        return base

    d_hist = np.bincount(d.ravel(), minlength=256)
    t = max(otsu(d_hist, n), opt["minContrast"] * 0.75)
    mask = (d > t).astype(np.uint8)
    _remove_lines(mask, opt["lineFillRatio"])

    comps, labels = _components(mask)
    if not comps:
        base.kind = "noise"
        return base

    thin = max(2, js_round(min(w, h) * 0.15))
    edge_x = math.ceil(w * 0.25)
    edge_y = math.ceil(h * 0.25)
    cx_cell = w / 2
    cy_cell = h / 2
    tol = cs * opt["centerTolerance"]
    candidates = []
    largest_other = None
    for comp in comps:
        bw = comp["maxX"] - comp["minX"] + 1
        bh = comp["maxY"] - comp["minY"] + 1
        touches = comp["minX"] == 0 or comp["minY"] == 0 or comp["maxX"] == w - 1 or comp["maxY"] == h - 1
        near_lr = comp["maxX"] < edge_x or comp["minX"] >= w - edge_x
        near_tb = comp["maxY"] < edge_y or comp["minY"] >= h - edge_y
        if touches and ((bw <= thin and near_lr) or (bh <= thin and near_tb)):
            continue
        hr = bh / cs
        ccx = (comp["minX"] + comp["maxX"] + 1) / 2
        ccy = (comp["minY"] + comp["maxY"] + 1) / 2
        centered = abs(ccx - cx_cell) <= tol and abs(ccy - cy_cell) <= tol
        comp["bw"] = bw
        comp["bh"] = bh
        if opt["minCandidateHeight"] <= hr <= opt["maxDigitHeight"] and centered:
            candidates.append(comp)
        elif largest_other is None or comp["area"] > largest_other["area"]:
            largest_other = comp

    if not candidates:
        if largest_other is not None and largest_other["area"] >= 6 and largest_other["bh"] / cs >= 0.1:
            base.kind = "memo"
        else:
            base.kind = "noise"
        return base

    # JS の Array.prototype.sort は安定ソート。Python の sorted も安定
    candidates = sorted(candidates, key=lambda c: -c["area"])
    main = candidates[0]
    picked = [main]
    bx0, by0, bx1, by1 = main["minX"], main["minY"], main["maxX"], main["maxY"]
    pad = 2
    for comp in comps:
        if comp is main or "bw" not in comp:
            continue
        if comp["maxX"] >= bx0 - pad and comp["minX"] <= bx1 + pad and comp["maxY"] >= by0 - pad and comp["minY"] <= by1 + pad:
            picked.append(comp)
            bx0 = min(bx0, comp["minX"])
            by0 = min(by0, comp["minY"])
            bx1 = max(bx1, comp["maxX"])
            by1 = max(by1, comp["maxY"])

    area = sum(p["area"] for p in picked)
    ink_ratio = area / n
    if ink_ratio < opt["minInkRatio"]:
        base.kind = "noise"
        base.ink_ratio = ink_ratio
        return base

    picked_ids = np.array([p["id"] for p in picked], dtype=np.int32)
    sel = np.isin(labels, picked_ids)

    padded = np.pad(sel, 1, constant_values=False)
    interior = padded[1:-1, :-2] & padded[1:-1, 2:] & padded[:-2, 1:-1] & padded[2:, 1:-1]
    perimeter = int((sel & ~interior).sum())
    sel_d = np.sort(d[sel])
    idx = int(math.floor(len(sel_d) * 0.9))
    ref = int(sel_d[idx]) if idx < len(sel_d) and sel_d[idx] else max_d
    d_ref = max(ref, 1)
    bh = by1 - by0 + 1
    bw = bx1 - bx0 + 1
    stroke_width = area / (perimeter / 2) if perimeter > 0 else 0.0
    core = sel & (d >= d_ref * 0.7)
    core_px = crop[core]
    ink_color = tuple(float(v) / max(1, len(core_px)) for v in core_px.sum(axis=0))

    # 選んだ成分とその上下左右1画素の範囲だけ、ソフトなインク値を残す
    near = sel.copy()
    near[:, 1:] |= sel[:, :-1]
    near[:, :-1] |= sel[:, 1:]
    near[1:, :] |= sel[:-1, :]
    near[:-1, :] |= sel[1:, :]
    window = np.zeros_like(near)
    window[max(0, by0 - 1) : min(h - 1, by1 + 1) + 1, max(0, bx0 - 1) : min(w - 1, bx1 + 1) + 1] = True
    near &= window
    vmap = np.zeros((h, w), dtype=np.float32)
    vmap[near] = np.minimum(1.0, d[near] / d_ref).astype(np.float32)

    return CellResult(
        kind="digit",
        empty=False,
        tensor=normalize_digit(vmap, (bx0, by0, bw, bh)),
        ink_ratio=ink_ratio,
        height_ratio=bh / cs,
        contrast=max_d,
        bg_color=bg,
        ink_color=ink_color,
        stroke_ratio=stroke_width / bh,
    )
