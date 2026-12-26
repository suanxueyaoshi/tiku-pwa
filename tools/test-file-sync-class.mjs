// 文件版多设备同步：班级/作业按归属合并，账号与流水不进包，别的老师不能借包接管班级。
import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';
import * as sync from '../src/modules/sync/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const adapter = createMemoryAdapter();
await data.open({ adapter });
await seedDemo(auth);
console.log('\n文件版班级同步测试\n');

let pkg, classId, classRow, assignmentId, zhangId, liId, studentId;

await test('准备：张老师建班带学生 + 一张卷 + 一份作业', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  zhangId = (await auth.session()).user.id;
  const q = await bank.save({ type: 'fill', stem: '同步题', parts: [{ answer: 'A', score: 5 }] });
  await bank.cartAdd(q.id);
  const paper = await compose.fromCart({ title: '同步卷' });
  const cls = await klass.create({ name: '同步班' });
  classId = cls.id;
  await klass.addMembersText(classId, '小明 001');
  classRow = await klass.get(classId);
  studentId = classRow.members[0].studentId;
  assignmentId = (await assignment.create({ paperId: paper.id, classIds: [classId] })).id;
});

await test('导出同步包：带班级/作业，不带账号与流水', async () => {
  pkg = await sync.exportPackage();
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const zip = readZip(pkg.bytes);
  const db = JSON.parse(await zip.text('db.json'));
  assert.ok(db.tables.class, '包内应有班级');
  assert.ok(db.tables.assignment, '包内应有作业');
  assert.equal(db.tables.user, undefined, '同步包不能带账号');
  assert.equal(db.tables.ledger, undefined, '同步包不能带流水');
  assert.equal(db.tables.audit, undefined, '同步包不能带审计');
  assert.ok(pkg.manifest.counts.class >= 1);
  assert.ok(pkg.manifest.counts.assignment >= 1);
});

await test('新设备恢复：班级归属仍是原老师，成员/邀请码不丢', async () => {
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  // 仅在测试夹具层清空新设备的本地存储；生产数据层禁止业务代码物理删除系统班级表。
  await adapter.hardDelete('class', classId);
  await adapter.hardDelete('assignment', assignmentId);
  await auth.logout();

  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  liId = (await auth.session()).user.id;
  // 直接尝试把张老师的班级行当新班导入：必须拒绝，不能因为本地没有就接管。
  await assert.rejects(
    () => data.applyClassSync(classRow),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await auth.logout();

  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await data.applyClassSync(classRow);
  const restored = await klass.get(classId);
  assert.deepEqual(restored.teacherIds, [zhangId]);
  assert.ok(restored.joinCode);
  assert.ok(restored.members.some((m) => m.studentId === studentId));

  const r = await sync.mergePackage(pkg.bytes);
  assert.ok(r.merged.assignment >= 1, '作业应被合并回来');
  const a = await data.get('assignment', assignmentId);
  assert.equal(a.ownerId, zhangId);
  assert.deepEqual(a.classIds, [classId]);
});

await test('别的老师合并同步包：不能借包接管班级/改他人作业', async (_) => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const merged = await sync.mergePackage(pkg.bytes);
  assert.equal(merged.ok, false);
  assert.equal(merged.partial, true);
  assert.ok(merged.partialFailures.some((x) => x.table === 'class' && x.id === classId && x.code === 'E_FORBIDDEN'),
    '他人班级必须进入逐条失败清单，而不是让整包流程直接抛错');
  const still = await klass.get(classId).catch(() => null);
  assert.equal(still, null, 'Li 老师看不到也不应接管张老师的班');
  await auth.logout();
});

await test('部分合并：合法题目写入、越权班级列入失败清单且后续继续', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  const ownQuestion = await bank.save({
    type: 'fill', stem: '部分合并合法题目', parts: [{ answer: 'B', score: 5 }],
  });
  const exported = await sync.exportPackage();
  await data.hardDelete('question', ownQuestion.id);

  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const { makeZip } = await import('../src/modules/compose/zip.js');
  const zip = readZip(exported.bytes);
  const manifest = JSON.parse(await zip.text('manifest.json'));
  const db = JSON.parse(await zip.text('db.json'));
  db.tables.class = [classRow];
  manifest.counts.class = 1;
  const dbText = JSON.stringify(db, null, 1);
  let hash = 0x811c9dc5;
  for (let i = 0; i < dbText.length; i++) {
    hash ^= dbText.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  manifest.checksum = hash.toString(16).padStart(8, '0');
  const forgedPackage = makeZip([
    { name: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    { name: 'db.json', data: new TextEncoder().encode(dbText) },
  ]);

  const result = await sync.mergePackage(forgedPackage);
  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.ok(result.merged.question >= 1, '合法题目应在越权班级失败前成功写入');
  assert.ok(await bank.get(ownQuestion.id), '合法题目必须保留');
  const failure = result.partialFailures.find((x) => x.table === 'class' && x.id === classId);
  assert.ok(failure, '越权班级必须进入失败清单');
  assert.equal(failure.code, 'E_FORBIDDEN');
  assert.equal(await klass.get(classId).catch(() => null), null, '越权班级不得被接管');
  await auth.logout();
});

await test('合并是并集而非覆盖：本地较新的班级成员不被旧包抹掉', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  await klass.addMembersText(classId, '小红 002');
  const fresh = await klass.get(classId);
  assert.equal(fresh.members.length, 2);
  await data.applyClassSync({ ...classRow, updatedAt: 0, members: [] });
  const after = await klass.get(classId);
  assert.equal(after.members.length, 2, '旧包不能把新加的学生删掉');
  assert.deepEqual(after.teacherIds, [zhangId]);
});

console.log(`\n通过 ${passed} 项\n`);
