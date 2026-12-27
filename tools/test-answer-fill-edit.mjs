// 补答案页「改题目」：复用共用编辑器，题干/选项写错可就地改；旧 AI 候选作废；Ctrl+Enter 只绑一次
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

const SRC = (p) => readFileSync(join(process.cwd(), ...p.split('/')), 'utf8');

await test('补答案页复用共用题目编辑器，并加载章节供编辑器使用', () => {
  const s = SRC('src/screens/answer-fill.js');
  assert.match(s, /import \{ createQuestionEditor \} from '\.\/bank\/question-editor\.js'/);
  assert.match(s, /import \{ loadChapters \} from '\.\/bank\/chapter-wire\.js'/);
  assert.match(s, /createQuestionEditor\(\{/);
  assert.match(s, /if \(!editorState\.chapters\.length\) editorState\.chapters = await loadChapters\(\)/);
  assert.match(s, /<div data-editor hidden><\/div>/, '编辑器挂独立 host，不塞进题目卡');
});

await test('题目卡有「改题目」入口，打开时按题库同样口径组装编辑对象', () => {
  const s = SRC('src/screens/answer-fill.js');
  assert.match(s, /data-edit-q[^>]*>✎ 改题目<\/button>/);
  assert.match(s, /main\.querySelector\('\[data-edit-q\]'\)\.addEventListener\('click', openEditor\)/);
  assert.match(s, /editorState\.editing = \{[\s\S]*?id: q\.id, subject: displaySubject\(q\.subject\), type: q\.type/);
  assert.match(s, /optionsText: \(q\.options \?\? \[\]\)\.join\('\\n'\)/);
  assert.match(s, /conceptIds: q\.conceptIds \?\? \[\]/);
  assert.match(s, /chapterPath: q\.chapterPath \?\? ''/);
});

await test('改题干后旧 AI 候选作废，不能借编辑器绕开人工核实闸门', () => {
  const s = SRC('src/screens/answer-fill.js');
  assert.match(s, /if \(state\.candidate\) toast\('基于旧题干的 AI 候选已作废/);
  assert.match(s, /state\.candidate = null;\s*main\.hidden = true;\s*editor\.paint\(\)/);
  assert.match(s, /onClose: \(\) => \{ main\.hidden = false; paint\(\); \}/);
});

await test('Ctrl+Enter 用 onkeydown 覆盖，不再每翻一题重复绑定', () => {
  const s = SRC('src/screens/answer-fill.js');
  assert.match(s, /main\.onkeydown = \(e\) =>/);
  assert.doesNotMatch(s, /main\.addEventListener\('keydown'/);
});

await test('2026-11-18：补答案页可删当前题，走回收站 + 确认 + 撤销，删完跳下一题', () => {
  const s = SRC('src/screens/answer-fill.js');
  // 入口与必要 import
  assert.match(s, /import \{ toastError, confirmAction \} from '\.\.\/ui\/action\.js'/);
  assert.match(s, /import \{ toast, toastAction, goScreen \} from '\.\.\/modules\/shell\/index\.js'/);
  assert.match(s, /data-del-q[^>]*>删除这道题<\/button>/, '题目卡要有删除入口');
  assert.match(s, /main\.querySelector\('\[data-del-q\]'\)\.addEventListener\('click'/);
  // 不可逆操作必须先确认，且明说进回收站
  assert.match(s, /const ok = await confirmAction\([\s\S]*?删除这道题[\s\S]*?回收站/);
  assert.match(s, /if \(!ok\) return;/, '取消确认不能继续删');
  // 复用题库同一条删除链路，不是自己写一套
  assert.match(s, /const res = await bank\.remove\(q\.id\)/);
  assert.match(s, /res\.references\.length/, '被引用时要提示，跟题库页口径一致');
  // 删完从队列拿掉并跳下一题，候选状态也要清
  assert.match(s, /state\.candidate = null;\s*state\.list\.splice\(state\.idx, 1\);/);
  assert.match(s, /state\.idx = Math\.min\(state\.idx, Math\.max\(0, state\.list\.length - 1\)\)/);
  assert.match(s, /paint\(\);/, '删完要重画');
  // 撤销：回收站恢复 + 重新拉队列
  assert.match(s, /toastAction\(/);
  assert.match(s, /label: '撤销'/);
  assert.match(s, /bank\.restore\(q\.id\)/, '撤销必须走带索引恢复的 bank.restore');
  assert.match(s, /await load\(\);/, '撤销后重新拉队列');
  assert.match(s, /toast\(restored\.indexPending/, '撤销后提示索引是否已恢复');
});

await test('2026-11-18：布局改版——题目+答案在左栏，实时预览在右栏，按钮在答案区右上角', () => {
  const s = SRC('src/screens/answer-fill.js');
  const grid = s.slice(s.indexOf('main.innerHTML'), s.indexOf('const a = main.querySelector'));
  // 左栏题目 → 分隔线 → 答案区 → 右栏预览，按这个顺序出现
  const atStem = grid.indexOf('renderMod.mathStr(q.stem');
  const atSep = grid.indexOf('border-top:1px dashed');
  const atAnswerBtn = grid.indexOf('data-paste');
  const atAnswerInput = grid.indexOf('data-a value=');
  const atSolution = grid.indexOf('data-s rows=');
  const atPreview = grid.indexOf('data-live');
  assert.ok(atStem >= 0 && atSep > atStem, '题目在上，分隔线在其后');
  assert.ok(atAnswerBtn > atSep && atAnswerInput > atAnswerBtn && atSolution > atAnswerInput,
    '答案区在题目下方：按钮行 → 答案框 → 解析框');
  assert.ok(atPreview > atSolution, '实时预览在最后，独立成右栏');
  // 按钮和「答案」标签同一行（spacer 推到右上角），不再独占底部一条
  assert.match(grid, /<div class="hint">答案 <span data-ai-flag>[\s\S]*?<\/div>\s*<span class="spacer"><\/span>\s*<button[^>]*data-paste>/,
    '四个操作按钮要跟「答案」标签同一行、靠右');
  assert.doesNotMatch(grid, /data-live[^>]*grid-column/, '预览不再是通栏底部，改为右栏');
  // 三处事件绑定还在（布局改了不能掉功能）
  for (const h of ['data-paste', 'data-clear', 'data-skip', 'data-save-next', 'data-live']) {
    assert.ok(grid.includes(h), `${h} 不能在新布局里丢掉`);
  }
});
