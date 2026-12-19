// 智能助理 · 第 3 张卡「问助理（回答带题库出处）」：
// 关键词召回 / 带出处的 prompt / 演示回答 / 引用解析 / 接线
// 用法：node tools/test-assistant-chat.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as chat from '../src/modules/assistant/chat.js';
import * as bank from '../src/modules/bank/index.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const asstSrc = read('src/screens/assistant.js');

const q = (id, stem, extra = {}) => ({
  id, stem, tags: [], type: 'fill', stage: 'active', updatedAt: 1,
  parts: [{ answer: '', solution: '' }],
  ...extra,
});

/* ---------------- tokenize ---------------- */

await test('中文按 2/3 字窗口切，英文数字成串，全半角归一化', () => {
  const t = chat.tokenize('二次函数怎么讲？求 f(x) 的值');
  assert.ok(t.includes('二次') && t.includes('函数'));
  assert.ok(t.includes('二次函'));
  assert.ok(!t.includes('怎么'), '问句虚词要过滤');
  assert.ok(t.some((x) => x.includes('fx') || x.includes('f')));
  const t2 = chat.tokenize('ＡＢＣ');              // 全角字母
  assert.ok(t2.includes('abc'));
  assert.deepEqual(chat.tokenize(''), []);
});

/* ---------------- retrieveQuestions ---------------- */

await test('召回按相关度排序，题干命中整句加权最高', () => {
  const pool = [
    q('a', '求二次函数的最值，注意定义域', { tags: ['二次函数'] }),
    q('b', '已知数列求通项', { tags: ['数列'] }),
    q('c', '二次函数图像与 x 轴交点', { tags: [] }),
    q('d', '二次函数最值', { tags: ['二次函数'] }),
  ];
  const refs = chat.retrieveQuestions(pool, '二次函数最值怎么讲', { limit: 3 });
  assert.ok(refs.length >= 2);
  assert.equal(refs[0].id, 'd', '整句命中排第一');
  assert.equal(refs[0].n, 1, 'n 就是回答里的 [题N]');
  assert.equal(refs[1].n, 2);
  assert.ok(!refs.some((r) => r.id === 'b'), '数列题不该被捞进来');
});

await test('标签命中也召回；已删/停用不召回；空查询/空池返回空', () => {
  const pool = [
    q('t', '一道普通题', { tags: ['韦达定理'] }),
    q('del', '韦达定理的题', { deleted: true }),
    q('ret', '韦达定理的题', { stage: 'retired' }),
  ];
  const refs = chat.retrieveQuestions(pool, '韦达定理怎么用', { limit: 5 });
  assert.deepEqual(refs.map((r) => r.id), ['t']);
  assert.deepEqual(chat.retrieveQuestions(pool, ''), []);
  assert.deepEqual(chat.retrieveQuestions(null, 'abc'), []);
});

await test('有检索快照用快照，老数据没有快照现场算，结果一致', () => {
  const plain = q('p', '三角函数恒等变换', { tags: ['三角'] });
  const withSnap = { ...plain, id: 's', search: bank.searchSnapshot({ ...plain, tags: ['三角'] }) };
  const a = chat.retrieveQuestions([plain], '三角函数', { limit: 1 });
  const b = chat.retrieveQuestions([withSnap], '三角函数', { limit: 1 });
  assert.equal(a.length, 1);
  assert.equal(b.length, 1);
  assert.equal(a[0].score, b[0].score, '快照 v=1 与现场算口径一致');
});

await test('refs 结构带答案/标签/题型，题干裁到 160 字', () => {
  const refs = chat.retrieveQuestions([q('x', '题'.repeat(300), { tags: ['知识点'], type: 'solve', parts: [{ answer: '42', solution: '' }] })], '题题', { limit: 1 });
  assert.equal(refs[0].stem.length, 160);
  assert.equal(refs[0].answer, '42');
  assert.equal(refs[0].type, 'solve');
  assert.deepEqual(refs[0].tags, ['知识点']);
});

/* ---------------- buildChatPrompt ---------------- */

await test('prompt 把 [题N] 出处和防幻觉铁律写进上下文', () => {
  const refs = [
    { n: 1, id: 'q1', stem: '求二次函数最值', tags: ['二次函数'], type: 'fill', answer: '0' },
    { n: 2, id: 'q2', stem: '二次函数图像', tags: [], type: 'solve', answer: '' },
  ];
  const msgs = chat.buildChatPrompt({ query: '这类题怎么讲', refs, history: [] });
  assert.equal(msgs.length, 1);
  const t = msgs[0].content;
  assert.match(t, /\[题1\]/);
  assert.match(t, /\[题2\]/);
  assert.match(t, /题库答案：0/);
  assert.match(t, /不许假装引用|不编出处/);
  assert.match(t, /待人工核对/);
  assert.match(t, /老师的问题：这类题怎么讲/);
});

