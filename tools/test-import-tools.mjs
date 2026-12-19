import { seedDemo } from './fixtures-demo.mjs';
﻿// 导入工具：批量填答案 / 重排 / 智能指数
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import { autoSuperscript, autoDegree, superscriptSuggestions, normalizeOptions, confidenceOf } from '../src/modules/importer/normalize.js';
import { autoWrapMath } from '../src/modules/importer/mathify.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n导入工具测试\n');

const src = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');

await test('校对页：批量填答案/清空/清理放出来，其余工具已删', () => {
  for (const k of ['data-batch-answer', 'data-wipe', 'data-clear']) {
    assert.ok(src.includes(k), `缺 ${k}`);
  }
  // data-cross-page 曾经是清理掉的空按钮（当时没有实现），2026-11-21 接上真功能后回归：
  // 导入时自动合并跨页题，这里给手动入口，合并可撤销（见 test-cross-page.mjs）。
  for (const k of ['data-reorder', 'data-supsub', 'data-import', 'data-pass-clean', 'data-pass-answer', 'proof-tools']) {
    assert.ok(!src.includes(k), `应删除 ${k}`);
  }
  assert.ok(!src.includes('data-formula-ocr'), '公式图转 LaTeX 入口应已移除');
});

await test('题图只保留删除 / 移动，不再有「识别成公式」', () => {
  assert.ok(!src.includes('data-img-ocr'), '识别成公式入口应已移除');
  assert.ok(src.includes('data-img-del'));
  assert.ok(src.includes('data-img-move'));
});

await test('批量填答案：能解析「题号 答案」', () => {
  const parse = (text) => {
    const map = new Map();
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(\d{1,3})\s*[.．、:：]?\s+(.+?)\s*$/.exec(line);
      if (m) map.set(m[1], m[2].trim());
    }
    return map;
  };
  const map = parse('1 B\n2 A\n21 -1<x<3\n');
  assert.equal(map.get('1'), 'B');
  assert.equal(map.get('21'), '-1<x<3');
  assert.equal(map.size, 3);
});

await test('智能指数：建议函数保留供诊断', () => {
  const s = superscriptSuggestions('函数 f(x)=x2−1');
  assert.ok(s.some((x) => x.from === 'x2' && x.to === 'x^{2}'));
});

await test('智能指数已揉进识别：x2 自动上标，5100 不误判', () => {
  assert.equal(autoSuperscript('函数 f(x)=x2−1'), '函数 f(x)=x^{2}−1');
  assert.equal(autoSuperscript('全校 5100 人'), '全校 5100 人');
  const out = autoWrapMath('x2 + 3x = 0');
  assert.ok(out.includes('x^{2}') && out.includes('$'), `识别阶段应自动上标并包裹：${out}`);
});

await test('度数纠错：只在紧邻角度语境转，人数/金额不误伤', () => {
  assert.match(autoDegree('在△ABC中，∠A=5100，求∠B'), /51\^\{\\circ\}/);
  assert.match(autoDegree('已知 sin5100 的值'), /sin 51\^\{\\circ\}/);
  assert.match(autoDegree('角A=5100 时成立'), /51\^\{\\circ\}/);
  assert.equal(autoDegree('全校有 5100 人'), '全校有 5100 人');
  assert.equal(autoDegree('这笔钱一共 5100 元'), '这笔钱一共 5100 元');
  assert.equal(autoDegree('某校 5100 名学生参加考试，其中角度为 30°'), '某校 5100 名学生参加考试，其中角度为 30°');
  const wrapped = autoWrapMath('已知 sin5100 的值');
  assert.ok(wrapped.includes('^{\\circ}') && wrapped.includes('$'), `识别阶段应转成度数公式：${wrapped}`);
});

await test('选项归一化：A．/B、/空 都能变标准', () => {
  const o = normalizeOptions(['A．甲', 'B、乙', 'C.', 'D. 丁']);
  assert.deepEqual(o, ['A. 甲', 'B. 乙', 'C. （空）', 'D. 丁']);
});

await test('可信度：没答案要扣分', () => {
  const withAns = confidenceOf({ stem: '已知函数 f(x)=x2', options: ['A.1', 'B.2', 'C.3', 'D.4'], answer: 'A', type: 'choice', no: '1' });
  const noAns = confidenceOf({ stem: '已知函数 f(x)=x2', options: ['A.1', 'B.2', 'C.3', 'D.4'], answer: '', type: 'choice', no: '1' });
  assert.ok(noAns < withAns, `${noAns} 应小于 ${withAns}`);
});

await test('校对模块能改草稿（批量工具依赖它）', async () => {
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await proof.addDrafts([{ stem: '题一', options: ['A.1'], answer: '', type: 'choice', no: '1', confidence: 85 }]);
  const list = await proof.list({ status: 'pending' });
  const d = list[0];
  await proof.update(d.id, { answer: 'B', type: 'solve' });
  const after = (await proof.list({ status: 'pending' }))[0];
  assert.equal(after.answer, 'B');
  assert.equal(after.type, 'solve');
  assert.equal(after.confidence, 85, '可信度不该丢');
});

console.log(`\n通过 ${passed} 项\n`);
