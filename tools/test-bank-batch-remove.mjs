// 整批撤回：先检查全部题目的实时引用，确认无阻断后才开始软删除。
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as bank from '../src/modules/bank/index.js';

await data.open({ adapter: createMemoryAdapter() });

data.setActor({ id: 'teacher-a', role: 'teacher', name: '教师甲' });
await data.put('question', { id: 'batch-q1', stem: '第一题', type: 'fill', parts: [{}], batchId: 'batch-hidden-ref', visibility: 'private' });
await data.put('question', { id: 'batch-q2', stem: '第二题', type: 'fill', parts: [{}], batchId: 'batch-hidden-ref', visibility: 'private' });

data.setActor({ id: 'teacher-b', role: 'teacher', name: '教师乙' });
await data.put('lecture', {
  id: 'teacher-b-private-lecture',
  visibility: 'private',
  blocks: [{ type: 'question', questionId: 'batch-q2', role: 'exercise' }],
});

data.setActor({ id: 'teacher-a', role: 'teacher', name: '教师甲' });
await assert.rejects(
  () => bank.removeBatch('batch-hidden-ref'),
  { code: 'E_BATCH_REFERENCED' },
  '批次中有题目被其他教师私有讲义引用时，整批撤回应停止',
);

assert.equal((await data.get('question', 'batch-q1')).deleted, false, '整批预检查失败时，前面的无引用题也不能被部分删除');
assert.equal((await data.get('question', 'batch-q2')).deleted, false, '被隐藏引用的题目必须保持原状');

console.log('✓ 批次撤回先检查全部题目；遇到其他教师私有引用时整批停止、不部分删除');