await test('没召回题时明确要求「不许假装引用」；历史只带最近 4 轮且裁短', () => {
  const msgs = chat.buildChatPrompt({ query: '随便聊聊', refs: [], history: [
    { role: 'user', content: '1' }, { role: 'assistant', content: '2' },
    { role: 'user', content: '3' }, { role: 'assistant', content: '4' },
    { role: 'user', content: '5' }, { role: 'assistant', content: '6'.repeat(500) },
  ] });
  assert.equal(msgs.length, 5, '4 轮历史 + 本轮');
  assert.equal(msgs[0].content, '3', '6 轮只带最近 4 轮，前面两轮丢掉');
  assert.equal(msgs[0].role, 'user');
  assert.equal(msgs[3].content.length, 300, '历史裁短');
  assert.equal(msgs[4].role, 'user');
  assert.match(msgs[4].content, /你题库里暂时没有相关题|不许假装引用/);
});

/* ---------------- localReply / getChatReply ---------------- */

await test('没连 AI 的演示回答：带 [题N] 出处，并标明是演示', () => {
  const refs = [
    { n: 1, id: 'q1', stem: '题A' },
    { n: 2, id: 'q2', stem: '题B' },
  ];
  const t = chat.localReply({ query: '怎么讲', refs });
  assert.match(t, /\[题1\]/);
  assert.match(t, /\[题2\]/);
  assert.match(t, /本地演示/);
  const none = chat.localReply({ query: '怎么讲', refs: [] });
  assert.match(none, /暂时没有找到|没有找到/);
  assert.ok(!none.includes('[题2]'));
});

await test('没接 AI 时 getChatReply 退演示，不抛错', async () => {
  const r = await chat.getChatReply({ query: '二次函数', refs: [] });
  assert.equal(r.demo, true);
  assert.ok(r.text.length > 20);
});

/* ---------------- citationsOf ---------------- */

await test('出处解析：去重、丢弃瞎编的编号、支持 index 字段', () => {
  const refs = [{ n: 1, id: 'q1' }, { n: 2, id: 'q2' }, { index: 3, id: 'q3' }];
  const cites = chat.citationsOf('先看 [题2]，再对比 [题1]，[题2] 也有；[题9] 是瞎编的', refs);
  assert.deepEqual(cites.map((r) => r.id), ['q2', 'q1']);
  assert.deepEqual(chat.citationsOf('看 [题3]', refs).map((r) => r.id), ['q3']);
  assert.deepEqual(chat.citationsOf('没有标注', refs), []);
});

/* ---------------- 数据层真实链路 ---------------- */

await openFresh({ seed: true, login: { account: '13800000001', password: 'zhang12345' } });

await test('从真实题库召回：入库写了快照，问一句能召回自己刚录的题', async () => {
  const r = await bank.save({
    stem: '已知抛物线 $y=x^2-2x$，求顶点坐标', type: 'fill',
    parts: [{ answer: '(1,-1)', solution: '' }], subject: 'math',
    tags: ['抛物线'], conceptIds: [],
  });
  const saved = await bank.get(r.id);
  assert.equal(saved.search.v, bank.SEARCH_V, '入库写检索快照');
  const { rows } = await bank.list({ limit: 5000 });
  const refs = chat.retrieveQuestions(rows, '抛物线顶点怎么讲', { limit: 3 });
  assert.ok(refs.some((x) => x.id === r.id), '刚录的题要能被召回');
  const hit = refs.find((x) => x.id === r.id);
  assert.equal(hit.answer, '(1,-1)', '题库答案带进上下文（可信来源）');
  assert.ok(chat.citationsOf(`建议看 [题${hit.n}]`, refs).some((x) => x.id === r.id));
});

/* ---------------- 接线（源码静态断言） ---------------- */

await test('助理屏接了对话卡、出处 chip、出处就地展开', () => {
  assert.match(asstSrc, /data-chat-card/, '缺对话卡');
  assert.match(asstSrc, /chat\.retrieveQuestions/);
  assert.match(asstSrc, /chat\.getChatReply/);
  assert.match(asstSrc, /chat\.citationsOf/);
  assert.match(asstSrc, /citeChips\(shown\)/);
  assert.match(asstSrc, /data-cite/, '出处 chip 要可点');
  assert.match(asstSrc, /assistant\.explain\(b\.dataset\.cite\)/, '点出处要就地展开原题');
  assert.match(asstSrc, /data-inline-q/, '展开的题卡要挂在气泡内');
  assert.ok(!asstSrc.includes('showExplain(b.dataset.cite)'), '点出处不再跳到页底');
  assert.match(asstSrc, /未录入的按「待人工核对」处理/, '界面要守住防幻觉提示');
  assert.match(asstSrc, /sessionsStore\.historyOf\(/, '多轮上下文要限长');
});

summary();
