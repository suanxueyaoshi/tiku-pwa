// 教材章节：解析 / 铺一套 / 挂题 / 按章节筛
// 用法：node tools/test-chapter.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, passed } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as chapter from '../src/modules/bank/chapter.js';
import * as bank from '../src/modules/bank/index.js';
import * as proof from '../src/modules/proof/index.js';

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\n教材章节\n');

/* ---------- 解析 ---------- */

await test('一行三列：册 | 章 | 节', () => {
  const p = chapter.parseLine('必修第一册 | 第一章 集合 | 1.1 集合的概念');
  assert.equal(p.volume, '必修第一册');
  assert.equal(p.chapter, '第一章 集合');
  assert.equal(p.section, '1.1 集合的概念');
  assert.equal(p.path, '人教A版 / 必修第一册 / 第一章 集合 / 1.1 集合的概念');
});

await test('一行四列：教材 | 册 | 章 | 节', () => {
  const p = chapter.parseLine('湘教版 | 必修一 | 第1章 集合 | 1.1 集合');
  assert.equal(p.textbook, '湘教版');
  assert.equal(p.volume, '必修一');
  assert.equal(p.section, '1.1 集合');
});

await test('只有两列也算（册 | 章），节留空', () => {
  const p = chapter.parseLine('必修第一册 / 第一章 集合');
  assert.equal(p.volume, '必修第一册');
  assert.equal(p.section, '');
});

await test('看不懂的行返回 null', () => {
  assert.equal(chapter.parseLine('随便一句话'), null);
  assert.equal(chapter.parseLine(''), null);
});

/* ---------- 铺一套 + 写入 ---------- */

await test('一键铺人教A版高中数学：节点足够多', async () => {
  const r = await chapter.seedMath();
  assert.ok(r.created > 50, `只建了 ${r.created} 个`);
  assert.equal(r.skipped, false);
});

await test('再铺一次不重复、不报错', async () => {
  const before = (await chapter.list()).length;
  const r = await chapter.seedMath();
  assert.equal(r.skipped, true);
  assert.equal((await chapter.list()).length, before);
});

await test('粘贴导入：新建 + 去重', async () => {
  const r = await chapter.saveMany([
    '测试册 | 第一章 测试 | 1.1 第一节',
    '测试册 | 第一章 测试 | 1.2 第二节',
    '测试册 | 第一章 测试 | 1.1 第一节',      // 重复
    '这行看不懂',
  ]);
  assert.equal(r.created, 2);
  assert.equal(r.skipped, 1);
  assert.equal(r.errors.length, 1);
});

await test('树：册 → 章 → 节 分组正确', async () => {
  const t = await chapter.tree();
  const vol = t.find((v) => v.volume === '测试册');
  assert.ok(vol);
  const ch = vol.chapters.find((c) => c.chapter === '第一章 测试');
  assert.equal(ch.sections.length, 2);
});

/* ---------- 挂题 + 筛 ---------- */

const SECTION = '人教A版 / 必修第一册 / 第一章 集合与常用逻辑用语 / 1.1 集合的概念';
const CHAPTER = '人教A版 / 必修第一册 / 第一章 集合与常用逻辑用语';

await test('挂题：写 chapterId + chapterPath', async () => {
  const { id } = await bank.save({
    type: 'fill', stem: '章节测试题一', options: [], parts: [{ no: '', stem: '', answer: '1', solution: '', score: 5 }],
  });
  await bank.setChapter(id, SECTION);
  const q = await bank.get(id);
  assert.equal(q.chapterPath, SECTION);
  const rec = await chapter.byPath(SECTION);
  assert.equal(q.chapterId, rec.id);
});

await test('按节筛：只出这一节的题', async () => {
  const { rows } = await bank.list({ chapterPath: SECTION });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].stem, '章节测试题一');
});

await test('按章筛：整章（含各节）都出来', async () => {
  const { id } = await bank.save({
    type: 'fill', stem: '章节测试题二', options: [], parts: [{ no: '', stem: '', answer: '2', solution: '', score: 5 }],
  });
  await bank.setChapter(id, CHAPTER);
  const { rows } = await bank.list({ chapterPath: CHAPTER });
  assert.equal(rows.length, 2);
});

await test('取消章节：path 清空后不再被筛出来', async () => {
  const { rows } = await bank.list({ chapterPath: SECTION });
  const id = rows[0].id;
  await bank.setChapter(id, '');
  assert.equal((await bank.get(id)).chapterPath, '');
  assert.equal((await bank.list({ chapterPath: CHAPTER })).rows.length, 1);
});

