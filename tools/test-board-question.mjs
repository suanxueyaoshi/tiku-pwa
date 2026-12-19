import { seedDemo } from './fixtures-demo.mjs';
// 电子黑板：滚轮缩放 + 题目一键去黑板
// 用法：node tools/test-board-question.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as board from '../src/modules/board/index.js';
import { questionCardHtml, openOnBoard } from '../src/modules/board/lecture.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\n电子黑板：缩放 / 讲题\n');

const q = {
  id: 'q1', no: '3', stem: '已知 $x^2=1$，求 $x$。',
  options: ['A. 1', 'B. -1'], images: [],
  parts: [{ answer: 'C', solution: '两边开方，注意正负。' }],
};

await test('题目卡：只有题干/选项，不含答案/解析', () => {
  const html = questionCardHtml(q);
  assert.match(html, /x²=1|x\^2=1/);
  assert.match(html, /A\. 1/);
  assert.ok(!html.includes('两边开方'), '解析不能进底图');
  assert.ok(!html.includes('答案：'), '答案不能进底图');
});

await test('题目卡：材料放在题干前', () => {
  const html = questionCardHtml(q, { material: { title: '材料一', body: '阅读材料正文' } });
  assert.ok(html.indexOf('阅读材料正文') < html.indexOf('已知'));
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await test('黑板 context：存得进、读得回', async () => {
  const { id } = await board.create({ title: '测试黑板' });
  await board.setContext(id, { source: 'paper', questionId: 'q1', paperId: 'p1', index: 2, title: '第 3 题' });
  const b = await board.get(id);
  assert.equal(b.context.source, 'paper');
  assert.equal(b.context.index, 2);
  assert.equal(b.context.title, '第 3 题');
});

await test('一键上黑板：底图是题目、笔迹清空、context 正确', async () => {
  const r = await openOnBoard({
    question: q,
    material: { title: '材料一', body: '阅读材料正文' },
    context: { source: 'bank', questionId: 'q1', title: '第 3 题' },
    ask: false,
  });
  assert.ok(r.boardId);
  const b = await board.get(r.boardId);
  assert.match(b.backgroundHtml.html, /已知/);
  assert.ok(!b.backgroundHtml.html.includes('两边开方'));
  assert.equal((b.strokes ?? []).length, 0);
  assert.equal(b.context.questionId, 'q1');
});

const boardSrc = readFileSync(new URL('../src/screens/board.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/background.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/lecture-panel.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/board/switcher.js', import.meta.url), 'utf8');
const bankSrc = readFileSync(new URL('../src/screens/bank.js', import.meta.url), 'utf8');
const previewSrc = readFileSync(new URL('../src/screens/bank/preview.js', import.meta.url), 'utf8');
const paperSrc = readFileSync(new URL('../src/screens/paper.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/advice-card.js', import.meta.url), 'utf8')
  + readFileSync(new URL('../src/screens/paper/pair-dialog.js', import.meta.url), 'utf8');

await test('滚轮直接缩放（不再要求 Ctrl）', () => {
  assert.match(boardSrc, /addEventListener\('wheel'/);
  assert.match(boardSrc, /zoomAt/);
  assert.ok(!/if \(!e\.ctrlKey && !e\.metaKey\) return/.test(boardSrc), '不应再拦普通滚轮');
  assert.match(boardSrc, /data-zoom-in/);
});

await test('讲题条：答案/解析/上一题/下一题', () => {
  assert.match(boardSrc, /data-lecture/);
  assert.match(boardSrc, /data-ans/);
  assert.match(boardSrc, /data-sol/);
  assert.match(boardSrc, /data-prev/);
  assert.match(boardSrc, /data-next/);
});

await test('切换黑板：按钮在，且能按 boardId 打开旧黑板', () => {
  assert.match(boardSrc, /<button class="btn" data-switch/);
  assert.match(boardSrc, /initialBoardId/);
  assert.match(boardSrc, /data-open/);
  assert.match(boardSrc, /data-rename/);
});

await test('重命名：改完读回新名字', async () => {
  const { id } = await board.create({ title: '旧名字' });
  await board.rename(id, '三角函数复习');
  assert.equal((await board.get(id)).title, '三角函数复习');
});

await test('删除黑板：列表里能删掉', async () => {
  const { id } = await board.create({ title: '要删的' });
  await board.remove(id);
  assert.equal(await board.get(id).catch(() => null), null);
});

await test('切换黑板列表有删除按钮', () => {
  assert.match(boardSrc, /data-del-board/);
  assert.match(boardSrc, /board\.remove/);
});

await test('切换黑板用统一弹窗层级，确认框不会被浮层盖住（删除点一次就生效）', () => {
  const css = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');
  // 面板本身走 .modal-back / .modal，别再自己写 z-index:9998——
  // 那样 confirmAction 的确认框会被压在下面，表现是「删除点好几次才成功」
  assert.match(boardSrc, /mask\.className = 'modal-back'/);
  assert.ok(!/mask\.style\.cssText\s*=\s*[^;]*z-index/.test(boardSrc), '切换黑板还在自绘高层浮层');
  assert.match(boardSrc, /class="modal-head"|class="modal-body"/);

  const modalZ = Number(css.match(/\.modal-back\s*\{[^}]*z-index:\s*(\d+)/)?.[1] ?? 0);
  const toastZ = Number(css.match(/\.toast-wrap\s*\{[^}]*z-index:\s*(\d+)/)?.[1] ?? 0);
  assert.ok(modalZ >= 9999, `确认弹窗层级 ${modalZ} 低于各屏幕自绘浮层（9995~9999）`);
  assert.ok(toastZ > modalZ, '提示条要压在最上层，否则弹窗里的报错看不见');
});

await test('删除黑板有防连点，不会叠出多个确认框', () => {
  assert.match(boardSrc, /if \(b\.disabled\) return;/);
  assert.match(boardSrc, /b\.disabled = true;/);
  // 取消后要能再点：finally 里解锁
  assert.match(boardSrc, /finally\s*\{\s*b\.disabled = false;/);
});

await test('板书光标是笔的形状，不再是十字', () => {
  const css = readFileSync(new URL('../src/ui/app.css', import.meta.url), 'utf8');
  // 三种工具各有一个 SVG 笔光标，且都留了 crosshair 兜底（老浏览器不支持 SVG 光标）
  assert.match(css, /\[data-canvas\]\s*\{[^}]*cursor:\s*url\('data:image\/svg\+xml/);
  assert.match(css, /\[data-canvas\]\[data-tool="highlighter"\]/);
  assert.match(css, /\[data-canvas\]\[data-tool="eraser"\]/);
  assert.match(css, /\) 8 28, crosshair;/);
  // 热点要标出来，否则笔尖和落笔点差半个笔身
  assert.equal((css.match(/\d+ \d+, (crosshair|cell);/g) ?? []).length >= 3, true);
  // canvas 上的内联十字光标必须删掉，不然会盖住 class 里的笔形光标
  assert.ok(!/touch-action:none;cursor:crosshair/.test(boardSrc), 'canvas 上还留着内联 crosshair');
  assert.ok(!/canvas\.style\.cursor/.test(boardSrc), '还在用 style.cursor 改光标，class 里的笔形光标会被盖掉');
  // 切工具时把工具名写回 canvas，CSS 才知道该显示哪支笔
  assert.match(boardSrc, /canvas\.dataset\.tool = state\.tool;/);
});

await test('题库入口：预览弹窗 + 列表「讲」', () => {
  assert.match(previewSrc, /data-toboard/);
  assert.match(previewSrc, /launchQuestionToBoard/);
  assert.match(bankSrc, /data-boardq/);
});

await test('试卷讲评复用同一套上黑板逻辑', () => {
  assert.match(paperSrc, /openOnBoard/);
  assert.match(paperSrc, /source: 'paper'/);
});

console.log(`\n通过 ${passed} 项\n`);
