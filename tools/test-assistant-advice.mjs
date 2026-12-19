// 智能助理 · 讲评建议卡：prompt 组装 / 输出解析 / 本地兜底 / 接线
// 用法：node tools/test-assistant-advice.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, summary } from './lib/harness.mjs';
import * as advice from '../src/modules/assistant/advice.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const paperSrc = read('src/screens/paper.js');
const aiSrc = read('src/modules/ai/index.js');

/* ---------------- buildAdviceContext ---------------- */

await test('题库卷上下文：题干/选项/答案/解析/知识点都抽出来', () => {
  const ctx = advice.buildAdviceContext({
    question: {
      stem: '已知函数 $f(x)=x^2-2x$，求 $f(2)$ 的值。',
      options: ['A. 0', 'B. 2'],
      parts: [{ answer: '0', solution: '代入得 $f(2)=4-4=0$。' }],
      type: 'fill', subject: 'math', conceptIds: ['c1'],
    },
    concepts: ['二次函数求值'],
  });
  assert.equal(ctx.kind, 'text');
  assert.match(ctx.stem, /f\(x\)/);
  assert.equal(ctx.answer, '0');
  assert.match(ctx.solution, /代入/);
  assert.deepEqual(ctx.concepts, ['二次函数求值']);
  assert.equal(ctx.image, '');
});

