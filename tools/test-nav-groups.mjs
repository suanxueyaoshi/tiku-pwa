// 导航分组：必须是固定的业务分组，不许出现 "批 1 演示" 这种开发用语
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { navVisible } from '../src/modules/shell/index.js';

const ALLOWED = new Set(['开始', '账号与班级', '备课', '上课', '作业与学情', '设置', '其他']);
let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n导航分组测试\n');

const screens = readdirSync('src/screens').filter((f) => f.endsWith('.js')).map((f) => {
  const src = readFileSync(`src/screens/${f}`, 'utf8');
  const m = src.match(/export const meta = \{[\s\S]{0,300}?\}/);
  const g = (m?.[0].match(/group: '([^']+)'/) ?? [])[1] ?? null;
  const t = (m?.[0].match(/title: '([^']+)'/) ?? [])[1] ?? f;
  return { file: f, group: g, title: t };
});

test('每个页面都有分组', () => {
  const missing = screens.filter((s) => !s.group).map((s) => s.file);
  assert.deepEqual(missing, [], `没分组的页面：${missing.join(', ')}`);
});

test('分组只能是六个业务分组之一', () => {
  const bad = screens.filter((s) => !ALLOWED.has(s.group)).map((s) => `${s.file}=${s.group}`);
  assert.deepEqual(bad, [], `不许出现：${bad.join(', ')}`);
});

test('不再出现「批 X 演示」这类开发用语', () => {
  const bad = screens.filter((s) => /^批\s*\d+\s*演示$/.test(s.group ?? ''));
  assert.deepEqual(bad, []);
});

test('五个主分组都有页面（备课/上课/作业/账号/设置）', () => {
  for (const g of ['备课', '上课', '作业与学情', '账号与班级', '设置']) {
    assert.ok(screens.some((s) => s.group === g), `${g} 里一个页面都没有`);
  }
});

test('角色/开发可见性：老师不见登录/学生页', () => {
  assert.equal(navVisible({ id: 'login' }, false, 'teacher'), false);
  assert.equal(navVisible({ id: 'student-home' }, false, 'teacher'), false);
  assert.equal(navVisible({ id: 'student' }, false, 'teacher'), false);
  assert.equal(navVisible({ id: 'settings' }, false, 'teacher'), true);
  assert.equal(navVisible({ id: 'backup' }, false, 'teacher'), false);
});

test('学生只看到 5 项', () => {
  const ids = ['student-home', 'student-dashboard', 'student', 'drill', 'knowledge', 'pwa', 'bank'];
  const visible = ids.filter((id) => navVisible({ id }, false, 'student'));
  assert.deepEqual(visible, ['student-home', 'student-dashboard', 'student', 'drill', 'knowledge']);
});

test('设置单页：数据/安装保留，诊断与关于入口已移除', () => {
  const src = readFileSync('src/screens/settings.js', 'utf8');
  for (const id of ['backup', 'storage', 'trash', 'usage', 'pwa']) {
    assert.ok(src.includes(`'${id}'`), `设置页缺少 ${id}`);
  }
  assert.ok(!src.includes("'env-check'"), '诊断卡的 env-check 入口应已移除');
  assert.ok(!src.includes("'acceptance'"), '诊断卡的验收清单入口应已移除');
  assert.ok(!src.includes('admin-accounts'), '诊断卡的账号后台入口应已移除');
});

test('页面总数 >= 20（没误删页面）', () => {
  assert.ok(screens.length >= 20, `只有 ${screens.length} 个`);
});

console.log(`\n通过 ${passed} 项\n`);
