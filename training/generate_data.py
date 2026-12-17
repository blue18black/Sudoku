"""数字分類モデルの学習データを作る。

1マス分の画像(周りのマスの一部や格子線も含めた 50x50。盤面を 450x450 に補正したときの1マス)を
合成し、アプリと同じ前処理(cellproc.extract_single_cell。JS の extractCells.js と同じ計算)で
28x28 にしたものを保存する。前処理で「空き」と判定されるものは分類器に届かないので保存しない。

クラス: 0 = 数字ではない(ゴミ・線の切れ端・隣のマスの数字の一部など), 1〜9 = 数字

フォントは fonts.py が作る一覧(fonts_cache/manifest.json)を使う。
検証用データは、学習に使わないフォントのファミリーだけで作る(初めて見る書体での精度を測るため)。

使い方:
  python generate_data.py                       # data/train.npz と data/val.npz を作る
  python generate_data.py --preview preview.png # 合成画像の見本を保存するだけ
  python generate_data.py --train-per-class 3000 --val-per-class 300   # 少なめに作る
"""

from __future__ import annotations

import argparse
import json
import math
import multiprocessing as mp
import os
import sys
import time
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

from cellproc import extract_single_cell

HERE = Path(__file__).resolve().parent
MANIFEST = HERE / "fonts_cache" / "manifest.json"
DATA_DIR = HERE / "data"
MNIST_CACHE = HERE / "fonts_cache" / "mnist.npz"
MNIST_URL = "https://storage.googleapis.com/tensorflow/tf-keras-datasets/mnist.npz"

CELL = 50  # 450x450 の盤面の1マス
GLYPH_SIZE = 128  # 字形を描くときの文字サイズ(これを縮小・拡大して使う)

# ------------------------------------------------------------------
# 字形(フォントごと・数字ごとにキャッシュ)
# ------------------------------------------------------------------


