// カメラ(getUserMedia)で盤面を撮る。
// - 背面カメラを優先(facingMode: environment)。条件が合わなければ条件を緩めて再試行
// - <video> は playsinline / muted / autoplay(iOS Safari でインライン再生するため)
// - 撮影・画面の移動・タブが隠れたときは、必ずすべてのトラックを止める
// - 使えない理由は日本語で返す(呼び出し側は「端末のカメラアプリで撮る」に切り替える)

/** 映像が出るまでの待ち時間 */
const START_TIMEOUT_MS = 12000;
/** getUserMedia の待ち時間(許可を求めるダイアログを読んでいる時間も含むので長め) */
const PERMISSION_TIMEOUT_MS = 60000;

/** この環境で getUserMedia を使えるか(使えなければ理由も返す) */
export function cameraSupport() {
  if (typeof window === 'undefined') return { ok: false, reason: 'unsupported' };
  if (window.isSecureContext === false) return { ok: false, reason: 'insecure' };
  const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
  if (!md || typeof md.getUserMedia !== 'function') return { ok: false, reason: 'unsupported' };
  return { ok: true, reason: '' };
}

/**
 * カメラを使えない理由を、利用者向けの日本語にする
 * @param {any} err getUserMedia の例外、または cameraSupport().reason の文字列
 */
export function describeCameraError(err) {
  const name = typeof err === 'string' ? err : (err && err.name) || '';
  switch (name) {
    case 'insecure':
      return 'カメラを使うには、ページを HTTPS で開く必要があります。';
    case 'unsupported':
      return 'このブラウザではページ内でカメラを使えません。';
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'カメラの使用が許可されていません。ブラウザや端末の設定でカメラを許可すると使えます。';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return '使えるカメラが見つかりませんでした。';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'カメラを起動できませんでした。ほかのアプリがカメラを使っていないか確認してください。';
    case 'SecurityError':
      return 'セキュリティの設定により、カメラを使えません。';
    case 'TimeoutError':
      return 'カメラの起動が時間切れになりました。';
    default:
      return `カメラを起動できませんでした(${(err && err.message) || name || '不明なエラー'})。`;
  }
}

function timeoutError() {
  const e = new Error('カメラの起動が時間切れになりました');
  e.name = 'TimeoutError';
  return e;
}

export class CameraSession {
  /** @param {HTMLVideoElement} video */
  constructor(video) {
    this.video = video;
    /** @type {MediaStream|null} */
    this.stream = null;
    this.startSeq = 0;
    video.setAttribute('playsinline', '');
    video.setAttribute('webkit-playsinline', '');
    video.muted = true;
    video.autoplay = true;
  }

  get active() {
    return !!(this.stream && this.stream.getVideoTracks().some((t) => t.readyState === 'live'));
  }

  /**
   * カメラを起動して映像を表示する。失敗したら例外(name で理由が分かる)
   */
  async start() {
    const seq = ++this.startSeq;
    this.stop();
    const support = cameraSupport();
    if (!support.ok) {
      const e = new Error(support.reason);
      e.name = support.reason;
      throw e;
    }
    const attempts = [
      { audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } },
      { audio: false, video: { facingMode: { ideal: 'environment' } } },
      { audio: false, video: true },
    ];
    let stream = null;
    let lastErr = null;
    for (const constraints of attempts) {
      try {
        stream = await getStream(constraints);
        break;
      } catch (err) {
        lastErr = err;
        // 許可されていない・安全でないときは、条件を変えても同じなのでやめる
        if (err && (err.name === 'NotAllowedError' || err.name === 'SecurityError' || err.name === 'TimeoutError')) break;
      }
    }
    if (!stream) throw lastErr || new Error('カメラを起動できませんでした');
    if (seq !== this.startSeq) {
      // 起動を待っている間に止められた
      stopStream(stream);
      return false;
    }
    this.stream = stream;
    this.video.srcObject = stream;
    try {
      await withTimeout(waitForVideo(this.video), START_TIMEOUT_MS);
      await this.video.play().catch(() => {});
    } catch (err) {
      this.stop();
      throw err;
    }
    if (seq !== this.startSeq) {
      this.stop();
      return false;
    }
    return true;
  }

  /** すべてのトラックを止めて、映像を外す(何度呼んでもよい) */
  stop() {
    if (this.stream) stopStream(this.stream);
    this.stream = null;
    try {
      this.video.pause();
    } catch {
      /* 何もしない */
    }
    this.video.srcObject = null;
  }

  /** 起動待ちも含めて止める */
  cancel() {
    this.startSeq++;
    this.stop();
  }

  /**
   * いまの映像を canvas に描く(長辺 maxSide まで縮小)。映像がまだなければ null
   * @param {number} [maxSide]
   * @param {HTMLCanvasElement} [canvas] 使い回す canvas
   */
  grabFrame(maxSide = Infinity, canvas = document.createElement('canvas')) {
    const v = this.video;
    const w = v.videoWidth;
    const h = v.videoHeight;
    if (!w || !h || v.readyState < 2) return null;
    const s = Math.min(1, maxSide / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * s));
    const ch = Math.max(1, Math.round(h * s));
    if (canvas.width !== cw) canvas.width = cw;
    if (canvas.height !== ch) canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(v, 0, 0, cw, ch);
    return canvas;
  }

  /** 撮影:元の解像度の画像を JPEG の Blob にする */
  async captureBlob() {
    const canvas = this.grabFrame();
    if (!canvas) throw new Error('映像がまだ表示されていません。少し待ってから撮影してください。');
    const blob = await new Promise((resolve) => {
      try {
        canvas.toBlob(resolve, 'image/jpeg', 0.92);
      } catch {
        resolve(null);
      }
    });
    canvas.width = 0;
    canvas.height = 0;
    if (!blob) throw new Error('撮影した画像を保存できませんでした。');
    return blob;
  }
}

/** getUserMedia に時間切れを付ける。時間切れの後に届いたストリームは止める(カメラが点いたままにならないように) */
function getStream(constraints) {
  const p = navigator.mediaDevices.getUserMedia(constraints);
  return withTimeout(p, PERMISSION_TIMEOUT_MS).catch((err) => {
    if (err && err.name === 'TimeoutError') p.then(stopStream, () => {});
    throw err;
  });
}

function stopStream(stream) {
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
      /* 何もしない */
    }
  }
}

function waitForVideo(video) {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2 && video.videoWidth) {
      resolve();
      return;
    }
    const done = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error('映像を表示できませんでした'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', done);
      video.removeEventListener('error', fail);
    };
    video.addEventListener('loadeddata', done);
    video.addEventListener('error', fail);
  });
}

function withTimeout(p, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(timeoutError()), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}
