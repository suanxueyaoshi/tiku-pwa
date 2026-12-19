// 按图切题链路回归：双栏边界、扫描件提示、预览操作、连续框选、性能改造
// 用法：node tools/test-crop-pipeline.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nextBoundaryY, mergeLineItems } from '../src/modules/parser/pdf.js';
import { nextDefaultBox } from '../src/ui/crop-sheet.js';
import { applyCropAction, cropQuality } from '../src/ui/crop-review.js';
import { suggestCrossPageCrops } from '../src/modules/paper/cross-page-suggest.js';
import { pageCropper, cropPageBox } from '../src/modules/ocr/regions.js';
import * as preprocess from '../src/modules/ocr/preprocess.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const paperSrc = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/advice-card.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/pair-dialog.js', import.meta.url), 'utf8');
const pdfSrc = readFileSync(new URL('../src/modules/parser/pdf.js', import.meta.url), 'utf8');
// cleanCrop 已提取到公共模块 regions.js，讲评页与校对页共用，守卫直接读这里的公共实现。
const regionsSrc = readFileSync(new URL('../src/modules/ocr/regions.js', import.meta.url), 'utf8');
const imageSrc = readFileSync(new URL('../src/ui/crop-image.js', import.meta.url), 'utf8');
const sheetSrc = readFileSync(new URL('../src/ui/crop-sheet.js', import.meta.url), 'utf8');
const reviewSrc = readFileSync(new URL('../src/ui/crop-review.js', import.meta.url), 'utf8');

console.log('\n按图切题链路\n');

await test('单栏：下边界是同栏下一题，最后一题到页底', () => {
  const col = [{ y: 100 }, { y: 300 }, { y: 500 }];
  assert.equal(nextBoundaryY(col[0], col, [], 1000), 300);
  assert.equal(nextBoundaryY(col[1], col, [], 1000), 500);
  assert.equal(nextBoundaryY(col[2], col, [], 1000), 1000);
});

await test('双栏回归：左栏题不能被右栏题号截断（原来会切成 24px 窄条）', () => {
  const left = [{ y: 100, x: 50 }, { y: 300, x: 50 }, { y: 500, x: 50 }];
  const right = [{ y: 105, x: 900 }, { y: 310, x: 900 }];
  assert.equal(nextBoundaryY(left[0], left, [], 1000), 300, '拿到右栏题号当左栏下界了');
  assert.equal(nextBoundaryY(left[1], left, [], 1000), 500);
  assert.equal(right.length, 2, '右栏题号仍应独立存在，只是不参与左栏下界');
});

await test('章节标题仍全局截断前一道题，且取最近的边界', () => {
  const col = [{ y: 100 }, { y: 300 }];
  assert.equal(nextBoundaryY(col[0], col, [{ y: 250 }], 1000), 250);
  assert.equal(nextBoundaryY(col[0], col, [{ y: 400 }], 1000), 300);
  assert.equal(nextBoundaryY({ y: 100 }, [], [], 1000), 1000);
});

await test('题号被拆成多个文字片段时仍能识别（真实卷 28 漏题回归）', () => {
  const raw = [
    { str: '27.', x: 252, y: 1216, x2: 290, y2: 1242 },
    { str: '28', x: 252, y: 1714, x2: 280, y2: 1740 },
    { str: '.', x: 287, y: 1714, x2: 292, y2: 1740 },
    { str: '当', x: 305, y: 1714, x2: 330, y2: 1740 },
    { str: '29.', x: 1609, y: 212, x2: 1645, y2: 238 },
  ];
  const lines = mergeLineItems(raw, 1548);
  const nos = lines
    .filter((l) => /^\d{1,3}\s*[.．、]/.test(l.str))
    .map((l) => Number(l.str.match(/^\d{1,3}/)[0]))
    .sort((a, b) => a - b);
  assert.deepEqual(nos, [27, 28, 29], '「28」和「.」分家时第 28 题丢了');
});

await test('行合并不会把双栏同一 y 的左右栏拼成一行', () => {
  const raw = [
    { str: '1.', x: 100, y: 100, x2: 130, y2: 120 },
    { str: '题干', x: 140, y: 100, x2: 200, y2: 120 },
    { str: '11.', x: 1600, y: 100, x2: 1640, y2: 120 },
  ];
  const lines = mergeLineItems(raw, 1548);
  assert.equal(lines.length, 2);
  assert.match(lines[0].str, /^1\.题干/);
  assert.match(lines[1].str, /^11\./);
});

