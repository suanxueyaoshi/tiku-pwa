// 数据读取权限回归：覆盖 get/list/getMany/byIndex/scan 与派生搜索索引。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import { emptyTrash } from '../src/modules/migrate/index.js';

await data.open({ adapter: createMemoryAdapter() });

data.setActor({ id: 'teacher-a', role: 'teacher', name: '教师甲' });
const own = await data.put('question', { id: 'private-a', stem: '甲的私有题', subject: 'math', visibility: 'private' });
const school = await data.put('question', { id: 'school-q', stem: '校本共享题', subject: 'math', visibility: 'school' });
await data.put('searchDoc', { id: 'private-a', ownerId: 'teacher-a', visibility: 'private', terms: ['甲私有词'], updatedAt: 3 });
await data.put('searchDoc', { id: 'school-q', ownerId: 'teacher-a', visibility: 'school', terms: ['校本共享词'], updatedAt: 2 });

data.setActor({ id: 'teacher-b', role: 'teacher', name: '教师乙' });
await data.put('question', { id: 'private-b', stem: '乙的私有题', subject: 'math', visibility: 'private' });
await data.put('searchDoc', { id: 'private-b', ownerId: 'teacher-b', visibility: 'private', terms: ['乙私有词'], updatedAt: 1 });

assert.equal(await data.get('question', 'private-a').then(() => true, () => false), false, '教师乙不能 get 教师甲私有题');
assert.equal((await data.list('question')).rows.some((row) => row.id === 'private-a'), false, '教师乙不能 list 教师甲私有题');
assert.deepEqual((await data.getMany('question', ['private-a', 'private-b', 'school-q'])).map((row) => row.id).sort(), ['private-b', 'school-q']);
assert.deepEqual((await data.byIndex('question', 'subject', 'math')).map((row) => row.id).sort(), ['private-b', 'school-q']);
assert.deepEqual((await data.byIndex('searchDoc', 'terms', '甲私有词')).map((row) => row.id), [], '教师乙不能通过搜索索引看到甲的私有题元数据');
assert.deepEqual((await data.byIndex('searchDoc', 'terms', '校本共享词')).map((row) => row.id), ['school-q'], '校本共享搜索索引仍可见');
assert.equal((await data.scan('question', { index: 'updatedAt', desc: true, offset: 0, limit: 20 })).some((row) => row.id === 'private-a'), false, 'scan 不得泄露教师甲私有题');

data.setActor({ id: 'teacher-a', role: 'teacher', name: '教师甲' });
await data.put('question', { id: 'shared-q', stem: '甲的校本共享题', subject: 'math', visibility: 'school' });
data.setActor({ id: 'teacher-b', role: 'teacher', name: '教师乙' });
await data.put('lecture', { id: 'foreign-lecture', blocks: [{ type: 'question', questionId: 'shared-q', role: 'exercise' }] });
data.setActor({ id: 'student-1', role: 'student', name: '学生' });
assert.equal(await data.get('question', 'private-a').then(() => true, () => false), false, '学生不能 get 教师私有题');
assert.equal((await data.scan('searchDoc', { index: 'updatedAt', desc: true, limit: 20 })).some((row) => row.id === 'private-a'), false, '学生不能通过 scan 看到教师私有搜索索引');

// 普通教师不能调用管理员专用的强制清理；随后切到管理员才允许。
data.setActor({ id: 'teacher-force-check', role: 'teacher', name: '普通教师' });
await assert.rejects(() => data.hardDelete('lecture', 'foreign-lecture', { force: true }), { code: 'E_FORBIDDEN' }, '普通教师不能调用管理员专用的强制清理');
data.setActor({ id: 'admin-1', role: 'admin', name: '主管理员' });
await data.hardDelete('lecture', 'foreign-lecture', { force: true });
data.setAdminOverride(true);
assert.equal(await data.get('lecture', 'foreign-lecture'), null, '最高权限管理员可执行备份替换所需的强制清理');
data.setAdminOverride(false);
assert.equal((await data.get('question', 'private-a')).id, 'private-a', '最高权限管理员可 get 教师私有题');
assert.equal((await data.list('question')).rows.some((row) => row.id === 'private-b'), true, '最高权限管理员可 list 其他教师私有题');
assert.equal((await data.byIndex('searchDoc', 'terms', '乙私有词'))[0]?.id, 'private-b', '最高权限管理员可读取教师私有题搜索索引');
assert.equal((await data.scan('question', { index: 'updatedAt', desc: true, limit: 20 })).some((row) => row.id === 'private-b'), true, '最高权限管理员可 scan 教师私有题');

