// 班级 class · 批 1
// 合同：contracts/04-class.md
// 铁律：只管"谁在哪个班、怎么进来"；不存成绩，不判权限。

import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import { newCode, normalizeCode, isCodeValid } from './code.js';
import { MSG } from '../../ui/copy.js';

export const id = 'class';
export const label = '班级';
export const batch = 1;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

export { normalizeCode, isCodeValid, formatCode } from './code.js';

function newStudentId() {
  return 's_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

async function mustOwn(classId) {
  const s = await me();
  const cls = await data.get('class', classId);
  if (!cls) throw fail('E_NOT_FOUND', '没有这个班');
  if (s.role !== 'admin' && !(cls.teacherIds ?? []).includes(s.user.id)) {
    throw fail('E_FORBIDDEN', '这不是你的班');
  }
  return cls;
}

/* ---------------- 读 ---------------- */

export async function list() {
  const s = await me();
  const { rows } = await data.list('class', { limit: 200 });
  const visible = s.role === 'admin'
    ? rows
    : s.role === 'student'
      // 学生只能看到"我在里面的班"
      ? rows.filter((c) => (c.members ?? []).some((m) => m.studentId === s.user.id))
      : rows.filter((c) => (c.teacherIds ?? []).includes(s.user.id));
  const active = visible
    .filter((c) => !c.archivedAt)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

  // 学生端只需要班级身份信息；邀请码和完整花名册仅限班级管理/入班流程。
  // 不把 joinCode、members 或教师内部字段随普通班级列表暴露给学生。
  if (s.role === 'student') {
    return active.map((c) => ({
      id: c.id,
      name: c.name,
      grade: c.grade ?? '',
      archivedAt: c.archivedAt ?? null,
    }));
  }
  return active;
}

export async function get(classId) {
  return mustOwn(classId);
}

/** 学生输班级码进来时用：只回名单，绝不含成绩 */
export async function resolveByCode(code) {
  const c = normalizeCode(code);
  if (!isCodeValid(c)) throw fail('E_AUTH', MSG.codeInvalid);
  await data.open();
  // joinCode 有 IndexedDB 索引；只取匹配班级，不把全校班级及名单装入内存。
  const matches = await data.byIndex('class', 'joinCode', c, 2);
  const cls = matches.find((r) => normalizeCode(r.joinCode) === c && !r.archivedAt);
  if (!cls) throw fail('E_AUTH', MSG.codeNotFound);
  return {
    id: cls.id,
    name: cls.name,
    grade: cls.grade,
    members: (cls.members ?? []).map((m) => ({ studentId: m.studentId, name: m.name, studentNo: m.studentNo })),
  };
}

/* ---------------- 写 ---------------- */

export async function create({ name, grade = '' }) {
  const s = await me();
  if (!name?.trim()) throw fail('E_VALIDATION', '班级名不能为空');
  if (s.role === 'student') throw fail('E_FORBIDDEN', '学生不能建班');

  const { id: cid } = await data.put('class', {
    name: name.trim(),
    grade: grade.trim(),
    teacherIds: [s.user.id],
    joinCode: newCode(),
    members: [],
  });
  return { id: cid };
}

/**
 * 批量加人。text 每行一个："姓名" 或 "姓名,学号" 或 "姓名 学号"
 * 按学号去重（没有学号就按姓名+序号）；重名不拦（用学号区分）。
 */
export async function addMembersText(classId, text) {
  const cls = await mustOwn(classId);
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const existing = cls.members ?? [];
  const added = [];
  const skipped = [];

  for (const line of lines) {
    const parts = line.split(/[,，\s]+/).filter(Boolean);
    const name = parts[0];
    const studentNo = parts[1] ?? '';
    if (!name) { skipped.push({ line, reason: '没有姓名' }); continue; }
    const dup = existing.concat(added).some((m) => (studentNo
      ? m.studentNo === studentNo
      : m.name === name && !m.studentNo));
    if (dup) { skipped.push({ line, reason: '重复' }); continue; }
    added.push({ studentId: newStudentId(), name, studentNo });
  }

  if (added.length) {
    await data.put('class', { id: classId, members: existing.concat(added) });
  }
  return { added: added.length, skipped };
}

export async function removeMember(classId, studentId) {
  const cls = await mustOwn(classId);
  const members = (cls.members ?? []).filter((m) => m.studentId !== studentId);
  await data.put('class', { id: classId, members });
  return { ok: true, removed: (cls.members ?? []).length - members.length };
}

export async function rotateCode(classId) {
  await mustOwn(classId);
  const joinCode = newCode();
  await data.put('class', { id: classId, joinCode });
  return { joinCode };
}

/** 转班：历史作答不动（它们的 classId 还是老班） */
export async function transferStudent(studentId, fromClassId, toClassId) {
  const from = await mustOwn(fromClassId);
  await mustOwn(toClassId);
  const moved = (from.members ?? []).find((m) => m.studentId === studentId);
  if (!moved) throw fail('E_NOT_FOUND', '老班里没有这个人');

  await data.put('class', { id: fromClassId, members: (from.members ?? []).filter((m) => m.studentId !== studentId) });
  const to = await data.get('class', toClassId);
  await data.put('class', { id: toClassId, members: (to.members ?? []).concat([moved]) });
  return { ok: true };
}

export async function archive(classId) {
  await mustOwn(classId);
  await data.put('class', { id: classId, archivedAt: Date.now() });
  return { ok: true };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
