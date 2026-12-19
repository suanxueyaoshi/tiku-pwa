// ⑥ 按题型的答案格式校验 · 单测
// 覆盖 a~g 每条规则的「应该报」与「不该报（不误伤正常答案）」两侧 + 输入健壮性。
// 只跑本文件：node tools/test-answer-validate.mjs
import assert from 'node:assert/strict';
import { test, summary } from './lib/harness.mjs';
import { validateAnswer } from '../src/modules/importer/answer-validate.js';

const codes = (r) => r.issues.map((i) => i.code);
const expectHit = (r, code) => assert.ok(codes(r).includes(code), `应报 ${code}，实际 ${JSON.stringify(codes(r))}`);
const expectClean = (r, code) => assert.ok(!codes(r).includes(code), `不该报 ${code}，实际 ${JSON.stringify(codes(r))}`);
const shape = (r) => {
  assert.ok(r && typeof r === 'object', '应返回对象');
  assert.ok(Array.isArray(r.issues), 'issues 应为数组');
  assert.equal(typeof r.penalty, 'number', 'penalty 应为 number');
  for (const i of r.issues) {
    assert.equal(typeof i.code, 'string');
    assert.equal(typeof i.message, 'string');
    assert.ok(i.message.length > 0);
    assert.equal(i.level, 'warn', '所有规则都只是提示，绝不能是 error（不拦截入库）');
  }
};

const OPT4 = ['A. 1', 'B. 2', 'C. 3', 'D. 4'];

console.log('\n按题型的答案格式校验测试\n');

/* ---------------- a1 字母不得超出选项数 ---------------- */
await test('a1 应报：只有 A–D 却答了 F', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'F' });
  shape(r); expectHit(r, 'answer-letter-out-of-range');
});
await test('a1 应报：选项没编号也能按选项个数判超界', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: ['甲', '乙', '丙', '丁'], answer: 'F' });
  expectHit(r, 'answer-letter-out-of-range');
});
await test('a1 不该报：答案 D 在 4 个选项范围内', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'D' });
  expectClean(r, 'answer-letter-out-of-range');
});
await test('a1 不该报：正常单选答案 B', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'B' });
  expectClean(r, 'answer-letter-out-of-range');
});

/* ---------------- a2 单选题应单个字母 ---------------- */
await test('a2 应报：单选题却填了两个字母 AB', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'AB' });
  expectHit(r, 'single-choice-multiple-letters');
});
await test('a2 不该报：单选题单个字母 A', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'A' });
  expectClean(r, 'single-choice-multiple-letters');
});
await test('a2 不该报：题型空、仅靠选项判定时，不把漏标 multi 的多选题当单选误伤', () => {
  const r = validateAnswer({ type: '', subject: 'math', options: OPT4, answer: 'AC' });
  expectClean(r, 'single-choice-multiple-letters');
  assert.equal(r.penalty, 0, '不该产生任何扣分');
});

/* ---------------- a3 多选题字母 ≥2 且去重 ---------------- */
await test('a3 应报：多选题只有 1 个字母', () => {
  const r = validateAnswer({ type: 'multi', subject: 'math', options: OPT4, answer: 'A' });
  expectHit(r, 'multi-choice-answer-format');
});
await test('a3 应报：多选题答案字母重复 AA', () => {
  const r = validateAnswer({ type: 'multi', subject: 'math', options: OPT4, answer: 'AA' });
  expectHit(r, 'multi-choice-answer-format');
});
await test('a3 不该报：多选题 AC', () => {
  const r = validateAnswer({ type: 'multi', subject: 'math', options: OPT4, answer: 'AC' });
  expectClean(r, 'multi-choice-answer-format');
});
await test('a3 不该报：多选题 ABCD', () => {
  const r = validateAnswer({ type: 'multi', subject: 'math', options: OPT4, answer: 'ABCD' });
  expectClean(r, 'multi-choice-answer-format');
});

/* ---------------- b 七选五 ---------------- */
await test('b 应报：七选五答案出现 H（超出 A–G）', () => {
  const r = validateAnswer({ type: 'seven', subject: 'english', answer: 'H' });
  expectHit(r, 'seven-answer-format');
});
await test('b 应报：七选五答案不是单个字母 AG', () => {
  const r = validateAnswer({ type: 'seven', subject: 'english', answer: 'AG' });
  expectHit(r, 'seven-answer-format');
});
await test('b 不该报：七选五单字母 G', () => {
  const r = validateAnswer({ type: 'seven', subject: 'english', answer: 'G' });
  expectClean(r, 'seven-answer-format');
});
await test('b 不该报：七选五单字母 A', () => {
  const r = validateAnswer({ type: 'seven', subject: 'english', answer: 'A' });
  expectClean(r, 'seven-answer-format');
});
await test('b 不该报：答案带解释文字（拿不准不报）', () => {
  const r = validateAnswer({ type: 'seven', subject: 'english', answer: '第 1 空选 A' });
  expectClean(r, 'seven-answer-format');
});

