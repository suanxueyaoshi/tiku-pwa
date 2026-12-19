// P1-④⑤ 回归：溯源字段 + 一空多答案/多解析
import assert from 'node:assert/strict';
import { test, openFresh } from './lib/harness.mjs';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import {
  buildProvenance, mergeProvenance, normalizeBbox, provenanceSummary, PROVENANCE_VERSION,
} from '../src/modules/importer/provenance.js';
import {
  normalizeVariants, withVariants, acceptedFromVariants, setPrimary, variantWarnings, variantHtml, primaryAnswer,
} from '../src/modules/importer/variants.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';
import { RULES_VERSION } from '../src/modules/parser/thresholds.js';
import { toCard, validateCard, fromCard } from '../src/modules/importer/card.js';

console.log('\nP1 溯源字段 / 答案变体回归\n');

/* ---------------- ④ 溯源 ---------------- */

await test('④ 老题没有任何新字段时给安全空值，不拒绝入库', () => {
  assert.deepEqual(buildProvenance({}), {
    version: PROVENANCE_VERSION, change_log: [], source_file: '', bbox: null,
    // 第 3 层新增：老题按当前规则版本记账，不是空值也不是数据结构版本
    rulesVersion: RULES_VERSION,
  });
  assert.deepEqual(buildProvenance({ stem: '老题' }), buildProvenance({}));
});

await test('④ source_file 从 sourceDocId / sourceFile 推断，bbox 规范化', () => {
  assert.equal(buildProvenance({ sourceDocId: 'doc-2026-春考英语.pdf' }).source_file, 'doc-2026-春考英语.pdf');
  assert.equal(buildProvenance({}, { sourceFile: 'a.pdf' }).source_file, 'a.pdf');
  assert.deepEqual(normalizeBbox([10, 20, 200, 80]), [10, 20, 200, 80]);
  assert.deepEqual(normalizeBbox({ x: 10, y: 20, w: 100, h: 30 }), [10, 20, 110, 50]);
  assert.deepEqual(normalizeBbox('10,20,200,80'), [10, 20, 200, 80]);
  assert.equal(normalizeBbox({ x: 'a', y: 2, w: 3, h: 4 }), null, '坐标不合法就别瞎编');
  assert.equal(normalizeBbox(null), null);
  const p = buildProvenance({ sourceDocId: 'a.pdf', bbox: [1, 2, 3, 4], change_log: [{ field: 'answer' }] });
  assert.equal(provenanceSummary(p).includes('a.pdf'), true);
  assert.equal(provenanceSummary(p).includes('改过 1 次'), true);
});

await test('④ 局部 patch 不会把 source_file / change_log 冲掉', () => {
  const before = { source_file: 'a.pdf', change_log: [{ field: 'stem', from: 'x', to: 'y' }], bbox: [1, 2, 3, 4], version: 2 };
  const merged = mergeProvenance(before, { answer: 'A' });
  assert.equal(merged.source_file, 'a.pdf');
  assert.equal(merged.change_log.length, 1);
  assert.deepEqual(merged.bbox, [1, 2, 3, 4]);
  assert.equal(merged.version, 2);
});

await test('④ buildDraft 给导入草稿带上四字段；regions 也能变成 bbox', () => {
  const d = buildDraft({ no: 1, stem: '求函数的定义域', type: 'fill' }, { source: 'a.pdf' });
  assert.equal(d.version, PROVENANCE_VERSION);
  assert.deepEqual(d.change_log, []);
  const d2 = buildDraft({ no: 1, stem: '求函数的定义域', type: 'fill', sourceDocId: '卷A.pdf', bbox: [0, 0, 100, 50] });
  assert.equal(d2.source_file, '卷A.pdf');
  assert.deepEqual(d2.bbox, [0, 0, 100, 50]);
});

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('④ bank.save 真的把四字段写进题库，且 change_log 能带过去', async () => {
  const saved = await bank.save({
    type: 'fill', stem: '已知函数求定义域', parts: [{ answer: 'x>0' }],
    sourceDocId: '2026春考.pdf', bbox: [5, 5, 300, 60],
    change_log: [{ field: 'answer', from: '', to: 'x>0', at: 1, source: 'teacher' }],
  });
  const row = await bank.get(saved.id);
  assert.equal(row.version, PROVENANCE_VERSION, '老题补默认值');
  assert.equal(row.source_file, '2026春考.pdf');
  assert.deepEqual(row.bbox, [5, 5, 300, 60]);
  assert.equal(row.change_log.length, 1, '校对改过什么要随题入库');
  const plain = await bank.save({ type: 'fill', stem: '没有溯源的老题', parts: [{ answer: '1' }] });
  const row2 = await bank.get(plain.id);
  assert.deepEqual(row2.change_log, []);
  assert.equal(row2.source_file, '');
  assert.equal(row2.bbox, null);
});

/* ---------------- ⑤ 答案变体 ---------------- */

await test('⑤ 老题单值字段形状不变，主答案就是 answer', () => {
  const q = { answer: 'A', solution: '因为…' };
  const v = normalizeVariants(q);
  assert.equal(v.answer, 'A');
  assert.equal(v.solution, '因为…');
  assert.equal(v.answers.length, 1);
  assert.equal(v.answers[0].primary, true);
  assert.deepEqual(withVariants(q), q, '没显式带变体时不要平添字段');
  assert.equal(primaryAnswer(q), 'A');
});

