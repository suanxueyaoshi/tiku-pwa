// 答案卷整卷配对：再传一份答案卷、同样框切、按顺序配到各题（可重配 / 可撤销）。
// 只测纯函数与写回，不碰 DOM、不依赖真实 PDF。
// 用法：node tools/test-paper-answer-pair.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, summary } from './lib/harness.mjs';
import * as compose from '../src/modules/compose/index.js';
import * as paper from '../src/modules/paper/index.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const paperSrc = read('src/screens/paper.js');
const paperModSrc = read('src/modules/paper/index.js');

await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

console.log('\n答案卷整卷配对 测试\n');

const IMG = 'data:image/png;base64,AAAA';
const ansImg = (n) => `data:image/jpeg;base64,ANS${n}`;
const makeItems = (n) => Array.from({ length: n }, (_, i) => ({
  questionId: `q${i + 1}`, image: IMG, order: i + 1, score: 5, answer: '', hint: '', answerImage: '',
}));

/* ---------- 纯函数 ---------- */

await test('pairAnswerImages：30 题 30 份答案，一题一份按顺序配上', () => {
  const items = makeItems(30);
  const images = Array.from({ length: 30 }, (_, i) => ansImg(i + 1));
  const r = paper.pairAnswerImages(items, images);
  assert.equal(r.paired, 30);
  assert.equal(r.extra, 0);
  assert.equal(r.from, 1);
  assert.deepEqual(
    r.items.map((it) => it.answerImage),
    images,
    '答案图顺序错了，讲评时会答不对题',
  );
});

await test('pairAnswerImages：答案卷只含后半部分时从第 27 题开始配，前面不动', () => {
  const items = makeItems(30);
  const images = Array.from({ length: 4 }, (_, i) => ansImg(i + 27));
  const r = paper.pairAnswerImages(items, images, { startAt: 27 });
  assert.equal(r.from, 27);
  assert.equal(r.paired, 4);
  assert.equal(r.extra, 0);
  assert.equal(r.items[25].answerImage, '', '第 26 题不该有答案图');
  assert.equal(r.items[26].answerImage, ansImg(27));
  assert.equal(r.items[29].answerImage, ansImg(30));
});

await test('pairAnswerImages：答案比题多时不硬塞，多出来的报出来', () => {
  const items = makeItems(3);
  const images = [ansImg(1), ansImg(2), ansImg(3), ansImg(4), ansImg(5)];
  const r = paper.pairAnswerImages(items, images);
  assert.equal(r.paired, 3);
  assert.equal(r.extra, 2, '多余的答案图被硬塞进了最后一题');
  assert.equal(r.items[2].answerImage, ansImg(3));
});

await test('pairAnswerImages：答案比题少时只配够的，剩下的留空', () => {
  const items = makeItems(5);
  const r = paper.pairAnswerImages(items, [ansImg(1), ansImg(2)]);
  assert.equal(r.paired, 2);
  assert.equal(r.extra, 0);
  assert.deepEqual(r.items.map((it) => it.answerImage), [ansImg(1), ansImg(2), '', '', '']);
});

await test('pairAnswerImages：起始题号越界会被夹回 1~总题数，不会写出格', () => {
  const items = makeItems(4);
  assert.equal(paper.pairAnswerImages(items, [ansImg(1)], { startAt: 0 }).from, 1);
  assert.equal(paper.pairAnswerImages(items, [ansImg(1)], { startAt: -9 }).from, 1);
  assert.equal(paper.pairAnswerImages(items, [ansImg(1)], { startAt: 99 }).from, 4);
  assert.equal(paper.pairAnswerImages(items, [ansImg(1)], { startAt: 'abc' }).from, 1);
});

await test('pairAnswerImages：不改原数组、不冲掉手写的答案 / 提示 / 分值', () => {
  const items = makeItems(2);
  items[0].answer = 'x = 2';
  items[0].hint = '先移项';
  items[1].score = 8;
  const before = JSON.stringify(items);
  const r = paper.pairAnswerImages(items, [ansImg(1), ansImg(2)]);
  assert.equal(JSON.stringify(items), before, '原数组被改了');
  assert.notEqual(r.items, items);
  assert.equal(r.items[0].answer, 'x = 2');
  assert.equal(r.items[0].hint, '先移项');
  assert.equal(r.items[1].score, 8);
});

