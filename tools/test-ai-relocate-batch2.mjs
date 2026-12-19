// 第 2 批：AI 功能归位 · 讲评包→试卷讲评、备课包→讲义、材料变题→录题，就地取用。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const paper = read('src/screens/paper.js');
const paperAi = read('src/screens/paper/paper-ai.js');
const lecture = read('src/screens/lecture.js');
const lectureAi = read('src/screens/lecture/lecture-ai.js');
const imp = read('src/screens/import.js');
const importAi = read('src/screens/import/import-ai.js');
const studio = read('src/screens/assistant/studio.js');
const idx = read('src/modules/assistant/studio/index.js');
const panels = read('src/screens/assistant/studio-panels.js');
const asst = read('src/screens/assistant.js');

await test('试卷讲评页有就地完整讲评包，复用 studio 引擎、就地展开能投屏下载', () => {
  assert.ok(paper.includes('paperAiHtml') && paper.includes('bindPaperAi'), '讲评页要挂就地讲评包台');
  assert.ok(paper.includes('bindPaperAi(el, { toast })'), '绑定就地台');
  for (const k of ['studio.createReviewPack', 'studio.reviewPackText', 'studio.reviewPackHtml']) {
    assert.ok(paperAi.includes(k), `就地台要复用现成引擎 ${k}`);
  }
  assert.ok(paperAi.includes('dataset.bound'), '防重复绑定');
  assert.ok(!paperAi.includes('data-go-compose') && !paperAi.includes("goScreen('assistant')"), '结果就地展开，不跳页不绕助理');
  assert.ok(paperAi.includes('错因和顺序从真实作答算') && paperAi.includes('变式题只从你自己的题库挑'), '铁律文案可见');
});

await test('讲义页有就地备课包，采纳才写讲义块、逐块可改', () => {
  assert.ok(lecture.includes('lectureAiHtml') && lecture.includes('bindLectureAi'), '讲义页要挂就地备课包台');
  assert.ok(lecture.includes('writeBlocks: async (pack)'), '提供写块回调');
  assert.ok(lecture.includes('await lecture.addBlock(state.id, b)'), '采纳后逐块写进讲义');
  assert.ok(lectureAi.includes('studio.createPrepPack'), '复用现成备课引擎');
  assert.ok(lectureAi.includes('dataset.bound'), '防重复绑定');
  assert.ok(lectureAi.includes('采纳写进讲义') && lectureAi.includes('没有替你定稿'), '人工闸门可见');
  assert.ok(!lectureAi.includes("goScreen('assistant')"), '不绕助理');
});

await test('录题页有就地材料变题，复用既有切题/草稿管线、进待校对', () => {
  assert.ok(imp.includes('importAiHtml') && imp.includes('bindImportAi'), '录题页要挂就地材料变题台');
  assert.ok(imp.includes('bindImportAi(el, {') && imp.includes('getText: () => ta?.value'), '接住粘贴框文本与科目');
  for (const k of ['studio.previewText', 'studio.fromText']) {
    assert.ok(importAi.includes(k), `复用现成切题引擎 ${k}`);
  }
  assert.ok(importAi.includes('dataset.bound'), '防重复绑定');
  assert.ok(importAi.includes('去「待校对」逐题确认') && importAi.includes('绝不替老师写答案'), '人工闸门 + 铁律文案');
  assert.ok(!importAi.includes("data-go-compose") && !importAi.includes("goScreen('assistant')"), '就地展开不绕助理');
});

await test('助理第2批瘦身：讲评包/备课/材料变题不在 chips，底层十项与面板一个没删', () => {
  assert.ok(studio.includes('MOVED_TO_FLOW') && studio.includes('const isMoved'), '要有第2批搬走清单');
  for (const k of ['review', 'prep', 'material']) {
    assert.ok(new RegExp(`${k}: \\{ key: 'tiku\\.\\w+\\.pending', screen: '\\w+'`).test(studio), `${k} 要在 MOVED_TO_FLOW 里`);
  }
  // 功能没删：CAPABILITIES 仍十项，面板九/十个仍在。
  const caps = [...idx.matchAll(/\{ id: '(\w+)', tier: (\d), label:/g)];
  assert.equal(caps.length, 10, '十项能力定义不能删');
  for (const k of ['review:', 'prep:', 'material:']) assert.ok(panels.includes(k), `面板 ${k} 不能删`);
  for (const scr of ["goScreen('paper')", "goScreen('lecture')", "goScreen('import')"]) {
    assert.ok(studio.includes(scr), `助理里说出这三样要引导到 ${scr}`);
  }
  for (const key of ['tiku.paper.pending', 'tiku.lecture.pending', 'tiku.import.pending']) {
    assert.ok(studio.includes(key), `助理要写 ${key} 供落地页消费`);
  }
  assert.ok(paper.includes("getItem('tiku.paper.pending')") && lecture.includes("getItem('tiku.lecture.pending')") && imp.includes("getItem('tiku.import.pending')"), '三个落地页都要接住 pending');
});

await test('三页承接键与助理引导文案同步，人工核实铁律不动', () => {
  assert.ok(asst.includes('讲评包在「试卷讲评」页') && asst.includes('备课教案在「讲义」页') && asst.includes('材料变题在「录题」页'), '助理页头要说清三项去向');
  assert.ok(paperAi.includes('从真实作答算') && lectureAi.includes('采纳') && importAi.includes('待校对'), '三处就地台都保留人工闸门');
  assert.ok(paperAi.includes('不写正式题') && lectureAi.includes('模型只补一句教学重点') && importAi.includes('不另造切题器'), '铁律文案三处齐全');
});
