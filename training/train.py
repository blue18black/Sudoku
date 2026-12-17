"""数字分類モデル(小さな CNN)を学習し、TensorFlow.js 形式で ../model/ に書き出す。

入力: 28x28 のインク量(0〜1。js/vision/extractCells.js と cellproc.py が作るもの)
出力: 10 クラス(0 = 数字ではない、1〜9 = 数字)の確率

ブラウザの CPU でも 81 マスを一瞬で処理できるよう、計算量の小さいモデルにしている。

使い方:
  python generate_data.py   # 先に学習データを作る
  python train.py           # 学習して ../model/ に書き出す
  python train.py --epochs 3 --no-export   # 動作確認だけ
"""

from __future__ import annotations

import argparse
import datetime
import importlib
import importlib.util
import json
import os
import sys
import types
from pathlib import Path

os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")
os.environ.setdefault("TF_USE_LEGACY_KERAS", "1")

import numpy as np  # noqa: E402
import tensorflow as tf  # noqa: E402
import tf_keras as keras  # noqa: E402

HERE = Path(__file__).resolve().parent
DATA_DIR = HERE / "data"
RUNS_DIR = HERE / "runs"
MODEL_DIR = HERE.parent / "model"
CLASS_NAMES = ["数字ではない"] + [str(d) for d in range(1, 10)]


def load(split: str):
    path = DATA_DIR / f"{split}.npz"
    if not path.exists():
        raise SystemExit(f"{path} がありません。先に python generate_data.py を実行してください。")
    with np.load(path) as z:
        x = z["x"].astype(np.float32)[..., None] / 255.0
        y = z["y"].astype(np.int64)
    return x, y


def build_model() -> keras.Model:
    L = keras.layers

    def conv(x, filters, padding="same"):
        x = L.Conv2D(filters, 3, padding=padding, use_bias=False)(x)
        x = L.BatchNormalization()(x)
        return L.ReLU()(x)

    inp = keras.Input((28, 28, 1), name="cell")
    x = conv(inp, 24)
    x = L.MaxPooling2D()(x)  # 14
    x = conv(x, 48)
    x = L.MaxPooling2D()(x)  # 7
    x = conv(x, 64)
    x = conv(x, 64, padding="valid")  # 5
    x = L.MaxPooling2D()(x)  # 2
    x = L.Flatten()(x)
    x = L.Dropout(0.3)(x)
    x = L.Dense(64, activation="relu")(x)
    x = L.Dropout(0.2)(x)
    out = L.Dense(10, activation="softmax", name="probs")(x)
    return keras.Model(inp, out, name="sudoku_digits")


def augment(x, y):
    """前処理後の 28x28 に少しだけ揺らぎを足す(強さのばらつき・かすれ)"""
    gain = tf.random.uniform([tf.shape(x)[0], 1, 1, 1], 0.8, 1.15)
    gamma = tf.random.uniform([tf.shape(x)[0], 1, 1, 1], 0.7, 1.4)
    x = tf.clip_by_value(tf.pow(x, gamma) * gain, 0.0, 1.0)
    noise = tf.random.normal(tf.shape(x), 0.0, 0.02)
    x = tf.clip_by_value(x + noise * tf.cast(x > 0, tf.float32), 0.0, 1.0)
    return x, y


def confusion(y_true, y_pred, n=10):
    m = np.zeros((n, n), dtype=np.int64)
    for t, p in zip(y_true, y_pred):
        m[t, p] += 1
    return m


def print_confusion(m):
    labels = ["空"] + [str(d) for d in range(1, 10)]
    print("混同行列(行 = 正解、列 = 予測)")
    print("      " + "".join(f"{l:>6}" for l in labels))
    for i, row in enumerate(m):
        print(f"{labels[i]:>5} " + "".join(f"{v:6d}" for v in row))


