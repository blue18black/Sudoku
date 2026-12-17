# 数字分類モデルの学習

アプリ(ブラウザ)が使う数字分類モデル `model/`(TensorFlow.js 形式)を作るためのスクリプトです。
**アプリを動かすだけなら、ここは不要です**(学習済みのモデルがリポジトリに入っています)。

## 仕組み

1. **フォントを集める**(`fonts.py`)
   OS に入っているフォント(許可リスト)と、Google Fonts・DejaVu から指定のフォントをダウンロードします。
   1〜9 が描けないフォントや記号フォントは自動で除外します。
   ファミリー単位で約12%を「検証用」に回し、学習には使いません(初めて見る書体での精度を測るため)。
2. **学習データを作る**(`generate_data.py`)
   1マス分の画像(50×50。周りのマスの数字や格子線も含む)を合成し、
   **アプリと同じ前処理**(`cellproc.py` = `js/vision/extractCells.js` と同じ計算)で 28×28 にします。
   - 背景:白・紙の色・ダークモード・色付きハイライト
   - 数字の色:黒・灰色・青や赤など(記入した数字)、ダークモードでは明るい色
   - 書体の太さ(可変フォント)、太字化、斜体、わずかな回転
   - 格子線の太さ・位置のずれ、盤面補正のずれ、ぼけ、ノイズ、JPEG 圧縮、明るさのむら
   - MNIST の手書き数字を約6%混ぜる(記入した数字や手書き風の書体向け)
   - 「数字ではない」クラス:ゴミ、格子線の切れ端、隣のマスからはみ出した数字、選択枠、影、走り書き
     (前処理で空きと判定されるものは分類器に届かないので含めない。細長い棒は「1」と区別できないので含めない)
3. **学習する**(`train.py`)
   小さな CNN(約9万パラメータ)を学習し、検証データの正解率と混同行列を表示して、
   `../model/` に TensorFlow.js 形式(重みは float16、約200KB)で書き出します。

クラス:`0` = 数字ではない、`1`〜`9` = 数字

## 手順

Python 3.12〜3.14 で確認しています。

```bash
cd training
python -m venv .venv
# Windows
.venv\Scripts\activate
# macOS / Linux
source .venv/bin/activate

pip install -r requirements.txt
pip install --no-deps tensorflowjs==4.22.0

python fonts.py           # フォントを集める(ダウンロードあり。数分)
python generate_data.py   # 学習データを作る(約15万枚。数分)
python train.py           # 学習して ../model/ に書き出す(CPU で数分)
```

- `python generate_data.py --preview preview.png` で、合成した画像と前処理後の 28×28 の見本を保存できます。
- `python check_parity.py` で、Python の前処理とアプリの JS の前処理が同じ結果になるかを確かめられます(Node.js が必要)。
  `js/vision/extractCells.js` を変えたときは、`cellproc.py` も同じように変えて、これで一致を確認してください。
- フォント・学習データ・学習の途中経過(`fonts_cache/`・`data/`・`runs/`)はリポジトリに含めません。

### tensorflowjs を --no-deps で入れる理由

`tensorflowjs` パッケージは、変換に使わない `tensorflow_decision_forests` や `jax` などに依存していて、
Windows では入らなかったり、読み込み時に失敗したりします。
`train.py` は、パッケージのうち Keras モデルを書き出す部分(`keras_h5_conversion`)だけを直接読み込むので、
依存関係なしで入れれば動きます。

## 書き出したあと

1. `tests/recognition.test.html`(合成画像での読み取りテスト)がすべて成功することを確認します。
2. `tests/accuracy.html` で、`tests/images/` の実際の画像の精度を確認します。
3. `model/model.json`・`model/group1-shard1of1.bin`・`model/metadata.json` をコミットします。

## 前処理を変えるとき

学習時と推論時の前処理がずれると精度が大きく落ちます。前処理(`js/vision/extractCells.js`)を変えたら、

1. `cellproc.py` を同じように変える
2. `python check_parity.py` で一致を確認する
3. 学習データを作り直して、学習し直す

の順に行ってください。
