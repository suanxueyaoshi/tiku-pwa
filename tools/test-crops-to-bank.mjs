// 按图切题回挂题库的桥：图必须随题入库、按卷聚合、不复制讲评卷。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, data, auth } from './lib/harness.mjs';
import * as bank from '../src/modules/bank/index.js';
import { attachCropsToBank, IMAGE_ONLY_STEM } from '../src/modules/importer/crops-to-bank.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wFPh5JkAAAAAElFTkSuQmCC';

await test('切图回挂题库：图进 images/stemImages，题号/卷名带上', async () => {
  const crops = [
    { image: PNG, no: '3', page: 0, score: 8 },
    { image: PNG, no: '7', page: 1, score: 5 },
    { image: null, no: '9' }, // 没图的脏数据要跳过
  ];
  const r = await attachCropsToBank(crops, { title: '2024 山东春考', subject: 'math' });
  assert.equal(r.added, 2, '两张有效图入库，脏数据跳过');
  assert.equal(r.ids.length, 2);
  const q3 = await bank.get(r.ids[0]);
  assert.equal(q3.stem, IMAGE_ONLY_STEM, '题干是占位，等老师补');
  assert.deepEqual(q3.images, [PNG], '图进 images（列表缩略图用）');
  assert.deepEqual(q3.stemImages, [PNG], '图进 stemImages（题干配图用）');
  assert.equal(q3.no, '3', '题号来自文字层定位');
  assert.equal(q3.group, '2024 山东春考', '同一次切题归一份卷，供试卷归档聚合');
  assert.equal(q3.source, '2024 山东春考');
  assert.equal(q3.parts[0].score, 8, '切图时改过的分值带上');
});

await test('一份数据：新建题不复制讲评卷，query 里查得到', async () => {
  const before = (await data.list('question', { limit: 1000 })).total;
  const r = await attachCropsToBank([{ image: PNG, no: '1' }], { title: '甲卷' });
  assert.equal(r.added, 1);
  const after = (await data.list('question', { limit: 1000 })).total;
  assert.equal(after, before + 1, '只新增一道题，没有第二份副本');
  const listed = await bank.list({ keyword: '按图切题', limit: 1000 });
  assert.ok(listed.total >= 1, '占位题干能被检索到，老师能找回这批题');
});

await test('占位题干相同也不被查重误杀（图不同就是不同题）', async () => {
  // 模拟老师开了「精确重复拦截」：题干全是占位文本，若走默认查重第 2 道起会被拒。
  await data.put('settings', { value: { enabled: true, blockExact: true } }, 'dedupe');
  try {
    const r = await attachCropsToBank([
      { image: PNG, no: '1' }, { image: PNG, no: '2' }, { image: PNG, no: '3' },
    ], { title: '拦截测试卷' });
    assert.equal(r.added, 3, '三张图都要进库，不能被占位题干的重复拦掉');
  } finally {
    await data.put('settings', { value: { enabled: true, blockExact: false } }, 'dedupe');
  }
});

await test('空输入不报错', async () => {
  assert.deepEqual(await attachCropsToBank([]), { added: 0, ids: [], firstId: null });
  assert.deepEqual(await attachCropsToBank([{ image: 'not-a-dataurl' }]), { added: 0, ids: [], firstId: null });
});

await test('接入点：按图切题确认后询问是否同时入库', () => {
  const src = readFileSync('src/screens/paper.js', 'utf8');
  assert.match(src, /attachCropsToBank/, 'paper.js 接了回挂桥');
  assert.match(src, /同时把这批题存进题库|同时存入题库/, '有确认，不改变不想要的老师的原流程');
});

console.log('\n切图回挂题库回归通过\n');
