// 改法记忆 UI 接入回归：确认入口、候选合并、采用路径、重建时机都在。
// 只做静态源码检查（PWA 无编译链，DOM 测试不适用）；逻辑本身见 test-correction-memory-final.mjs。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const source = read('src/screens/proof.js');
const toolbar = read('src/screens/proof/toolbar.js');
const panel = read('src/screens/proof/memory-panel.js');

let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log('ok - ' + name); };

ok('工具条有「改法记忆」入口且有说明', () => {
  assert.match(toolbar, /data-memory/);
  assert.match(toolbar, /改法记忆/);
  assert.match(toolbar, /只给候选/);
});

ok('校对页加载面板并绑定入口', () => {
  assert.match(source, /openMemoryPanel/);
  assert.match(source, /querySelector\('\[data-memory\]'\)/);
});

ok('记忆候选合并进修改建议卡片，标记来源', () => {
  assert.match(source, /suggestEdits\(d, state\.memory/);
  assert.match(source, /c\.rule === 'memory' \? `你以前改过/);
  assert.match(source, /修改建议/);
});

ok('采用候选只写草稿：options 用数组口径，不走 valuePatch 字符串化', () => {
  assert.match(source, /c\.field === 'options' && Array\.isArray\(c\.to\)/);
  assert.match(source, /\{ options: c\.to\.map/);
  assert.match(source, /await proof\.update\(d\.id, patch\)/);
  assert.match(source, /仍需确认才入库/);
});

ok('入库成功后后台重建记忆，不阻塞、不打扰', () => {
  assert.match(source, /await proof\.approve\(d\.id, patch, \{ force: forceDup, approval \}\)/);
  assert.match(source, /rebuildMemory\(\)\.then/);
  assert.doesNotMatch(source, /await rebuildMemory\(\);\s*\n\s*await advance/);
});

ok('批量快速过也走审批闸门，不自动确认低可信度题', () => {
  assert.match(source, /async function approveBulkWithGate\(d, patch\)/);
  assert.match(source, /err\.code === 'E_APPROVAL_CONFIRM'/);
  assert.match(source, /approval = \{ \.\.\.\(err\.approval \?\? \{\}\), confirmed: true, forced: false, reason: '' \}/);
  assert.match(source, /approveBulkWithGate\(d, patch\)/);
});

ok('面板能停用规则、扫草稿、从错例包重建', () => {
  assert.match(panel, /data-toggle/);
  assert.match(panel, /data-scan/);
  assert.match(panel, /data-import/);
  assert.match(panel, /tiku-feedback-v/);
  assert.match(panel, /mergeKeepDisabled/);
});

ok('面板不上传、不承诺模型变聪明', () => {
  assert.doesNotMatch(panel, /fetch\(|XMLHttpRequest|越用越聪明|模型会自己变准/);
});

console.log(`\n${passed}/${passed} passed`);
