// カメラが使えない理由の表示のテスト(ブラウザ・Node 共通)
import { describeCameraError } from '../js/input/camera.js';
import { assert } from './harness.js';

function named(name, message = '') {
  const e = new Error(message);
  e.name = name;
  return e;
}

export const cameraUnitTests = [
  {
    name: 'カメラ: 使えない理由を日本語で説明する',
    fn() {
      assert(describeCameraError('insecure').includes('HTTPS'));
      assert(describeCameraError('unsupported').includes('このブラウザ'));
      assert(describeCameraError(named('NotAllowedError')).includes('許可'));
      assert(describeCameraError(named('NotFoundError')).includes('見つかりません'));
      assert(describeCameraError(named('NotReadableError')).includes('ほかのアプリ'));
      assert(describeCameraError(named('TimeoutError')).includes('時間切れ'));
      const other = describeCameraError(named('WeirdError', 'なにか'));
      assert(other.includes('なにか'), other);
      assert(describeCameraError(null).length > 0);
    },
  },
];
