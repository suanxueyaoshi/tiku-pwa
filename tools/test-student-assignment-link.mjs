// 学生端作业链路守卫：学生能进作业页、首页「做作业」指过去、简版改名「自己练」。
// 真跑 render（最小 DOM 替身），不靠 grep 源码字符串自欺欺人。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as assignment from '../src/modules/assignment/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n学生端作业链路守卫测试\n');

const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
const kv = new Map();
define('localStorage', {
  getItem: (k) => (kv.has(k) ? kv.get(k) : null),
  setItem: (k, v) => kv.set(k, String(v)),
  removeItem: (k) => kv.delete(k),
  clear: () => kv.clear(),
});
define('navigator', { onLine: false });

function makeStub() {
  return {
    innerHTML: '', textContent: '', value: '', hidden: false, disabled: false,
    dataset: {}, style: {},
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    setAttribute() {}, getAttribute() { return null; },
    closest() { return null; }, focus() {}, click() {},
  };
}
function makeEl() {
  const cache = new Map();
  const el = {
    isConnected: true,
    _html: '',
    querySelector(sel) {
      const m = /^\[(data-[a-z0-9-]+)\]$/.exec(String(sel || ''));
      if (m && !this._html.includes(m[1])) return null;
      if (!cache.has(sel)) cache.set(sel, makeStub());
      return cache.get(sel);
    },
    querySelectorAll() { return []; },
  };
  Object.defineProperty(el, 'innerHTML', {
    get() { return this._html; },
    set(v) { this._html = String(v); },
  });
  return el;
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

const q = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
await bank.cartAdd(q.id);
const paper = await compose.fromCart({ title: '回归小测' });
const cls = await klass.create({ name: '高三(2)班', grade: '高三' });
await klass.addMembersText(cls.id, '小明');
const full = await klass.get(cls.id);
const studentId = (full.members ?? []).find((m) => m.name === '小明').studentId;
const a = await assignment.create({ title: '回归作业', paperId: paper.id, classIds: [cls.id] });
assert.ok(a.id);

await auth.logout();
await auth.loginStudent({ joinCode: full.joinCode, studentId });

const shell = await import('../src/modules/shell/index.js');
const studentHome = await import('../src/screens/student-home.js');
const studentScreen = await import('../src/screens/student.js');

await test('学生白名单含作业页，navVisible 放行', () => {
  assert.equal(shell.STUDENT_SCREENS.has('assignment'), true);
  assert.equal(shell.navVisible({ id: 'assignment', title: '作业' }, false, 'student', 'cloud'), true);
  assert.equal(shell.navVisible({ id: 'assignment', title: '作业' }, false, 'teacher', 'cloud'), true);
});

await test('学生首页真渲染：做作业指到 assignment，自己练指到 student', async () => {
  const el = makeEl();
  await studentHome.render(el);
  assert.match(el._html, /data-go="assignment"[^>]*>做作业</);
  assert.match(el._html, /data-go="student"[^>]*>自己练/);
  assert.match(el._html, /data-go="drill"[^>]*>刷题/);
});

await test('简版自选卷页标题改为自己练', () => {
  assert.equal(studentScreen.meta.title, '自己练');
});

await test('学生真进作业页：不崩，看到老师布置的作业且没有布置按钮', async () => {
  const { render } = await import('../src/screens/assignment.js?link=' + Date.now());
  const el = makeEl();
  await render(el);
  assert.match(el._html, /作业/);
  assert.equal(el.querySelector('[data-new]').hidden, true, '学生不该看到「布置作业」');
  const main = el.querySelector('[data-main]');
  assert.match(main.innerHTML, /回归作业/, '应看到老师布置的那份');
  assert.match(main.innerHTML, /开始做/);
});

console.log(`\n通过 ${passed} 项\n`);
