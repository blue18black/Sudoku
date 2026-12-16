// 画像ファイル(File / Blob)を読み込んで canvas にする。
// - createImageBitmap(EXIF の回転を反映)を優先し、だめなら <img> で読み込む
// - 長辺が maxSide を超えたら縮小する(iOS の canvas のメモリ上限対策)
// - 中間データ(ImageBitmap、オブジェクトURL)は必ず解放する

export const MAX_SIDE = 1600;
const MAX_FILE_BYTES = 60 * 1024 * 1024;

export class ImageLoadError extends Error {
  /** @param {string} message 日本語のメッセージ @param {'empty'|'too-large'|'not-image'|'heic'|'decode'|'memory'} code */
  constructor(message, code) {
    super(message);
    this.name = 'ImageLoadError';
    this.code = code;
  }
}

const HEIC_MESSAGE =
  'この画像形式(HEIC/HEIF)はこのブラウザでは読み込めません。スクリーンショットをPNGまたはJPEGで保存し直すか、iPhoneの「設定 → カメラ → フォーマット → 互換性優先」を選んでから撮り直してください。';
const DECODE_MESSAGE =
  '画像を読み込めませんでした。ファイルが壊れているか、対応していない形式です。スクリーンショットをPNGまたはJPEGで保存し直してください。';

function isHeic(blob) {
  const type = (blob.type || '').toLowerCase();
  const name = (blob.name || '').toLowerCase();
  return /hei[cf]/.test(type) || /\.(heic|heif)$/.test(name);
}

/**
 * @param {Blob} blob
 * @param {{maxSide?: number}} [options]
 * @returns {Promise<{canvas: HTMLCanvasElement, width: number, height: number,
 *   originalWidth: number, originalHeight: number, scale: number, name: string}>}
 */
export async function loadImageFromBlob(blob, { maxSide = MAX_SIDE } = {}) {
  if (!blob || typeof blob.size !== 'number') {
    throw new ImageLoadError('画像がありません。', 'empty');
  }
  if (blob.size === 0) {
    throw new ImageLoadError('空のファイルです。別の画像を選んでください。', 'empty');
  }
  if (blob.size > MAX_FILE_BYTES) {
    throw new ImageLoadError('画像ファイルが大きすぎます(60MBまで)。縮小するか、スクリーンショットを使ってください。', 'too-large');
  }
  const type = (blob.type || '').toLowerCase();
  if (type && !type.startsWith('image/')) {
    throw new ImageLoadError('画像ファイルではありません。PNG・JPEGなどの画像を選んでください。', 'not-image');
  }

  let source = null;
  try {
    source = await decodeWithImageBitmap(blob);
  } catch {
    source = null;
  }
  if (!source) {
    try {
      source = await decodeWithImgElement(blob);
    } catch {
      source = null;
    }
  }
  if (!source) {
    throw new ImageLoadError(isHeic(blob) ? HEIC_MESSAGE : DECODE_MESSAGE, isHeic(blob) ? 'heic' : 'decode');
  }

  try {
    const sw = source.width;
    const sh = source.height;
    if (!sw || !sh) throw new ImageLoadError(DECODE_MESSAGE, 'decode');
    const scale = Math.min(1, maxSide / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * scale));
    const h = Math.max(1, Math.round(sh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      releaseCanvas(canvas);
      throw new ImageLoadError('メモリが足りず画像を処理できませんでした。他のタブを閉じるか、小さい画像でお試しください。', 'memory');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source.image, 0, 0, w, h);
    // iOS ではメモリ不足のとき例外にならず真っ白になることがあるので、読み出せるか確かめる
    try {
      ctx.getImageData(0, 0, 1, 1);
    } catch {
      releaseCanvas(canvas);
      throw new ImageLoadError('メモリが足りず画像を処理できませんでした。他のタブを閉じるか、小さい画像でお試しください。', 'memory');
    }
    return {
      canvas,
      width: w,
      height: h,
      originalWidth: sw,
      originalHeight: sh,
      scale,
      name: blob.name || '',
    };
  } finally {
    source.release();
  }
}

async function decodeWithImageBitmap(blob) {
  if (typeof createImageBitmap !== 'function') return null;
  const bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  return {
    image: bmp,
    width: bmp.width,
    height: bmp.height,
    release: () => {
      try {
        bmp.close();
      } catch {
        /* 何もしない */
      }
    },
  };
}

function decodeWithImgElement(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    let done = false;
    const cleanup = () => {
      URL.revokeObjectURL(url);
    };
    const fail = () => {
      if (done) return;
      done = true;
      cleanup();
      img.src = '';
      reject(new Error('decode failed'));
    };
    img.onload = () => {
      if (done) return;
      done = true;
      cleanup();
      // 現在のブラウザは <img> でも EXIF の回転を反映する(image-orientation: from-image が既定)
      resolve({
        image: img,
        width: img.naturalWidth,
        height: img.naturalHeight,
        release: () => {
          img.src = '';
        },
      });
    };
    img.onerror = fail;
    setTimeout(fail, 30000);
    img.decoding = 'async';
    img.src = url;
  });
}

/** canvas のメモリを解放する(iOS では width/height を 0 にしないと解放されにくい) */
export function releaseCanvas(canvas) {
  if (!canvas) return;
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    /* 何もしない */
  }
}

/** canvas 全体の ImageData を取得する */
export function getCanvasImageData(canvas) {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