await test('按图切的纯图卷：kind=image，题图带出来', () => {
  const ctx = advice.buildAdviceContext({
    question: { id: 'q1', kind: 'image', images: ['data:image/jpeg;base64,AAAA'], stem: '', options: [], parts: [{ answer: '', solution: '' }] },
    item: {},
  });
  assert.equal(ctx.kind, 'image');
  assert.match(ctx.image, /^data:image\//);
  assert.equal(ctx.stem, '');
});

await test('超长题干被裁到 900 字，乱输入不炸', () => {
  const ctx = advice.buildAdviceContext({ question: { stem: '长'.repeat(5000), parts: [{}] } });
  assert.ok(ctx.stem.length <= 900);
  const nil = advice.buildAdviceContext({ question: null, item: null });
  assert.equal(nil.stem, '');
  assert.equal(nil.image, '', '什么都没有时也不抛异常，走演示卡');
});

/* ---------------- buildPrompt ---------------- */

await test('prompt 要求 JSON 且明确「变式不给答案」（防幻觉闸门）', () => {
  const msg = advice.buildPrompt({ kind: 'text', stem: '求值题', answer: '0', solution: '', concepts: ['二次函数'], options: [] });
  assert.equal(msg.length, 1);
  assert.equal(msg[0].role, 'user');
  const t = msg[0].content;
  assert.equal(typeof t, 'string');
  assert.match(t, /"pitfalls"/);
  assert.match(t, /"variant"/);
  assert.match(t, /不要给出答案/);
  assert.match(t, /二次函数/);
  assert.match(t, /参考答案：0/);
});

await test('纯图卷：prompt 是多模态数组（text + image_url）', () => {
  const msg = advice.buildPrompt({ kind: 'image', stem: '', image: 'data:image/png;base64,ZZ', concepts: [] });
  const c = msg[0].content;
  assert.ok(Array.isArray(c), '应为多模态数组');
  assert.equal(c[0].type, 'text');
  assert.equal(c[1].type, 'image_url');
  assert.equal(c[1].image_url.url, 'data:image/png;base64,ZZ');
  assert.match(c[0].text, /题目图片/);
});

/* ---------------- parseAdvice ---------------- */

await test('标准 JSON 直接解析，条目裁剪到 3/2', () => {
  const card = advice.parseAdvice(JSON.stringify({
    pitfalls: ['p1', 'p2', 'p3', 'p4'],
    questions: ['q1', 'q2', 'q3'],
    variant: '变式题干',
  }));
  assert.equal(card.pitfalls.length, 3);
  assert.equal(card.questions.length, 2);
  assert.equal(card.variant, '变式题干');
});

await test('```json 围栏和前后废话都能剥掉', () => {
  const raw = '好的，以下是建议：\n```json\n{"pitfalls":["读题漏条件"],"questions":["关键一步是什么"],"variant":"已知 $g(x)$…"}\n```\n希望有帮助';
  const card = advice.parseAdvice(raw);
  assert.deepEqual(card.pitfalls, ['读题漏条件']);
  assert.match(card.variant, /g\(x\)/);
});

await test('字段缺/名字不对：能给多少收多少；全空抛 E_BAD_JSON', () => {
  const only = advice.parseAdvice('{"pitfalls":["唯一一条"]}');
  assert.deepEqual(only.pitfalls, ['唯一一条']);
  assert.deepEqual(only.questions, []);
  assert.equal(only.variant, '');
  const alt = advice.parseAdvice('{"prompts":["换个字段名"]}');
  assert.deepEqual(alt.questions, ['换个字段名']);
  assert.throws(() => advice.parseAdvice('完全不是 JSON'), (e) => e.code === 'E_BAD_JSON');
  assert.throws(() => advice.parseAdvice('{"pitfalls":[],"questions":[],"variant":""}'), (e) => e.code === 'E_BAD_JSON');
});

await test('条目里的空白被清掉，空串过滤', () => {
  const card = advice.parseAdvice('{"pitfalls":["  有用  ","   ","另 一 条"],"questions":["  "],"variant":"  v  "}');
  assert.deepEqual(card.pitfalls, ['有用', '另 一 条']);
  assert.deepEqual(card.questions, []);
  assert.equal(card.variant, 'v');
});

/* ---------------- localAdvice / getAdvice 兜底 ---------------- */

await test('本地演示卡：3/2 齐全、带 demo 标记，无知识点也不炸', () => {
  const card = advice.localAdvice({ solution: '先配方。再代入。检验。其余内容较长不重要不收录', concepts: [] });
  assert.equal(card.pitfalls.length, 3);
  assert.equal(card.questions.length, 2);
  assert.equal(card.variant, '');
  assert.equal(card.demo, true);
  assert.match(card.demoNote, /演示/);
});

await test('没接 AI 时 getAdvice 退演示卡（Node 无 localStorage，isReady=false）', async () => {
  const card = await advice.getAdvice({ kind: 'text', stem: 'x', concepts: [] });
  assert.equal(card.demo, true);
  assert.equal(card.pitfalls.length, 3);
});

/* ---------------- adviceCardText ---------------- */

await test('卡片拼文本：只拼勾选的，变式带「待人工」标注', () => {
  const card = { pitfalls: ['p1', 'p2'], questions: ['q1'], variant: 'v1' };
  const all = advice.adviceCardText(card, { pitfalls: true, questions: true, variant: true });
  assert.match(all, /【易错点】p1/);
  assert.match(all, /【课堂提问】q1/);
  assert.match(all, /【变式题】v1（答案待人工补）/);
  const part = advice.adviceCardText(card, { pitfalls: true, questions: false, variant: false });
  assert.ok(!part.includes('q1') && !part.includes('v1'));
});

/* ---------------- 接线（源码静态断言） ---------------- */

await test('讲评页接了「💡 讲评建议」按钮和建议卡动作', () => {
  assert.match(paperSrc, /data-advice/, '讲评页缺建议按钮');
  assert.match(paperSrc, /openAdviceCard/);
  assert.match(paperSrc, /data-adv-hint/);        // 写进提示（纯图卷）
  assert.match(paperSrc, /data-adv-copy/);        // 复制
  assert.match(paperSrc, /data-adv-variant/);     // 变式送校对
  assert.match(paperSrc, /buildAdviceContext/);
  assert.match(paperSrc, /getAdvice/);
});

await test('变式题入库走「待校对」，答案留空（绝不采信模型给的数）', () => {
  const m = paperSrc.match(/const draft = \{[\s\S]*?stage: 'pending'[\s\S]*?\};/);
  assert.ok(m, 'draft 里必须显式 stage: pending');
  assert.match(m[0], /parts: \[\{ answer: ''/);
  assert.match(m[0], /source: '讲评建议卡/);
  assert.match(paperSrc, /E_DUPLICATE/, '疑似重复要走确认，不能静默入库');
});

await test('AI 代理有通用 chatText，失败原样抛不静默', () => {
  assert.match(aiSrc, /export async function chatText/);
  assert.match(aiSrc, /\/api\/ai\/chat/);
  assert.match(aiSrc, /E_TIMEOUT/);
});

summary();
