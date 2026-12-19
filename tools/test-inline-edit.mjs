// 即时改题方案第 1~3 批：字段取值/识别原值/波浪线切段/同形态批量的回归。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
import { seedDemo } from './fixtures-demo.mjs';
import { buildCaseLibrary } from '../src/modules/proof/case-library.js';
import {
  EDIT_FIELDS, draftField, draftValue, valuePatch, fieldSnapshot, recognitionOriginal,
  suspectSegments, batchTargets, batchSummary,
} from '../src/modules/proof/inline-edit.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

console.log('\n即时改题：字段定位 / 采用还原 / 波浪线 / 批量\n');

await test('四个可编辑字段与草稿字段一一对应', () => {
  assert.deepEqual([...EDIT_FIELDS], ['stem', 'optionsText', 'answer', 'solution']);
  assert.equal(draftField('optionsText'), 'options');
  assert.equal(draftField('stem'), 'stem');
});

await test('选项：草稿数组 ↔ 界面多行文本，来回不丢行', () => {
  const d = { options: ['A．1', 'B．2', 'C．3'] };
  assert.equal(draftValue(d, 'optionsText'), 'A．1\nB．2\nC．3');
  assert.deepEqual(valuePatch('optionsText', 'A．1\nB．2'), { options: ['A．1', 'B．2'] });
});

await test('识别原值：优先 change_log 第一条 from，不被后面的改动带偏', () => {
  const d = {
    stem: '改后的题干',
    change_log: [
      { field: 'stem', from: '原始题干', to: '中间版本', source: 'teacher' },
      { field: 'stem', from: '中间版本', to: '改后的题干', source: 'teacher' },
    ],
  };
  assert.deepEqual(recognitionOriginal(d, 'stem', fieldSnapshot(d)), {
    ok: true, value: '原始题干', source: 'change_log',
  });
});

await test('选项的 log 被压成「N 项」时退回打开时的快照，不拿压缩串去还原', () => {
  const d = { options: ['新A'], change_log: [{ field: 'options', from: '3 项', to: '1 项' }] };
  const snap = fieldSnapshot({ options: ['A', 'B', 'C'] });
  const r = recognitionOriginal(d, 'optionsText', snap);
  assert.equal(r.ok, true);
  assert.equal(r.source, 'snapshot');
  assert.equal(r.value, 'A\nB\nC');
});

await test('没有任何原值线索时如实返回 none，界面不能瞎还原', () => {
  assert.deepEqual(recognitionOriginal({}, 'stem', null), { ok: false, value: '', source: 'none' });
});

await test('波浪线切段：不拆 $...$，可疑公式整段标出', () => {
  const segs = suspectSegments('函数f(x)＝$2√3$的定义域');
  const math = segs.filter((s) => s.type === 'math');
  assert.equal(math.length, 1);
  assert.equal(math[0].text, '$2√3$');
  assert.equal(math[0].suspect, true);
  assert.equal(segs.filter((s) => s.suspect).length, 1);
  // 拼回去必须和原文一字不差，否则界面会丢字
  assert.equal(segs.map((s) => s.text).join(''), '函数f(x)＝$2√3$的定义域');
});

await test('波浪线切段：正常公式不误报，裸根号/机器占位会被标出', () => {
  const ok = suspectSegments('定义域是$\\frac{\\sqrt{x}}{x-3}$');
  assert.equal(ok.filter((s) => s.suspect).length, 0);
  const bad = suspectSegments('这题〔公式〕没读到');
  assert.equal(bad.filter((s) => s.suspect).length, 1);
  const bare = suspectSegments('答案是 √3');
  assert.equal(bare.filter((s) => s.suspect).length, 1);
});

await test('同形态批量：形态指纹 + 字段值都相同才收，排除自己和已入库', () => {
  const base = {
    id: 'a', source_file: '2023.docx', stem: '$2√3$，答案 √3',
    answer: '', status: 'pending',
  };
  const same = { ...base, id: 'b', no: '3' };
  const otherValue = { ...base, id: 'c', answer: 'B' };
  const done = { ...base, id: 'd', status: 'approved' };
  const otherShape = { ...base, id: 'e', stem: '没有公式的普通题', answer: '' };
  assert.deepEqual(batchTargets([base, same, otherValue, done, otherShape], base, 'answer', ''), [same]);
});

