// 同步读取授权回归：已退出/移除班级的用户不能凭历史提交者身份继续拉取班级数据。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tiku-pull-membership-'));
process.env.STATE_FILE = join(dir, 'state.json');
const store = await import('./src/store.js');

try {
  store.restoreState({
    users: [
      { id: 'teacher-1', role: 'teacher', status: 'active' },
      { id: 'teacher-2', role: 'teacher', status: 'active' },
      { id: 'student-1', role: 'student', status: 'active' },
      { id: 'admin-1', role: 'admin', status: 'active' },
    ], classes: [], members: [
      { classId: 'class-1', userId: 'teacher-1', role: 'teacher' },
      { classId: 'class-1', userId: 'teacher-2', role: 'teacher' },
      { classId: 'class-1', userId: 'student-1', role: 'student' },
    ],
    questions: [
      { id: 'class-question', ownerId: 'teacher-1', classId: 'class-1', classIds: ['class-1'], payload: { ownerId: 'teacher-1', visibility: 'school' } },
      { id: 'private-question', ownerId: 'teacher-1', classId: null, classIds: [] },
      { id: 'student-owned-question', ownerId: 'student-1', classId: null, classIds: [] },
    ], assignments: [], submissions: [], attempts: [],
    changes: [
      { seq: 1, userId: 'teacher-1', entity: 'question', entityId: 'class-question', classId: 'class-1', payload: { ownerId: 'teacher-1', visibility: 'school' } },
      { seq: 2, userId: 'teacher-1', entity: 'question', entityId: 'private-question', classId: null, payload: { ownerId: 'teacher-1' } },
      { seq: 3, userId: 'student-1', entity: 'attempt', entityId: 'student-attempt', classId: 'class-1', payload: { ownerId: 'student-1' } },
      { seq: 4, userId: 'teacher-1', entity: 'question', entityId: 'student-owned-question', classId: null, payload: { ownerId: 'student-1' } },
    ],
    presence: [], files: [], backups: [], settings: [], audit: [], seq: 4, sessions: [],
  });

  const teacherBefore = store.pullChanges({ id: 'teacher-1', role: 'teacher' }).changes;
  // 同班教师可以同步本班学情（含学生作答），但不能同步别的班的；退出班级后这些记录必须一起消失。
  assert.deepEqual(teacherBefore.map((x) => x.entityId), ['class-question', 'private-question', 'student-attempt']);
  const peerTeacher = store.pullChanges({ id: 'teacher-2', role: 'teacher' }).changes;
  assert.deepEqual(peerTeacher.map((x) => x.entityId), ['class-question', 'student-attempt'], '同班其他教师可拉校本共享题和本班学生作答，但不能拉其他教师私有题');
  const studentBefore = store.pullChanges({ id: 'student-1', role: 'student' }).changes;
  assert.deepEqual(studentBefore.map((x) => x.entityId), ['class-question', 'student-attempt'], '学生只接收班级共享题和自己的作答');

  // 模拟教师和学生均已被移出班级；历史变更的 userId 仍指向他们。
  store.snapshot().members = [];
  const teacherAfter = store.pullChanges({ id: 'teacher-1', role: 'teacher' }).changes;
  assert.deepEqual(teacherAfter.map((x) => x.entityId), ['class-question', 'private-question'], '移出班级后教师仍可读取自己拥有的题目，但不能读取班级其他成员数据');
  const studentAfter = store.pullChanges({ id: 'student-1', role: 'student' }).changes;
  assert.deepEqual(studentAfter.map((x) => x.entityId), ['student-attempt'], '学生退班后仍可同步自己的历史作答，但不能拉取旧班题目');

  // 管理员仅同步教师题目（包括私有题），不因管理员身份获得学生作答或学生私有题。
  const adminAfter = store.pullChanges({ id: 'admin-1', role: 'admin' }).changes;
  assert.deepEqual(adminAfter.map((x) => x.entityId), ['class-question', 'private-question']);

  console.log(JSON.stringify({
    ok: true, teacherBefore: teacherBefore.length, peerTeacher: peerTeacher.length, studentBefore: studentBefore.length,
    teacherAfter: teacherAfter.length, studentAfter: studentAfter.length, adminAfter: adminAfter.length,
  }, null, 2));
} finally {
  store.closeStorage?.();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