await test('扫描件（无文字层）不再静默降级，会明确提示', () => {
  assert.match(paperSrc, /没有文字层/);
  assert.match(paperSrc, /多半是扫描件/);
});

await test('预览操作：删/上移/下移/重框替换，且不改原数组', () => {
  const list = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(applyCropAction(list, { type: 'remove', index: 1 }).map((x) => x.id), ['a', 'c']);
  assert.deepEqual(applyCropAction(list, { type: 'up', index: 1 }).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(applyCropAction(list, { type: 'down', index: 0 }).map((x) => x.id), ['b', 'a', 'c']);
  assert.deepEqual(applyCropAction(list, { type: 'replace', index: 2, item: { image: 'new' } })[2], { id: 'c', image: 'new' });
  assert.deepEqual(applyCropAction(list, { type: 'up', index: 0 }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(applyCropAction(list, { type: 'down', index: 2 }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(applyCropAction(list, { type: 'remove', index: 99 }), list);
  assert.deepEqual(list.map((x) => x.id), ['a', 'b', 'c'], '原数组被改了');
});

await test('补一框：插到指定题后面，空列表也能补第一题', () => {
  const two = [{ id: 'a' }, { id: 'c' }];
  assert.deepEqual(applyCropAction(two, { type: 'insert', index: 0, item: { id: 'b' } }).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(applyCropAction([], { type: 'insert', index: -1, item: { id: 'x' } }).map((x) => x.id), ['x']);
  assert.deepEqual(applyCropAction([{ id: 'a' }], { type: 'insert', index: 0, item: { id: 'b' } }).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(applyCropAction(two, { type: 'insert', index: 0 }), two, '没有新图时不该插入空项');
});

await test('连续框选默认框：第一题从内容顶部起，之后接上一题下沿且不越界', () => {
  const content = { x: 40, right: 1200, top: 60 };
  const a = nextDefaultBox({ content, lastBottom: 0, width: 1600, height: 2200 });
  assert.equal(a.x, 40);
  assert.equal(a.y, 60);
  assert.equal(a.w, 1160);
  const b = nextDefaultBox({ content, lastBottom: 500, width: 1600, height: 2200 });
  assert.equal(b.y, 506);
  const c = nextDefaultBox({ content, lastBottom: 2190, width: 1600, height: 2200 });
  assert.ok(c.y >= 0 && c.y + c.h <= 2200, '贴着页底时框越界了');
});

await test('性能：非浏览器环境下新接口安全降级，旧函数行为不变', async () => {
  const url = 'data:image/png;base64,abc';
  assert.equal(await pageCropper(url), null);
  assert.equal(await cropPageBox(url, [0, 0, 10, 10]), '');
  assert.equal(await preprocess.trimWhiteMargins(url), url, 'trimWhiteMargins 默认值变了会影响别处调用');
});

await test('性能：自动切按页复用解码、题图直接出 JPEG、页图改 JPEG', () => {
  assert.match(paperSrc, /pageCropper\(pages\[pi\]\)/);
  assert.match(paperSrc, /byPage/);
  assert.match(paperSrc, /mime: 'image\/jpeg', quality: 0\.92/);
  assert.match(pdfSrc, /canvas\.toDataURL\('image\/jpeg', 0\.92\)/);
  assert.match(regionsSrc, /export async function pageCropper/);
});

await test('性能：cleanCrop 先缩放再去白边，顺序没反', () => {
  const scaleAt = regionsSrc.indexOf("out = canvas.toDataURL('image/jpeg', 0.92)");
  const trimAt = regionsSrc.indexOf("trimWhiteMargins(out, { padding: 4, mime:");
  assert.ok(scaleAt > 0 && trimAt > scaleAt, '去白边又跑回全分辨率前面了');
  assert.match(regionsSrc, /mime: 'image\/jpeg', quality: 0\.92/);
  // 讲评页确实复用公共实现，不是另留一份
  assert.match(paperSrc, /import \{[^}]*cleanCrop[^}]*\} from ['"]\.\.\/modules\/ocr\/regions\.js['"]/);
});

await test('预览 / 连续框选 / 重框已接进讲评页，旧弹窗已去掉', () => {
  assert.match(paperSrc, /openCropReview/);
  assert.match(paperSrc, /openCropSheet/);
  assert.match(paperSrc, /onRecrop/);
  assert.ok(!paperSrc.includes('继续框同一页下一题？'), '每题两次确认还留着');
  assert.match(sheetSrc, /data-add/);
  assert.match(sheetSrc, /nextPage/);
  assert.match(reviewSrc, /data-act="recrop"/);
});

await test('管理题目保存后能重开卷子：openPaper 已传进模块级函数（不再 is not defined）', () => {
  assert.match(paperSrc, /async function manageReviewPaper\(el, openPaper\)/);
  assert.match(paperSrc, /manageReviewPaper\(el, openPaper\)/);
  assert.ok(!paperSrc.includes('manageReviewPaper(el).catch'), '旧的无参调用还在');
});

await test('切图预览能点题图看大图：可缩放，Esc 只关大图不关管理弹窗', () => {
  assert.match(reviewSrc, /export function openCropPreview/);
  assert.match(reviewSrc, /data-preview=/);
  assert.match(reviewSrc, /data-zoom-in/);
  assert.match(reviewSrc, /if \(preview\) \{ if \(e\.key === 'Escape'\)/);
});

await test('重框弹窗试卷放大且可缩放：不再 62vh 小图，选区随缩放保持', () => {
  assert.ok(!imageSrc.includes('max-height:62vh'), '还是 62vh 小图');
  assert.match(imageSrc, /width:min\(1500px,98vw\)/);
  assert.match(imageSrc, /data-zoom-in/);
  assert.match(imageSrc, /data-zoom-1/);
  assert.match(imageSrc, /sel = \{ x: sel\.x \* rx/);
});

await test('已框的题看得见、取消不丢；预览能补一框', () => {
  assert.match(sheetSrc, /data-picked/);
  assert.match(sheetSrc, /data-confirm/);
  assert.match(sheetSrc, /alreadyCount/);
  assert.match(sheetSrc, /requestCancel/);
  assert.match(paperSrc, /alreadyCount: crops\.length/);
  assert.match(reviewSrc, /data-act="insert"/);
  assert.match(reviewSrc, /data-insert-end/);
  assert.match(paperSrc, /onInsert/);
});

await test('旧框选调用仍兼容：带初始框 / 返回坐标都是可选', () => {
  assert.match(imageSrc, /initialBox = null, returnBox = false/);
  assert.match(imageSrc, /close\(returnBox \?/);
  assert.match(imageSrc, /contentBox/);
});

await test('旧全局边界算法已彻底移除，题号先按行合并', () => {
  assert.ok(!pdfSrc.includes('boundaries.indexOf'), '还在用整页按 y 排序的 boundaries');
  assert.match(pdfSrc, /nextBoundaryY\(q, col, headings, canvas\.height\)/);
  assert.match(pdfSrc, /mergeLineItems\(rawItems, canvas\.width \/ 2\)/);
});

await test('切图质量提示：缺号/重号/小框只提示，不自动通过', () => {
  const q = cropQuality([
    { no: '1', box: [0, 0, 100, 100] },
    { no: '3', box: [0, 0, 10, 10] },
    { no: '3', box: [0, 0, 100, 100] },
  ]);
  assert.equal(q.count, 3);
  assert.deepEqual(q.missing, [2]);
  assert.deepEqual(q.duplicates, [3]);
  assert.equal(q.badBox, 1);
  assert.ok(q.warnings.length >= 3);
  assert.ok(readFileSync(new URL('../src/ui/crop-review.js', import.meta.url), 'utf8').includes('每题均需人工确认'));
});

await test('讲评卷跨页建议：只提示相邻页、页底接页顶，不自动合并', () => {
  const r = suggestCrossPageCrops([
    { page: 0, pageHeight: 2000, box: [0, 100, 1000, 1900] },
    { page: 1, pageHeight: 2000, box: [0, 100, 1000, 500] },
    { page: 1, pageHeight: 2000, box: [0, 800, 1000, 1200] },
  ]);
  assert.equal(r.length, 1);
  assert.equal(r[0].index, 0);
  assert.equal(suggestCrossPageCrops([{ page: 0, pageHeight: 2000, box: [0, 100, 1000, 500] }]).length, 0);
});

console.log(`\n通过 ${passed} 项\n`);