await test('校对入库：草稿上的章节带到题目上', async () => {
  await proof.addDrafts([{
    no: '1', stem: '校对页带章节的题', type: 'fill', answer: '3',
    chapterPath: SECTION, chapterId: (await chapter.byPath(SECTION)).id,
  }]);
  const d = (await proof.list()).find((x) => x.stem === '校对页带章节的题');
  const res = await proof.approve(d.id);
  const q = await bank.get(res.questionId);
  assert.equal(q.chapterPath, SECTION);
  assert.equal(q.chapterId, d.chapterId);
});

await test('删章节节点：题还在，章节文字保留（不丢题）', async () => {
  const customPath = '人教A版 / 测试册 / 第一章 测试 / 1.2 第二节';
  const { id } = await bank.save({
    type: 'fill', stem: '删章节也不该丢的题', options: [], parts: [{ no: '', stem: '', answer: '4', solution: '', score: 5 }],
  });
  await bank.setChapter(id, customPath);
  const rec = await chapter.byPath(customPath);
  assert.ok(rec);
  await chapter.remove(rec.id);
  assert.equal((await bank.get(id)).chapterPath, customPath);
  assert.equal((await bank.list({ chapterPath: customPath })).rows.length, 1);
});

/* ---------- Excel 导入：章节列 ---------- */
const importer = await import('../src/modules/importer/index.js');

await test('Excel/CSV 导入：有「章节」列时自动挂到那一节', async () => {
  const csv = [
    '题号,题干,A,B,C,D,答案,章节',
    '1,测试章节导入题,A．1,B．2,C．3,D．4,A,1.1 集合的概念',
  ].join('\n');
  const r = await importer.importSheet(csv, { fileName: '章节测试.csv' });
  assert.equal(r.chapterMatched, 1);
  assert.equal(r.chapterUnmatched, 0);
  const d = (await proof.list()).find((x) => x.stem === '测试章节导入题');
  assert.ok(d);
  assert.ok(d.chapterPath.includes('1.1 集合的概念'), d.chapterPath);
  assert.ok(d.chapterId);
});

await test('其他版本：铺人教B/北师大/苏教/湘教（到章）', async () => {
  const before = (await chapter.list()).length;
  const r = await chapter.seedMathVersions();
  assert.ok(r.created > 50, `只建了 ${r.created} 个章`);
  const after = await chapter.list();
  assert.equal(after.length, before + r.created);
  assert.ok(after.some((x) => x.textbook === '人教B版'));
  assert.ok(after.some((x) => x.textbook === '北师大版'));
});

await test('其他版本：重复铺不重复', async () => {
  const before = (await chapter.list()).length;
  const r = await chapter.seedMathVersions();
  assert.equal(r.created, 0);
  assert.equal((await chapter.list()).length, before);
});

await test('树：按教材 + 册分组，不会把不同版本混在一起', async () => {
  const t = await chapter.tree();
  assert.ok(t.some((v) => v.textbook === '人教A版'));
  assert.ok(t.some((v) => v.textbook === '人教B版'));
  const b = t.find((v) => v.textbook === '人教B版' && v.volume === '必修第一册');
  assert.ok(b);
  assert.ok(b.chapters.length >= 3);
});

/* ---------- 界面接线 ---------- */
const bankSrc = readFileSync(new URL('../src/screens/bank.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/bank/toolbar.js', import.meta.url), 'utf8');
// 教材章节管理从题库「更多」挪到设置页（那个重复入口删掉后，功能不能丢）
const settingsSrc = readFileSync(new URL('../src/screens/settings.js', import.meta.url), 'utf8');
const proofSrc = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/toolbar.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/batch-result.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/dialogs.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/screens/proof/fragments.js', import.meta.url), 'utf8');
const uiSrc = readFileSync(new URL('../src/screens/bank/chapter-ui.js', import.meta.url), 'utf8');

await test('题库：章节筛选 + 批量设章节；管理入口挪到设置页', () => {
  assert.match(bankSrc, /data-chapter-select/);
  assert.match(bankSrc, /data-batch-chapter/);
  assert.match(bankSrc, /chapterPath/);
  assert.match(settingsSrc, /data-chapter-manage/, '教材章节管理挪到设置页后仍要能打开');
  assert.match(settingsSrc, /openChapterManager\(/, '设置页要真正接上章节管理弹窗');
});

await test('校对：有章节下拉，入库时带上', () => {
  assert.match(proofSrc, /data-meta="chapterPath"/);
  assert.match(proofSrc, /chapterId/);
});

await test('章节弹层：选择器和管理器都在', () => {
  assert.match(uiSrc, /openChapterPicker/);
  assert.match(uiSrc, /openChapterManager/);
  assert.match(uiSrc, /chapterOptionsHtml/);
  assert.match(uiSrc, /data-seed-versions/);
});

console.log(`\n通过 ${passed} 项\n`);
