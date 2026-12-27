import { seedDemo } from './fixtures-demo.mjs';
// 题库操作列三步改造：回收站、批量、抽屉
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n操作列三步改造测试\n');

const bankSrc = readFileSync('src/screens/bank.js', 'utf8');
const shellSrc = readFileSync('src/modules/shell/index.js', 'utf8');
const css = readFileSync('src/ui/app.css', 'utf8');
const mainSrc = readFileSync('src/main.js', 'utf8');

await test('第 1 步：有回收站页，且注册了', async () => {
  assert.ok(existsSync('src/screens/trash.js'), '缺 trash.js');
  assert.ok(mainSrc.includes('trashScreen'), '没注册');
  const t = readFileSync('src/screens/trash.js', 'utf8');
  assert.ok(t.includes('data-restore'), '没有恢复按钮');
  assert.ok(t.includes('data-purge'), '没有彻底删除');
});

await test('第 1 步：删除后能撤销（toastAction + restore）', async () => {
  assert.ok(shellSrc.includes('export function toastAction'));
  assert.ok(bankSrc.includes('toastAction('), '删除没用 toastAction');
  assert.ok(bankSrc.includes('bank.restore(id)'), '撤销没调带索引恢复的 bank.restore');
});

await test('第 1 步：删→回收站→恢复 真的通', async () => {
  await data.open({ adapter: createMemoryAdapter() });
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const q = await bank.save({ type: 'choice', stem: '测试题', options: ['A.1'], parts: [{ answer: 'A' }] });
  await bank.remove(q.id);
  const trashed = await data.trash('question');
  assert.equal(trashed.length, 1);
  await data.restore('question', q.id);
  const back = await bank.list({ limit: 10 });
  assert.ok(back.rows.some((x) => x.id === q.id), '恢复后不在题库里');
});

const batchSrc = readFileSync('src/screens/bank/batch.js', 'utf8');

await test('第 2 步：勾选框 + 全选 + 批量条都在', async () => {
  assert.ok(bankSrc.includes('data-check-all'), '缺全选');
  assert.ok(bankSrc.includes('data-select="'), '缺行勾选（data-select）');
  assert.ok(bankSrc.includes('data-batch-bar'), '缺批量条');
  assert.ok(batchSrc.includes('wireBatch'), '缺 wireBatch');
});

await test('第 2 步：批量动作齐全（篮/停用/恢复/共享/删除）', async () => {
  for (const k of ['data-batch-cart', 'data-batch-retire', 'data-batch-unretire', 'data-batch-share', 'data-batch-del', 'data-batch-clear']) {
    assert.ok(batchSrc.includes(k), `缺 ${k}`);
  }
});

await test('第 2 步：批量删除/共享前会确认', async () => {
  assert.ok(/data-batch-del[\s\S]{0,500}confirmAction\(/.test(batchSrc), '批量删除没确认');
  assert.ok(/data-batch-share[\s\S]{0,500}confirmAction\(/.test(batchSrc), '批量共享没确认');
});

const drawerSrc = readFileSync('src/screens/bank/drawer.js', 'utf8');
// 2026-11-15：编辑器抽到 question-editor.js，题库页与录题页共用（原样搬迁）
const editorSrc = readFileSync('src/screens/bank/question-editor.js', 'utf8');

await test('第 3 步：编辑是右侧抽屉（有样式 + 会加类）', async () => {
  assert.ok(css.includes('.editor-drawer'), '缺抽屉样式');
  assert.ok(editorSrc.includes("classList.add('editor-drawer')"), '共享编辑器没加抽屉类');
  assert.ok(drawerSrc.includes('function shut'), '没关闭逻辑');
  assert.ok(bankSrc.includes('createQuestionEditor('), '题库页要接共享编辑器（编辑已有题仍可用）');
});

await test('第 3 步：抽屉能用 Esc 关', async () => {
  assert.ok(drawerSrc.includes("e.key === 'Escape'"), '抽屉里没接 Esc');
});

await test('行内 5 个功能一个都没少', async () => {
  for (const k of ['data-add-cart', 'data-edit', 'data-retire', 'data-share', 'data-del']) {
    assert.ok(bankSrc.includes(k), `缺 ${k}`);
  }
});

console.log(`\n通过 ${passed} 项\n`);