def import_keras_h5_conversion():
    """tensorflowjs のパッケージ全体を読み込むと、Windows にない依存
    (tensorflow_decision_forests など)で失敗するため、変換部分だけを読み込む"""
    spec = importlib.util.find_spec("tensorflowjs")
    if spec is None or not spec.submodule_search_locations:
        raise SystemExit("tensorflowjs が入っていません: pip install --no-deps tensorflowjs==4.22.0")
    pkg_dir = Path(list(spec.submodule_search_locations)[0])
    if "tensorflowjs" not in sys.modules:
        pkg = types.ModuleType("tensorflowjs")
        pkg.__path__ = [str(pkg_dir)]
        sys.modules["tensorflowjs"] = pkg
        conv = types.ModuleType("tensorflowjs.converters")
        conv.__path__ = [str(pkg_dir / "converters")]
        sys.modules["tensorflowjs.converters"] = conv
    return importlib.import_module("tensorflowjs.converters.keras_h5_conversion")


def export(model: keras.Model, metrics: dict) -> None:
    conv = import_keras_h5_conversion()
    MODEL_DIR.mkdir(exist_ok=True)
    for old in MODEL_DIR.glob("*.bin"):
        old.unlink()
    conv.save_keras_model(model, str(MODEL_DIR), quantization_dtype_map={"float16": "*"})
    meta = {
        "name": "sudoku-digits",
        "created": datetime.date.today().isoformat(),
        "input": "28x28x1 ink 0..1 (js/vision/extractCells.js)",
        "classes": list(range(10)),
        "classNote": "0 = not a digit, 1-9 = digits",
        **metrics,
    }
    (MODEL_DIR / "metadata.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    size = sum(p.stat().st_size for p in MODEL_DIR.iterdir() if p.is_file())
    print(f"書き出しました: {MODEL_DIR}(合計 {size / 1024:.0f} KB)")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--epochs", type=int, default=14)
    ap.add_argument("--batch", type=int, default=256)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--no-export", action="store_true")
    args = ap.parse_args()

    keras.utils.set_random_seed(args.seed)
    x_train, y_train = load("train")
    x_val, y_val = load("val")
    print(f"学習 {len(y_train)} 枚 / 検証 {len(y_val)} 枚(検証は学習に使っていない書体)")

    model = build_model()
    model.summary(print_fn=lambda s: print(s) if "params" in s.lower() else None)
    steps = int(np.ceil(len(y_train) / args.batch)) * args.epochs
    schedule = keras.optimizers.schedules.CosineDecay(args.lr, steps, alpha=0.02)
    model.compile(
        optimizer=keras.optimizers.Adam(schedule),
        loss=keras.losses.SparseCategoricalCrossentropy(),
        metrics=["accuracy"],
    )
    train_ds = (
        tf.data.Dataset.from_tensor_slices((x_train, y_train))
        .shuffle(20000, seed=args.seed)
        .batch(args.batch)
        .map(augment, num_parallel_calls=tf.data.AUTOTUNE)
        .prefetch(tf.data.AUTOTUNE)
    )
    val_ds = tf.data.Dataset.from_tensor_slices((x_val, y_val)).batch(1024)
    model.fit(train_ds, validation_data=val_ds, epochs=args.epochs, verbose=2)

    probs = model.predict(x_val, batch_size=1024, verbose=0)
    pred = probs.argmax(1)
    conf = probs.max(1)
    acc = float((pred == y_val).mean())
    print(f"\n検証データの正解率: {acc * 100:.2f}%")
    print_confusion(confusion(y_val, pred))
    for th in (0.5, 0.7, 0.8, 0.9):
        sure = conf >= th
        sure_acc = float((pred[sure] == y_val[sure]).mean()) if sure.any() else 0.0
        print(f"  確信度 {th:.1f} 以上: {sure.mean() * 100:5.1f}% のマス / その正解率 {sure_acc * 100:.2f}%"
              f" / 確信度が高いのに間違い {int(((pred != y_val) & sure).sum())} 件")

    RUNS_DIR.mkdir(exist_ok=True)
    model.save(RUNS_DIR / "model.h5")
    if not args.no_export:
        export(model, {"valAccuracy": round(acc, 5), "trainSamples": int(len(y_train)), "valSamples": int(len(y_val))})
    return 0


if __name__ == "__main__":
    sys.exit(main())
