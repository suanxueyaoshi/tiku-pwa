// 题卡 JSON + 页面内"整卷转题卡"
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { toCard, validateCard, fromCard, mergeCards, cardSummary, attachImages, CARD_FORMAT } from '../src/modules/importer/card.js';

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n题卡 JSON 测试\n');

// 2026-11-15：题库页「导入 ▾」重复入口删掉，题卡工具归到录题页「其他导入方式」
const bankSrc = readFileSync('src/screens/bank.js', 'utf8');
const importSrc = readFileSync('src/screens/import.js', 'utf8');
const toolSrc = readFileSync('src/screens/bank/card-tool.js', 'utf8');

await test('题卡有格式标识和版本（将来能兼容旧文件）', () => {
  const c = toCard({ questions: [{ stem: '题', options: ['A.1', 'B.2'], answer: 'A' }] });
  assert.equal(c.format, CARD_FORMAT);
  assert.ok(c.version >= 1);
  assert.equal(c.count, 1);
});

await test('校验能拦住：空题干 / 选择题没选项 / 图片没挂', () => {
  const bad = toCard({
    questions: [
      { no: '1', type: 'choice', stem: '', options: [], answer: '' },
      { no: '2', type: 'choice', stem: '有占位符 [[IMG:0]]', options: ['A.1', 'B.2'], answer: 'A' },
    ],
  });
  const v = validateCard(bad);
  assert.equal(v.ok, false);
  assert.ok(v.errors.some((x) => x.includes('题干是空的')));
  assert.ok(v.errors.some((x) => x.includes('至少要 2 个选项')));
  assert.ok(v.errors.some((x) => x.includes('占位符')));
});

await test('校验只提醒、不拦：没答案 / $ 不配对 / 题号重复', () => {
  const c = toCard({
    questions: [
      { no: '1', type: 'fill', stem: '公式 $x^2 没闭合', answer: '' },
      { no: '1', type: 'fill', stem: '第二题', answer: '有' },
    ],
  });
  const v = validateCard(c);
  assert.equal(v.ok, true, '这些不该拦');
  assert.ok(v.warnings.some((x) => x.includes('没有答案')));
  assert.ok(v.warnings.some((x) => x.includes('$ 没配对')));
  assert.ok(v.warnings.some((x) => x.includes('重复')));
});

await test('题卡 → 题目：字段一个不丢', () => {
  const c = toCard({
    questions: [{
      no: '7', type: 'choice', stem: '已知 $x^2=1$', options: ['A. 1', 'B. -1'],
      answer: 'A', solution: '两边开方', difficulty: 'hard', score: 8,
      tags: ['代数'], conceptIds: ['c1'], source: '期末',
    }],
  });
  const q = fromCard(c)[0];
  assert.equal(q.no, '7');
  assert.equal(q.answer, 'A');
  assert.equal(q.difficulty, 'hard');
  assert.equal(q.score, 8);
  assert.deepEqual(q.tags, ['代数']);
  assert.deepEqual(q.conceptIds, ['c1']);
});

await test('合并去重：同一 id 不会被塞两遍', () => {
  const a = toCard({ questions: [{ id: 'q1', stem: '题一', options: ['A.1'], answer: 'A' }] });
  const b = toCard({ questions: [{ id: 'q1', stem: '题一', options: ['A.1'], answer: 'A' }, { id: 'q2', stem: '题二', options: ['A.1'], answer: 'B' }] });
  const m = mergeCards(a, b, 'merge');
  assert.equal(m.count, 2);
  assert.equal(m.mergeStats.added, 1);
  assert.equal(m.mergeStats.skipped, 1);
});

await test('真实 Word → 切题 → 题卡 → 校验通过', async () => {
  if (!existsSync('_产出/_mid24A.docx')) { console.log('    （缺样本，跳过）'); return; }
  const importer = await import('../src/modules/importer/index.js');
  const r = await importer.importDocxPreview(new Uint8Array(readFileSync('_产出/_mid24A.docx')));
  const sp = importer.splitPaper(r.text);
  const card = toCard({
    title: r.title || '测试卷',
    questions: attachImages(sp.questions.map((q) => ({
      no: q.no, type: q.type, stem: q.stem, options: q.options, answer: q.answer, solution: q.solution,
    })), r.images ?? []),
  });
  assert.ok(card.count >= 25, `只切出 ${card.count} 题`);
  const v = validateCard(card);
  assert.equal(v.ok, true, `不该有硬错误：${v.errors.slice(0, 2).join('；')}`);
  assert.ok(cardSummary(card).byType.includes('选择题'));
});

await test('页面里有「整卷转题卡」入口，且完全在浏览器里跑', () => {
  // 入口从题库页搬到录题页「其他导入方式」（去重后不再两处都有）
  assert.ok(importSrc.includes('openCardTool'), '录题页要能打开题卡工具');
  assert.ok(importSrc.includes('data-intake="card"') || importSrc.includes('data-open-card'), '录题页要有题卡入口');
  assert.ok(toolSrc.includes('openCardTool'));
  // 不能有网络请求 / AI 调用
  assert.ok(!/fetch\(|ollama|apiKey/.test(toolSrc), '工具里不该有网络/AI 调用');
});

await test('工具支持 docx / pdf / json 三种输入', () => {
  for (const ext of ['.docx', '.pdf', '.json']) {
    assert.ok(toolSrc.includes(ext), `没处理 ${ext}`);
  }
});

console.log(`\n通过 ${passed} 项\n`);
