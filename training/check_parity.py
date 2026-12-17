"""Python の前処理(cellproc.py)と、アプリの JS(js/vision/extractCells.js)が同じ結果になるか確かめる。

合成したマス画像を両方で処理し、判定(空き/メモ/ゴミ/数字)と 28x28 の値を比べる。
Node.js が必要。

使い方:
  python check_parity.py            # 600 枚で比べる
  python check_parity.py --count 2000
"""

from __future__ import annotations

import argparse
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from cellproc import extract_single_cell
from generate_data import Synth, load_fonts

HERE = Path(__file__).resolve().parent
KINDS = ["blank", "memo", "noise", "digit"]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--count", type=int, default=600)
    ap.add_argument("--seed", type=int, default=7)
    args = ap.parse_args()

    fonts = load_fonts("train") + load_fonts("val")
    rng = np.random.default_rng(args.seed)
    synth = Synth(fonts, rng, None)
    images = []
    while len(images) < args.count:
        label = int(rng.integers(0, 10))
        img = synth.render(label, int(rng.integers(len(fonts))))
        if img is None:
            continue
        # いろいろな大きさ・縦横比でも比べる
        if rng.random() < 0.3:
            import cv2

            w = int(rng.integers(20, 90))
            h = int(rng.integers(20, 90))
            img = cv2.resize(img, (w, h), interpolation=cv2.INTER_LINEAR)
        images.append(np.ascontiguousarray(img))

    with tempfile.TemporaryDirectory() as tmp:
        inp = Path(tmp) / "cells.bin"
        outp = Path(tmp) / "out.bin"
        with open(inp, "wb") as f:
            f.write(struct.pack("<I", len(images)))
            for img in images:
                h, w = img.shape[:2]
                rgba = np.concatenate([img, np.full((h, w, 1), 255, np.uint8)], axis=2)
                f.write(struct.pack("<II", w, h))
                f.write(rgba.tobytes())
        subprocess.run(["node", str(HERE / "parity.mjs"), str(inp), str(outp)], check=True)
        raw = outp.read_bytes()

    rec = 1 + 784 * 4
    kind_mismatch = 0
    max_diff = 0.0
    digits = 0
    for i, img in enumerate(images):
        js_kind = KINDS[raw[i * rec]]
        js_tensor = np.frombuffer(raw[i * rec + 1 : (i + 1) * rec], dtype="<f4").reshape(28, 28)
        res = extract_single_cell(img)
        if res.kind != js_kind:
            kind_mismatch += 1
            print(f"  判定が違う: #{i} python={res.kind} js={js_kind} size={img.shape[1]}x{img.shape[0]}")
            continue
        if res.kind == "digit":
            digits += 1
            max_diff = max(max_diff, float(np.abs(res.tensor - js_tensor).max()))
    print(f"{len(images)} 枚: 判定の不一致 {kind_mismatch} 枚 / 数字 {digits} 枚の 28x28 の最大差 {max_diff:.2e}")
    ok = kind_mismatch == 0 and max_diff < 1e-4
    print("一致しています" if ok else "一致していません")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
