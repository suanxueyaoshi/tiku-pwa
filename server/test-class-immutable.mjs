// 存储层直接核验：班级替换是整体替换（不并集旧班）、历史 attempt/submission 班级不可改写。
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tiku-class-immutable-'));
process.env.STATE_FILE = join(dir, 'state.json');
const store = await import('./src/store.js');
try {
  store.restoreState({
    users: [], classes: [], members: [
      { classId: 'A', userId: 't1', role: 'teacher' },
      { classId: 'A', userId: 's1', role: 'student' },
      { classId: 'A', userId: 'sA', role: 'student' },
      { classId: 'B', userId: 't1', role: 'teacher' },
      { classId: 'B', userId: 's1', role: 'student' },
      { classId: 'B', userId: 's2', role: 'student' },
    ],
    questions: [],
    assignments: [{
      id: 'asg', ownerId: 't1', classId: 'A', classIds: ['A'], rev: 1,
      payload: { id: 'asg', title: '原作业', ownerId: 't1', classIds: ['A'], classId: 'A' },
    }],
    attempts: [{
      id: 'att', ownerId: 's1', classId: 'A', classIds: ['A'], rev: 1,
      payload: { id: 'att', assignmentId: 'asg', ownerId: 's1', classIds: ['A'], classId: 'A' },
    }],
    submissions: [{
      id: 'sub', ownerId: 's1', classId: 'A', classIds: ['A'], rev: 1,
      payload: { id: 'sub', assignmentId: 'asg', ownerId: 's1', studentId: 's1', classIds: ['A'], classId: 'A' },
    }],
    changes: [
      { seq: 1, userId: 's1', entity: 'attempt', entityId: 'att', rev: 1, op: 'upsert', classId: 'A', classIds: ['A'], payload: { id: 'att', assignmentId: 'asg', ownerId: 's1', classIds: ['A'], classId: 'A' } },
      { seq: 2, userId: 's1', entity: 'assignmentSubmission', entityId: 'sub', rev: 1, op: 'upsert', classId: 'A', classIds: ['A'], payload: { id: 'sub', assignmentId: 'asg', ownerId: 's1', studentId: 's1', classIds: ['A'], classId: 'A' } },
    ],
    presence: [], files: [], backups: [], settings: [], audit: [], seq: 2, sessions: [],
  });

  // 1. 历史 attempt 改班必须拒绝（即使学生同时属于 A 与 B 两个班）
  const changeAttempt = store.pushChanges({ id: 's1', role: 'student' }, [{
    entity: 'attempt', entityId: 'att', op: 'upsert', baseRev: 1, classIds: ['B'], classId: 'B',
    payload: { id: 'att', assignmentId: 'asg', ownerId: 's1', classIds: ['B'], classId: 'B' },
  }]);
  assert.equal(changeAttempt.rejected[0]?.reason, 'class_replacement_forbidden', '历史作答班级不可改写');
  assert.deepEqual(store.snapshot().attempts[0].classIds, ['A'], '原作答归属保持不变');

  const changeSub = store.pushChanges({ id: 's1', role: 'student' }, [{
    entity: 'assignmentSubmission', entityId: 'sub', op: 'upsert', baseRev: 1, classIds: ['B'], classId: 'B',
    payload: { id: 'sub', assignmentId: 'asg', ownerId: 's1', studentId: 's1', classIds: ['B'], classId: 'B' },
  }]);
  assert.equal(changeSub.rejected[0]?.reason, 'class_replacement_forbidden', '历史提交班级不可改写');

  // 2. 作业改班是整体替换 A→B（不并集旧班）
  const move = store.pushChanges({ id: 't1', role: 'teacher' }, [{
    entity: 'assignment', entityId: 'asg', op: 'upsert', baseRev: 1, classIds: ['B'], classId: 'B',
    payload: { id: 'asg', title: '改到 B 班', ownerId: 't1', classIds: ['B'], classId: 'B' },
  }]);
  assert.equal(move.accepted[0]?.rev, 2);
  const row = store.snapshot().assignments[0];
  assert.deepEqual(row.classIds, ['B'], '行 classIds 只保留 B');
  assert.equal(row.classId, 'B');
  assert.deepEqual(row.payload.classIds, ['B'], 'payload classIds 只保留 B');
  assert.equal(row.payload.classId, 'B');

  // 3. pull 过滤：B 班只看到新版本；A 班不再看到已转走作业，但历史作答仍归 A 班
  const bChanges = store.pullChanges({ id: 's2', role: 'student' }, 0).changes.filter((x) => x.entityId === 'asg');
  assert.equal(bChanges.length, 1, 'B 班只看到最新版本');
  assert.equal(bChanges[0].rev, 2);
  assert.equal(bChanges[0].classIds.includes('A'), false, '变更记录不得带旧 A 班');
  const bAll = store.pullChanges({ id: 's2', role: 'student' }, 0).changes;
  assert.equal(bAll.some((x) => x.entity === 'attempt' && x.entityId === 'att'), false, 'B 班不能拉 A 班历史作答');
  const aChanges = store.pullChanges({ id: 'sA', role: 'student' }, 0).changes;
  assert.equal(aChanges.some((x) => x.entity === 'assignment' && x.entityId === 'asg'), false, 'A 班不再看到已转走作业');
  const s1Changes = store.pullChanges({ id: 's1', role: 'student' }, 0).changes;
  assert.equal(s1Changes.some((x) => x.entity === 'attempt' && x.entityId === 'att'), true, '原班历史作答仍归属原班学生');

  // 学生从 A 班移除后，A 班教师不再收到该学生的历史作答和提交；
  // 学生本人仍可在新设备上同步自己的历史记录。
  store.members.remove('A', 's1');
  const teacherAfterRemoval = store.pullChanges({ id: 't1', role: 'teacher' }, 0).changes;
  assert.equal(teacherAfterRemoval.some((x) => x.entity === 'attempt' && x.entityId === 'att'), false, '学生退班后原班教师不能再拉取历史作答');
  assert.equal(teacherAfterRemoval.some((x) => x.entity === 'assignmentSubmission' && x.entityId === 'sub'), false, '学生退班后原班教师不能再拉取历史提交');
  const studentAfterRemoval = store.pullChanges({ id: 's1', role: 'student' }, 0).changes;
  assert.equal(studentAfterRemoval.some((x) => x.entity === 'attempt' && x.entityId === 'att'), true, '学生本人退班后仍可同步自己的历史作答');

  // 多班记录必须在同一个班同时满足教师任课和学生在籍，不能把两个班的关系拼起来。
  store.members.add({ classId: 'A', userId: 'teacherA', role: 'teacher' });
  store.members.add({ classId: 'B', userId: 'studentB', role: 'student' });
  const snapBeforeMulti = store.snapshot();
  snapBeforeMulti.changes.push({
    seq: 3, userId: 'studentB', entity: 'attempt', entityId: 'att_multi', rev: 1,
    op: 'upsert', classId: 'A', classIds: ['A', 'B'],
    payload: { id: 'att_multi', assignmentId: 'asg', ownerId: 'studentB', studentId: 'studentB', classIds: ['A', 'B'], classId: 'A' },
  });
  snapBeforeMulti.attempts.push({
    id: 'att_multi', ownerId: 'studentB', classId: 'A', classIds: ['A', 'B'], rev: 1,
    payload: { id: 'att_multi', assignmentId: 'asg', ownerId: 'studentB', studentId: 'studentB', classIds: ['A', 'B'], classId: 'A' },
  });
  store.restoreState(snapBeforeMulti);
  const crossClassTeacher = store.pullChanges({ id: 'teacherA', role: 'teacher' }, 0).changes;
  assert.equal(crossClassTeacher.some((x) => x.entityId === 'att_multi'), false,
    '教师只管理 A 班、学生只属于 B 班时，不得拼接两个班级关系读取多班作答');

  // 4. 作业从 B 班移除全部班级后，A/B 均不得再收到此前任一版本。
  const clear = store.pushChanges({ id: 't1', role: 'teacher' }, [{
    entity: 'assignment', entityId: 'asg', op: 'upsert', baseRev: 2, classIds: [], classId: null,
    payload: { id: 'asg', title: '已取消班级范围', ownerId: 't1', classIds: [], classId: null },
  }]);
  assert.equal(clear.accepted[0]?.rev, 3, '清空班级归属应整体替换成功');
  assert.deepEqual(store.snapshot().assignments[0].classIds, [], '当前作业不再属于任何班级');
  const aAfterClear = store.pullChanges({ id: 'sA', role: 'student' }, 0).changes;
  const bAfterClear = store.pullChanges({ id: 's2', role: 'student' }, 0).changes;
  assert.equal(aAfterClear.some((x) => x.entity === 'assignment' && x.entityId === 'asg'), false, 'A 班不能再收到作业旧版本');
  assert.equal(bAfterClear.some((x) => x.entity === 'assignment' && x.entityId === 'asg'), false, 'B 班不能再收到作业旧版本');

  // 5. 存储层旧记录本身不因改班被改写：attempt/submission 仍属 A
  assert.deepEqual(store.snapshot().attempts[0].classIds, ['A']);
  assert.deepEqual(store.snapshot().submissions[0].classIds, ['A']);

  console.log(JSON.stringify({ ok: true, passed: 15, movedTo: row.classIds }, null, 2));
} finally {
  store.closeStorage?.();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
