// AI 工作台 · 意图解析 / 计划 / 记忆回归（①⑦ 的纯函数部分）
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import {
  cnNumber, detectAction, isRefinement, parsePlan, normalizePlan, refinePlan,
  describePlan, planPrompt, mergePlanFromAi, TYPES,
} from '../src/modules/assistant/studio/intent.js';
import {
  EMPTY_PROFILE, loadProfile, saveProfile, profileFromPlan, pushHistory,
  applyProfile, profileSummary, clearProfile,
} from '../src/modules/assistant/studio/memory.js';

const memStore = () => {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
};

await test('中文数字：十 / 十二 / 二十 / 二十三 / 阿拉伯数字', () => {
  assert.equal(cnNumber('8'), 8);
  assert.equal(cnNumber('十'), 10);
  assert.equal(cnNumber('十二'), 12);
  assert.equal(cnNumber('二十'), 20);
  assert.equal(cnNumber('二十三'), 23);
  assert.equal(cnNumber('不知道'), null);
});

await test('动作识别：十项都能从大白话里认出来，更具体的优先', () => {
  assert.equal(detectAction('照这份卷再出一套不重样的'), 'parallel');
  assert.equal(detectAction('这份卷子出个 AB 卷'), 'parallel');
  assert.equal(detectAction('第 3 题换一题'), 'swap');
  assert.equal(detectAction('把批改结果录进来'), 'grading');
  assert.equal(detectAction('错题出两套巩固作业'), 'homework');
  assert.equal(detectAction('生成这节课的讲评包'), 'review');
  assert.equal(detectAction('导出 Word 和答题纸'), 'export');
  assert.equal(detectAction('写个教案和课件页纲'), 'prep');
  assert.equal(detectAction('这段材料变成题目'), 'material');
  assert.equal(detectAction('高二数学出一份导数练习卷'), 'paper');
  assert.equal(detectAction('二次函数是啥'), null);
});

await test('追问识别：再难一点 / 多加 2 道算改计划，新需求不算', () => {
  assert.equal(isRefinement('再难一点'), true);
  assert.equal(isRefinement('换成填空题'), true);
  assert.equal(isRefinement('多加 2 道'), true);
  assert.equal(isRefinement('高二数学 导数 20 题'), false);
});

await test('一句话出卷：科目 / 年级 / 教材 / 班级 / 题数 / 配比 / 难度 / 知识点都能读出来', () => {
  const concepts = [{ id: 'c1', name: '导数', subject: 'math' }, { id: 'c2', name: '单调性', subject: 'math' }];
  const p = parsePlan('高二 3班 人教版 数学 导数 20题 8选择4填空4解答 中等，出卷', { knownConcepts: concepts });
  assert.equal(p.subject, 'math');
  assert.equal(p.grade, '高二');
  assert.equal(p.textbook, '人教版');
  assert.equal(p.className, '3班');
  assert.equal(p.count, 20);
  assert.equal(p.difficulty, 'medium');
  assert.deepEqual(p.breakdown.map((x) => x.count), [8, 4, 8], '配比之和不足 20 时补到最后一组');
  assert.deepEqual(p.conceptIds, ['c1']);
  assert.deepEqual(p.conceptNames, ['导数']);
  assert.ok(p.title.includes('数学') && p.title.includes('20 题'));
});

await test('语序反过来、只说总题数也能成计划', () => {
  const a = parsePlan('选择题 6 道 填空题 4 道', {});
  assert.equal(a.count, 10);
  assert.deepEqual(a.breakdown.map((x) => x.type), ['choice', 'fill']);
  const b = parsePlan('语文来 15 题', {});
  assert.equal(b.subject, 'chinese');
  assert.equal(b.count, 15);
  assert.equal(b.breakdown.reduce((n, x) => n + x.count, 0), 15, '没给配比时自动按 5:3:2 补齐');
});

await test('normalizePlan：非法值收敛，题数与配比之和始终对齐，题型表齐全', () => {
  const p = normalizePlan({ count: 999, difficulty: 'no-such', subject: 'physics', breakdown: [{ type: 'choice', count: 2 }] });
  assert.equal(p.count, 60);
  assert.equal(p.difficulty, 'medium');
  assert.equal(p.subject, 'math');
  assert.equal(p.breakdown.reduce((n, x) => n + x.count, 0), 60);
  for (const t of TYPES) assert.ok(t.label.length > 1);
  assert.equal(normalizePlan({}).breakdown.length, 3);
});

await test('追问改计划：难度 / 科目 / 题型 / 加减题数都生效且形状仍合法', () => {
  const base = parsePlan('高二数学 导数 20题 8选择4填空4解答 中等', {});
  const a = refinePlan(base, '再难一点');
  assert.equal(a.plan.difficulty, 'hard');
  assert.equal(a.plan.breakdown.reduce((n, x) => n + x.count, 0), 20);
  const b = refinePlan(base, '换成填空题');
  assert.deepEqual(b.plan.breakdown.map((x) => x.type), ['fill']);
  assert.equal(b.plan.count, 20);
  const c = refinePlan(base, '多加 2 道');
  assert.equal(c.plan.count, 22);
  assert.equal(c.plan.breakdown.reduce((n, x) => n + x.count, 0), 22);
  const d = refinePlan(base, '换成英语');
  assert.equal(d.plan.subject, 'english');
  assert.ok(a.changed.length && b.changed.length);
});

await test('模型只补语义，不许改题数和配比；prompt 里明确禁写答案', () => {
  const base = parsePlan('高二数学 12 题', {});
  const merged = mergePlanFromAi(base, { subject: 'chinese', conceptNames: ['文言文'], difficulty: 'hard', count: 999 });
  assert.equal(merged.count, 12, '题数必须以规则版为准');
  assert.deepEqual(merged.breakdown, base.breakdown);
  assert.equal(merged.subject, 'chinese');
  assert.equal(merged.difficulty, 'hard');
  assert.deepEqual(merged.conceptNames, ['文言文']);
  assert.equal(merged.source, 'ai');
  const messages = planPrompt('出一份导数练习', { conceptNames: ['导数'] });
  assert.ok(messages[1].content.includes('不要输出题数'));
  assert.ok(messages[1].content.includes('导数'));
  assert.ok(describePlan(base).includes('12 题'));
});

await test('助理记忆：偏好落盘、回填空位、追问历史限长、清空', () => {
  const s = memStore();
  assert.deepEqual(loadProfile(s), EMPTY_PROFILE);
  const p = saveProfile(profileFromPlan({ grade: '高二', textbook: '人教版', className: '3班', subject: 'math' }), s);
  assert.equal(p.grade, '高二');
  assert.equal(loadProfile(s).className, '3班');
  const filled = applyProfile({ count: 10, subject: 'math', grade: '' }, p);
  assert.equal(filled.grade, '高二', '老师说过一次就不用重复说');
  let h = p;
  for (let i = 0; i < 20; i += 1) h = pushHistory(h, { action: 'paper', text: `第 ${i} 次` });
  assert.equal(h.history.length, 12);
  assert.equal(h.lastAction, 'paper');
  assert.ok(profileSummary(p).includes('高二'));
  assert.equal(clearProfile(s).grade, '');
  assert.equal(loadProfile(s).grade, '');
});
