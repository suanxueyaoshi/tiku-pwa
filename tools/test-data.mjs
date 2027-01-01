// data 模块的行为测试（用内存适配器，不需要浏览器）
// 用法：node tools/test-data.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as klass from '../src/modules/class/index.js';
import { seedDemo, loginDemo } from './fixtures-demo.mjs';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);

console.log('\ndata 模块测试\n');

let zhangId, liId, adminId, studentAId, studentBId, joinCode;

await test('准备：用真实登录取得教师/管理员身份，并建班加入两名学生', async () => {
  await loginDemo(auth, 'zhang');
  zhangId = (await auth.session()).user.id;
  await loginDemo(auth, 'li');
  liId = (await auth.session()).user.id;
  await loginDemo(auth, 'admin');
  adminId = (await auth.session()).user.id;
  assert.ok(zhangId && liId && adminId);

  await loginDemo(auth, 'zhang');
  const cls = await klass.create({ name: '测试班' });
  await klass.addMembersText(cls.id, '学生甲 001\n学生乙 002');
  const full = await klass.get(cls.id);
  joinCode = full.joinCode;
  studentAId = full.members.find((m) => m.name === '学生甲').studentId;
  studentBId = full.members.find((m) => m.name === '学生乙').studentId;
  assert.ok(studentAId && studentBId);
});

await test('班级码花名册解析只能由认证内部入口调用', async () => {
  await assert.rejects(
    () => data.resolveClassByJoinCode(joinCode),
    (e) => e.code === 'E_FORBIDDEN',
    '普通业务模块不能仅凭班级码读取学生名单和学号',
  );
});

async function asZ() { await loginDemo(auth, 'zhang'); }
async function asLi() { await loginDemo(auth, 'li'); }
async function asAdmin() { await loginDemo(auth, 'admin'); }
async function asStuA() { await auth.logout(); await auth.loginStudent({ joinCode, studentId: studentAId }); }
async function asStuB() { await auth.logout(); await auth.loginStudent({ joinCode, studentId: studentBId }); }

let qid;

