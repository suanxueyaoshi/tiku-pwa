import { seedDemo } from './fixtures-demo.mjs';
﻿// ABCD 四项：学生入口、错误汉化、备份提醒、知识点来源筛选
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { navVisible, STUDENT_SCREENS } from '../src/modules/shell/index.js';
import { humanError } from '../src/ui/errors.js';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\nABCD 改动测试\n');

// A 学生入口
await test('A：学生只看到 3~4 个入口', () => {
  const visible = [...STUDENT_SCREENS];
  assert.ok(visible.includes('student-home') && visible.includes('student') && visible.includes('drill'));
  assert.equal(navVisible({ id: 'bank' }, false, 'student'), false);
  assert.equal(navVisible({ id: 'student-home' }, false, 'student'), true);
});

await test('A：账号后台页已删除', () => {
  assert.ok(!readFileSync('src/main.js', 'utf8').includes('admin-accounts'), '账号后台不应再注册');
});

await test('A：学生首页有「做作业」「刷题」两个按钮', () => {
  const src = readFileSync('src/screens/student-home.js', 'utf8');
  assert.ok(src.includes('data-go="student"') && src.includes('data-go="drill"'));
});

// B 错误汉化
await test('B：E_NOT_FOUND 翻成人话', () => {
  const msg = humanError({ code: 'E_NOT_FOUND', message: '找不到这张卷子' });
  assert.ok(!msg.includes('E_'), msg);
  assert.ok(msg.includes('找不到'), msg);
});

await test('B：网络错误也翻', () => {
  assert.ok(humanError(new Error('Failed to fetch')).includes('网络'));
});

await test('B：屏幕里不再直接 toast(err.message)', () => {
  const bad = [];
  for (const f of ['bank', 'compose', 'proof', 'drill', 'classes']) {
    const src = readFileSync(`src/screens/${f}.js`, 'utf8');
    if (/toast\((err|e)\.message\)/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], `这些还在直接弹英文：${bad.join(', ')}`);
});

// C 备份提醒已按用户要求移除
await test('C：备份提醒已移除，导出仍记时间', () => {
  assert.ok(readFileSync('src/screens/backup.js', 'utf8').includes('backup:lastExport'));
  const main = readFileSync('src/main.js', 'utf8');
  assert.ok(!main.includes('backup:lastExport'));
  assert.ok(!main.includes('还没备份过题库'));
});

// D 来源筛选
await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('D：能按知识点来源筛（自动/已核对/没标）', async () => {
  await bank.save({ type: 'choice', stem: '题A', options: ['A．1'], parts: [{ answer: 'A' }], conceptIds: ['c1'], conceptSource: 'auto' });
  await bank.save({ type: 'choice', stem: '题B', options: ['A．1'], parts: [{ answer: 'A' }], conceptIds: ['c1'], conceptSource: 'verified' });
  await bank.save({ type: 'choice', stem: '题C', options: ['A．1'], parts: [{ answer: 'A' }] });

  const auto = await bank.list({ conceptSource: 'auto' });
  const none = await bank.list({ conceptSource: 'none' });
  const verified = await bank.list({ conceptSource: 'verified' });
  assert.equal(auto.total, 1, 'auto 数不对');
  assert.equal(verified.total, 1, 'verified 数不对');
  assert.ok(none.total >= 1, 'none 数不对');
});

await test('D：题库页有"知识点来源"下拉', () => {
  assert.ok(readFileSync('src/screens/bank.js', 'utf8').includes('data-f="conceptSource"'));
});

console.log(`\n通过 ${passed} 项\n`);
