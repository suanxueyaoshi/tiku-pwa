// 用切图逐题重认：拆字段要稳、只写草稿、不冒充老师改动、不碰正式题库。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { splitCropText } from '../src/modules/importer/crop-ocr.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

await test('单题识别文本拆成题干/选项/答案/解析', () => {
  const r = splitCropText([
    '已知集合 M={1,2}, N={2,3,x}, 若 M=N, 则实数 x 的值是（  ）',
    'A. 1',
    'B. 2',
    'C. 3',
    'D. 4',
    '答案：C',
    '解析：因为 M=N，所以 2∈M，得 x=3。',
  ].join('\n'));
  assert.equal(r.options.length, 4);
  assert.equal(r.options[2], 'C. 3');
  assert.equal(r.answer, 'C');
  assert.match(r.solution, /x=3/);
  assert.match(r.stem, /已知集合/);
  assert.doesNotMatch(r.stem, /答案|解析/);
});

await test('选项分隔符全角点/顿号/右括号都认', () => {
  const r = splitCropText('题干\nA．1\nB、2\nC)3\nD）4');
  assert.deepEqual(r.options.map((x) => x.slice(0, 1)), ['A', 'B', 'C', 'D']);
});

await test('没写「答案：」的正文不会被误当答案', () => {
  const r = splitCropText('求 x 的值。\n解得 x=1 或 x=2。');
  assert.equal(r.answer, '');
  assert.match(r.stem, /求 x 的值/);
  assert.match(r.stem, /解得/);
});

await test('界面接线：按钮只在有切图时出现，重认只写草稿并标来源', () => {
  const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(screen, /data-crop-ocr/);
  assert.match(screen, /recognizeCrop\(d\)/);
  assert.match(screen, /source:\s*'crop-ocr'/, '机器重认不冒充老师改动');
  assert.match(screen, /state\.all\.some\(\(x\) => x\.status === 'pending' && x\.sourceCrop\)/, '没有切图就不放按钮');
  assert.doesNotMatch(screen.slice(screen.indexOf('data-crop-ocr\']\')'), screen.indexOf('data-crop-ocr\']\')') + 2500), /approve|hardPut|question/, '重认不直接入库');
});

await test('识别提示词明确要求 LaTeX、选项分行、不解释', () => {
  const src = readFileSync(new URL('../src/modules/importer/crop-ocr.js', import.meta.url), 'utf8');
  assert.match(src, /LaTeX/);
  assert.match(src, /选项按 A\. B\. C\. D\. 分行/);
  assert.match(src, /不要解释/);
});

console.log(`\n通过 ${passed} 项\n`);