await test('pairAnswerImages：重配时替换已有答案图并报出替换了几份', () => {
  const items = makeItems(3);
  items[0].answerImage = ansImg(99);
  const r = paper.pairAnswerImages(items, [ansImg(1), ansImg(2), ansImg(3)]);
  assert.equal(r.replaced, 1);
  assert.equal(r.items[0].answerImage, ansImg(1));
});

await test('pairAnswerImages：空卷 / 空答案不炸', () => {
  assert.deepEqual(paper.pairAnswerImages([], [ansImg(1)]), { items: [], paired: 0, replaced: 0, extra: 1, from: 1, total: 0 });
  const r = paper.pairAnswerImages(makeItems(2), []);
  assert.equal(r.paired, 0);
  assert.equal(r.extra, 0);
  assert.deepEqual(r.items.map((x) => x.answerImage), ['', '']);
});

/* ---------- 写回 ---------- */

let pid = '';

await test('applyAnswerImages：写回卷子，open 能一题一题读回答案图', async () => {
  const { id } = await compose.create({
    title: '答案卷配对 · 讲评卷',
    origin: 'review-images',
    items: makeItems(4),
  });
  pid = id;
  const r = await paper.applyAnswerImages(pid, [ansImg(1), ansImg(2), ansImg(3), ansImg(4)]);
  assert.equal(r.paired, 4);
  const opened = await paper.open(pid);
  assert.deepEqual(opened.items.map((it) => it.answerImage), [ansImg(1), ansImg(2), ansImg(3), ansImg(4)]);
});

await test('applyAnswerImages：重配换个起始题号，已配的题不会被抹掉', async () => {
  await paper.applyAnswerImages(pid, [ansImg(3), ansImg(4)], { startAt: 3 });
  const opened = await paper.open(pid);
  assert.deepEqual(opened.items.map((it) => it.answerImage), [ansImg(1), ansImg(2), ansImg(3), ansImg(4)]);
});

await test('clearAnswerImages：只清答案图，答案 / 提示 / 分值全留着', async () => {
  const opened0 = await paper.open(pid);
  await paper.setItemNotes(pid, opened0.items[0].questionId, { answer: 'x = 2', hint: '先移项', score: '7' });
  const r = await paper.clearAnswerImages(pid);
  assert.equal(r.cleared, 4);
  const opened = await paper.open(pid);
  assert.deepEqual(opened.items.map((it) => it.answerImage), ['', '', '', '']);
  assert.equal(opened.items[0].answer, 'x = 2', '撤销配对把老师写的答案也清了');
  assert.equal(opened.items[0].hint, '先移项');
  assert.equal(opened.items[0].score, 7);
});

await test('普通卷不让走答案卷配对，答案仍归题库管', async () => {
  const { id } = await compose.create({
    title: '普通卷', origin: 'compose', items: [{ questionId: 'q_ordinary', score: 5 }],
  });
  await assert.rejects(
    () => paper.applyAnswerImages(id, [ansImg(1)]),
    (e) => e.code === 'E_VALIDATION',
  );
  await assert.rejects(
    () => paper.clearAnswerImages(id),
    (e) => e.code === 'E_VALIDATION',
  );
});

/* ---------- 界面接线（静态断言，避免依赖浏览器） ---------- */

await test('答案卷入口只在按图讲评卷出现，走共用切图链路', () => {
  assert.match(paperSrc, /data-answer-upload/, '没有「导入答案卷」按钮');
  assert.match(paperSrc, /data-answer-sheet/);
  assert.match(paperSrc, /data-answer-clear/, '没有撤销配对入口');
  assert.match(paperSrc, /data-image-tools/);
  // 题目卷和答案卷共用同一个 cropFileToImages，别再复制第二份切图逻辑
  assert.match(paperSrc, /kind: 'answers'/);
  assert.match(paperSrc, /kind: 'questions'/);
  assert.match(paperSrc, /async function cropFileToImages\(file, \{ kind = 'questions'/);
});

await test('配对前问起始题号，配对后可核对 / 重配 / 撤销', () => {
  assert.match(paperSrc, /function askStartAt/);
  assert.match(paperSrc, /function openPairCheck/);
  assert.match(paperSrc, /换个起始题重配/);
  assert.match(paperSrc, /撤销这次配对/);
  assert.match(paperModSrc, /export function pairAnswerImages/);
  assert.match(paperModSrc, /export async function applyAnswerImages/);
  assert.match(paperModSrc, /export async function clearAnswerImages/);
});

summary();