await test('审计记录只允许本人或管理员读取，且不能伪造/覆盖他人记录', async () => {
  await asZ();
  await assert.rejects(
    () => data.put('audit', { actorId: liId, action: 'forged', targetType: 'user' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
  await data.put('audit', { action: 'teacher_action', targetType: 'paper', targetId: 'paper_1' });
  const own = await data.list('audit', { limit: 100 });
  assert.ok(own.rows.some((r) => r.action === 'teacher_action' && r.actorId === zhangId));
  await asLi();
  const other = await data.list('audit', { limit: 100 });
  assert.equal(other.rows.some((r) => r.action === 'teacher_action'), false, '其他老师不能读取张老师的审计记录');
  await asAdmin();
  const allAudit = await data.list('audit', { limit: 100 });
  assert.ok(allAudit.rows.some((r) => r.action === 'teacher_action'), '管理员仍可审计全局记录');
  await asZ();
  const row = own.rows.find((r) => r.action === 'teacher_action');
  await assert.rejects(
    () => data.put('audit', { id: row.id, action: 'overwritten' }),
    (e) => e.code === 'E_FORBIDDEN',
  );
});

await test('检索索引继承题目归属：私有题索引不能被其他账号读取', async () => {
  await asZ();
  await data.put('searchDoc', {
    id: 'idx_private_zhang', ownerId: zhangId, visibility: 'private',
    terms: ['张老师私有关键词'], fields: { stem: '张老师私有关键词' },
  });
  await data.put('searchDoc', {
    id: 'idx_school_zhang', ownerId: zhangId, visibility: 'school',
    terms: ['校本共享关键词'], fields: { stem: '校本共享关键词' },
  });
  await asLi();
  const rows = await data.list('searchDoc', { limit: 100 });
  assert.equal(rows.rows.some((r) => r.id === 'idx_private_zhang'), false, '其他老师不能读取私有题的索引词和答案摘要');
  assert.equal(rows.rows.some((r) => r.id === 'idx_school_zhang'), true, '校本共享题的索引仍可见');
  await asAdmin();
  const adminRows = await data.list('searchDoc', { limit: 100 });
  assert.equal(adminRows.rows.some((r) => r.id === 'idx_private_zhang'), true, '主管理员可以查看教师私有题索引');
});

await test('反馈记录只允许发起人、题目所有者或管理员查看，且不能伪造归属/篡改内容', async () => {
  await asZ();
  const target = await data.put('question', { stem: '反馈权限测试题', visibility: 'school', type: 'fill', parts: [] });
  await asLi();
  const feedback = await data.put('questionFeedback', { questionId: target.id, type: 'better', note: '建议修改', fromUserId: liId, toUserId: zhangId, visibility: 'school' });
  const liRows = await data.list('questionFeedback', { limit: 100 });
  assert.ok(liRows.rows.some((r) => r.id === feedback.id), '反馈发起人可见自己的反馈');
  await assert.rejects(() => data.put('questionFeedback', { questionId: target.id, fromUserId: zhangId, toUserId: zhangId }), (e) => e.code === 'E_FORBIDDEN');
  await asAdmin();
  assert.ok((await data.list('questionFeedback', { limit: 100 })).rows.some((r) => r.id === feedback.id), '管理员可查看反馈');
  await asZ();
  assert.ok((await data.list('questionFeedback', { limit: 100 })).rows.some((r) => r.id === feedback.id), '题目所有者可查看收到的反馈');
  await assert.rejects(() => data.put('questionFeedback', { id: feedback.id, note: '被篡改' }), (e) => e.code === 'E_FORBIDDEN');
  await asStuA();
  assert.equal((await data.list('questionFeedback', { limit: 100 })).rows.some((r) => r.id === feedback.id), false, '无关学生不可见');
  await assert.rejects(() => data.put('ledger', { id: 'fake-ledger', amount: 999 }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.put('shareToken', { id: 'fake-token', token: 'guessable' }), (e) => e.code === 'E_FORBIDDEN');
  await asAdmin();
  await data.put('ledger', { id: 'admin-ledger', amount: 10 });
  await data.put('shareToken', { id: 'admin-token', token: 'private-token' });
  await asLi();
  assert.equal((await data.list('ledger', { limit: 100 })).rows.some((r) => r.id === 'admin-ledger'), false, '普通教师不能读取管理账目');
  assert.equal((await data.list('shareToken', { limit: 100 })).rows.some((r) => r.id === 'admin-token'), false, '普通教师不能读取分享凭据');
  await assert.rejects(() => data.get('shareToken', 'admin-token'), (e) => e.code === 'E_NOT_FOUND');
});

await test('教师姓名查询不暴露未共享题目的账号名单', async () => {
  await asZ();
  const names = await data.userNames();
  assert.ok(names.has(zhangId), '本人名称可用');
  assert.equal(names.has(liId), false, '没有公开共享题目的其他教师名称不应泄漏');
  await auth.logout();
  await assert.rejects(() => data.userNames(), (e) => e.code === 'E_AUTH');
  await asZ();
});

await test('新建题目：归属被写死为当前身份（伪造 ownerId 无效）', async () => {
  await asZ();
  const { id } = await data.put('question', {
    stem: '测试题 1', ownerId: liId, type: 'fill',
    parts: [{ answer: 'B', score: 5 }], difficulty: 'medium', subject: 'math',
  });
  qid = id;
  const row = await data.get('question', id);
  assert.equal(row.ownerId, zhangId, 'ownerId 应被强制为当前身份');
  assert.equal(row.visibility, 'private');
  assert.equal(row.rev, 1);
});

await test('私有题：另一个老师看不到（E_NOT_FOUND，不是"拒绝"）', async () => {
  await asLi();
  const { rows } = await data.list('question', {});
  assert.equal(rows.some((r) => r.id === qid), false, '李老师不该看到张老师的私有题');
  await assert.rejects(() => data.get('question', qid), (e) => e.code === 'E_NOT_FOUND');
});

await test('云端题目回放保留原作者：管理员可拉教师私有题，教师可拉校本共享题', async () => {
  await asZ();
  const { id } = await data.put('question', { stem: '管理员同步私有题', visibility: 'private', type: 'fill', parts: [] });
  const privateRow = await data.get('question', id);
  await asAdmin();
  await data.syncApplyQuestion({ ...privateRow, rev: (privateRow.rev || 0) + 1, stem: '管理员同步后的私有题' });
  const adminCopy = await data.get('question', id);
  assert.equal(adminCopy.ownerId, zhangId, '管理员同步不能把题目归到管理员名下');
  assert.equal(adminCopy.visibility, 'private', '管理员同步不能擅自公开私有题');
  await asZ();
  await data.put('question', { id, visibility: 'school' });
  const sharedRow = await data.get('question', id);
  await asLi();
  await data.syncApplyQuestion({ ...sharedRow, rev: (sharedRow.rev || 0) + 1, stem: '李老师同步到的共享题' });
  const teacherCopy = await data.get('question', id);
  assert.equal(teacherCopy.ownerId, zhangId, '共享题同步不能把所有权转给接收教师');
  assert.equal(teacherCopy.visibility, 'school');
  assert.equal(teacherCopy.stem, '李老师同步到的共享题');
  await data.indexSearchDoc({ id, questionId: id, ownerId: liId, visibility: 'school', text: '共享题索引' });
  const sharedIndex = await data.get('searchDoc', id);
  assert.equal(sharedIndex.ownerId, zhangId, '共享题索引必须沿用题目真实所有者');
  await data.syncApplyQuestionDelete({ ...teacherCopy, rev: (teacherCopy.rev || 0) + 1, deletedAt: Date.now() });
  assert.equal(await data.get('question', id), null, '接收教师回放已共享题目的删除墓碑后应不再看到该题');
  await assert.rejects(
    () => data.syncApplyQuestion({ ...sharedRow, visibility: 'private', rev: (sharedRow.rev || 0) + 2 }),
    (e) => e.code === 'E_FORBIDDEN',
    '教师不能回放其他教师的私有题',
  );
  await asZ();
});

await test('主管理员可以查看教师私有题，但其他教师仍不可见', async () => {
  await asAdmin();
  const row = await data.get('question', qid);
  assert.equal(row.ownerId, zhangId, '管理员查看不应改写题目所有者');
  assert.equal(row.visibility, 'private', '管理员查看不应自动把私有题改成共享');
  const { rows } = await data.list('question', { limit: 100 });
  assert.ok(rows.some((r) => r.id === qid), '主管理员列表应包含教师私有题');
  await asLi();
  await assert.rejects(() => data.get('question', qid), (e) => e.code === 'E_NOT_FOUND');
});

await test('标为校本后：别人可见、但改不了归属', async () => {
  await asZ();
  await data.get('question', qid);
  await data.put('question', { id: qid, visibility: 'school' });
  await asLi();
  const seen = await data.get('question', qid);
  assert.equal(seen.visibility, 'school');
  assert.equal(seen.ownerId, zhangId, '别人改了也不算数');
  await assert.rejects(
    () => data.put('question', { id: qid, stem: '被篡改的题干', parts: [{ answer: 'A' }] }),
    (e) => e.code === 'E_FORBIDDEN',
    '共享题库的可见权限不能变成编辑权限',
  );
  await asZ();
  const unchanged = await data.get('question', qid);
  assert.equal(unchanged.stem, '测试题 1', '其他老师不能改动题目正文');
  assert.equal(unchanged.parts[0].answer, 'B', '其他老师不能改动答案');
});

await test('软删：列表消失、回收站可见、可恢复', async () => {
  await asZ();
  const res = await data.remove('question', qid);
  assert.equal(res.ok, true);
  assert.equal((await data.list('question', {})).rows.find((r) => r.id === qid), undefined);
  const trash = await data.trash('question');
  assert.ok(trash.some((r) => r.id === qid), '回收站必须包含当前软删除的题目；此前同步删除的墓碑也可能仍在');
  await data.restore('question', qid);
  assert.ok((await data.get('question', qid)).id === qid);
});

await test('索引读取和游标扫描统一过滤不可见及软删除数据', async () => {
  await asZ();
  const { id: privateId } = await data.put('question', { stem: '张老师私有题', visibility: 'private', type: 'fill', parts: [] });
  const { id: sharedId } = await data.put('question', { stem: '张老师校本共享题', visibility: 'school', type: 'fill', parts: [] });
  const { id: deletedId } = await data.put('question', { stem: '待删除题', visibility: 'school', type: 'fill', parts: [] });
  await data.remove('question', deletedId);
  await asLi();
  const indexed = await data.byIndex('question', 'visibility', 'school', 100);
  assert.ok(indexed.some((r) => r.id === sharedId), '共享题应可通过索引读取');
  assert.ok(!indexed.some((r) => r.id === privateId), '私有题不能通过索引读取');
  assert.ok(!indexed.some((r) => r.id === deletedId), '软删除题不能通过索引读取');
  const scanned = await data.scan('question', { index: 'updatedAt', desc: false, offset: 0, limit: 100 });
  assert.ok(scanned.some((r) => r.id === sharedId), '共享题应可通过扫描读取');
  assert.ok(!scanned.some((r) => r.id === privateId), '私有题不能通过扫描读取');
  assert.ok(!scanned.some((r) => r.id === deletedId), '软删除题不能通过扫描读取');
});

await test('非所有者不能删除或恢复共享题目', async () => {
  await asZ();
  const { id } = await data.put('question', { stem: '归属保护测试', visibility: 'school', type: 'fill', parts: [] });
  await asLi();
  await assert.rejects(() => data.remove('question', id), (e) => e.code === 'E_FORBIDDEN');
  await asZ();
  await data.remove('question', id);
  await asLi();
  await assert.rejects(() => data.restore('question', id), (e) => e.code === 'E_FORBIDDEN');
  await asZ();
  assert.equal((await data.restore('question', id)).ok, true);
});

await test('教师读取作答记录必须属于自己管理的班级或自己布置的作业', async () => {
  await asStuA();
  const testClassId = (await klass.resolveByCode(joinCode)).id;
  await data.put('attempt', {
    id: 'attempt_class_guard', ownerId: studentAId, studentId: studentAId,
    classId: testClassId, classIds: [testClassId],
    assignmentId: 'assignment_not_present', gotScore: 8, totalScore: 10,
  });
  // 即使李老师自己布置了一个指向张老师班级的作业，也不能借 assignment.ownerId
  // 读取张老师班级学生的历史作答。
  await asLi();
  await data.put('assignment', {
    id: 'assignment_not_present', title: '跨班作业权限测试',
    classId: testClassId, classIds: [testClassId], visibility: 'private',
  });
  await assert.rejects(
    () => data.get('attempt', 'attempt_class_guard'),
    (e) => e.code === 'E_NOT_FOUND',
    '其他老师不能读取不属于自己班级的学生作答',
  );
  assert.equal((await data.list('attempt', { limit: 100 })).rows.some((r) => r.id === 'attempt_class_guard'), false);
  await asZ();
  assert.equal((await data.get('attempt', 'attempt_class_guard')).gotScore, 8, '本班教师仍可查看学生作答');
  assert.ok((await data.scan('attempt', { limit: 100 })).some((r) => r.id === 'attempt_class_guard'));
  assert.ok((await data.byIndex('attempt', 'classId', testClassId, 100)).some((r) => r.id === 'attempt_class_guard'));

  // 先以学生本人建立一条提交，再由教师移除学生，验证两类学情都立即收回。
  await asStuA();
  await data.put('assignmentSubmission', {
    id: 'submission_class_guard', ownerId: studentAId, studentId: studentAId,
    classId: testClassId, classIds: [testClassId], assignmentId: 'assignment_not_present',
    score: 8, visibility: 'private',
  });
  assert.equal((await data.get('assignmentSubmission', 'submission_class_guard')).score, 8, '学生本人可读取自己的提交');
  await asZ();
  await klass.removeMember(testClassId, studentAId);
  await assert.rejects(
    () => data.get('attempt', 'attempt_class_guard'),
    (e) => e.code === 'E_NOT_FOUND',
    '学生退出/被移出班级后，原班教师不能继续查看其历史作答',
  );
  assert.equal((await data.list('attempt', { limit: 100 })).rows.some((r) => r.id === 'attempt_class_guard'), false);
  assert.equal((await data.list('assignmentSubmission', { limit: 100 })).rows.some((r) => r.id === 'submission_class_guard'), false,
    '学生退出班级后，原班教师不能继续读取其提交');

  // 为后续互不相关的学生测试恢复测试名单；上面的撤权断言已在重新加入前完成。
  const classAfterRemoval = await klass.get(testClassId);
  await data.put('class', {
    id: testClassId,
    members: [...(classAfterRemoval.members ?? []), { studentId: studentAId, name: '学生甲', studentNo: '001' }],
  });
  await data.updateStudentClass(studentAId, testClassId);
});

await test('教师不能通过删除或恢复入口操作其他班级的作答记录', async () => {
  await asStuA();
  await data.put('attempt', {
    id: 'attempt_delete_guard', ownerId: studentAId, studentId: studentAId,
    classId: (await klass.resolveByCode(joinCode)).id,
    assignmentId: 'assignment_not_present', gotScore: 6, totalScore: 10,
  });
  await asLi();
  await assert.rejects(() => data.remove('attempt', 'attempt_delete_guard'), (e) => e.code === 'E_NOT_FOUND');
  await assert.rejects(() => data.restore('attempt', 'attempt_delete_guard'), (e) => e.code === 'E_NOT_FOUND');
});

await test('云端题目删除回放只允许题目所有者或管理员安全落墓碑', async () => {
  await asZ();
  const { id } = await data.put('question', { stem: '同步删除回放测试', visibility: 'private', type: 'fill', parts: [] });
  const q = await data.get('question', id);
  await asLi();
  await assert.rejects(
    () => data.syncApplyQuestionDelete({ ...q, rev: (q.rev || 0) + 1, deletedAt: Date.now() }),
    (e) => e.code === 'E_FORBIDDEN',
    '其他教师不能替别人题目回放删除',
  );
  await asZ();
  await data.syncApplyQuestionDelete({ ...q, rev: (q.rev || 0) + 1, deletedAt: Date.now() });
  await assert.equal(await data.get('question', id), null, '删除回放后题目应不可见');
});

await test('管理员不能通过作业同步回放读取或改写学生学情', async () => {
  await asAdmin();
  await assert.rejects(
    () => data.syncApplyEntity('attempt', {
      id: 'admin_attempt_injection', ownerId: studentAId, studentId: studentAId,
      assignmentId: 'assignment_not_present', classIds: ['class_A'], rev: 1,
    }),
    (e) => e.code === 'E_FORBIDDEN',
    '管理员题目权限不能扩展为学生作答同步权限',
  );
  await assert.rejects(
    () => data.syncApplyEntity('assignmentSubmission', {
      id: 'admin_submission_injection', ownerId: studentAId, studentId: studentAId,
      assignmentId: 'assignment_not_present', classIds: ['class_A'], rev: 1,
    }),
    (e) => e.code === 'E_FORBIDDEN',
    '管理员不能通过提交回放写入学生成绩',
  );
});

await test('学生不能读取其他学生的校本作业提交成绩', async () => {
  await asStuA();
  await data.put('assignmentSubmission', { id: 'sub_zhang', studentId: studentAId, assignmentId: 'a1', score: 9, visibility: 'school' });
  await asStuB();
  await assert.rejects(() => data.get('assignmentSubmission', 'sub_zhang'), (e) => e.code === 'E_NOT_FOUND');
  assert.equal((await data.list('assignmentSubmission', { limit: 100 })).rows.some((r) => r.id === 'sub_zhang'), false);
  await asStuA();
  assert.equal((await data.get('assignmentSubmission', 'sub_zhang')).score, 9);
});

await test('班级表不能绕过班级模块的教师归属保护', async () => {
  await asZ();
  const { id } = await data.put('class', { name: '张老师的班', teacherIds: [liId], members: [] });
  assert.deepEqual((await data.get('class', id)).teacherIds, [zhangId], '普通教师创建班级时归属必须由数据层写死');
  await asLi();
  await assert.rejects(() => data.put('class', { id, name: '被改写的班级' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.remove('class', id), (e) => e.code === 'E_FORBIDDEN' || e.code === 'E_NOT_FOUND');
  await asZ();
  assert.equal((await data.get('class', id)).name, '张老师的班');
});

await test('硬写入和物理删除也必须遵守所有者边界', async () => {
  await asZ();
  const { id } = await data.put('question', { stem: '硬操作保护', visibility: 'school', type: 'fill', parts: [] });
  const original = await data.get('question', id);
  await asLi();
  await assert.rejects(() => data.hardPut('question', { ...original, stem: '越权覆盖' }), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardDelete('question', id), (e) => e.code === 'E_FORBIDDEN');
  await asZ();
  assert.equal((await data.get('question', id)).stem, '硬操作保护');
  assert.equal(await data.hardDelete('question', id), true);
  assert.equal(await data.get('question', id), null);

  await asStuA();
  await data.put('assignmentSubmission', { id: 'sub_hard_guard', studentId: studentAId, visibility: 'school' });
  const submission = await data.get('assignmentSubmission', 'sub_hard_guard');
  await assert.rejects(() => data.hardDelete('assignmentSubmission', 'sub_hard_guard'), (e) => e.code === 'E_FORBIDDEN');
  await assert.rejects(() => data.hardPut('assignmentSubmission', { ...submission, score: 100 }), (e) => e.code === 'E_FORBIDDEN');
});

await test('被引用时删除会返回 references（不拦，只提示）', async () => {
  await asZ();
  await data.put('paper', { title: '测试卷', items: [{ questionId: qid, order: 1, score: 5 }] });
  const res = await data.remove('question', qid);
  assert.equal(res.references.length, 1);
  assert.equal(res.references[0].table, 'paper');
  await data.restore('question', qid);
});

await test('查询：按 where 过滤 + 按难度排序', async () => {
  await asZ();
  await data.put('question', { stem: '难题', difficulty: 'hard', subject: 'math', type: 'fill', parts: [] });
  const easy = await data.list('question', { where: { difficulty: 'easy' } });
  const hard = await data.list('question', { where: { difficulty: 'hard' } });
  assert.equal(easy.total, 0);
  assert.ok(hard.total >= 1);
});

await test('事务：失败回滚，不留半成品', async () => {
  await asZ();
  const before = (await data.list('question', {})).total;
  await assert.rejects(() => data.tx(async (t) => {
    await t.put('question', { stem: '事务里的题', subject: 'math', type: 'fill', parts: [] });
    throw new Error('故意失败');
  }), /故意失败/);
  const after = (await data.list('question', {})).total;
  assert.equal(after, before, '事务失败后不应残留数据');
});

await test('storageInfo 能报出表与条数', async () => {
  const info = await data.storageInfo();
  assert.equal(info.kind, 'memory');
  assert.ok(info.byTable.question >= 1);
  assert.ok(info.usage > 0);
});

console.log(`\n通过 ${passed} 项\n`);
