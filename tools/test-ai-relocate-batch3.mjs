// 第 3 批：与待办 AI 需求合流 · 四项新用途进矩阵、就地到各工作流。
// 诚实口径（用户 AI 定义：需联网的大模型才算 AI）：
//   reason / content 当前就走云端 → 真上 task；
//   split / find 当前是本地规则 → 用途先占位、界面如实标注「暂不联网」，绝不冒充 AI。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { AI_PURPOSES, PURPOSE_RECOMMEND, modelById } from '../src/modules/ai/catalog.js';
import { AI_PURPOSES as SERVER_PURPOSES } from '../server/src/ai-models.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const server = read('server/src/ai-models.js');
const catalog = read('src/modules/ai/catalog.js');
const llm = read('src/modules/assistant/studio/llm.js');
const review = read('src/modules/assistant/studio/review.js');
const prep = read('src/modules/assistant/studio/prep.js');
const settings = read('src/screens/settings.js');
const paperAi = read('src/screens/paper/paper-ai.js');
const lectureAi = read('src/screens/lecture/lecture-ai.js');
const importAi = read('src/screens/import/import-ai.js');
const finder = read('src/screens/bank/finder.js');
const query = read('src/modules/bank/query.js');

await test('四项新用途进矩阵：前后端 id/顺序一致、都有中文说明和合法推荐模型', () => {
  const ids = AI_PURPOSES.map((p) => p.id);
  assert.deepEqual(ids, SERVER_PURPOSES.map((p) => p.id), '前后端用途清单一致');
  for (const id of ['reason', 'content', 'split', 'find']) {
    assert.ok(ids.includes(id), `${id} 要进用途矩阵`);
    const p = AI_PURPOSES.find((x) => x.id === id);
    assert.ok(p.label && p.note, `${id} 缺中文名或说明`);
    const rec = modelById(PURPOSE_RECOMMEND[id]);
    assert.ok(rec && rec.kind === 'chat', `${id} 推荐模型要是推理层白名单模型`);
  }
});

await test('当前就联网的两项真接上 task：错因生成 reason / 备课内容 content', () => {
  assert.match(review, /task: 'reason'/, '讲评包错因措辞走 reason 用途');
  assert.match(prep, /task: 'content'/, '备课包教学重点走 content 用途');
  assert.match(llm, /task = 'polish'/g, 'askText / askJson 默认仍是 polish，向后兼容');
  assert.match(llm, /ai\.chatText\(messages, \{ timeoutMs, task \}\)/, 'task 原样透传给服务端裁定');
  // 用途固定也纳入「不许静默换模型」保护（沿用既有服务端逻辑，不改）
  const aiRoute = read('server/src/routes/ai.js');
  assert.match(aiRoute, /Boolean\(wanted\) \|\| Boolean\(picked\.purposeApplied\)/);
});

await test('按 AI 定义诚实标注：拆题 / 找题当前是本地规则，用途占位但不冒充 AI', () => {
  // 服务端与前端用途 note 都要写明「暂不联网 / 本地」，不能让老师以为配了就立刻生效
  for (const src of [server, catalog]) {
    assert.match(src, /split[^\n]*本地规则/, 'AI 拆题要标注当前本地规则');
    assert.match(src, /find[^\n]*本地检索/, '语义找题要标注当前本地检索');
  }
  // 就地按钮侧：材料变题走既有 splitPaper 管线、找题走 parseSmartQuery，都是本地，文案不得自称大模型
  assert.match(importAi, /复用|既有|本地/, '录题页就地材料变题不冒充 AI');
  assert.match(query, /纯函数|本地|检索/, '找题解析保持本地纯函数');
  assert.ok(!/大模型|联网 AI/.test(query), '本地检索文案不写「大模型/联网 AI」');
});

await test('四项就地归属齐全：错因→讲评页、备课→讲义页、拆题→录题页、找题→题库页', () => {
  assert.match(paperAi, /完整讲评包|错因/, '讲评包在试卷讲评页就地');
  assert.match(lectureAi, /AI 生成教案|备课/, '备课包在讲义页就地');
  assert.match(importAi, /材料直接变题/, '材料拆题在录题页就地');
  assert.match(finder, /parseSmartQuery|直接搜/, '语义找题入口在题库找题页就地');
  assert.match(settings, /AI_PURPOSES\.map/, '设置页按新矩阵渲染用途下拉');
});