await test('⑤ 一空多答案标主备：恰好一个主答案，单值字段跟随主答案', () => {
  const q = {
    answer: 'went',
    answers: [
      { value: 'went', primary: true, source: 'key' },
      { value: 'goes', note: '一般现在时也说得通' },
      { value: 'had gone' },
    ],
    explanations: [{ value: '考查时态' }, { value: '也可理解为虚拟语气', source: 'teacher' }],
  };
  const v = withVariants(q);
  assert.equal(v.answers.filter((x) => x.primary).length, 1);
  assert.equal(v.explanations.filter((x) => x.primary).length, 1, '没标主解析就认第一个');
  assert.equal(v.answer, 'went', '老代码读到的仍是主答案');
  assert.deepEqual(acceptedFromVariants(v), ['went', 'goes', 'had gone']);
  assert.equal(variantHtml(v).includes('备选答案'), true);
  assert.equal(variantHtml(v).includes('goes'), true);
});

await test('⑤ 一空多答案的 | 写法能拆成可接受写法，但不改写原字符串', () => {
  assert.deepEqual(acceptedFromVariants({ answer: 'A|B｜C' }), ['A', 'B', 'C']);
  assert.equal(normalizeVariants({ answer: 'A|B' }).answer, 'A|B');
});

await test('⑤ setPrimary 切主备，answer 同步跟着变', () => {
  const q = { answer: 'went', answers: ['went', 'goes', 'had gone'] };
  const next = setPrimary(q, 'answers', 1);
  assert.equal(next.answer, 'goes');
  assert.equal(next.answers[1].primary, true);
  assert.equal(next.answers[0].primary, false);
  assert.equal(q.answer, 'went', '不改原对象');
  assert.equal(setPrimary(q, 'answers', 99).answer, 'went', '越界不动');
});

await test('⑤ 变体冲突只提示不拦截入库；题卡校验能说出来', () => {
  const bad = { answer: 'B', answers: [{ value: 'A', primary: true }, { value: 'C' }] };
  const ws = variantWarnings(bad);
  assert.ok(ws.some((w) => w.includes('不一致')), JSON.stringify(ws));
  const card = toCard({ title: 'T', subject: 'english', questions: [{ no: 1, subject: 'english', type: 'grammar', stem: 'He ___ (go) there.', ...bad, materialId: 'G1' }] });
  // 模拟外部工具产出的题卡：toCard 已经把单值答案对齐主答案了，
  // 这里手工制造一处不一致，校验器必须只提示不拦截。
  card.questions[0].answer = 'B';
  const r = validateCard(card);
  assert.equal(r.ok, true, '只提示，绝不拦截');
  assert.ok(r.warnings.some((w) => w.includes('不一致')));
});

await test('⑤ buildDraft 带变体时以主答案为准，且把变体字段写进草稿', () => {
  const d = buildDraft({
    no: 1, stem: 'He ___ (go) there.', subject: 'english', type: 'grammar',
    answer: 'goes', answers: ['went', 'goes'], explanations: ['解析一', '解析二'],
  });
  assert.equal(d.answers.filter((x) => x.primary).length, 1);
  assert.equal(d.answer, d.answers.find((x) => x.primary).value);
  assert.equal(d.explanations.length, 2);
  const plain = buildDraft({ no: 2, stem: '求定义域', type: 'fill', answer: 'x>0' });
  assert.equal(plain.answers, undefined, '老草稿不添字段');
  assert.match(plain.answer, /x>0/, '数学答案仍按老规矩做公式包裹');
});

await test('④⑤⑦ 题卡导出再导入，答案变体 / 溯源 / 音频都不丢', () => {
  const card = toCard({
    title: '英语卷', subject: 'english',
    questions: [{
      no: 1, subject: 'english', type: 'listening', stem: 'Listen and choose the best answer.',
      answer: 'A', answers: ['A', 'B'], explanations: ['解析一', '解析二'],
      audio: { url: 'audio/unit1.mp3', name: 'Unit 1' },
      source_file: '2026春考.pdf', bbox: [1, 2, 3, 4], version: 2,
      change_log: [{ field: 'answer', from: '', to: 'A' }],
    }],
  });
  const item = card.questions[0];
  assert.equal(item.answers.length, 2);
  assert.equal(item.audio.url, 'audio/unit1.mp3');
  assert.equal(item.source_file, '2026春考.pdf');
  const back = fromCard(card)[0];
  assert.equal(back.answers.filter((x) => x.primary).length, 1);
  assert.equal(back.explanations.length, 2);
  assert.equal(back.audio.url, 'audio/unit1.mp3');
  assert.deepEqual(back.bbox, [1, 2, 3, 4]);
  assert.equal(back.change_log.length, 1);
  // v1 老题卡不该被平添字段
  const old = toCard({ questions: [{ stem: '老题', answer: 'A' }] });
  assert.equal(old.questions[0].answers, undefined);
  assert.equal(old.questions[0].audio, undefined);
  assert.equal(old.questions[0].source_file, undefined);
});
