// 这份真实期末卷暴露的三个问题：题型靠章节、题号后跟数字、页脚混进选项
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as parser from '../src/modules/parser/index.js';
import { splitPaper } from '../src/modules/importer/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n真实期末卷回归测试\n');

const FILE = '_产出/_mid24A.docx';
if (!existsSync(FILE)) { console.log('（缺样本，跳过）'); process.exit(0); }

const parsed = await parser.parseDocx(new Uint8Array(readFileSync(FILE)));
const sp = splitPaper(parsed.text);
const types = sp.questions.reduce((a, q) => { a[q.type] = (a[q.type] ?? 0) + 1; return a; }, {});

await test('切出 30 题（原来只有 29，第 16 题被并进第 15 题）', () => {
  assert.equal(sp.questions.length, 30, `实际 ${sp.questions.length}`);
});

await test('选择题 20 道（原来 19）', () => {
  assert.equal(types.choice, 20, JSON.stringify(types));
});

await test('第 16 题的题干是"361°，不是被当成小数吃掉"', () => {
  const q = sp.questions.find((x) => x.no === '16');
  assert.ok(q, '没有第 16 题');
  assert.ok(String(q.stem).includes('361'), String(q.stem).slice(0, 40));
});

await test('每个选择题都恰好 4 个选项（原来第 15 题有 8 个）', () => {
  for (const q of sp.questions.filter((x) => x.type === 'choice')) {
    assert.equal((q.options ?? []).length, 4, `第 ${q.no} 题有 ${(q.options ?? []).length} 个`);
  }
});

await test('页脚没混进选项（"考试科目/班级/姓名"）', () => {
  const bad = sp.questions.filter((q) => (q.options ?? []).some((o) => /考试科|班级：|姓名：/.test(o)));
  assert.deepEqual(bad.map((q) => q.no), []);
});

await test('体检报告会点出"没答案"；号全时不误报"顺序乱"', () => {
  // 这份卷 30 个号 1–30 齐全，题号看似"乱序"只是多行题干导致解析错位，
  // 属于误报，不应提示（#4 修复：仅"缺号 + 顺序乱"同时出现才报）。
  assert.ok((sp.warnings ?? []).some((w) => w.includes('答案')), JSON.stringify(sp.warnings));
  assert.ok(!(sp.warnings ?? []).some((w) => w.includes('顺序')), JSON.stringify(sp.warnings));
});

console.log(`\n通过 ${passed} 项\n`);
