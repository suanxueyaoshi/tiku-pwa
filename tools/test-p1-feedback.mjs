// P1-③ 回归：低置信度分流 + 纠错回流（含真实草稿→入库链路）
import assert from 'node:assert/strict';
import { test, openFresh, approveWithTeacherConfirm } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import {
  diffEdit, appendChangeLog, reviewQueue, summarizeFeedback, feedbackToJsonl, LOW_CONFIDENCE,
} from '../src/modules/proof/feedback.js';

console.log('\nP1 低置信度分流 / 纠错回流回归\n');

/* ---------------- 纯函数 ---------------- */

await test('③ diffEdit 只记录真正变了的字段，空 patch 不产生日志', () => {
  const before = { stem: '原题干', answer: 'A', type: 'choice', confidence: 60 };
  assert.equal(diffEdit(before, {}).length, 0);
  const es = diffEdit(before, { stem: '改过的题干', answer: 'A', type: 'choice' }, { at: 123, by: 't1' });
  assert.equal(es.length, 1, '值没变的字段不算改动');
  assert.equal(es[0].field, 'stem');
  assert.equal(es[0].from, '原题干');
  assert.equal(es[0].to, '改过的题干');
  assert.equal(es[0].at, 123);
  assert.equal(es[0].by, 't1');
  assert.equal(es[0].source, 'teacher');
});

await test('③ diffEdit 不记录 change_log 自身，避免日志套娃', () => {
  const es = diffEdit({ answer: 'A' }, { answer: 'B', change_log: [{ field: 'x' }] });
  assert.deepEqual(es.map((x) => x.field), ['answer']);
});

await test('③ change_log 限长、不改原数组、坏数据当空', () => {
  const prev = [{ field: 'answer' }];
  const next = appendChangeLog(prev, [{ field: 'stem' }], { limit: 2 });
  assert.equal(next.length, 2);
  assert.equal(prev.length, 1);
  const many = appendChangeLog(null, Array.from({ length: 150 }, (_, i) => ({ field: 'answer', n: i })), { limit: 100 });
  assert.equal(many.length, 100);
  assert.equal(many[99].n, 149, '留最新的');
  assert.deepEqual(appendChangeLog('坏数据', []), []);
});

await test('③ reviewQueue 低分排前面并统计，阈值可调', () => {
  const drafts = [
    { id: 'a', no: 1, confidence: 95 },
    { id: 'b', no: 2, confidence: 40 },
    { id: 'c', no: 3, confidence: LOW_CONFIDENCE },
  ];
  const r = reviewQueue(drafts);
  assert.equal(r.rows[0].id, 'b');
  assert.equal(r.lowCount, 1, '等于阈值不算低分');
  assert.deepEqual(r.lowIds, ['b']);
  assert.equal(reviewQueue(drafts, { threshold: 96 }).lowCount, 3);
  assert.equal(reviewQueue([]).total, 0);
});

await test('③ summarizeFeedback 把「改得最多」翻译成规则改进提示（这就是规则输入）', () => {
  const logs = [
    { field: 'answer', source: 'teacher' },
    { field: 'answer', source: 'teacher' },
    { field: 'answer', source: 'teacher' },
    { field: 'stem', source: 'teacher' },
    { field: 'type', source: 'ai' },
  ];
  const s = summarizeFeedback(logs);
  assert.equal(s.total, 5);
  assert.equal(s.topField, 'answer');
  assert.equal(s.byField[0].n, 3);
  assert.ok(s.hints.some((h) => h.includes('答案区识别')), JSON.stringify(s.hints));
  assert.ok(s.hints.some((h) => h.includes('切题边界')));
  assert.equal(s.bySource.find((x) => x.source === 'ai').n, 1);
  assert.equal(feedbackToJsonl(logs).split('\n').length, 5);
});

/* ---------------- 真实链路 ---------------- */

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('③ 校对页改答案/题干 → change_log 落在草稿 → 随题入库', async () => {
  await proof.addDrafts([{
    no: 1, stem: '选择正确的一项', type: 'choice',
    options: ['A. 甲', 'B. 乙', 'C. 丙', 'D. 丁'], answer: 'A', confidence: 55,
    subject: 'chinese',
  }]);
  const d = (await proof.list({ status: 'pending' }))[0];
  assert.equal(d.change_log.length, 0, '刚导入时日志为空');
  assert.ok(reviewQueue(await proof.list({ status: 'pending' })).lowCount >= 1, '低置信度题被分流出来');

  await proof.update(d.id, { answer: 'B', stem: '选择正确的一项（已核对原卷）' });
  const after = await proof.get(d.id);
  assert.equal(after.change_log.length, 2, '改了两个字段');
  assert.ok(after.change_log.some((e) => e.field === 'answer' && e.from === 'A' && e.to === 'B'));
  assert.equal(after.change_log[0].source, 'teacher');

  await assert.rejects(
    () => proof.approve(d.id, {}, { force: true }),
    (e) => e.code === 'E_APPROVAL_CONFIRM',
    '低可信度题必须先弹人工确认，不能被 force 绕过',
  );
  const res = await approveWithTeacherConfirm(d.id, {}, { force: true });
  const q = await bank.get(res.questionId);
  assert.equal(q.change_log.length, 2, '入库这一步不能把纠错记录弄丢');
  const s = summarizeFeedback(q.change_log);
  assert.equal(s.total, 2);
  assert.ok(s.hints.length >= 1, '能直接给出规则改进方向');
});

await test('③ 空 patch / 值没变的 update 不写日志，不影响原有批量通过', async () => {
  await proof.addDrafts([{ no: 2, stem: '另一道待校对的题', type: 'fill', answer: '1', confidence: 90 }]);
  const d = (await proof.list({ status: 'pending' })).find((x) => String(x.no) === '2');
  await proof.update(d.id, {});
  await proof.update(d.id, { answer: '1' });
  const after = await proof.get(d.id);
  assert.equal(after.change_log.length, 0);
});
