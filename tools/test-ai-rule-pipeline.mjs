// P0+P1+P2 协作录题回归测试：独立评估 / AI 定点兜底 / 后台阈值回流
// 铁律：本地规则不联网、AI 只出候选、规则否决幻觉、人工闸门不动、界面零新增控件。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  anchorCheck, evaluateAgainstSource, evaluateQuestions,
} from '../src/modules/importer/evaluate.js';
import { confidenceDetail, calibrateThresholds, saveCalibration, loadCalibration } from '../src/modules/importer/rules.js';
import {
  needsRescue, validateCandidate, parseCandidates, rescueSplitResult,
} from '../src/modules/importer/ai-rescue.js';
import { splitPaper, splitPaperAssisted } from '../src/modules/importer/index.js';

const SAMPLE = '2024模拟卷\n1. 已知集合A={x|x>1}，求A∩B（ ）\nA. {x|x>2}   B. {x|x>1}   C. {x|x<1}   D. {x|x<2}\n答案：B\n2. 已知函数 f(x)=x²-3x，求单调递增区间\n答案：x>1.5\n';

test('P0 独立评估：题干锚点能区分原文命中与改写', () => {
  assert.equal(anchorCheck('已知集合A求A∩B', '1. 已知集合A求A∩B（ ）').status, 'hit');
  assert.equal(anchorCheck('学校门前有一条河', '1. 已知集合A求交集').status, 'miss');
  assert.equal(anchorCheck('', '任意原文').status, 'skip');
  // 度数 OCR 误识别与 AI 还原视为同一锚点
  assert.equal(anchorCheck('在△ABC中，∠A=51°，求 sinA 的值', '在△ABC中，∠A=5100，求 sinA 的值').status, 'hit');
});

test('P0 独立评估：拿最终题干回原文比对，不采信切题者自评', () => {
  const ev = evaluateAgainstSource(
    { stem: '学校门前有一条河', options: [], answer: '' },
    '1. 已知集合A求A∩B（ ）',
  );
  assert.ok(ev.score < 80, '题干找不到应扣分');
  assert.ok(ev.why.some((x) => /找不到/.test(x)));
  const good = evaluateAgainstSource(
    { stem: '已知集合A求A∩B', options: ['A. 1', 'B. 2'], answer: 'B' },
    '1. 已知集合A求A∩B\nA. 1 B. 2\n答案：B',
  );
  assert.equal(good.score, 100);
  assert.equal(good.anchor.status, 'hit');
});

test('P0 融合：最终分取结构自评与独立评估的较小值，幂等', () => {
  const rows = [{
    no: '1', stem: '已知集合A求A∩B', options: ['A. 1', 'B. 2'], answer: 'B',
    type: 'choice', confidence: 100, anchorStatus: 'hit',
  }];
  evaluateQuestions(rows, { sourceText: '1. 已知集合A求A∩B\nA. 1 B. 2\n答案：B' });
  assert.equal(rows[0].confidence, 100);
  assert.equal(rows[0].anchorStatus, 'hit');
  evaluateQuestions(rows, { sourceText: '完全无关的卷面文字' });
  assert.ok(rows[0].confidence < 100, '独立评估更低时把分数拉下来');
  assert.equal(rows[0].confidence, rows[0].evalConfidence, '最终分取两者较小值');
  assert.equal(typeof rows[0].ruleConfidence, 'number');
  assert.equal(typeof rows[0].evalConfidence, 'number');
});

test('P0 切题出口：三管线共同出口带出评估字段', () => {
  const r = splitPaper(SAMPLE);
  assert.ok(r.questions.length >= 2);
  for (const q of r.questions) {
    assert.equal(typeof q.confidence, 'number');
    assert.equal(typeof q.ruleConfidence, 'number');
    assert.equal(typeof q.evalConfidence, 'number');
    assert.ok(['hit', 'partial', 'miss', 'skip'].includes(q.anchorStatus));
    assert.ok(Array.isArray(q.confidenceWhy));
  }
  const shortStem = { no: '1', stem: 'x', answer: '', type: 'fill' };
  assert.equal(confidenceDetail(shortStem).level, 'low', '默认阈值：65 分算低');
  assert.equal(confidenceDetail(shortStem, { thresholds: { mid: 60, high: 80 } }).level, 'mid', '分档阈值来自后台校准');
});

test('P1 路由：只有低分 / 切不出 / 题数偏少才需要联网', () => {
  assert.equal(needsRescue({ questions: [{ confidence: 95, anchorStatus: 'hit' }] }).needed, false);
  assert.equal(needsRescue({ questions: [{ confidence: 40, anchorStatus: 'miss' }] }).needed, true);
  assert.equal(needsRescue({ questions: [] }).wholeText, true);
  assert.equal(needsRescue({ questions: [{ confidence: 95, anchorStatus: 'hit' }] }, { expected: 20 }).needed, true);
});