class GlyphBank:
    """フォントの字形を GLYPH_SIZE で描いて覚えておく"""

    def __init__(self, fonts: list[dict]):
        self.fonts = fonts
        self.cache: dict = {}
        self.ref_cache: dict = {}

    def _font(self, entry: dict, variant: tuple):
        font = ImageFont.truetype(entry["path"], GLYPH_SIZE, index=entry.get("index", 0))
        weight = variant[0]
        if entry.get("axes") and weight is not None:
            try:
                values = []
                for ax in entry["axes"]:
                    if ax["name"].lower() in ("weight", "wght"):
                        values.append(ax["min"] + (ax["max"] - ax["min"]) * weight)
                    else:
                        values.append(ax["default"])
                font.set_variation_by_axes(values)
            except Exception:  # noqa: BLE001 - 太さを変えられないフォントは既定のまま
                pass
        return font

    def glyph(self, fi: int, digit: str, variant: tuple):
        """(マスク float32, 字形の中心の、基準(8 の外接矩形の中心)からのずれ, 基準の高さ) を返す"""
        key = (fi, digit, variant)
        if key in self.cache:
            return self.cache[key]
        entry = self.fonts[fi]
        font = self._font(entry, variant)
        stroke = variant[1]
        pad = GLYPH_SIZE // 2 + stroke
        size = GLYPH_SIZE * 2 + pad * 2
        img = Image.new("L", (size, size), 0)
        draw = ImageDraw.Draw(img)
        origin = (size // 2, size // 2)
        draw.text(origin, digit, font=font, fill=255, anchor="ls", stroke_width=stroke, stroke_fill=255)
        a = np.asarray(img, dtype=np.float32) / 255
        ys, xs = np.nonzero(a > 0.02)
        if len(ys) == 0:
            self.cache[key] = None
            return None
        y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
        mask = a[y0:y1, x0:x1].copy()
        ref_key = (fi, variant)
        if ref_key not in self.ref_cache:
            # 基準:8 の外接矩形(数字の並びの高さと縦位置)
            ref = Image.new("L", (size, size), 0)
            ImageDraw.Draw(ref).text(origin, "8", font=font, fill=255, anchor="ls", stroke_width=stroke, stroke_fill=255)
            r = np.asarray(ref)
            rys, rxs = np.nonzero(r > 5)
            if len(rys):
                self.ref_cache[ref_key] = ((rys.min() + rys.max() + 1) / 2, float(rys.max() + 1 - rys.min()))
            else:
                self.ref_cache[ref_key] = ((y0 + y1) / 2, float(y1 - y0))
        ref_cy, ref_h = self.ref_cache[ref_key]
        dy = (y0 + y1) / 2 - ref_cy  # 古風な数字(3・4・5・7・9 が下に下がる等)の縦位置を保つ
        result = (mask, dy, ref_h)
        self.cache[key] = result
        return result


# ------------------------------------------------------------------
# 色
# ------------------------------------------------------------------


def rand_gray(rng, lo, hi):
    v = rng.uniform(lo, hi)
    tint = rng.normal(0, 4, 3)
    return np.clip(v + tint, 0, 255)


PASTELS = [
    (187, 222, 251), (255, 249, 196), (200, 230, 201), (255, 205, 210), (225, 225, 225),
    (209, 196, 233), (255, 224, 178), (178, 235, 242), (220, 237, 200), (240, 244, 195),
    (190, 210, 255), (255, 236, 179),
]
DARK_HIGHLIGHTS = [(40, 60, 100), (60, 60, 70), (30, 70, 60), (80, 60, 30), (70, 40, 80), (45, 45, 45)]
USER_INKS_LIGHT = [(25, 90, 200), (40, 110, 230), (20, 60, 160), (0, 120, 80), (180, 30, 40), (110, 40, 160), (200, 100, 0), (60, 60, 60)]
USER_INKS_DARK = [(120, 180, 255), (100, 220, 200), (255, 220, 120), (255, 150, 150), (200, 170, 255), (170, 170, 170)]


def pick_theme(rng):
    """背景色・格子線の色・数字の色を決める"""
    r = rng.random()
    if r < 0.5:
        theme = "light"
        bg = rand_gray(rng, 228, 255)
        line = rand_gray(rng, 0, 140)
    elif r < 0.72:
        theme = "paper"
        base = rng.uniform(190, 245)
        bg = np.clip(np.array([base, base * rng.uniform(0.95, 1.0), base * rng.uniform(0.85, 1.0)]), 0, 255)
        line = rand_gray(rng, 10, 110)
    else:
        theme = "dark"
        bg = rand_gray(rng, 0, 60)
        line = rand_gray(rng, 70, 200)
    cell_bg = bg.copy()
    if rng.random() < 0.3:
        if theme == "dark":
            cell_bg = np.array(DARK_HIGHLIGHTS[rng.integers(len(DARK_HIGHLIGHTS))], dtype=np.float64) + rng.normal(0, 8, 3)
        else:
            cell_bg = np.array(PASTELS[rng.integers(len(PASTELS))], dtype=np.float64) + rng.normal(0, 8, 3)
            if theme == "paper":
                cell_bg *= rng.uniform(0.85, 1.0)
    cell_bg = np.clip(cell_bg, 0, 255)
    # 数字の色
    if rng.random() < 0.62:
        ink = rand_gray(rng, 0, 70) if theme != "dark" else rand_gray(rng, 190, 255)
    else:
        pal = USER_INKS_DARK if theme == "dark" else USER_INKS_LIGHT
        ink = np.array(pal[rng.integers(len(pal))], dtype=np.float64) + rng.normal(0, 12, 3)
    ink = np.clip(ink, 0, 255)
    # 数字と背景の差が小さすぎるときは数字を濃く(明るく)する
    if np.abs(ink - cell_bg).max() < 80:
        ink = np.zeros(3) + (5 if cell_bg.mean() > 128 else 250)
    return theme, bg, cell_bg, line, ink


# ------------------------------------------------------------------
# 合成
# ------------------------------------------------------------------


def paste_mask(canvas, mask, color, cx, cy, alpha=1.0):
    """mask(0〜1)を色 color で canvas の (cx, cy) を中心に合成する"""
    h, w = mask.shape
    x0 = int(round(cx - w / 2))
    y0 = int(round(cy - h / 2))
    H, W = canvas.shape[:2]
    sx0, sy0 = max(0, -x0), max(0, -y0)
    dx0, dy0 = max(0, x0), max(0, y0)
    dx1, dy1 = min(W, x0 + w), min(H, y0 + h)
    if dx1 <= dx0 or dy1 <= dy0:
        return
    m = mask[sy0 : sy0 + (dy1 - dy0), sx0 : sx0 + (dx1 - dx0)][..., None] * alpha
    region = canvas[dy0:dy1, dx0:dx1]
    region[:] = region * (1 - m) + np.asarray(color)[None, None, :] * m


def scale_mask(mask, scale, shear=0.0, rot=0.0):
    h, w = mask.shape
    nw = max(1, int(round(w * scale)))
    nh = max(1, int(round(h * scale)))
    interp = cv2.INTER_AREA if scale < 1 else cv2.INTER_LINEAR
    m = cv2.resize(mask, (nw, nh), interpolation=interp)
    if abs(shear) > 1e-3 or abs(rot) > 1e-3:
        pad = int(max(nw, nh) * 0.4) + 2
        m = cv2.copyMakeBorder(m, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=0)
        H, W = m.shape
        A = cv2.getRotationMatrix2D((W / 2, H / 2), rot, 1.0)
        S = np.array([[1, -shear, shear * H / 2], [0, 1, 0]], dtype=np.float64)
        A3 = np.vstack([A, [0, 0, 1]]) @ np.vstack([S, [0, 0, 1]])
        m = cv2.warpAffine(m, A3[:2], (W, H), flags=cv2.INTER_LINEAR, borderValue=0)
        ys, xs = np.nonzero(m > 0.02)
        if len(ys):
            m = m[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
    return m


class Synth:
    def __init__(self, fonts: list[dict], rng: np.random.Generator, mnist=None):
        self.fonts = fonts
        self.bank = GlyphBank(fonts)
        self.rng = rng
        self.mnist = mnist  # {digit: [masks]}

    def _variant(self, entry):
        rng = self.rng
        weight = None
        if entry.get("axes") and any(a["name"].lower() in ("weight", "wght") for a in entry["axes"]):
            weight = round(float(rng.choice([0.0, 0.2, 0.4, 0.6, 0.8, 1.0])), 1)
        stroke = 0
        r = rng.random()
        if r < 0.12:
            stroke = int(rng.integers(2, 6))  # 太字にする
        return (weight, stroke)

    def digit_mask(self, digit: int, fi: int, variant):
        if self.mnist is not None and self.rng.random() < self.mnist_rate:
            arr = self.mnist[digit]
            m = arr[self.rng.integers(len(arr))].astype(np.float32) / 255
            ys, xs = np.nonzero(m > 0.05)
            m = m[ys.min() : ys.max() + 1, xs.min() : xs.max() + 1]
            return m, 0.0, float(m.shape[0]), True
        g = self.bank.glyph(fi, str(digit), variant)
        if g is None:
            return None
        mask, dy, ref_h = g
        return mask, dy, ref_h, False

    mnist_rate = 0.0

    def draw_digit(self, canvas, digit, fi, variant, cx, cy, C, ink, height_frac, shear, rot):
        dm = self.digit_mask(digit, fi, variant)
        if dm is None:
            return False
        mask, dy, ref_h, is_mnist = dm
        scale = height_frac * C / ref_h
        if is_mnist:
            scale *= self.rng.uniform(0.85, 1.05)
        m = scale_mask(mask, scale, shear, rot)
        alpha = 1.0 if self.rng.random() < 0.85 else self.rng.uniform(0.6, 1.0)
        paste_mask(canvas, m, ink, cx, cy + dy * scale, alpha)
        return True

    def render(self, label: int, fi: int):
        """label: 0〜9。0 は「数字ではない」もの。返り値は 50x50x3 uint8"""
        rng = self.rng
        theme, bg, cell_bg, line_color, ink = pick_theme(rng)
        k = float(np.exp(rng.uniform(np.log(0.45), np.log(3.0))))
        C = max(18, int(round(CELL * k)))
        R = 3 * C
        canvas = np.empty((R, R, 3), dtype=np.float64)
        canvas[:] = bg
        # 列・行全体のハイライト(アプリで選択中の行・列が色付くことがある)
        if rng.random() < 0.15:
            band = np.clip(cell_bg * rng.uniform(0.95, 1.05), 0, 255)
            if rng.random() < 0.5:
                canvas[C : 2 * C, :] = band
            else:
                canvas[:, C : 2 * C] = band
        canvas[C : 2 * C, C : 2 * C] = cell_bg

        entry = self.fonts[fi]
        variant = self._variant(entry)
        height_frac = rng.uniform(0.4, 0.78)
        shear = rng.normal(0, 0.06) if rng.random() < 0.3 else 0.0
        if rng.random() < 0.06:
            shear = rng.uniform(0.15, 0.3)  # 斜体
        rot = rng.normal(0, 2.0)

        # 隣のマスの数字(切り出しの縁にかかることがある)
        for (r, c) in [(0, 0), (0, 1), (0, 2), (1, 0), (1, 2), (2, 0), (2, 1), (2, 2)]:
            if rng.random() < 0.45:
                d = int(rng.integers(1, 10))
                self.draw_digit(
                    canvas, d, fi, variant, (c + 0.5) * C + rng.normal(0, C * 0.03), (r + 0.5) * C + rng.normal(0, C * 0.03),
                    C, ink, height_frac, shear, rot,
                )

        # 格子線(3x3 のブロックの境目は太い)
        thin = max(1.0, C * rng.uniform(0.01, 0.045))
        thick = thin * rng.uniform(1.0, 3.5)
        for i in range(4):
            for axis in (0, 1):
                t = thick if rng.random() < 0.35 else thin
                pos = i * C
                lo = int(round(pos - t / 2))
                hi = max(lo + 1, int(round(pos + t / 2)))
                lo, hi = max(0, lo), min(R, hi)
                if axis == 0:
                    canvas[lo:hi, :] = line_color
                else:
                    canvas[:, lo:hi] = line_color

        cx = 1.5 * C
        cy = 1.5 * C
        if label > 0:
            jx = rng.normal(0, C * 0.035)
            jy = rng.normal(0, C * 0.035)
            ok = self.draw_digit(canvas, label, fi, variant, cx + jx, cy + jy, C, ink, height_frac, shear, rot)
            if not ok:
                return None
            misalign = 0.06
        else:
            misalign = self.draw_junk(canvas, C, ink, line_color, fi, variant, height_frac, shear, rot)

        # 写真らしさ:明るさのむら・ぼけ・ノイズ・JPEG
        photo = rng.random() < 0.35
        if photo:
            gx, gy = rng.normal(0, 0.25, 2)
            yy, xx = np.mgrid[0:R, 0:R] / R - 0.5
            light = 1 + gx * xx + gy * yy
            canvas *= light[..., None] * rng.uniform(0.75, 1.1)
            canvas += rng.normal(0, 10, 3)
        blur = rng.uniform(0, 0.9) * max(1.0, C / CELL)
        if photo:
            blur += rng.uniform(0, 1.2) * max(1.0, C / CELL)
        img = np.clip(canvas, 0, 255).astype(np.float32)
        if blur > 0.3:
            img = cv2.GaussianBlur(img, (0, 0), blur)
        noise = rng.uniform(0, 4) + (rng.uniform(0, 12) if photo else 0)
        img = img + rng.normal(0, noise, img.shape)
        img = np.clip(img, 0, 255).astype(np.uint8)
        if rng.random() < 0.45:
            q = int(rng.integers(30, 95))
            ok, enc = cv2.imencode(".jpg", img[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, q])
            if ok:
                img = cv2.imdecode(enc, cv2.IMREAD_COLOR)[..., ::-1]

        # 盤面の補正(ずれ・わずかな回転と拡大縮小を含む)で 50x50 に写す
        ang = math.radians(rng.normal(0, 1.2))
        sc = rng.uniform(0.94, 1.06)
        ox = rng.normal(0, C * misalign)
        oy = rng.normal(0, C * misalign)
        src = []
        for (u, v) in [(-0.5, -0.5), (0.5, -0.5), (0.5, 0.5), (-0.5, 0.5)]:
            u2 = u * sc + rng.normal(0, 0.01)
            v2 = v * sc + rng.normal(0, 0.01)
            x = cx + ox + C * (u2 * math.cos(ang) - v2 * math.sin(ang))
            y = cy + oy + C * (u2 * math.sin(ang) + v2 * math.cos(ang))
            src.append((x, y))
        src = np.array(src, dtype=np.float32)
        if C > CELL * 1.3 and rng.random() < 0.5:
            # ブラウザで画像を縮小してから補正する場合に近づける
            f = CELL * 1.3 / C
            img = cv2.resize(img, None, fx=f, fy=f, interpolation=cv2.INTER_AREA)
            src *= f
        dst = np.array([[0, 0], [CELL, 0], [CELL, CELL], [0, CELL]], dtype=np.float32)
        M = cv2.getPerspectiveTransform(src - 0.5, dst - 0.5)
        out = cv2.warpPerspective(img, M, (CELL, CELL), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        return out

    def draw_junk(self, canvas, C, ink, line_color, fi, variant, height_frac, shear, rot):
        """数字ではないもの。返り値は盤面補正のずれの大きさ"""
        rng = self.rng
        kind = rng.choice(["specks", "lines", "neighbor", "focus", "shadow", "strokes", "misalign"],
                          p=[0.2, 0.15, 0.17, 0.12, 0.1, 0.14, 0.12])
        c0 = C
        if kind == "specks":
            for _ in range(int(rng.integers(1, 7))):
                rad = max(1.0, C * rng.uniform(0.015, 0.09))
                x = c0 + rng.uniform(0.15, 0.85) * C
                y = c0 + rng.uniform(0.15, 0.85) * C
                yy, xx = np.ogrid[: canvas.shape[0], : canvas.shape[1]]
                ax = rad * rng.uniform(0.5, 1.5)
                m = (((xx - x) / ax) ** 2 + ((yy - y) / rad) ** 2) <= 1
                canvas[m] = ink
            return 0.05
        if kind == "lines":
            # 格子線の切れ端・二重線(印刷のずれ)
            for _ in range(int(rng.integers(1, 3))):
                t = max(1, int(round(C * rng.uniform(0.02, 0.08))))
                p = int(c0 + rng.choice([rng.uniform(0.05, 0.25), rng.uniform(0.75, 0.95)]) * C)
                a = int(c0 + rng.uniform(-0.1, 0.4) * C)
                b = int(c0 + rng.uniform(0.6, 1.1) * C)
                if rng.random() < 0.5:
                    canvas[p : p + t, a:b] = line_color
                else:
                    canvas[a:b, p : p + t] = line_color
            return 0.05
        if kind == "neighbor":
            # 隣のマスの数字が大きくはみ出して見える(盤面の角のずれ)
            d = int(rng.integers(1, 10))
            dx, dy = [(-1, 0), (1, 0), (0, -1), (0, 1)][rng.integers(4)]
            off = rng.uniform(0.55, 0.8)
            self.draw_digit(canvas, d, fi, variant, 1.5 * C + dx * off * C, 1.5 * C + dy * off * C, C, ink,
                            height_frac, shear, rot)
            return 0.04
        if kind == "focus":
            # 選択中のマスの枠
            inset = rng.uniform(0.02, 0.2) * C
            t = max(1, int(round(C * rng.uniform(0.02, 0.07))))
            x0 = int(c0 + inset)
            x1 = int(c0 + C - inset)
            col = ink if rng.random() < 0.5 else np.array(USER_INKS_LIGHT[rng.integers(len(USER_INKS_LIGHT))], dtype=np.float64)
            canvas[x0 : x0 + t, x0:x1] = col
            canvas[x1 - t : x1, x0:x1] = col
            canvas[x0:x1, x0 : x0 + t] = col
            canvas[x0:x1, x1 - t : x1] = col
            return 0.04
        if kind == "shadow":
            # 影・紙の折り目のような明るさの境目
            yy, xx = np.mgrid[0 : canvas.shape[0], 0 : canvas.shape[1]]
            ang = rng.uniform(0, math.pi)
            nx, ny = math.cos(ang), math.sin(ang)
            dist = (xx - 1.5 * C) * nx + (yy - 1.5 * C) * ny - rng.uniform(-0.3, 0.3) * C
            soft = max(1.0, C * rng.uniform(0.01, 0.15))
            f = 1 / (1 + np.exp(-dist / soft))
            canvas *= (1 - f[..., None] * rng.uniform(0.3, 0.7))
            return 0.05
        if kind == "strokes":
            # 鉛筆の走り書き・こすれ(短い線)
            for _ in range(int(rng.integers(1, 3))):
                pts = []
                x = c0 + rng.uniform(0.25, 0.75) * C
                y = c0 + rng.uniform(0.25, 0.75) * C
                ang = rng.uniform(0, 2 * math.pi)
                length = rng.uniform(0.15, 0.6) * C
                img = Image.new("L", (canvas.shape[1], canvas.shape[0]), 0)
                draw = ImageDraw.Draw(img)
                for s in range(4):
                    pts.append((x, y))
                    ang += rng.normal(0, 0.5)
                    x += math.cos(ang) * length / 3
                    y += math.sin(ang) * length / 3
                draw.line(pts, fill=255, width=max(1, int(round(C * rng.uniform(0.02, 0.07)))))
                m = np.asarray(img, dtype=np.float64)[..., None] / 255
                canvas[:] = canvas * (1 - m) + ink[None, None, :] * m
            return 0.05
        # misalign: 何も書かれていないが、盤面の角が大きくずれて格子線が入り込む
        return rng.uniform(0.12, 0.22)


# ------------------------------------------------------------------
# 生成(並列)
# ------------------------------------------------------------------


def load_fonts(split: str) -> list[dict]:
    if not MANIFEST.exists():
        raise SystemExit("フォントの一覧がありません。先に python fonts.py を実行してください。")
    fonts = json.loads(MANIFEST.read_text(encoding="utf-8"))
    sel = [f for f in fonts if f["split"] == split]
    if not sel:
        raise SystemExit(f"{split} 用のフォントがありません")
    return sel


def load_mnist():
    if not MNIST_CACHE.exists():
        import urllib.request

        print("MNIST をダウンロードしています…")
        req = urllib.request.Request(MNIST_URL, headers={"User-Agent": "sudoku-training"})
        with urllib.request.urlopen(req, timeout=120) as res:
            MNIST_CACHE.write_bytes(res.read())
    with np.load(MNIST_CACHE) as z:
        x = np.concatenate([z["x_train"], z["x_test"]])
        y = np.concatenate([z["y_train"], z["y_test"]])
    return {d: x[y == d] for d in range(1, 10)}


def is_bar(tensor: np.ndarray) -> bool:
    """正規化後の形が細長い棒(幅が高さの 0.45 倍以下)か"""
    ink = tensor > 0.3
    cols = np.nonzero(ink.any(axis=0))[0]
    rows = np.nonzero(ink.any(axis=1))[0]
    if len(cols) == 0 or len(rows) == 0:
        return False
    width = cols[-1] - cols[0] + 1
    height = rows[-1] - rows[0] + 1
    return width <= 0.45 * height


_worker = {}


def _init_worker(split, mnist_rate, seed_base):
    fonts = load_fonts(split)
    mnist = load_mnist() if mnist_rate > 0 else None
    _worker["fonts"] = fonts
    _worker["mnist"] = mnist
    _worker["mnist_rate"] = mnist_rate
    _worker["seed_base"] = seed_base


def _make_chunk(args):
    chunk_id, labels = args
    rng = np.random.default_rng([_worker["seed_base"], chunk_id])
    synth = Synth(_worker["fonts"], rng, _worker["mnist"])
    synth.mnist_rate = _worker["mnist_rate"]
    xs, ys = [], []
    tries = 0
    for label in labels:
        for _ in range(60):
            tries += 1
            fi = int(rng.integers(len(synth.fonts)))
            img = synth.render(int(label), fi)
            if img is None:
                continue
            res = extract_single_cell(img)
            if res.kind != "digit":
                continue
            if label == 0 and is_bar(res.tensor):
                # 細長い棒は「1」と見分けがつかない。格子線の残りは前処理が位置で除くので、
                # 分類器には「棒は 1」と覚えさせる(「数字ではない」の見本にしない)
                continue
            xs.append(np.clip(np.round(res.tensor * 255), 0, 255).astype(np.uint8))
            ys.append(label)
            break
    return np.array(xs, dtype=np.uint8).reshape(-1, 28, 28), np.array(ys, dtype=np.uint8), tries


def generate(split: str, per_class: int, empty_count: int, mnist_rate: float, seed: int, workers: int):
    labels = np.concatenate([np.repeat(np.arange(1, 10), per_class), np.zeros(empty_count, dtype=np.int64)])
    rng = np.random.default_rng(seed)
    rng.shuffle(labels)
    if mnist_rate > 0:
        load_mnist()  # ダウンロードは親プロセスで1回だけ
    chunk = 500
    jobs = [(i, labels[i * chunk : (i + 1) * chunk]) for i in range(math.ceil(len(labels) / chunk))]
    t0 = time.time()
    xs, ys = [], []
    total_tries = 0
    with mp.Pool(workers, initializer=_init_worker, initargs=(split, mnist_rate, seed)) as pool:
        for i, (x, y, tries) in enumerate(pool.imap_unordered(_make_chunk, jobs)):
            xs.append(x)
            ys.append(y)
            total_tries += tries
            done = sum(len(v) for v in ys)
            print(f"\r  {split}: {done}/{len(labels)}  ({time.time() - t0:.0f} 秒)", end="", flush=True)
    print()
    x = np.concatenate(xs)
    y = np.concatenate(ys)
    order = np.random.default_rng(seed + 1).permutation(len(y))
    counts = np.bincount(y, minlength=10)
    print(f"  {split}: {len(y)} 枚 / クラスごと {counts.tolist()} / 試行 {total_tries}")
    return x[order], y[order]


def preview(path: Path, seed: int, split: str):
    fonts = load_fonts(split)
    rng = np.random.default_rng(seed)
    synth = Synth(fonts, rng, None)
    rows = []
    for label in range(10):
        row = []
        while len(row) < 12:
            img = synth.render(label, int(rng.integers(len(fonts))))
            if img is None:
                continue
            res = extract_single_cell(img)
            t = np.zeros((50, 50, 3), np.uint8)
            if res.kind == "digit":
                t28 = (res.tensor * 255).astype(np.uint8)
                t[11:39, 11:39] = t28[..., None]
            else:
                cv2.putText(t, res.kind[:5], (2, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.4, (255, 80, 80), 1)
            row.append(np.concatenate([img, t], axis=0))
        rows.append(np.concatenate([np.pad(r, ((2, 2), (2, 2), (0, 0)), constant_values=128) for r in row], axis=1))
    sheet = np.concatenate(rows, axis=0)
    sheet = cv2.resize(sheet, None, fx=2, fy=2, interpolation=cv2.INTER_NEAREST)
    Image.fromarray(sheet).save(path)
    print(f"見本を保存しました: {path}(上段:合成したマス、下段:前処理後の 28x28)")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--train-per-class", type=int, default=14000)
    ap.add_argument("--val-per-class", type=int, default=1500)
    ap.add_argument("--empty-ratio", type=float, default=0.16, help="「数字ではない」の割合")
    ap.add_argument("--mnist-rate", type=float, default=0.06, help="学習データのうち MNIST の手書き数字を使う割合(0 で使わない)")
    ap.add_argument("--seed", type=int, default=20261216)
    ap.add_argument("--workers", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    ap.add_argument("--preview", type=Path, help="見本の画像を保存して終わる")
    ap.add_argument("--preview-split", default="train")
    args = ap.parse_args()

    if args.preview:
        preview(args.preview, args.seed, args.preview_split)
        return 0

    DATA_DIR.mkdir(exist_ok=True)
    for split, per_class, mnist_rate, seed in [
        ("train", args.train_per_class, args.mnist_rate, args.seed),
        ("val", args.val_per_class, 0.0, args.seed + 1000),
    ]:
        empty = int(round(per_class * 9 * args.empty_ratio / (1 - args.empty_ratio)))
        x, y = generate(split, per_class, empty, mnist_rate, seed, args.workers)
        out = DATA_DIR / f"{split}.npz"
        np.savez_compressed(out, x=x, y=y)
        print(f"  保存: {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
