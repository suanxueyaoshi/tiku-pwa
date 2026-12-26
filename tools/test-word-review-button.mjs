// 守卫：讲评页「按图切题」按钮的 Word 分支——按题号切题，直接生成可讲的讲评卷。
// 真跑：Word 字节 → wordToReviewItems → compose.create(origin=review-word) → paper.open。
// 断言：题干/公式/表格/图/答案都在；正式题库没被写；只切本次 batch 的草稿。
// 用法：node tools/test-word-review-button.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as paper from '../src/modules/paper/index.js';
import * as proof from '../src/modules/proof/index.js';
import { wordToReviewItems } from '../src/modules/paper/word-review.js';

const FILE = new URL('./fixtures/2025春考数学.docx', import.meta.url);
const bytes = new Uint8Array(readFileSync(FILE));

let pass = 0;
async function test(name, fn) {
  try { const r = await fn(); pass++; console.log(`  ✓ ${name}`); return r; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; return null; }
}

await data.open({ adapter: createMemoryAdapter() });
// 首次启动必须先建立管理员；普通建号入口随后要求真实管理员会话。
await auth.bootstrapAdmin({ name: '测试管理员', account: '13800000000', password: 'admin12345' });
await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
await auth.createUser({ role: 'teacher', name: '张老师', account: '13800000001', password: 'zhang12345' });
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n讲评按钮 Word 按题号切题 守卫测试\n');

let cut = null;
await test('Word 按题号切题：切出自带题干的 items', async () => {
  cut = await wordToReviewItems(bytes, { fileName: '2025春考数学.docx', subject: 'math' });
  assert.ok(cut.items.length > 0, '应切出题目');
  assert.ok(cut.batchId, '应带批次号');
  const withStem = cut.items.filter((x) => String(x.question?.stem || '').trim());
  assert.ok(withStem.length > 0, '至少一题带题干');
  console.log(`    切出 ${cut.items.length} 题，带题干 ${withStem.length}，批次 ${cut.batchId}`);
});

await test('公式/表格/图快照都在 item 里（不依赖题库）', async () => {
  const all = cut.items.map((x) => x.question);
  const latex = all.filter((q) => /\$|\\frac|\\sqrt/.test(q.stem || ''));
  const tables = all.filter((q) => (q.tables ?? []).length);
  const images = all.filter((q) => (q.images ?? []).length);
  const answers = all.filter((q) => String(q.parts?.[0]?.answer || '').trim());
  assert.ok(latex.length, '应有 LaTeX 公式题干');
  assert.ok(tables.length || images.length, '应有表格或图');
  assert.ok(answers.length, '应有答案');
  console.log(`    公式题 ${latex.length}，表 ${tables.length}，图 ${images.length}，带答案 ${answers.length}`);
});

await test('只切本次 batch 的草稿：别批草稿不被混进来', async () => {
  // 造一条别的批次草稿，确认不会进讲评卷
  await proof.addDrafts([{ no: '999', stem: '别批次的野题', answer: 'x', batchId: 'b_other', sourceDocId: '' }]);
  const again = await wordToReviewItems(bytes, { fileName: '2025春考数学.docx', subject: 'math' });
  const stray = again.items.filter((x) => /别批次的野题/.test(x.question?.stem || ''));
  assert.equal(stray.length, 0, '别批草稿不能进讲评卷');
});

let pid = null;
await test('compose.create origin=review-word → paper.open 拿到题目', async () => {
  const r = await compose.create({ title: 'Word讲评·实测', items: cut.items, origin: 'review-word' });
  pid = r.id;
  const opened = await paper.open(pid);
  assert.equal(opened.paper.origin, 'review-word');
  assert.equal(opened.items.length, cut.items.length);
  const withStem = opened.items.filter((it) => String(it.question?.stem || '').trim());
  assert.ok(withStem.length > 0, '讲评页应拿到题干');
  assert.ok(opened.items.some((it) => (it.question?.parts?.[0]?.answer || '')));
  console.log(`    讲评卷 ${opened.items.length} 题，题干 ${withStem.length}`);
});

await test('铁律：正式题库没被写（草稿只进校对队列）', async () => {
  const { rows } = await data.list('question', { limit: 1000 });
  assert.equal(rows.length, 0, '按题号切题不能写正式题库');
  const drafts = await proof.list({ status: 'pending' });
  assert.ok(drafts.length > 0, '草稿应留在校对队列');
});

console.log(`\n通过 ${pass} 项\n`);