await test('同形态批量：不支持的字段不批量，防止误伤整批', () => {
  const base = { id: 'a', stem: 'x' };
  assert.deepEqual(batchTargets([base, { id: 'b' }], base, 'images', 'x'), []);
  assert.deepEqual(batchTargets([base, { id: 'b' }], base, '', 'x'), []);
  // 空值允许批量（把「没答案」补成 B 是常见场景），但必须有 id 且形态一致
  assert.deepEqual(batchTargets([base, { id: 'b' }], base, 'answer', ''), [{ id: 'b' }]);
});

await test('批量确认文案写清题号与「不自动入库」', () => {
  const s = batchSummary([{ no: '3' }, { no: '7' }], 'answer', 'B');
  assert.match(s, /2 道/);
  assert.match(s, /3、7/);
  assert.match(s, /不会自动入库/);
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('端到端：采用写草稿 + change_log，案例库能认领这条修正', async () => {
  const { ids } = await proof.addDrafts([{
    stem: '函数f(x)＝$2√3$的定义域', options: ['A．1', 'B．2'], answer: 'A',
    source_file: 'inline.docx', flagReason: 'answer-wrong',
  }]);
  const id = ids[0];
  await proof.update(id, valuePatch('answer', 'B'));
  const d = await proof.get(id);
  assert.equal(d.answer, 'B');
  assert.equal(d.status, 'pending', '采用不等于入库，闸门必须还在');
  const log = d.change_log ?? [];
  assert.ok(log.some((e) => e.field === 'answer' && e.from === 'A' && e.to === 'B' && e.source === 'teacher'));
  const lib = buildCaseLibrary([d]);
  assert.ok(lib.total >= 1, '修正要能被案例库认领');
});

await test('端到端：撤销最近一次题干/选项/答案/解析修改并留下回滚记录', async () => {
  const { ids } = await proof.addDrafts([{
    stem: '回滚测试原题', options: ['A．旧选项'], answer: 'A', solution: '旧解析',
  }]);
  const id = ids[0];
  await proof.update(id, {
    stem: '回滚测试新题', options: ['B．新选项'], answer: 'B', solution: '新解析',
  });
  assert.equal((await proof.get(id)).editUndo.length, 1);
  const result = await proof.undoLastEdit(id);
  const restored = await proof.get(id);
  assert.deepEqual(result.fields.sort(), ['answer', 'options', 'solution', 'stem']);
  assert.equal(restored.stem, '回滚测试原题');
  assert.deepEqual(restored.options, ['A．旧选项']);
  assert.equal(restored.answer, 'A');
  assert.equal(restored.solution, '旧解析');
  assert.equal(restored.editUndo.length, 0);
  assert.ok(restored.change_log.some((x) => x.source === 'rollback' && x.field === 'answer'));
});

await test('端到端：字段被后续流程改写时拒绝撤销覆盖', async () => {
  const { ids } = await proof.addDrafts([{ stem: '冲突回滚题', answer: 'A' }]);
  const id = ids[0];
  await proof.update(id, { answer: 'B' });
  await data.put('draft', { id, answer: 'C' });
  await assert.rejects(() => proof.undoLastEdit(id), (e) => e.code === 'E_CONFLICT');
  assert.equal((await proof.get(id)).answer, 'C');
});

const screen = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
await test('校对页：采用/还原只写草稿，不碰 approve', () => {
  assert.match(screen, /proof\.update\(d\.id, valuePatch\(field, value\)\)/);
  assert.match(screen, /proof\.update\(d\.id, valuePatch\(field, value\)\);\s*\n\s*key\[field\]/);
  // 采用函数体里不许出现 approve
  const adopt = screen.slice(screen.indexOf('async function adoptField'), screen.indexOf('async function revertField'));
  assert.equal(/approve\(/.test(adopt), false);
});

await test('校对页：跳疑点快捷键已移除；「文档原文」面板已下线', () => {
  assert.doesNotMatch(screen, /e\.altKey && e\.key === 'ArrowRight'/);
  assert.doesNotMatch(screen, /jumpToNextIssue/);
  // 面板删除后不能再留定位入口，否则点字段会静默失败
  assert.equal(/data-src-details|focusSourceLine|看原文/.test(screen), false, '原文面板与定位入口须删干净');
});

await test('校对页：批量必须二次确认后才写，逐条 update 不 approve', () => {
  const batch = screen.slice(screen.indexOf('async function maybeOfferBatch'));
  assert.match(batch, /confirmAction\(batchSummary/);
  assert.match(batch, /proof\.update\(t\.id, valuePatch\(field, after\)\)/);
  assert.equal(/approve\(/.test(batch.slice(0, batch.indexOf('async function') + 40)), false);
});

console.log(`\n通过 ${passed} 项\n`);
