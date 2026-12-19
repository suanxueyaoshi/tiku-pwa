// 真题批量铺库：三标签推断 + 命题规律 + AI出草稿闸门 + 归档入口（阶段 0~4）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { inferExamMeta } from '../src/modules/importer/meta.js';
import { analyzePatterns, analysisLine, analysisBrief } from '../src/modules/bank/real-pattern.js';
import { parseDraft, genUserMessage } from '../src/modules/bank/question-gen.js';
import { buildCandidateQuestion } from '../src/screens/real-lab.js';
import { validate as validateQuestion } from '../src/modules/bank/index.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n真题批量铺库（阶段 0~4）\n');

// ── 阶段 1：三标签推断 ─────────────────────────────────────────────
test('卷首推断三标签：年份/春季/地区，只认明确写的', () => {
  const m = inferExamMeta('2024年山东省春季高考数学试题');
  assert.equal(m.year, '2024');
  assert.equal(m.examType, 'spring');
  assert.equal(m.region, '山东');
});

test('卷首推断：夏季高考（普通高校招生）', () => {
  const m = inferExamMeta('2023年普通高校招生全国统一考试（北京卷）数学');
  assert.equal(m.year, '2023');
  assert.equal(m.examType, 'summer');
  assert.equal(m.region, '北京');
});

test('卷首推断：模拟卷不打真题标签（避免污染真题视图）', () => {
  const m = inferExamMeta('2027年山东单招数学专项训练模拟卷');
  assert.equal(m.examType, '');
});

test('卷首推断：没写就是空，不猜', () => {
  assert.deepEqual(inferExamMeta('无年份无地区的普通文字'), { year: '', examType: '', region: '' });
});

test('导入草稿写入三标签，老师值优先于推断', () => {
  const src = readFileSync('src/modules/importer/build-draft.js', 'utf8');
  assert.ok(src.includes('year: q.year ?? meta.year'), '年份兜底推断');
  assert.ok(src.includes('examType: q.examType ?? meta.examType'), '考型兜底推断');
  assert.ok(src.includes('region: q.region ?? meta.region'), '地区兜底推断');
  const imp = readFileSync('src/modules/importer/index.js', 'utf8');
  assert.ok(imp.includes('paperMeta: inferAll('), '整卷导入用卷首文字推断');
});

// ── 阶段 0：真题归档视图入口 ──────────────────────────────────────
test('真题归档视图：加 scope=real 按钮，复用现成筛选通道', () => {
  const tb = readFileSync('src/screens/bank/toolbar.js', 'utf8');
  assert.ok(tb.includes('data-scope="real"'), '工具栏有真题归档筛选');
  const bankJs = readFileSync('src/screens/bank.js', 'utf8');
  assert.ok(bankJs.includes("el.querySelectorAll('[data-scope]')"), '通用 scope 事件自动覆盖新按钮');
});

// ── 阶段 2：命题规律 ───────────────────────────────────────────────
test('命题规律：高频考点/设问/难度/年份都统计出来', () => {
  const r = analyzePatterns([
    { tags: ['函数与导数'], difficulty: 'hard', stem: '求函数的极值', year: '2024' },
    { tags: ['函数与导数', '数列'], difficulty: 'medium', stem: '证明数列不等式', year: '2024' },
    { tags: ['数列'], difficulty: 'easy', stem: '求数列通项', year: '2023' },
  ]);
  assert.equal(r.count, 3);
  assert.equal(r.concepts[0].name, '函数与导数');
  assert.equal(r.concepts[0].count, 2);
  assert.equal(r.difficulties.hard, 1);
  assert.equal(r.difficulties.medium, 1);
  assert.equal(r.asks[0].name, '求');
  assert.ok(r.years.some((x) => x.year === '2024' && x.count === 2));
});

test('命题规律：没标考点的题被点出来，不假装全覆盖', () => {
  const r = analyzePatterns([{ tags: [], stem: '求x' }, { tags: ['几何'], stem: '证明平行' }]);
  assert.equal(r.coverage.withoutTags, 1);
  assert.ok(analysisLine(r).includes('没标考点'));
});

test('AI 解读只喂统计摘要，不喂整题（省 token 防泄题）', () => {
  const brief = analysisBrief(analyzePatterns([{ tags: ['函数'], difficulty: 'medium', stem: '求极值' }]));
  assert.ok(brief.includes('1 道真题'));
  assert.ok(brief.includes('函数'));
  assert.ok(!brief.includes('求极值'), '不把完整题干喂给 AI');
});

// ── 阶段 3：出草稿 + 闸门 ────────────────────────────────────────
test('草稿解析：AI 违规带 answer → 整条判废', () => {
  const d = parseDraft('```json\n{"stem":"已知f(x)=x²，求f(2)","options":["1","2","4","8"],"type":"choice","answer":"4","note":"换数据"}\n```');
  assert.equal(d, null, 'AI 违规带 answer 字段 → 整条判废');
});

