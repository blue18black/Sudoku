// Node でテストを実行する: node tests/run-node.mjs
// (Worker を使うテストはブラウザの tests/solver.test.html で実行する)
import { allPureTests } from './solver.test.js';
import { visionUnitTests } from './vision.unit.test.js';
import { readUnitTests } from './read.unit.test.js';
import { cameraUnitTests } from './camera.unit.test.js';
import { runTests } from './harness.js';

const results = await runTests([...allPureTests, ...visionUnitTests, ...readUnitTests, ...cameraUnitTests], (r) => {
  const mark = r.ok ? 'OK  ' : 'FAIL';
  console.log(`${mark} ${r.name} (${r.ms.toFixed(1)}ms)${r.ok ? '' : `\n     ${r.error}`}`);
});
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} 件成功`);
process.exitCode = failed ? 1 : 0;
