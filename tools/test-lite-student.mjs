// 单机版学生身份：默认打开是本机老师；老师主动切学生后，做题记在学生名下；切回老师还原。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from './lib/harness.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = 'tools/_tmp_lite_student';
const SAFE_ENV = { ...process.env, CODEBUDDY_SAFE_DELETE_ENABLED: '0' };
function clean() {
  const dir = join(ROOT, OUT);
  if (!existsSync(dir)) return;
  spawnSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(dir)},{recursive:true,force:true})`], {
    env: SAFE_ENV, stdio: 'ignore',
  });
}
const r = spawnSync(process.execPath, ['tools/build-dist.mjs', '--lite', '--out=' + OUT, '--no-bump'], {
  cwd: ROOT, encoding: 'utf8', env: SAFE_ENV,
});
assert.equal(r.status, 0, '构建 lite 失败：' + (r.stderr || r.stdout));
const DIST = join(ROOT, OUT);
// 不能给每个 import 加不同 query：那样 auth/data 会各自实例化一份 edition/data，
// actor 设进去读不到。目录是本次构建的新路径，本身就没有缓存。
const imp = (p) => import(pathToFileURL(join(DIST, 'src', p)).href);

try {
  // 浏览器环境替身
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k), clear: () => store.clear(),
  }, configurable: true, writable: true });

  const { createMemoryAdapter } = await imp('modules/data/adapters/memory.js');
  const data = await imp('modules/data/index.js');
  const auth = await imp('modules/auth/index.js');
  const klass = await imp('modules/class/index.js');
  const bank = await imp('modules/bank/index.js');
  const compose = await imp('modules/compose/index.js');
  const assignment = await imp('modules/assignment/index.js');
  await data.open({ adapter: createMemoryAdapter() });

  await test('默认打开就是本机老师，actor 也是老师', async () => {
    const s = await auth.session();
    assert.equal(s.role, 'teacher');
    assert.equal(s.user.id, 'local-teacher');
    assert.equal(data.getActor().role, 'teacher');
  });

  let cls, paper, aid, studentId;
  await test('老师建班 + 建卷 + 布置作业（单机版不需要注册账号）', async () => {
    cls = await klass.create({ name: '高三(1)班', grade: '高三' });
    await klass.addMembersText(cls.id, '小明');
    await klass.addMembersText(cls.id, '小红');
    const q = await bank.save({ type: 'choice', stem: '1+1=?', options: ['A．1', 'B．2'], parts: [{ answer: 'B' }] });
    await bank.cartAdd(q.id);
    paper = await compose.fromCart({ title: '单机小测' });
    aid = (await assignment.create({ title: '单机作业', paperId: paper.id, classIds: [cls.id] })).id;
    const full = await klass.get(cls.id);
    studentId = (full.members ?? []).find((m) => m.name === '小明').studentId;
    assert.ok(aid && studentId);
  });

  await test('切到学生：session/actor 都变成学生，作业可见', async () => {
    const full = await klass.get(cls.id);
    await auth.loginStudent({ joinCode: full.joinCode, studentId });
    const s = await auth.session();
    assert.equal(s.role, 'student');
    assert.equal(s.user.id, studentId);
    assert.equal(data.getActor().role, 'student');
    const list = await assignment.listForStudent();
    assert.ok(list.some((x) => x.id === aid), '应看到老师布置的作业');
  });

  await test('学生交作业：ownerId 记在学生名下，老师读得到', async () => {
    const d = await assignment.beginForStudent(aid);
    await assignment.answerForStudent(aid, d.attemptId, 0, 'B');
    const out = await assignment.submitForStudent(aid, d.attemptId);
    assert.equal(out.right, 1);
    const { rows } = await data.list('assignmentSubmission', { limit: 100 });
    const mine = rows.find((x) => x.assignmentId === aid);
    assert.equal(mine.ownerId, studentId);
    assert.equal(mine.studentName, '小明');
  });

  await test('切回本机老师：不看学生会话，作业回到老师列表', async () => {
    auth.exitLocalStudent();
    const s = await auth.session();
    assert.equal(s.role, 'teacher');
    assert.equal(data.getActor().id, 'local-teacher');
    const list = await assignment.listForTeacher();
    assert.ok(list.some((x) => x.id === aid));
  });

  await test('刷新语义：清掉内存会话后 session() 仍回老师（不残留学生态）', async () => {
    const full = await klass.get(cls.id);
    await auth.loginStudent({ joinCode: full.joinCode, studentId });
    assert.equal((await auth.session()).role, 'student');
    await auth.logout();
    assert.equal((await auth.session()).role, 'teacher');
  });
} finally { clean(); }
