// 英语卷切题回归（2026-11-09 标准 F）：照语文做法单独成管线，绑定「英语」按钮。
// 背景：数学管线切英语卷会把篇章当幽灵题丢掉、行内填空号（How 41.__everything?）漏切、
//      阅读小题错位；故单独 english.js + splitPaper 顶部学科路由（英语 → english 管线，防窜用）。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { splitPaperEnglish } from '../src/modules/importer/english.js';
import { splitPaper } from '../src/modules/importer/index.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';
import { confidenceOf } from '../src/modules/importer/normalize.js';

// 手工完整卷：覆盖 choice / reading(多篇章) / seven / dialogue(行内填空) / grammar(行内填空) / writing 全路径
const SYNTH = readFileSync(new URL('./fixtures/英语合成完整卷.txt', import.meta.url), 'utf-8');
// 真实卷 OCR（Ollama 视觉模型，路径与 app 扫描件导入一致）：验证真实扫描件上的行内填空
const SPRING = readFileSync(new URL('./fixtures/英语春考2025.txt', import.meta.url), 'utf-8');

const res = splitPaperEnglish(SYNTH);
const byNo = Object.fromEntries(res.questions.map((q) => [String(q.no), q]));
const mat = Object.fromEntries(res.materialGroups.map((g) => [g.id, g]));
const byType = {};
for (const q of res.questions) byType[q.type] = (byType[q.type] || 0) + 1;

await test('切出 51 题：choice20 / reading10 / seven5 / dialogue5 / grammar10 / writing1', () => {
  assert.equal(res.questions.length, 51, `应 51 题，实际 ${res.questions.length}`);
  assert.deepEqual(byType, { choice: 20, reading: 10, seven: 5, dialogue: 5, grammar: 10, writing: 1 });
});

await test('5 个材料组：阅读 A/B 两篇各自成组（篇章分隔不被吞）、七选五/对话/填空各一组', () => {
  assert.equal(res.materialGroups.length, 5);
  assert.deepEqual([mat.G1.type, mat.G1.questionNos], ['reading', ['21', '22', '23', '24', '25']], '阅读 A 篇');
  assert.deepEqual([mat.G2.type, mat.G2.questionNos], ['reading', ['26', '27', '28', '29', '30']], '阅读 B 篇独立成组');
  assert.deepEqual([mat.G3.type, mat.G3.questionNos], ['seven', ['31', '32', '33', '34', '35']]);
  assert.deepEqual([mat.G4.type, mat.G4.questionNos], ['dialogue', ['41', '42', '43', '44', '45']]);
  assert.deepEqual([mat.G5.type, mat.G5.questionNos], ['grammar', ['46', '47', '48', '49', '50', '51', '52', '53', '54', '55']]);
});

await test('行内填空被识别：补全对话 / 短文填空的空号嵌在行内（如 How 41.__everything?）也能抠出', () => {
  for (const n of ['41', '42', '43', '44', '45']) assert.ok(byNo[n] && byNo[n].type === 'dialogue', `第 ${n} 题应为 dialogue`);
  for (const n of ['46', '47', '48', '49', '50', '51', '52', '53', '54', '55']) assert.ok(byNo[n] && byNo[n].type === 'grammar', `第 ${n} 题应为 grammar`);
  // 行内填空号对应的小题应挂到所在材料组
  assert.equal(byNo['41'].materialId, 'G4');
  assert.equal(byNo['46'].materialId, 'G5');
});

await test('挂靠关系：材料组首题 lead，其余 child；blankNo 连续（标准 C）', () => {
  assert.equal(byNo['21'].materialRole, 'lead');
  assert.equal(byNo['22'].materialRole, 'child');
  assert.equal(byNo['21'].blankNo, 1);
  assert.equal(byNo['25'].blankNo, 5);
  assert.equal(byNo['26'].materialRole, 'lead', 'B 篇首题重新 lead');
  assert.equal(byNo['31'].materialRole, 'lead', '七选五首题 lead');
  assert.equal(byNo['46'].materialRole, 'lead', '填空首题 lead');
});

