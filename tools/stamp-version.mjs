// 公開する前に実行する: node tools/stamp-version.mjs
// 確認だけする(古ければ終了コード 1): node tools/stamp-version.mjs --check
//
// GitHub Pages などの静的ホスティングでは、ブラウザのキャッシュに古いファイルが残り、
// 新しいファイルと混ざって動かなくなることがある。それを防ぐために:
//   - 各ファイルの内容のハッシュを ?v=... として URL に付ける(index.html の import map と link/script)
//     → 中身が変わったファイルだけ URL が変わり、古いキャッシュが使われない
//   - アプリのバージョン(全ファイルのハッシュから作る)を js/version.js・version.json・index.html に書く
//     → 実行中に新しいバージョンの公開や、古いファイルの混在に気づけるようにする
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const VERSION_JS = 'js/version.js';
const START = '<!-- version:start';
const END = '<!-- version:end -->';

function walk(dir) {
  const out = [];
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) out.push(...walk(rel));
    else out.push(rel);
  }
  return out;
}

function hashOf(buf, len = 10) {
  return createHash('sha256').update(buf).digest('hex').slice(0, len);
}

/** 改行コードの違い(Windows の CRLF)でハッシュが変わらないようにする */
function readNormalized(rel) {
  const buf = readFileSync(join(ROOT, rel));
  if (/\.(js|css|json|html)$/.test(rel)) return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
  return buf;
}

/** アプリが読み込むファイル(index.html 自身は除く) */
export function appFiles() {
  const js = walk('js').filter((f) => f.endsWith('.js'));
  const model = existsSync(join(ROOT, 'model')) ? walk('model').filter((f) => /\.(json|bin)$/.test(f)) : [];
  return ['style.css', ...js, ...model].map((f) => f.split(sep).join('/')).sort();
}

export function versionJsSource(version) {
  return (
    '// アプリのバージョン。tools/stamp-version.mjs が書き換えます(手で編集しないでください)\n' +
    `export const APP_VERSION = '${version}';\n`
  );
}

/** すべての生成物を計算する(ファイルは書かない) */
export function computeStamp() {
  const files = appFiles();
  const hashes = {};
  for (const f of files) if (f !== VERSION_JS) hashes[f] = hashOf(readNormalized(f));
  const version = hashOf(Buffer.from(JSON.stringify(hashes)), 12);
  const versionJs = versionJsSource(version);
  hashes[VERSION_JS] = hashOf(Buffer.from(versionJs, 'utf8'));

  const imports = {};
  for (const f of files) if (f.endsWith('.js')) imports[`./${f}`] = `./${f}?v=${hashes[f]}`;
  const importMap = JSON.stringify({ imports }, null, 2)
    .split('\n')
    .map((l, i) => (i === 0 ? l : `  ${l}`))
    .join('\n');
  const block =
    `${START}(tools/stamp-version.mjs が書き換えます。手で編集しないでください) -->\n` +
    `  <meta name="app-version" content="${version}">\n` +
    `  <script type="importmap">\n  ${importMap}\n  </script>\n` +
    `  <link rel="stylesheet" href="style.css?v=${hashes['style.css']}">\n` +
    `  <script type="module" src="js/main.js?v=${hashes['js/main.js']}"></script>\n` +
    `  ${END}`;
  const versionJson = JSON.stringify({ version, files }, null, 2) + '\n';
  return { version, versionJs, versionJson, block, files };
}

function replaceBlock(html, block) {
  const s = html.indexOf(START);
  const e = html.indexOf(END);
  if (s < 0 || e < 0 || e < s) throw new Error(`index.html に「${START}」〜「${END}」の目印がありません`);
  return html.slice(0, s) + block + html.slice(e + END.length);
}

/** 今のファイルが最新の刻印と一致しているか。一致しないファイル名の一覧を返す */
export function checkStamp() {
  const st = computeStamp();
  const stale = [];
  const read = (rel) => (existsSync(join(ROOT, rel)) ? readFileSync(join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n') : null);
  if (read(VERSION_JS) !== st.versionJs) stale.push(VERSION_JS);
  if (read('version.json') !== st.versionJson) stale.push('version.json');
  const html = read('index.html');
  try {
    if (!html || replaceBlock(html, st.block) !== html) stale.push('index.html');
  } catch {
    stale.push('index.html');
  }
  return { version: st.version, stale };
}

function main() {
  const check = process.argv.includes('--check');
  if (check) {
    const { version, stale } = checkStamp();
    if (stale.length) {
      console.error(`バージョンの刻印が古くなっています(${stale.join(', ')})。node tools/stamp-version.mjs を実行してください。`);
      process.exitCode = 1;
    } else {
      console.log(`バージョンの刻印は最新です(${version})。`);
    }
    return;
  }
  const st = computeStamp();
  writeFileSync(join(ROOT, VERSION_JS), st.versionJs);
  writeFileSync(join(ROOT, 'version.json'), st.versionJson);
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const eol = html.includes('\r\n') ? '\r\n' : '\n';
  const next = replaceBlock(html.replace(/\r\n/g, '\n'), st.block).replace(/\n/g, eol);
  writeFileSync(join(ROOT, 'index.html'), next);
  console.log(`バージョン ${st.version} を書き込みました(対象 ${st.files.length} ファイル)。`);
  console.log(`  ${relative(process.cwd(), join(ROOT, VERSION_JS))}, version.json, index.html`);
}

const self = resolve(fileURLToPath(import.meta.url)).toLowerCase();
if (process.argv[1] && resolve(process.argv[1]).toLowerCase() === self) main();
