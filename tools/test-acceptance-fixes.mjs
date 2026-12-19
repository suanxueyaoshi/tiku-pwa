// 验收里报的几个问题：锁住，别再回来
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n验收问题回归测试\n');

const proof = readFileSync('src/screens/proof.js', 'utf8') + readFileSync('src/screens/proof/toolbar.js', 'utf8') + readFileSync('src/screens/proof/batch-result.js', 'utf8') + readFileSync('src/screens/proof/dialogs.js', 'utf8') + readFileSync('src/screens/proof/fragments.js', 'utf8');
const board = readFileSync('src/screens/board.js', 'utf8')
  + readFileSync('src/screens/board/background.js', 'utf8')
  + readFileSync('src/screens/board/lecture-panel.js', 'utf8')
  + readFileSync('src/screens/board/switcher.js', 'utf8');
const paper = readFileSync('src/screens/paper.js', 'utf8')
  + readFileSync('src/screens/paper/advice-card.js', 'utf8')
  + readFileSync('src/screens/paper/pair-dialog.js', 'utf8');
const boardLecture = readFileSync('src/modules/board/lecture.js', 'utf8');
const boardNotes = readFileSync('src/modules/board/notes.js', 'utf8');
const compose = readFileSync('src/screens/compose.js', 'utf8') + readFileSync('src/screens/compose/seal.js', 'utf8') + readFileSync('src/screens/compose/detail.js', 'utf8') + readFileSync('src/screens/compose/export.js', 'utf8');

test('#7 原文档下载入口已移除', () => {
  assert.ok(!proof.includes('data-dl-doc'), '下载按钮还在');
  assert.ok(!/href="\$\{doc\.dataUrl\}"/.test(proof), '又用回 dataURL 直链了');
});

test('#8 「文档原文」比对面板已下线（2026-11-23 用户拍板：实际使用意义不大）', () => {
  // 原来这条要求「默认展开 + 红底图例」；面板整体删除后改为反向守护，
  // 防止有人只删一半、留下点不动的空壳入口。
  assert.ok(!proof.includes('data-src-details'), '原文面板入口还在');
  assert.ok(!proof.includes('红底'), '红底图例还在');
});

test('#9 自动检查只提示疑点，明确仍需人工确认', () => {
  assert.ok(proof.includes('仍需你确认后才会入库'), '没写清人工闸门');
  assert.ok(!proof.includes('一键通过'), '不应再诱导一键通过');
});

test('#23 黑板撤销能撤"换图"（有 history 栈）', () => {
  assert.ok(board.includes('history: []'), '没有撤销栈');
  assert.ok(board.includes("type: 'bg'"), '换图没记进历史');
  assert.ok(board.includes("last.type === 'bg'"), '撤销没处理换图');
});

test('#25 黑板有「切换黑板」（不是只能新开）', () => {
  assert.ok(board.includes('data-switch'), '没有切换按钮');
  assert.ok(board.includes('data-open'), '没有点选黑板列表');
});

test('#25 一键上黑板：板书自动归档，新题默认干净、旧板书按需调出', () => {
  // 原来靠「覆盖前确认」防丢笔迹；现在换题自动存到归档、新题干净，弹窗反而多余。
  assert.ok(boardLecture.includes('notes.saveNote'), '换题前没归档旧题笔迹');
  assert.ok(boardLecture.includes('rasterizeQuestionCard'), '题目没栅格化成图片底图');
  assert.ok(boardLecture.includes('await board.replaceStrokes(boardId, [])'), '新题默认干净');
  assert.ok(boardNotes.includes("const TABLE = 'boardNote'"), '没有按题归档表');
  assert.ok(board.includes('flushSave'), '切题/离开前没把笔迹落盘');
  assert.ok(paper.includes('openOnBoard'), '试卷讲评没走统一上黑板逻辑');
});

test('#20 导出失败给人话（提到账号/删除）', () => {
  assert.ok(compose.includes('可能不是当前账号建的'));
});

console.log(`\n通过 ${passed} 项\n`);
