// 模块拆分后的门面守护（2026-11-23）
// importer/index.js 把规则切题拆到 split-rules.js、compose/index.js 把导出配置拆到 export-options.js，
// 都靠 index.js 再导出维持老调用方路径。这里用真实调用（不是源码字符串断言）守住门面不打折。
import assert from 'node:assert/strict';
import * as importer from '../src/modules/importer/index.js';
import * as compose from '../src/modules/compose/index.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n模块拆分门面守护\n');

test('importer 门面：切题四件仍能从 index.js 拿到且是函数', () => {
  for (const name of ['splitPaper', 'splitByStructure', 'upgradeTypeByAnswer', 'shouldKeepDuplicateNos']) {
    assert.equal(typeof importer[name], 'function', `${name} 必须从 importer/index.js 再导出`);
  }
});

test('importer 门面：splitPaper 真能切出题（拆到 split-rules.js 后行为不变）', () => {
  const r = importer.splitPaper('1. 求 x+1 的值\n2. 求 y-1 的值');
  assert.ok(Array.isArray(r.questions) && r.questions.length >= 1, '至少切出一道题');
  assert.equal(r.questions[0].no, '1');
});

test('importer 门面：shouldKeepDuplicateNos 判断题号重启仍可用', () => {
  assert.equal(typeof importer.shouldKeepDuplicateNos('1. a\n2. b'), 'boolean');
  assert.equal(importer.shouldKeepDuplicateNos('1. a\n2. b\n3. c\n1. d'), true, '题号重启应保留重号');
});

test('importer 门面：dedupeDrafts 仍留在 index.js（历史断言 test-daily-ux 依赖）', () => {
  assert.equal(typeof importer.dedupeDrafts, 'function');
  const out = importer.dedupeDrafts([{ no: 1, stem: '同一题' }, { no: 1, stem: '同一题' }]);
  assert.equal(out.length, 1, '重复题只留一条');
});

test('compose 门面：effectivePaper / exportFileName 仍能从 index.js 拿到', () => {
  assert.equal(typeof compose.effectivePaper, 'function');
  assert.equal(typeof compose.exportFileName, 'function');
});

test('compose 门面：effectivePaper 换纸只出内存副本，原卷不改', () => {
  const before = { title: '测试卷', layout: { paper: 'A4', columns: 1 } };
  const copy = compose.effectivePaper(before, { paperSize: 'a3', content: 'student' });
  assert.equal(copy.layout.paper, 'A3');
  assert.equal(copy.layout.columns, 2);
  assert.equal(before.layout.paper, 'A4', '原卷一个字不改');
  assert.equal(before.layout.columns, 1);
});

test('compose 门面：exportFileName 命名口径不变', () => {
  assert.equal(
    compose.exportFileName({ title: '高二数学' }, { content: 'student', paperSize: 'a3', format: 'docx' }),
    '高二数学-学生卷-A3.docx',
  );
});

console.log(`\n通过 ${passed} 项\n`);
