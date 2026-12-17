// Node でテストを実行する: node tests/run-node.mjs
// (Worker を使うテストはブラウザの tests/solver.test.html で実行する)
import { allPureTests } from './solver.test.js';
import { visionUnitTests } from './vision.unit.test.js';
import { readUnitTests } from './read.unit.test.js';
import { cameraUnitTests } from './camera.unit.test.js';
import { hintUnitTests } from './hints.unit.test.js';
import { runTests } from './harness.js';
import { checkStamp, appFiles } from '../tools/stamp-version.mjs';
import { readFileSync } from 'node:fs';

// 公開用のバージョンの刻印(Node でだけ確かめられる)
const versionTests = [
  {
    name: '公開用: バージョンの刻印が最新(古ければ node tools/stamp-version.mjs を実行)',
    fn() {
      const { stale } = checkStamp();
      if (stale.length) throw new Error(`刻印が古いファイル: ${stale.join(', ')}`);
    },
  },
  {
    name: '公開用: アプリが読み込む JavaScript がすべて import map に載っている',
    fn() {
      const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
      const map = JSON.parse(html.match(/<script type="importmap">([\s\S]*?)<\/script>/)[1]);
      for (const f of appFiles().filter((x) => x.endsWith('.js'))) {
        if (!map.imports[`./${f}`]) throw new Error(`import map にない: ${f}`);
      }
    },
  },
];

const results = await runTests([...allPureTests, ...visionUnitTests, ...readUnitTests, ...cameraUnitTests, ...hintUnitTests, ...versionTests], (r) => {
  const mark = r.ok ? 'OK  ' : 'FAIL';
  console.log(`${mark} ${r.name} (${r.ms.toFixed(1)}ms)${r.ok ? '' : `\n     ${r.error}`}`);
});
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 件成功`);
process.exitCode = failed ? 1 : 0;
