// 作业截止时间/留言：数据链路真跑 + 布置界面日期控件守卫
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n作业截止时间/留言测试\n');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

const q = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
await bank.cartAdd(q.id);
const paper = await compose.fromCart({ title: '小测' });
const cls = await klass.create({ name: '高一(1)班', grade: '高一' });
await klass.addMembersText(cls.id, '小明');
const full = await klass.get(cls.id);
const studentId = (full.members ?? []).find((m) => m.name === '小明').studentId;

let aid;
const dueAt = Date.parse('2026-12-25T18:00');

await test('布置时写入截止时间/留言，数据层存得下', async () => {
  const r = await assignment.create({
    title: '带截止的作业', paperId: paper.id, classIds: [cls.id], dueAt, note: '错题自己先改一遍',
  });
  aid = r.id;
  const a = await assignment.get(aid);
  assert.equal(a.dueAt, dueAt);
  assert.equal(a.note, '错题自己先改一遍');
});

await test('学生列表能读到截止时间和留言', async () => {
  await auth.logout();
  await auth.loginStudent({ joinCode: full.joinCode, studentId });
  const list = await assignment.listForStudent();
  const a = list.find((x) => x.id === aid);
  assert.ok(a, '作业应该出现在学生列表');
  assert.equal(a.dueAt, dueAt);
  assert.equal(a.note, '错题自己先改一遍');
});

await test('老师列表同样显示截止时间（界面模板带 dueAt）', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const src = readFileSync('src/screens/assignment.js', 'utf8');
  assert.match(src, /截止 \$\{new Date\(a\.dueAt\)\.toLocaleString\('zh-CN'\)\}/);
});

await test('布置界面用日期控件问截止，不让学生手打格式', () => {
  const src = readFileSync('src/screens/assignment.js', 'utf8');
  assert.match(src, /type: 'datetime-local'/);
  assert.match(src, /assignment\.create\(\{[^}]*dueAt[^}]*note/ms);
  const ask = readFileSync('src/ui/ask.js', 'utf8');
  assert.match(ask, /type = 'text'/);
  assert.match(ask, /type="\$\{esc\(type\)\}"/);
});

await test('不填截止/留言也能布置，不编造时间', async () => {
  const r = await assignment.create({ title: '无截止', paperId: paper.id, classIds: [cls.id] });
  const a = await assignment.get(r.id);
  assert.equal(a.dueAt, null);
  assert.equal(a.note, '');
});

console.log(`\n通过 ${passed} 项\n`);
