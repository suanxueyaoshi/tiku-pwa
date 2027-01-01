// P0 安全基线：PDF.js 版本 + eval 关闭 + CSP + SW 不缓存 API + 备份脱敏。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const pdf = readFileSync('src/vendor/pdfjs/pdf.min.mjs', 'utf8');
const parser = readFileSync('src/modules/parser/pdf.js', 'utf8');
const index = readFileSync('index.html', 'utf8');
const sw = readFileSync('sw.js', 'utf8');
const sync = readFileSync('server/src/routes/sync.js', 'utf8');

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n安全基线测试\n');

test('PDF.js ≥ 4.2.67', () => {
  const m = pdf.match(/version\s*[:=]\s*["']([0-9.]+)["']/i);
  assert.ok(m, '读不到 PDF.js 版本');
  const [major, minor, patch] = m[1].split('.').map(Number);
  assert.ok(major > 4 || (major === 4 && (minor > 2 || (minor === 2 && patch >= 67))), `版本过低：${m[1]}`);
});

test('所有 getDocument 都关闭 eval', () => {
  const blocks = parser.split('getDocument({').slice(1);
  assert.ok(blocks.length >= 4, `getDocument 调用数异常：${blocks.length}`);
  for (const b of blocks) assert.ok(b.slice(0, 240).includes('isEvalSupported: false'), '有 getDocument 没关 eval');
});

test('index 有 CSP，且不再有内联脚本', () => {
  assert.match(index, /Content-Security-Policy/);
  assert.match(index, /script-src 'self'/);
  assert.ok(index.includes('boot-fallback.js'));
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(index), '仍有内联 <script>');
});

test('Service Worker 不缓存 /api/', () => {
  assert.ok(sw.includes("url.pathname.startsWith('/api/')"));
});

test('xlsx ≥ 0.20.2；probe/identify 有限流', () => {
  const xlsx = readFileSync('src/vendor/xlsx/xlsx.core.min.js', 'utf8');
  const v = xlsx.match(/version\s*[:=]\s*["']([0-9.]+)["']/)?.[1];
  assert.ok(v, '读不到 xlsx 版本');
  const [a, b, c] = v.split('.').map(Number);
  assert.ok(a > 0 || (a === 0 && (b > 20 || (b === 20 && c >= 2))), `xlsx 版本过低：${v}`);
  const ai = readFileSync('server/src/routes/ai.js', 'utf8');
  assert.ok(ai.includes('aiLimited(u.id, 10)'));
  assert.ok(ai.includes('aiLimited(u.id, 8)'));
});

test('客户端带邀请码 + 学生 studentKey + 一次性加入码', () => {
  const cloud = readFileSync('src/modules/cloud-client/index.js', 'utf8');
  const screen = readFileSync('src/screens/cloud.js', 'utf8');
  const auth = readFileSync('server/src/routes/auth-classes.js', 'utf8');
  assert.ok(cloud.includes('inviteCode'));
  assert.ok(cloud.includes("localStorage.getItem(STUDENT_KEYS)"));
  assert.ok(cloud.includes('studentKey'));
  assert.ok(cloud.includes('joinCode'));
  assert.ok(screen.includes('data-invite'));
  assert.ok(screen.includes('data-scode'));
  assert.ok(screen.includes('data-reset-student'));
  assert.ok(auth.includes('TEACHER_INVITE_CODE'));
  assert.ok(auth.includes('join_code_required'));
  assert.ok(auth.includes('roster\\/reset') || auth.includes('roster/reset'));
});

test('学生不能通过 sync push 注入题目；黑板用白名单清洗', () => {
  assert.ok(sync.includes("u.role === 'student'"));
  assert.ok(sync.includes('student_read_only'));
  const board = readFileSync('src/modules/board/index.js', 'utf8');
  assert.ok(board.includes('DOMParser'));
  assert.ok(board.includes('SAFE_TAGS'));
  assert.ok(board.includes('DROP_TAGS'));
});

test('admin 账号/班级/审计面板和接口存在', () => {
  const admin = readFileSync('server/src/routes/admin.js', 'utf8');
  const cloud = readFileSync('src/screens/cloud.js', 'utf8');
  const store = readFileSync('server/src/store.js', 'utf8');
  assert.ok(admin.includes('/api/admin/users'));
  assert.ok(admin.includes('/api/admin/classes'));
  assert.ok(admin.includes('/api/admin/audit'));
  assert.ok(admin.includes("u.role !== 'admin'"));
  assert.ok(cloud.includes('data-admin-panel'));
  assert.ok(cloud.includes('data-admin-create-user'));
  assert.ok(store.includes('export const audit'));
});

test('手动备份剔除 sessions/presence、仅 admin、写盘 0600', () => {
  const auth = readFileSync('server/src/routes/auth-classes.js', 'utf8');
  assert.ok(sync.includes('delete clean.sessions'));
  assert.ok(sync.includes('delete clean.presence'));
  assert.ok(sync.includes('mode: 0o600'));
  assert.ok(sync.includes('chmodSync'));
  assert.ok(sync.includes("u.role !== 'admin'"));
  assert.ok(sync.includes('admin_only'));
  assert.ok(auth.includes('ADMIN_BOOTSTRAP_CODE'));
  assert.ok(auth.includes('/api/admin/bootstrap'));
  assert.ok(existsSync('src/ui/boot-fallback.js'));
});

console.log(`\n通过 ${passed} 项\n`);