test('草稿解析：合规草稿带 status=candidate、答案空', () => {
  const d = parseDraft('{"stem":"已知 f(x)=x²，求 f(2) 的值","options":["1","2","4","8"],"type":"choice","point":"函数","score":5,"note":"换了情境"}');
  assert.equal(d.status, 'candidate');
  assert.equal(d.answer, '');
  assert.equal(d.solution, '');
  assert.deepEqual(d.options, ['1', '2', '4', '8']);
  assert.equal(d.type, 'choice');
});

test('草稿解析：信息不足/error 不硬编', () => {
  assert.equal(parseDraft('{"error":"条件不足"}'), null);
  assert.equal(parseDraft('随便写的不是 JSON'), null);
});

test('用户消息：细目表 + 参考真题，防照抄提示在 SYSTEM', () => {
  const msg = genUserMessage({ subject: '数学', point: '函数', type: 'choice', difficulty: 'medium', score: 5 }, [{ stem: '2024真题题干', tags: ['函数'] }]);
  assert.ok(msg.includes('知识点：函数'));
  assert.ok(msg.includes('参考真题1'));
  const src = readFileSync('src/modules/bank/question-gen.js', 'utf8');
  assert.ok(src.includes('不要照抄'), 'SYSTEM 要求换情境数字');
});

test('出题模块零写库；模型对不上报错不出草稿', () => {
  const src = readFileSync('src/modules/bank/question-gen.js', 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.ok(!code.includes('data.put') && !code.includes('applyAnswer'), 'AI 模块代码不写库（注释里的铁律说明不算）');
  assert.ok(src.includes("e.code = 'E_MODEL_MISMATCH'"), '模型对不上报错');
  assert.ok(src.includes("task: 'question-gen'"), '走独立 AI 账本');
});

test('人工闸门：三关 + 填答案才解锁确认入库', () => {
  const ui = readFileSync('src/screens/real-lab.js', 'utf8');
  assert.ok(ui.includes('checks.fact') && ui.includes('checks.context') && ui.includes('checks.difficulty'), '三关都在');
  assert.ok(ui.includes('state.answer.trim()'), '答案必须填');
  assert.ok(ui.includes('await bank.save(q)'), '确认走 bank.save');
  assert.ok(ui.includes("source: '模拟(AI辅助)'"), '入库留痕来源');
  assert.ok(ui.includes('aiMeta'), '留痕模型/核实时间/三关');
});

test('阶段 4：草稿入库后 source=模拟(AI辅助) 能被筛，进组卷无阻', () => {
  const ui = readFileSync('src/screens/real-lab.js', 'utf8');
  assert.ok(ui.includes('可在组卷里选用'), '验收提示');
  const bankJs = readFileSync('src/modules/bank/index.js', 'utf8');
  assert.ok(bankJs.includes('sources = null') || bankJs.includes('sources,'), '题库按来源筛已支持');
});

// ── 阶段 3+4：草稿→老师补答案→能真正过 bank.validate 入库（端到端守护）──
test('入库对象通过 bank.validate（修复：必须带 parts，否则模拟题永远入不了库）', () => {
  const draft = parseDraft(JSON.stringify({ stem: '已知 x>0，求 x+1/x 的最小值', type: 'fill', score: 5, point: '基本不等式' }));
  const q = buildCandidateQuestion(draft, { answer: '2', solution: '由基本不等式', subject: 'math', checks: { fact: true } });
  assert.equal(validateQuestion(q), true, '构造出的题必须过题库硬校验');
  assert.equal(q.parts.length, 1, '答案放第一问');
  assert.equal(q.parts[0].answer, '2');
  assert.equal(q.answer, '2', '顶层 answer 恒等于主答案');
  assert.equal(q.source, '模拟(AI辅助)', '留痕来源');
  assert.equal(q.aiMeta.source, 'question-gen', '留痕模型链');
  assert.equal(q.solution, undefined, '解析只在 parts[0]，顶层不重复');
  assert.equal(q.parts[0].solution, '由基本不等式');
});

test('一空多写法 / 多空与题库判分口径一致', () => {
  const draft = parseDraft(JSON.stringify({ stem: '填空', type: 'fill' }));
  const q = buildCandidateQuestion(draft, { answer: '甲|乙\n3' });
  assert.equal(q.answer, '甲', '主答案单值');
  assert.equal(q.parts[0].answer, '甲或乙\n3', '判分读 parts[0]，多写法用「或」');
  assert.equal(q.answers.length, 2, '两空两个变体');
  validateQuestion(q);
});

test('没补答案时：AI 留空原样带进草稿，靠 UI 闸门拦（按钮不亮）', () => {
  const draft = parseDraft(JSON.stringify({ stem: '选择', type: 'choice' }));
  const q = buildCandidateQuestion(draft, { answer: '' });
  assert.equal(q.parts[0].answer, '', '老师没填就是空');
  assert.equal(q.answers.length, 0);
  const ui = readFileSync('src/screens/real-lab.js', 'utf8');
  assert.ok(/ready = .*state\.answer\.trim\(\)/.test(ui), '按钮亮灭依赖答案非空');
});

console.log(`\n通过 ${passed} 项\n`);
