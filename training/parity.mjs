// check_parity.py から呼ばれる。Python が書いたマス画像を JS の extractSingleCell で処理して結果を書き出す。
// 入力: [件数 u32] + 件数 × ([幅 u32][高さ u32][RGBA バイト列])
// 出力: 件数 × ([種類 u8: 0 blank / 1 memo / 2 noise / 3 digit][28×28 float32])
import { readFileSync, writeFileSync } from 'node:fs';
import { extractSingleCell } from '../js/vision/extractCells.js';

const KINDS = { blank: 0, memo: 1, noise: 2, digit: 3 };
const [, , inPath, outPath] = process.argv;
const buf = readFileSync(inPath);
const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
let p = 0;
const count = view.getUint32(p, true);
p += 4;
const recordSize = 1 + 784 * 4;
const out = Buffer.alloc(count * recordSize);
for (let i = 0; i < count; i++) {
  const width = view.getUint32(p, true);
  const height = view.getUint32(p + 4, true);
  p += 8;
  const data = new Uint8ClampedArray(buf.buffer, buf.byteOffset + p, width * height * 4);
  p += width * height * 4;
  const res = extractSingleCell({ width, height, data });
  const o = i * recordSize;
  out[o] = KINDS[res.kind];
  if (res.tensor) Buffer.from(res.tensor.buffer).copy(out, o + 1);
}
writeFileSync(outPath, out);