/* ---------------- c1 语法填空/短文改错不该是单个字母 ---------------- */
await test('c1 应报：语法填空答案是单个字母 A', () => {
  const r = validateAnswer({ type: 'grammar', subject: 'english', answer: 'A' });
  expectHit(r, 'grammar-single-letter-answer');
});
await test('c1 应报：短文改错答案是单个字母 B', () => {
  const r = validateAnswer({ type: 'correction', subject: 'english', answer: 'B' });
  expectHit(r, 'grammar-single-letter-answer');
});
await test('c1 不该报：语法填空答案是词 went', () => {
  const r = validateAnswer({ type: 'grammar', subject: 'english', answer: 'went' });
  expectClean(r, 'grammar-single-letter-answer');
});
await test('c1 不该报：小写冠词 a 不能被当成选项字母误伤', () => {
  const r = validateAnswer({ type: 'grammar', subject: 'english', answer: 'a' });
  expectClean(r, 'grammar-single-letter-answer');
  assert.equal(r.penalty, 0);
});

/* ---------------- c2 语法填空/改错 空数 ≠ 答案条数 ---------------- */
await test('c2 应报：3 个 __(word) 空却只有 2 条答案', () => {
  const stem = 'I __(go) to school. He __(be) happy. She __(like) it.';
  const r = validateAnswer({ type: 'grammar', subject: 'english', stem, answer: 'went\nwas' });
  expectHit(r, 'grammar-blank-count-mismatch');
});
await test('c2 应报：连续下划线 3 个空却只有 2 条答案', () => {
  const r = validateAnswer({ type: 'grammar', subject: 'english', stem: '___ and ___ and ___', answer: 'a\nb' });
  expectHit(r, 'grammar-blank-count-mismatch');
});
await test('c2 不该报：3 个空对应 3 条答案', () => {
  const stem = 'I __(go) to school. He __(be) happy. She __(like) it.';
  const r = validateAnswer({ type: 'grammar', subject: 'english', stem, answer: 'went\nwas\nliked' });
  expectClean(r, 'grammar-blank-count-mismatch');
});
await test('c2 不该报：单行答案用分号分隔（条数数不准，拿不准不报）', () => {
  const stem = 'I __(go) to school. He __(be) happy. She __(like) it.';
  const r = validateAnswer({ type: 'grammar', subject: 'english', stem, answer: 'went; was; liked' });
  expectClean(r, 'grammar-blank-count-mismatch');
});

/* ---------------- d 语文默写 空数 ≠ 答案条数（沿用 R5 语义） ---------------- */
await test('d 应报：默写 3 个空却只有 2 条答案', () => {
  const stem = '（1）床前明月光（2）疑是地上霜（3）举头望明月';
  const r = validateAnswer({ type: 'dictation', subject: 'chinese', stem, answer: '床前明月光\n疑是地上霜' });
  expectHit(r, 'dictation-blank-count-mismatch');
});
await test('d 不该报：默写 3 个空对应 3 条答案', () => {
  const stem = '（1）床前明月光（2）疑是地上霜（3）举头望明月';
  const r = validateAnswer({ type: 'dictation', subject: 'chinese', stem, answer: '床前明月光\n疑是地上霜\n举头望明月' });
  expectClean(r, 'dictation-blank-count-mismatch');
});
await test('d 不该报：一行里用逗号分隔多句答案（收紧门槛，避免 R5 式误伤）', () => {
  const stem = '（1）床前明月光（2）疑是地上霜（3）举头望明月';
  const r = validateAnswer({ type: 'dictation', subject: 'chinese', stem, answer: '床前明月光，疑是地上霜，举头望明月' });
  expectClean(r, 'dictation-blank-count-mismatch');
});

/* ---------------- e 写作类解析必填 ---------------- */
await test('e 应报：英语写作无解析', () => {
  const r = validateAnswer({ type: 'writing', subject: 'english', answer: '略', solution: '' });
  expectHit(r, 'writing-solution-missing');
});
await test('e 应报：语文作文无解析', () => {
  const r = validateAnswer({ type: 'essay', subject: 'chinese', answer: '', solution: '' });
  expectHit(r, 'writing-solution-missing');
});
await test('e 不该报：写作答案「略」+ 有解析', () => {
  const r = validateAnswer({ type: 'writing', subject: 'english', answer: '略', solution: '范文：Dear Sir, ...' });
  expectClean(r, 'writing-solution-missing');
  assert.equal(r.penalty, 0, '答案留空/略本身不该扣任何分');
});
await test('e 不该报：作文答案「略」+ 有解析（空答案不产生任何问题）', () => {
  const r = validateAnswer({ type: 'essay', subject: 'chinese', answer: '略', solution: '参考范文见附录' });
  expectClean(r, 'writing-solution-missing');
  assert.equal(r.penalty, 0);
});