// 回收站的恢复/永久删除同样不能成为绕过权限的入口。
// 先由教师乙建立一条仍有效的私有讲义引用（上一条 foreign-lecture 已被管理员强制清理）。
data.setActor({ id: 'teacher-b', role: 'teacher', name: '教师乙' });
await data.put('lecture', { id: 'foreign-lecture-live', blocks: [{ type: 'question', questionId: 'shared-q', role: 'exercise' }] });
data.setActor({ id: 'teacher-a', role: 'teacher', name: '教师甲' });
await assert.rejects(() => data.remove('question', 'shared-q'), { code: 'E_REFERENCED_HIDDEN' }, '其他教师私有讲义引用共享题时，不能软删除导致对方讲义断链');
await assert.rejects(() => data.hardDelete('question', 'shared-q'), { code: 'E_REFERENCED_HIDDEN' }, '其他教师私有讲义引用共享题时，不能永久删除');
await assert.rejects(async () => {
  try { await data.remove('question', 'shared-q'); } catch (err) {
    assert.equal(err.message.includes('foreign-lecture'), false, '错误信息不得泄露其他教师私有讲义编号');
    throw err;
  }
}, { code: 'E_REFERENCED_HIDDEN' });
await data.put('lecture', { id: 'own-lecture', blocks: [
  { type: 'question', questionId: 'private-a', showAnswer: false, role: 'exercise' },
  { type: 'text', text: '普通文字，不应算题目引用' },
  { type: 'question', questionId: 'private-a', showAnswer: true, role: 'example' },
] });
await data.put('lecture', { id: 'deleted-lecture', blocks: [{ type: 'question', questionId: 'private-a' }] });
await data.remove('lecture', 'deleted-lecture');
await data.put('paperArchive', { id: 'own-archive', questionIds: ['private-a', 'private-a', 'school-q'] });
await data.put('board', { id: 'own-board', context: { questionId: 'private-a' } });
await data.put('boardNote', { id: 'bank:-:private-a', questionId: 'private-a', source: 'bank', strokes: [{ points: [{ x: 1, y: 1 }] }] });
await data.put('question', { id: 'superseding-q', stem: '替代题', supersededBy: 'private-a', visibility: 'private' });
// 作业保存的是发出时的题目快照，不再实时读取题库原题，不应阻止原题清理。
await data.put('assignment', { id: 'assignment-snapshot', items: [{ questionId: 'private-a', stem: '发作业时保存的题目快照' }] });
const removal = await data.remove('question', 'private-a');
assert.deepEqual(removal.references, [
  { table: 'lecture', id: 'own-lecture', count: 2 },
  { table: 'paperArchive', id: 'own-archive', count: 2 },
  { table: 'board', id: 'own-board', count: 1 },
  { table: 'boardNote', id: 'bank:-:private-a', count: 1 },
  { table: 'question', id: 'superseding-q', count: 1 },
], '统计本人可见的讲义、试卷档案、黑板、板书和替代题关系；不统计作业历史快照、文字块、已删除记录或其他教师私有引用');
data.setActor({ id: 'teacher-b', role: 'teacher', name: '教师乙' });
await assert.rejects(() => data.restore('question', 'private-a'), { code: 'E_NOT_FOUND' }, '教师乙不能恢复教师甲的私有题');
await assert.rejects(() => data.hardDelete('question', 'private-a'), { code: 'E_NOT_FOUND' }, '教师乙不能永久删除教师甲的私有题');
data.setActor({ id: 'admin-1', role: 'admin', name: '主管理员' });
assert.equal((await data.restore('question', 'private-a')).ok, true, '最高权限管理员可恢复教师私有题');
assert.equal((await data.get('question', 'private-a')).deleted, false);
data.setAdminOverride(true); // 管理员打开全库视图后核对可见引用明细
await assert.rejects(() => data.hardDelete('question', 'private-a'), { code: 'E_REFERENCED' }, '仍被有效讲义/档案/板书引用的题目不能永久删除');
assert.equal((await data.get('question', 'private-a')).id, 'private-a', '永久删除被拦截后原题仍保留');

// 清空回收站必须先检查整批，不能先删掉无引用题，再遇到被引用题才失败。
await data.put('question', { id: 'trash-no-ref', stem: '无引用的已删除题', visibility: 'private' });
await data.remove('question', 'trash-no-ref');
await data.remove('question', 'private-a');
await assert.rejects(() => emptyTrash(), { code: 'E_REFERENCED' }, '存在被引用题时，清空回收站应整批停止');
const stillTrashed = await data.trash('question');
assert.equal(stillTrashed.some((row) => row.id === 'trash-no-ref'), true, '整批检查失败时，前面的无引用题也不能被部分删除');
assert.equal(stillTrashed.some((row) => row.id === 'private-a'), true, '被引用题仍留在回收站');
await data.restore('question', 'private-a');
await data.restore('question', 'trash-no-ref');

console.log('✓ 普通教师私有数据隔离');
console.log('✓ 学生不能读取教师私有题及其搜索索引');
console.log('✓ 校本共享题及搜索索引仍可见');
console.log('✓ 主管理员可读取所有教师私有题及搜索索引');
console.log('✓ 仅主管理员可执行备份替换专用强制清理');
console.log('✓ get/list/getMany/byIndex/scan 权限路径覆盖');
console.log('✓ 回收站恢复和永久删除不能越权操作');
console.log('✓ 删除提示覆盖讲义、试卷档案、黑板、按题板书和替代题关系，且不泄露他人引用');
console.log('✓ 其他教师私有内容引用共享题时，软删/永久删除均阻断且不泄露详情');
console.log('✓ 作业历史快照不误算实时引用；仍被引用的题目不能永久删除');
console.log('✓ 清空回收站先整批检查，不会部分永久删除');