await test('英语题目原文区间统一为 0-based 闭区间且不越界', () => {
  assert.ok(Array.isArray(res.lines) && res.lines.length > 0, '切题结果应保留原文行');
  for (const q of res.questions) {
    assert.ok(Number.isInteger(q.lineStart) && q.lineStart >= 0, '第 ' + q.no + ' 题 lineStart 无效');
    assert.ok(Number.isInteger(q.lineEnd) && q.lineEnd >= q.lineStart, '第 ' + q.no + ' 题 lineEnd 无效');
    assert.ok(q.lineEnd < res.lines.length, '第 ' + q.no + ' 题 lineEnd 越过最后一行');
  }
  const writing = res.questions.find((q) => q.type === 'writing');
  assert.equal(writing.lineEnd, res.lines.length - 1, '末尾书面表达应覆盖到原文最后一行，不能多出一行');
});

await test('书面表达单题、无选项、不误判成阅读/填空', () => {
  const w = res.questions.find((q) => q.type === 'writing');
  assert.ok(w, '应有一道 writing');
  assert.equal((w.options ?? []).length, 0);
  assert.ok(!['reading', 'cloze', 'seven', 'grammar', 'dialogue', 'choice'].includes(w.type));
});

await test('学科路由（防窜用）：英语走专用管线，数学路径一行没变', () => {
  const viaRoute = splitPaper(SYNTH, { subject: 'english' });
  assert.equal(viaRoute.questions.length, 51);
  assert.equal(viaRoute.materialGroups.length, 5);
  assert.ok(viaRoute.questions.every((q) => q.subject === 'english'));
  // 强制选数学 → 必须走数学管线（不许英语规则窜用）
  const asMath = splitPaper(SYNTH, { subject: 'math', dedupeByNo: true });
  assert.equal(asMath.materialGroups, undefined, '数学管线没有材料组概念');
  assert.ok(asMath.questions.length > 0, '数学管线仍能切（老师选错科也切得出，只是没材料组）');
});

await test('真实卷证据（2025 春考 OCR）：行内填空在真实扫描件上也成立', () => {
  const r = splitPaper(SPRING, { subject: 'english' });
  const t = {};
  for (const q of r.questions) t[q.type] = (t[q.type] || 0) + 1;
  assert.ok(t.dialogue === 5, `对话应 5 题，实际 ${t.dialogue}`);
  assert.ok(t.grammar === 10, `填空应 10 题，实际 ${t.grammar}`);
  assert.equal(r.materialGroups.length, 2, '对话 + 填空 两个材料组');
  assert.deepEqual(r.materialGroups[0].questionNos, ['41', '42', '43', '44', '45']);
  assert.deepEqual(r.materialGroups[1].questionNos, ['46', '47', '48', '49', '50', '51', '52', '53', '54', '55']);
});

await test('R8：英语题不做数学化包裹（英语文本里的 $ 不当公式）', () => {
  const d = buildDraft({ stem: 'The book costs $5 and it is ___ good.', subject: 'english', type: 'grammar', no: '46', options: [] });
  assert.ok(!d.stem.includes('$') || !/\$[^$]*\$/.test(d.stem.replace(/\$5/g, '')), '英语题干里的 $ 不应被包成公式');
  const d2 = buildDraft({ stem: '求 f(x)=x2 的极值', subject: 'math', type: 'solve', no: '1', options: [] });
  assert.ok(d2.stem.includes('$') || d2.stem.includes('^'), '数学题照旧数学化');
});

await test('置信度英语规则：阅读没材料重罚、写作无答案不罚、$ 污染重罚', () => {
  const good = confidenceOf({ stem: 'What is the main idea of the passage?', type: 'reading', subject: 'english', no: '21', answer: 'B', materialId: 'G1' });
  const noMat = confidenceOf({ stem: 'What is the main idea of the passage?', type: 'reading', subject: 'english', no: '21', answer: 'B' });
  assert.ok(good - noMat >= 30, `阅读没材料应重罚（${good} vs ${noMat}）`);
  const dirty = confidenceOf({ stem: 'Fill in the blank: $x$ is a number', type: 'grammar', subject: 'english', no: '46', answer: 'the' });
  assert.ok(dirty <= 60, `$ 污染应重罚（${dirty}）`);
  const writing = confidenceOf({ stem: 'Write an email to your friend about Spring Festival.', type: 'writing', subject: 'english', no: '60' });
  const choiceNoAns = confidenceOf({ stem: 'Choose the best answer.', type: 'choice', subject: 'english', no: '1' });
  assert.ok(writing - choiceNoAns >= 15, '写作 answer 留空是设计，不该按"没答案"罚');
});