/* ---------------- f 题型—学科一致性 type-out-of-schema ---------------- */
await test('f 应报：数学题标成作文 essay', () => {
  const r = validateAnswer({ type: 'essay', subject: 'math', answer: '略', solution: '范文略' });
  expectHit(r, 'type-out-of-schema');
});
await test('f 应报：英语题标成解答题 solve', () => {
  const r = validateAnswer({ type: 'solve', subject: 'english', answer: 'x=1' });
  expectHit(r, 'type-out-of-schema');
});
await test('f 应报：拼错的题型值必报（不依赖字典具体条目）', () => {
  const r = validateAnswer({ type: '__typo__', subject: 'math', answer: 'A' });
  expectHit(r, 'type-out-of-schema');
});
await test('f 不该报：english 的 dialogue 已登记进字典，是合法题型不误报', () => {
  const r = validateAnswer({ type: 'dialogue', subject: 'english', answer: 'How are you' });
  expectClean(r, 'type-out-of-schema');
});
await test('f 不该报：数学单选题 choice', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'A' });
  expectClean(r, 'type-out-of-schema');
});
await test('f 不该报：英语听力 listening', () => {
  const r = validateAnswer({ type: 'listening', subject: 'english', answer: 'A' });
  expectClean(r, 'type-out-of-schema');
});
await test('f 不该报：type 为空（拿不准不报）', () => {
  const r = validateAnswer({ type: '', subject: 'math', answer: 'A', solution: '解析' });
  expectClean(r, 'type-out-of-schema');
  assert.equal(r.penalty, 0);
});
await test('f 不该报：未分类占位学科跳过一致性判断', () => {
  const r = validateAnswer({ type: 'reading', subject: 'unclassified' });
  expectClean(r, 'type-out-of-schema');
});

/* ---------------- g 答案与解析结论矛盾 ---------------- */
await test('g 应报：答案 B，解析写「故选 A」', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '由题意可知……故选 A。' });
  expectHit(r, 'answer-solution-conflict');
});
await test('g 应报：结论词无空格「故选A」也能命中', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '……故选A' });
  expectHit(r, 'answer-solution-conflict');
});
await test('g 不该报：答案 B，解析「故选 B」一致', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '……故选 B' });
  expectClean(r, 'answer-solution-conflict');
});
await test('g 不该报：解析里只有「排除 A」这种弱信号', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '排除 A 之后，剩下才对' });
  expectClean(r, 'answer-solution-conflict');
});
await test('g 不该报：解析里出现两个不同结论（拿不准不报）', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '有解析说答案为 A，但故选 B' });
  expectClean(r, 'answer-solution-conflict');
});
await test('g 不该报：多选答案不参与矛盾判断', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'AC', solution: '故选 A' });
  expectClean(r, 'answer-solution-conflict');
});
await test('g 不该报：答案是文字（略）不参与矛盾判断', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: '略', solution: '故选 A' });
  expectClean(r, 'answer-solution-conflict');
});
await test('g 不该报：解析为空', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', answer: 'B', solution: '' });
  expectClean(r, 'answer-solution-conflict');
});

/* ---------------- 返回结构 / 健壮性 / penalty ---------------- */
await test('健壮性：空调用返回合法空结构', () => {
  const r = validateAnswer();
  shape(r);
  assert.deepEqual(r.issues, []);
  assert.equal(r.penalty, 0);
});
await test('健壮性：传 null 不抛错', () => {
  const r = validateAnswer(null);
  shape(r);
  assert.deepEqual(r.issues, []);
});
await test('健壮性：字段类型全乱也不抛错', () => {
  const r = validateAnswer({ answer: 123, options: 'not-array', stem: {}, solution: [], subject: {}, type: 7 });
  shape(r);
});
await test('结构：多问题并存的题，所有 issue 都是 warn，绝无 error（不拦截入库）', () => {
  const r = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'F', solution: '故选 A' });
  shape(r);
  assert.ok(r.issues.length >= 2, '应同时命中 a1 与 g');
  assert.ok(r.issues.every((i) => i.level === 'warn'));
  assert.ok(!r.issues.some((i) => i.level === 'error'));
});
await test('penalty：没问题为 0，命中为正数且 ≤100，多问题会累加', () => {
  const clean = validateAnswer();
  assert.equal(clean.penalty, 0);
  const one = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'F' });
  assert.ok(one.penalty > 0 && one.penalty <= 100);
  const many = validateAnswer({ type: 'choice', subject: 'math', options: OPT4, answer: 'F', solution: '故选 A' });
  assert.equal(typeof many.penalty, 'number');
  assert.ok(many.penalty <= 100, 'penalty 夹在 [0,100]');
  assert.ok(many.penalty > one.penalty, '多个问题的扣分应累加');
});

summary();
