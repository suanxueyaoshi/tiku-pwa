import { seedDemo } from './fixtures-demo.mjs';
// PDF / 图片导入 + 答案解析
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import { parsePdf } from '../src/modules/parser/pdf.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\nPDF / 图片导入测试\n');

const PDF = '_产出/_pdf_test.pdf';

await test('PDF：能读出页数和文字', async () => {
  if (!existsSync(PDF)) { console.log('    （缺样本，跳过）'); return; }
  const r = await parsePdf(new Uint8Array(readFileSync(PDF)));
  assert.ok(r.pages > 0, '页数');
  assert.ok(r.hasText, '应该有文字层');
  assert.ok(r.text.length > 500, `字数 ${r.text.length}`);
});

await test('PDF：分数/上标启发式（文本层）', async () => {
  const sample = '_产出/_pdf23.pdf';
  if (!existsSync(sample)) { console.log('    （缺样本，跳过）'); return; }
  const r = await parsePdf(new Uint8Array(readFileSync(sample)));
  assert.match(r.text, /\\frac\{3\}\{5\}/, '分数 3/5 应还原');
  assert.match(r.text, /sin\^\{4\}/, '上标 sin^4 应还原');
});

await test('importFile 认得 .pdf（走 PDF 分支）', async () => {
  if (!existsSync(PDF)) return;
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const r = await importer.importFile('卷子.pdf', new Uint8Array(readFileSync(PDF)));
  assert.equal(r.kind, 'pdf');
  assert.ok(typeof r.pages === 'number');
});

await test('图片导入失败时给出人话错误，或保留原图等待手动录入', async () => {
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const fake = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let msg = ''; let manual = false;
  try { const r = await importer.importFile('拍照.png', fake); manual = Boolean(r.manual); } catch (e) { msg = e.message; }
  assert.ok(msg.length > 0 || manual, '应该给出错误，或保留原图等待手动录入');
});

await test('答案段：三种写法都能解析', async () => {
  const a = importer.splitAnswerKey('题\n\n参考答案\n1.B 2.A 3.C');
  assert.equal(a.answers['1'].answer, 'B');
  const b = importer.splitAnswerKey('题\n\n答案\n1-5 BCDAB');
  assert.equal(b.answers['5'].answer, 'B');
  const c = importer.splitAnswerKey('题\n\n答案：1—5：BCDAB');
  assert.equal(c.answers['3'].answer, 'D');
});

await test('题目里的"答案：C"不会被当成答案段标题', async () => {
  const r = importer.splitAnswerKey('1. 求值（ ）\n答案：C\n2. 下一题（ ）');
  assert.equal(r.body.includes('2. 下一题'), true, '第二题不该被切掉');
  assert.deepEqual(r.answers, {});
});

console.log(`\n通过 ${passed} 项\n`);