test('P1 规则否决：幻觉题干 / 选项乱序 / 答案越界都拦下', () => {
  const src = '1. 在△ABC中，∠A=5100，求 sinA 的值\n答案：1/2';
  const orig = { stem: '在△ABC中，∠A=5100，求 sinA 的值', options: [], answer: '1/2' };
  const ok = validateCandidate({ no: '1', stem: '在△ABC中，∠A=51°，求 sinA 的值', options: [], answer: '1/2' }, orig, src);
  assert.equal(ok.ok, true, '度数还原是合法修正');
  const bad = validateCandidate({ no: '1', stem: '在△ABC中，∠A=990，求 sinA 的值', options: [], answer: '1/2' }, orig, src);
  assert.equal(bad.ok, false, '擅自改数值 = 幻觉，必须拦');
  assert.ok(bad.errors.some((x) => /找不到/.test(x)));
  const optionBad = validateCandidate({ no: '1', stem: '在△ABC中，∠A=51°，求 sinA 的值', options: ['A. 1', 'C. 2'], answer: 'B' }, orig, src);
  assert.equal(optionBad.ok, false, '选项字母不连续');
  const choiceBad = validateCandidate({ no: '1', stem: '在△ABC中，∠A=51°，求 sinA 的值', options: ['A. 1', 'B. 2'], answer: 'Z' }, orig, src);
  assert.equal(choiceBad.ok, false, '选择题答案不是 A-H');
  assert.deepEqual(parseCandidates('```json\n[{"no":"1","stem":"在△ABC中，∠A=51°"}]\n```').length, 1);
});

test('P1 后台兜底：低分题走 split 用途，幻觉被拦且不弹框不换模型', async () => {
  const prevLS = globalThis.localStorage;
  const prevFetch = globalThis.fetch;
  const store = new Map([['tiku.cloud.config', JSON.stringify({ server: 'http://ai.test', token: 'test-token' })]]);
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  const calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, body: JSON.parse(opts.body) });
    return {
      ok: true,
      json: async () => ({
        ok: true,
        content: JSON.stringify([
          { no: '1', stem: '在△ABC中，∠A=51°，求 sinA 的值', options: [], answer: '1/2', type: 'fill' },
          { no: '2', stem: '声音在空气中的传播速度是 999 m/s，求传播时间', options: [], answer: '1', type: 'fill' },
        ]),
        model: 'glm-4-flash',
      }),
    };
  };
  const text = '1. 在△ABC中，∠A=5100，求 sinA 的值\n答案：1/2\n2. 声音在空气中的传播速度是 340 m/s，求传播时间\n答案：1\n';
  try {
    const base = {
      questions: [
        { no: '1', stem: '在△ABC中，∠A=5100，求 sinA 的值', options: [], answer: '1/2', type: 'fill', confidence: 40, anchorStatus: 'miss' },
        { no: '2', stem: '声音在空气中的传播速度是 340 m/s，求传播时间', options: [], answer: '1', type: 'fill', confidence: 40, anchorStatus: 'miss' },
      ],
      lines: text.split('\n'),
    };
    const r = await rescueSplitResult(text, base, {});
    assert.equal(calls.length, 1, '低分题只发一次请求：' + JSON.stringify(calls.map((c) => c.body).slice(0, 2)).slice(-240));
    assert.equal(calls[0].body.task, 'split', '按用途选模型');
    assert.ok(!('modelId' in calls[0].body), '后台不静默指定/切换模型');
    assert.equal(r.rescue.rescued, 1);
    assert.equal(r.rescue.rejected, 1, '幻觉被规则否决');
    assert.match(r.questions[0].stem, /51°/);
    assert.match(r.questions[1].stem, /340 m\/s/, '被拦的题保留规则原文');
    assert.equal(r.questions[0].rescuedByAi, true);
  } finally {
    globalThis.localStorage = prevLS;
    globalThis.fetch = prevFetch;
  }
});

test('P1 没配云端 AI = 纯规则，断网也不影响切题', async () => {
  const prevLS = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  try {
    const r = await rescueSplitResult(SAMPLE, { questions: [{ no: '1', stem: '无关文本', confidence: 20 }], lines: [] }, {});
    assert.equal(r.rescue.used, false);
    assert.match(r.rescue.reasons.join(''), /未配置云端 AI/);
    const a = await splitPaperAssisted(SAMPLE);
    assert.ok(a.questions.length >= 2);
    assert.equal(a.rescue.used, false);
  } finally { globalThis.localStorage = prevLS; }
});

test('P2 阈值回流：样本足够才小幅调整，界面零新增控件', () => {
  const rows = [];
  for (let i = 0; i < 10; i += 1) rows.push({ confidence: 75, change_log: [{ field: 'stem' }] });
  for (let i = 0; i < 10; i += 1) rows.push({ confidence: 95, change_log: [] });
  const c = calibrateThresholds(rows, { mid: 70, high: 85 });
  assert.equal(c.samples, 20);
  assert.equal(c.mid, 72, '中分错误率明显高于高分 → 只抬 2 分');
  assert.equal(calibrateThresholds([{ confidence: 75, change_log: [{ field: 'stem' }] }], { mid: 70, high: 85 }).mid, 70, '样本不足不动');

  const prevLS = globalThis.localStorage;
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };
  try {
    assert.equal(saveCalibration({ mid: 72, high: 85, samples: 20 }), true);
    assert.equal(loadCalibration().mid, 72);
  } finally { globalThis.localStorage = prevLS; }

  const ui = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  assert.match(ui, /splitPaperAssisted\(cutBody/, '预览走后台协作切题');
  assert.match(ui, /splitResult: split/, '预览与草稿复用同一次结果，不重复联网');
  assert.doesNotMatch(ui, /data-ai-rescue|AI 兜底.*<button/, '界面不新增 AI 相关控件');
  const rescue = readFileSync(new URL('../src/modules/importer/ai-rescue.js', import.meta.url), 'utf8');
  assert.match(rescue, /noSwitch: true/, '后台调用禁止弹框换模型');
  assert.match(rescue, /MAX_ATTEMPTS = 2/, '纠正重试最多 1 次');
});
