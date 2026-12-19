// 讲义：左侧大纲 + 中间块编辑 + 右侧说明；P0 去掉 prompt，块操作悬停出现。
import * as lecture from '../modules/lecture/index.js';
import { confirmAction, toastError } from '../ui/action.js';
import { parseLectureFile } from '../modules/lecture/importer.js';
import { showImportPreview as showPreview } from '../ui/import-preview.js';
import { openTableEditor } from './proof/table-editor.js';
import * as bank from '../modules/bank/index.js';
import * as concept from '../modules/concept/index.js';
import { buildGraph, ancestors, nextAfter } from '../modules/concept/graph.js';
import { conceptChoices, knowledgeCardFromConcept, pickConceptQuestions, conceptRefsInLecture } from '../modules/lecture/knowledge-bridge.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { lectureAiHtml, bindLectureAi } from './lecture/lecture-ai.js';

export const meta = { id: 'lecture', title: '讲义', group: '上课', badge: '可导出' };

const state = { id: null, data: null, questions: {}, timer: null, version: 'teacher' };

const TEMPLATES = {
  blank: { label: '空白', blocks: [] },
  new: { label: '新授课', blocks: ['一、教学目标', '二、教学重难点', '三、学情分析', '四、教学过程', '五、作业', '六、板书设计', '七、教学反思'] },
  review: { label: '复习课', blocks: ['一、知识框架', '二、易错点', '三、典型题', '四、变式训练', '五、当堂检测', '六、作业'] },
  paper: { label: '试卷讲评', blocks: ['一、整体数据', '二、错题分布', '三、重点题讲评', '四、变式训练', '五、订正要求'] },
  full: {
    label: '一轮复习',
    blocks: [
      { type: 'heading', text: '一、学习目标' },
      { type: 'knowledge', title: '学习目标', text: '1. 掌握本讲核心概念与公式。\n2. 能完成基础题与变式题。' },
      { type: 'heading', text: '二、知识框架' },
      { type: 'knowledge', title: '知识框架', text: '在这里放本讲知识结构、公式或思维导图。' },
      { type: 'heading', text: '考点 1' },
      { type: 'knowledge', title: '知识卡', text: '定义 / 符号 / 性质（3～5 行）。' },
      { type: 'tip', text: '易错提醒：在这里写本考点最容易错的一点。' },
      { type: 'summary', text: '方法总结：在这里写解题步骤或口诀。' },
      { type: 'heading', text: '考点 2' },
      { type: 'knowledge', title: '知识卡', text: '定义 / 符号 / 性质（3～5 行）。' },
      { type: 'tip', text: '易错提醒：在这里写本考点最容易错的一点。' },
      { type: 'summary', text: '方法总结：在这里写解题步骤或口诀。' },
      { type: 'heading', text: '考点 3' },
      { type: 'knowledge', title: '知识卡', text: '定义 / 符号 / 性质（3～5 行）。' },
      { type: 'tip', text: '易错提醒：在这里写本考点最容易错的一点。' },
      { type: 'summary', text: '方法总结：在这里写解题步骤或口诀。' },
      { type: 'heading', text: '当堂检测' },
      { type: 'heading', text: '分层作业' },
      { type: 'heading', text: '答案与解析' },
    ],
  },
};

function dialog({ title, fields = [], submit = '确定' }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(560px,94vw)">
      <div class="row" style="margin-bottom:12px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-x>取消</button></div>
      ${fields.map((f) => `<label style="display:block;margin:0 0 10px">
        <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">${esc(f.label)}</div>
        ${f.type === 'select'
          ? `<select data-f="${esc(f.key)}" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">${(f.options ?? []).map((o) => `<option value="${esc(o.value)}" ${o.value === f.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`
          : f.type === 'textarea'
            ? `<textarea data-f="${esc(f.key)}" rows="5" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical">${esc(f.value ?? '')}</textarea>`
            : `<input data-f="${esc(f.key)}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder ?? '')}" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">`}
      </label>`).join('')}
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
        <button class="btn" data-x>取消</button>
        <button class="btn btn-primary" data-ok>${esc(submit)}</button>
      </div>
    </div>`;
    const done = (v) => { back.remove(); resolve(v); };
    back.addEventListener('click', (e) => { if (e.target === back) done(null); });
    back.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => done(null)));
    back.querySelector('[data-ok]').addEventListener('click', () => {
      const out = {};
      back.querySelectorAll('[data-f]').forEach((x) => { out[x.dataset.f] = x.value; });
      done(out);
    });
    document.body.appendChild(back);
    back.querySelector('[data-f]')?.focus();
  });
}

function pickDialog({ title, items, label, onDelete }) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(620px,94vw)">
      <div class="row" style="margin-bottom:10px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
      <div style="display:flex;flex-direction:column;gap:6px;max-height:60vh;overflow:auto">
        ${items.map((it, i) => `<div class="row" data-row="${i}" style="gap:6px">
          <button class="btn" data-pick="${i}" style="flex:1;text-align:left;padding:10px 12px">${label(it)}</button>
          ${onDelete ? `<button class="btn" data-del="${i}" style="color:var(--bad)" title="删除这份讲义">删除</button>` : ''}
        </div>`).join('') || '<p class="hint">没有可选项</p>'}
      </div>
    </div>`;
    const done = (v) => { back.remove(); resolve(v); };
    back.addEventListener('click', (e) => { if (e.target === back) done(null); });
    back.querySelector('[data-x]').addEventListener('click', () => done(null));
    back.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => done(items[Number(b.dataset.pick)])));
    back.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const i = Number(b.dataset.del);
      if (!items[i]) return;
      if (!(await confirmAction(`删除「${items[i].title || '未命名讲义'}」？删除后可在回收站恢复。`, { title: '删除讲义', okText: '删除' }))) return;
      try {
        await onDelete(items[i]);
        items.splice(i, 1);
        done(null);
      } catch (e) { toastError(e, 5000); }
    }));
    document.body.appendChild(back);
  });
}

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px;gap:8px;flex-wrap:wrap">
      <h1 class="h1" style="margin:0">讲义</h1>
      <span class="badge" data-info></span>
      <span class="spacer"></span>
      <span class="hint" data-save>已保存</span>
      <button class="btn" data-version="teacher">教师版</button>
      <button class="btn" data-version="student">学生版</button>
      <button class="btn" data-import>导入讲义</button>
      <button class="btn" data-new>新建讲义</button>
      <button class="btn" data-switch>换一份</button>
      <button class="btn" data-preview>预览</button>
      <button class="btn" data-teach>讲课</button>
      <button class="btn" data-pdf>导出 PDF</button>
      <button class="btn btn-primary" data-export>导出 Word</button>
    </div>
    ${lectureAiHtml()}
    <div class="lecture-grid">
      <aside class="card lecture-side"><div data-outline></div></aside>
      <main class="card" data-main><p class="hint" style="margin:0">点「新建讲义」开始；也可以把 .docx / 文字层 .pdf 直接拖到这页。</p></main>
    </div>`;

  el.querySelector('[data-new]').addEventListener('click', async () => {
    const v = await dialog({
      title: '新建讲义',
      fields: [
        { key: 'title', label: '讲义标题', value: `第 ${new Date().getMonth() + 1} 月讲义` },
        { key: 'template', label: '模板', type: 'select', value: 'new', options: Object.entries(TEMPLATES).map(([value, t]) => ({ value, label: t.label })) },
      ],
      submit: '创建',
    });
    if (!v) return;
    const { id } = await lecture.create({ title: v.title || '未命名讲义' });
    for (const b of TEMPLATES[v.template]?.blocks ?? []) await lecture.addBlock(id, typeof b === 'string' ? { type: 'heading', text: b } : b);
    await open(id);
  });

  el.querySelector('[data-switch]').addEventListener('click', async () => {
    const items = await lecture.list();
    if (!items.length) { toast('还没有讲义'); return; }
    const hit = await pickDialog({
      title: '换一份讲义',
      items,
      label: (l) => `${esc(l.title)} <span class="badge">${(l.blocks ?? []).length} 块</span>`,
      onDelete: async (l) => {
        await lecture.remove(l.id);
        if (state.id === l.id) {
          state.id = null; state.data = null; state.questions = {};
          el.querySelector('[data-info]').textContent = '';
          el.querySelector('[data-outline]').innerHTML = '';
          el.querySelector('[data-main]').innerHTML = '<p class="hint" style="margin:0">这份讲义已删除，可点「新建讲义」或换一份。</p>';
        }
        toast('已删除，可在回收站恢复');
      },
    });
    if (hit) await open(hit.id);
  });

  async function importLectureFile(f) {
    if (!f) return;
    if (!/\.(docx|pdf)$/i.test(f.name)) { toast('目前支持 .docx / 文字层 .pdf 讲义'); return; }
    toast('正在解析讲义…（只读文字层，不接模型）', 5000);
    try {
      const r = await parseLectureFile(f.name, new Uint8Array(await f.arrayBuffer()));
      showImportPreview(r);
    } catch (e) { toastError(e, 6000); }
  }

  el.querySelector('[data-import]').addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.docx,.pdf';
    input.addEventListener('change', () => importLectureFile(input.files?.[0]));
    input.click();
  });

  el.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    el.classList.add('lecture-dragover');
  });
  el.addEventListener('dragleave', (e) => {
    if (e.target === el) el.classList.remove('lecture-dragover');
  });
  el.addEventListener('drop', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    el.classList.remove('lecture-dragover');
    importLectureFile(e.dataTransfer?.files?.[0]);
  });

  function showImportPreview(r) {
    const items = r.blocks.slice(0, 10).map((b) => {
      if (b.type === 'knowledge') return b.title || '知识卡';
      if (b.type === 'heading') return b.text;
      if (b.type === 'tip') return '易错提醒';
      if (b.type === 'summary') return '方法总结';
      if (b.type === 'table') return '表格';
      if (b.type === 'image') return '图片';
      if (b.type === 'material') return b.title || '材料';
      return '文字';
    });
    showPreview({
      title: '导入预览',
      subtitle: `${r.title} · 共 ${r.stats.total} 块`,
      stats: [`章 ${r.stats.chapters}`, `知识卡 ${r.stats.knowledge}`, `易错 ${r.stats.tips}`, `例题 ${r.stats.examples}`, `表格 ${r.stats.tables}`, `图片 ${r.stats.images}`],
      warnings: r.warnings,
      items,
      confirmText: '生成讲义草稿',
      onConfirm: async () => {
        const { id } = await lecture.create({ title: r.title });
        for (const b of r.blocks) await lecture.addBlock(id, b);
        await open(id);
        toast(`已生成讲义草稿：${r.blocks.length} 块，请校对`, 6000);
      },
    });
  }

  el.querySelector('[data-export]').addEventListener('click', async () => {
    if (!state.id) return;
    try {
      const r = await lecture.exportDocx(state.id, { mode: state.version });
      const blob = new Blob([r.bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = r.fileName; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast(`已导出：${r.fileName}（${r.questions} 道题）`);
    } catch (err) { toastError(err); }
  });

  el.querySelector('[data-preview]').addEventListener('click', () => openPreview());
  el.querySelector('[data-teach]').addEventListener('click', () => startTeach());
  el.querySelector('[data-pdf]').addEventListener('click', () => printPdf());
  el.querySelectorAll('[data-version]').forEach((b) => b.addEventListener('click', () => {
    state.version = b.dataset.version;
    paint();
  }));

  async function open(id) {
    state.id = id;
    state.data = await lecture.get(id);
    state.questions = {};
    for (const b of state.data.blocks ?? []) {
      if (b.type === 'question' && b.questionId && !state.questions[b.questionId]) {
        state.questions[b.questionId] = await bank.get(b.questionId).catch(() => null);
      }
    }
    paint();
  }

  async function reload() {
    state.data = await lecture.get(state.id);
    paint();
  }

  function setSaved(text = '已保存') {
    const x = el.querySelector('[data-save]');
    if (x) x.textContent = text;
  }

  function paint() {
    const l = state.data;
    if (!l) return;
    el.querySelector('[data-info]').textContent = `${l.title} · ${(l.blocks ?? []).length} 块`;
    setSaved('已保存');

    const headings = (l.blocks ?? []).map((b, i) => ({ b, i })).filter((x) => x.b.type === 'heading');
    const refs = conceptRefsInLecture(l.blocks ?? []);
    const coverage = refs.length ? `<div style="margin-top:12px;border-top:1px solid var(--line,#e4e7ec);padding-top:8px">
      <div class="row" style="margin-bottom:6px"><b>知识覆盖</b><span class="badge">${refs.length} 个知识点</span></div>
      ${refs.map((r) => `<div style="font-size:var(--f-xs);color:var(--ink-2);padding:2px 0">${esc(r.title)}</div>`).join('')}
      <button class="btn btn-xs" data-go-knowledge style="margin-top:6px">去知识体系</button>
    </div>` : '';
    const outline = el.querySelector('[data-outline]');
    outline.innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:8px"><b>大纲</b><span class="badge">${headings.length} 节</span></div>
      ${headings.length ? headings.map((x) => `<button class="btn btn-xs" data-jump="${x.i}" style="display:block;width:100%;text-align:left;margin:4px 0">${esc(x.b.text || '未命名小节')}</button>`).join('') : '<p class="hint" style="margin:0">加一个「小标题」就会出现在这里。</p>'}
      ${coverage}`;
    outline.querySelectorAll('[data-jump]').forEach((b) => b.addEventListener('click', () => {
      el.querySelector(`#lb-${b.dataset.jump}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    outline.querySelector('[data-go-knowledge]')?.addEventListener('click', () => goScreen('knowledge'));

    const main = el.querySelector('[data-main]');
    main.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <input data-title value="${esc(l.title)}" style="flex:1;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;font-weight:600">
      </div>
      <div class="row" style="margin-bottom:10px;gap:6px;flex-wrap:wrap">
        <button class="btn" data-add="heading">+ 小标题</button>
        <button class="btn" data-add="knowledge">+ 知识卡</button>
        <button class="btn btn-primary" data-add="concept" title="从知识体系里挑知识点，自动带出先修、后续和题库覆盖">+ 知识体系</button>
        <button class="btn" data-add="text">+ 文字</button>
        <button class="btn" data-add="material">+ 材料</button>
        <button class="btn" data-add="question" data-role="example">+ 例题</button>
        <button class="btn" data-add="question" data-role="variant">+ 变式</button>
        <button class="btn" data-add="question" data-role="quiz">+ 当堂检测</button>
        <button class="btn" data-add="tip">+ 易错</button>
        <button class="btn" data-add="summary">+ 方法总结</button>
        <button class="btn" data-add="image">+ 板书图</button>
      </div>
      <div data-health></div>
      <div data-blocks></div>`;

    el.querySelectorAll('[data-version]').forEach((b) => {
      const on = b.dataset.version === state.version;
      b.classList.toggle('btn-primary', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });

    let titleTimer = null;
    main.querySelector('[data-title]').addEventListener('input', () => {
      setSaved('保存中…');
      clearTimeout(titleTimer);
      titleTimer = setTimeout(async () => {
        await lecture.rename(state.id, main.querySelector('[data-title]').value).catch(() => {});
        state.data.title = main.querySelector('[data-title]').value;
        setSaved('已保存');
      }, 600);
    });
    main.querySelectorAll('[data-add]').forEach((b) => b.addEventListener('click', () => addBlock(b.dataset.add, b.dataset.role)));

    const host = main.querySelector('[data-blocks]');
    const blocks = l.blocks ?? [];
    const health = lectureHealth(blocks);
    main.querySelector('[data-health]').innerHTML = health.length
      ? `<div class="lecture-health"><b>讲义体检</b><span class="badge warn">${health.length} 条</span><ul>${health.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>`
      : '<div class="lecture-health ok">讲义体检：结构完整</div>';
    host.innerHTML = blocks.length ? blocks.map((b, i) => blockHtml(b, i)).join('') : '<p class="hint" style="margin:0">还没有内容，点上面按钮加一块。</p>';

    host.querySelectorAll('[data-up]').forEach((x) => x.addEventListener('click', async () => { await lecture.moveBlock(state.id, Number(x.dataset.up), -1); await reload(); }));
    host.querySelectorAll('[data-down]').forEach((x) => x.addEventListener('click', async () => { await lecture.moveBlock(state.id, Number(x.dataset.down), 1); await reload(); }));
    host.querySelectorAll('[data-copy]').forEach((x) => x.addEventListener('click', async () => { await lecture.duplicateBlock(state.id, Number(x.dataset.copy)); await reload(); }));
    host.querySelectorAll('[data-del]').forEach((x) => x.addEventListener('click', async () => {
      if (!(await confirmAction('删掉这一块？', { title: '删除内容块', okText: '删除' }))) return;
      await lecture.removeBlock(state.id, Number(x.dataset.del));
      await reload();
    }));
    host.querySelectorAll('[data-edit]').forEach((x) => x.addEventListener('click', () => editBlock(Number(x.dataset.edit))));
    host.querySelectorAll('[data-table-edit]').forEach((x) => x.addEventListener('click', () => {
      const i = Number(x.dataset.tableEdit);
      const b = state.data.blocks[i];
      if (!b) return;
      openTableEditor({
        tables: [b],
        onSave: async ([table]) => {
          await lecture.updateBlock(state.id, i, table);
          toast('表格已保存');
          await reload();
        },
      });
    }));
  }

  function lectureHealth(blocks) {
    const out = [];
    const knowledge = blocks.filter((b) => b.type === 'knowledge').length;
    const examples = blocks.filter((b) => b.type === 'question' && (b.role || 'example') === 'example').length;
    const variants = blocks.filter((b) => b.type === 'question' && b.role === 'variant').length;
    const quiz = blocks.filter((b) => b.type === 'question' && b.role === 'quiz').length;
    const tips = blocks.filter((b) => b.type === 'tip').length;
    if (!knowledge) out.push('还没有知识卡');
    if (!examples) out.push('还没有例题');
    if (examples && !variants) out.push('有例题但没有变式');
    if (!quiz) out.push('还没有当堂检测');
    if (!tips) out.push('还没有易错提醒');
    const noAnswer = blocks.filter((b) => b.type === 'question' && b.showAnswer && !(state.questions[b.questionId]?.parts?.[0]?.answer));
    if (noAnswer.length) out.push(`${noAnswer.length} 道显示答案的题没有答案`);
    return out;
  }

  function roleLabel(b) {
    const role = b.role || 'example';
    const name = role === 'variant' ? '变式' : role === 'quiz' ? '检测' : '例题';
    const at = (state.data?.blocks ?? []).indexOf(b);
    const n = (state.data?.blocks ?? []).slice(0, at + 1).filter((x) => x.type === 'question' && (x.role || 'example') === role).length;
    return `${name} ${n}`;
  }

  function blockBody(b) {
    if (b.type === 'heading') return `<b style="font-size:var(--f-lg)">${esc(b.text)}</b>`;
    if (b.type === 'text') return `<div style="white-space:pre-wrap">${renderMod.mathStr(b.text)}</div>`;
    if (b.type === 'knowledge') return `<div style="background:#f0f7ff;border-left:3px solid var(--brand);border-radius:8px;padding:10px 12px">
      <div style="font-size:var(--f-xs);color:var(--brand-ink);margin-bottom:4px">${esc(b.title || '知识卡')}</div>
      <div style="white-space:pre-wrap">${renderMod.mathStr(b.text)}</div></div>`;
    if (b.type === 'tip') return `<div style="background:#fff7ed;border-left:3px solid #d97706;border-radius:8px;padding:10px 12px">易错：${renderMod.mathStr(b.text)}</div>`;
    if (b.type === 'summary') return `<div style="background:#f0fdf4;border-left:3px solid #16a34a;border-radius:8px;padding:10px 12px">总结：${renderMod.mathStr(b.text)}</div>`;
    if (b.type === 'table') return renderMod.tableHtml(b.rows, { spans: b.spans, cellImages: b.cellImages, cellLatex: b.cellLatex, headerRows: b.headerRows, colWidths: b.colWidths, cellStyles: b.cellStyles });
    if (b.type === 'material') return `<div style="background:var(--line-soft);border-radius:10px;padding:10px 12px">
      ${b.title ? `<div style="color:var(--ink-3);font-size:var(--f-xs);margin-bottom:4px">${esc(b.title)}</div>` : ''}
      <div style="white-space:pre-wrap">${renderMod.mathStr(b.text)}</div></div>`;
    if (b.type === 'question') {
      const q = state.questions[b.questionId];
      if (!q) return '<span style="color:var(--bad)">（题目已删除）</span>';
      const show = b.showAnswer && state.version === 'teacher';
      return `<div style="font-size:var(--f-xs);color:var(--brand-ink);margin-bottom:4px">${roleLabel(b)}</div>
        <div>${renderMod.mathStr(q.stem)}</div>
        ${(q.options ?? []).length ? `<div style="margin-top:4px">${q.options.map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
        ${show ? `<div style="margin-top:6px;color:var(--ok);font-size:var(--f-sm)">答案：${renderMod.mathStr(q.parts?.[0]?.answer ?? '')}</div>` : ''}`;
    }
    if (b.type === 'image') {
      return `${b.dataUrl ? `<img class="q-img" src="${esc(b.dataUrl)}" alt="${esc(b.caption || '板书图')}" style="border:1px solid var(--line);border-radius:8px">` : ''}
        <div style="color:var(--ink-3);font-size:var(--f-xs);margin-top:4px">${esc(b.caption || '板书图')}</div>`;
    }
    return `（未知块）`;
  }

  function blockHtml(b, i) {
    const tools = `<span class="lecture-tools">
      <button class="btn btn-xs" data-up="${i}" title="上移">↑</button>
      <button class="btn btn-xs" data-down="${i}" title="下移">↓</button>
      <button class="btn btn-xs" data-copy="${i}" title="复制">复制</button>
      ${b.type === 'table' ? `<button class="btn btn-xs" data-table-edit="${i}">表格</button>` : ''}
      ${b.type === 'table' ? '' : `<button class="btn btn-xs" data-edit="${i}">${b.type === 'question' ? (b.showAnswer ? '隐藏答案' : '显示答案') : '改'}</button>`}
      <button class="btn btn-xs" data-del="${i}" style="color:var(--bad)">删</button>
    </span>`;
    return `<div class="lecture-block" id="lb-${i}"><div class="lecture-block-body">${blockBody(b)}</div>${tools}</div>`;
  }

  function lectureHtml() {
    const blocks = state.data?.blocks ?? [];
    const parts = blocks.map((b) => {
      const page = b.type === 'heading' && /^考点/.test(b.text) ? '<div class="page-break"></div>' : '';
      return page + blockBody(b);
    });
    return `<h1>${esc(state.data?.title || '讲义')}</h1>` + parts.join('\n');
  }

  function openPreview() {
    if (!state.data) { toast('先新建讲义'); return; }
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal lecture-preview" role="dialog" aria-modal="true" style="width:min(900px,96vw)">
      <div class="row" style="margin-bottom:12px"><b>预览</b><span class="spacer"></span>
        <button class="btn" data-print>打印 / 另存 PDF</button>
        <button class="btn" data-close>关闭</button></div>
      <div class="lecture-print-body">${lectureHtml()}</div>
    </div>`;
    const close = () => back.remove();
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    back.querySelector('[data-close]').addEventListener('click', close);
    back.querySelector('[data-print]').addEventListener('click', () => printHtml(lectureHtml()));
    document.body.appendChild(back);
  }

  function printPdf() {
    if (!state.data) { toast('先新建讲义'); return; }
    printHtml(lectureHtml());
  }

  function printHtml(body) {
    const w = window.open('', '_blank');
    if (!w) { toast('浏览器拦了新窗口，请允许弹窗'); return; }
    w.document.write(`<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>讲义</title>
      <link rel="stylesheet" href="/src/vendor/katex.min.css">
      <style>body{font:16px/1.9 "Microsoft YaHei",system-ui,sans-serif;max-width:820px;margin:30px auto;padding:0 20px;color:#111}
      h1{font-size:24px;border-bottom:2px solid #111;padding-bottom:10px}.lecture-block{margin:12px 0}
      .lecture-block-body{line-height:1.9}</style></head><body>${body}</body></html>`);
    w.document.close();
    setTimeout(() => { w.print(); }, 600);
  }

  function startTeach() {
    if (!state.data) { toast('先新建讲义'); return; }
    const blocks = state.data.blocks ?? [];
    if (!blocks.length) { toast('讲义还是空的'); return; }
    let i = 0;
    const back = document.createElement('div');
    back.className = 'teach-overlay';
    back.innerHTML = `<div class="teach-top"><b>${esc(state.data.title || '讲义')}</b><span class="spacer"></span>
      <span class="hint" data-teach-pos></span>
      <button class="btn" data-teach-prev>上一页</button>
      <button class="btn" data-teach-next>下一页</button>
      <button class="btn" data-teach-close>退出</button></div>
      <div class="teach-body" data-teach-body></div>`;
    const paint = () => {
      back.querySelector('[data-teach-pos]').textContent = `${i + 1} / ${blocks.length}`;
      back.querySelector('[data-teach-body]').innerHTML = blockBody(blocks[i]);
    };
    const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); if (i < blocks.length - 1) { i += 1; paint(); } }
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { if (i > 0) { i -= 1; paint(); } }
    };
    back.querySelector('[data-teach-close]').addEventListener('click', close);
    back.querySelector('[data-teach-prev]').addEventListener('click', () => { if (i > 0) { i -= 1; paint(); } });
    back.querySelector('[data-teach-next]').addEventListener('click', () => { if (i < blocks.length - 1) { i += 1; paint(); } });
    document.addEventListener('keydown', onKey);
    document.body.appendChild(back);
    paint();
  }

  function pickQuestion() {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(680px,94vw)">
        <div class="row" style="margin-bottom:8px"><b>题库搜题</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
        <input data-kw placeholder="搜题干关键词…" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;margin-bottom:10px">
        <div data-list style="max-height:55vh;overflow:auto"></div>
      </div>`;
      const done = (v) => { back.remove(); resolve(v); };
      let timer = null;
      const load = async (kw = '') => {
        const list = back.querySelector('[data-list]');
        list.innerHTML = '<p class="hint">搜索中…</p>';
        const { rows } = await bank.list({ keyword: kw, limit: 40 }).catch(() => ({ rows: [] }));
        list.innerHTML = rows.length ? rows.map((q, i) => `<button class="btn" data-q="${i}" style="display:block;width:100%;text-align:left;margin:5px 0">${esc(String(q.stem).slice(0, 100))}</button>`).join('') : '<p class="hint">没找到题。</p>';
        list.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => done(rows[Number(b.dataset.q)])));
      };
      back.addEventListener('click', (e) => { if (e.target === back) done(null); });
      back.querySelector('[data-x]').addEventListener('click', () => done(null));
      back.querySelector('[data-kw]').addEventListener('input', (e) => {
        clearTimeout(timer);
        timer = setTimeout(() => load(e.target.value.trim()), 300);
      });
      document.body.appendChild(back);
      back.querySelector('[data-kw]').focus();
      load('');
    });
  }

  async function addBlock(type, role) {
    if (!state.id) { toast('先新建讲义'); return; }
    try {
      if (type === 'question') {
        const hit = await pickQuestion();
        if (!hit) return;
        await lecture.addBlock(state.id, { type: 'question', questionId: hit.id, showAnswer: true, role: role || 'example' });
      } else if (type === 'knowledge') {
        const v = await dialog({
          title: '加知识卡', fields: [{ key: 'title', label: '标题', value: '知识卡' }, { key: 'text', label: '定义 / 公式 / 性质', type: 'textarea' }], submit: '加入',
        });
        if (!v) return;
        await lecture.addBlock(state.id, { type: 'knowledge', title: v.title, text: v.text });
      } else if (type === 'concept') {
        // 从知识体系插入：知识卡自带先修 / 后续 / 题库覆盖，可顺带挂几道典型题。
        const g = await concept.graph().catch(() => ({ nodes: [], edges: [] }));
        const choices = conceptChoices(g.nodes);
        if (!choices.length) { toast('还没有知识点：先到「知识体系」建几个，或导入高中数学种子数据'); return; }
        const v = await dialog({
          title: '从知识体系插入',
          fields: [
            { key: 'conceptId', label: '知识点（按模块分组）', type: 'select', value: choices[0].value, options: choices },
            { key: 'withQuestions', label: '顺带插入典型题', type: 'select', value: '2', options: [
              { value: '2', label: '插入 2 道' }, { value: '3', label: '插入 3 道' }, { value: '0', label: '只要知识卡' },
            ] },
          ],
          submit: '加入讲义',
        });
        if (!v?.conceptId) return;
        const node = (g.nodes ?? []).find((n) => n.id === v.conceptId);
        if (!node) { toast('这个知识点找不到了'); return; }
        const graph = buildGraph(g.nodes ?? [], g.edges ?? []);
        const byId = new Map((g.nodes ?? []).map((n) => [n.id, n]));
        const names = (ids) => ids.map((id) => byId.get(id)?.name).filter(Boolean);
        const listed = await bank.list({ conceptId: v.conceptId, limit: 200 }).catch(() => ({ rows: [] }));
        const ids = pickConceptQuestions(listed.rows ?? [], v.conceptId, Number(v.withQuestions) || 0);
        await lecture.addBlock(state.id, knowledgeCardFromConcept({
          node,
          prereqNames: names(ancestors(graph, v.conceptId)).slice(0, 6),
          nextNames: names(nextAfter(graph, v.conceptId)).slice(0, 6),
          questionCount: Number(listed.total) || (listed.rows ?? []).length,
          sampleCount: ids.length,
        }));
        for (const qid of ids) {
          await lecture.addBlock(state.id, { type: 'question', questionId: qid, showAnswer: true, role: 'example' });
        }
        toast(`已插入「${node.name ?? ''}」知识卡${ids.length ? ` + ${ids.length} 道典型题` : ''}`, 5000);
      } else if (type === 'tip' || type === 'summary') {
        const v = await dialog({
          title: type === 'tip' ? '加易错提醒' : '加方法总结',
          fields: [{ key: 'text', label: '内容', type: 'textarea' }], submit: '加入',
        });
        if (!v || !v.text.trim()) return;
        await lecture.addBlock(state.id, { type, text: v.text });
      } else if (type === 'image') {
        const v = await dialog({ title: '加板书图', fields: [{ key: 'caption', label: '说明', value: '板书' }], submit: '加入' });
        if (!v) return;
        await lecture.addBlock(state.id, { type: 'image', caption: v.caption });
      } else if (type === 'material') {
        const v = await dialog({
          title: '加材料', fields: [{ key: 'title', label: '材料标题', value: '阅读材料' }, { key: 'text', label: '正文', type: 'textarea' }], submit: '加入',
        });
        if (!v) return;
        await lecture.addBlock(state.id, { type: 'material', title: v.title, text: v.text });
      } else {
        const v = await dialog({
          title: type === 'heading' ? '加小标题' : '加文字',
          fields: [{ key: 'text', label: type === 'heading' ? '小标题' : '文字（公式用 $…$）', type: 'textarea' }],
          submit: '加入',
        });
        if (!v || !v.text.trim()) return;
        await lecture.addBlock(state.id, { type, text: v.text });
      }
      await reload();
    } catch (err) { toastError(err); }
  }

  async function editBlock(i) {
    const b = state.data.blocks[i];
    if (!b) return;
    if (b.type === 'table') { toast('表格暂不支持编辑，可删除后重新导入'); return; }
    if (b.type === 'question') {
      await lecture.updateBlock(state.id, i, { showAnswer: !b.showAnswer });
      state.questions[b.questionId] = await bank.get(b.questionId).catch(() => null);
      await reload();
      return;
    }
    const fields = b.type === 'material'
      ? [{ key: 'title', label: '材料标题', value: b.title }, { key: 'text', label: '正文', type: 'textarea', value: b.text }]
      : b.type === 'knowledge'
        ? [{ key: 'title', label: '标题', value: b.title }, { key: 'text', label: '定义 / 公式 / 性质', type: 'textarea', value: b.text }]
        : b.type === 'image'
          ? [{ key: 'caption', label: '说明', value: b.caption }]
          : [{ key: 'text', label: b.type === 'heading' ? '小标题' : b.type === 'tip' ? '易错提醒' : b.type === 'summary' ? '方法总结' : '文字', type: 'textarea', value: b.text }];
    const v = await dialog({ title: '编辑这一块', fields, submit: '保存' });
    if (!v) return;
    await lecture.updateBlock(state.id, i, v);
    await reload();
    toast('已保存');
  }

  // 就地备课包：把教案草稿映射成本页讲义块，采纳后逐块可改。
  const lai = bindLectureAi(el, {
    toast,
    currentTopic: () => state.data?.title ?? '',
    writeBlocks: async (pack) => {
      if (!state.id) throw new Error('先新建或打开一份讲义');
      const blocks = [];
      blocks.push({ type: 'heading', text: `一、教学目标` });
      blocks.push({ type: 'knowledge', title: '教学目标', text: (pack.plan?.objectives ?? []).map((x, i) => `${i + 1}. ${x}`).join('\n') });
      blocks.push({ type: 'knowledge', title: '重点与难点', text: `重点：${(pack.plan?.keyPoints ?? []).join('、')}\n难点：${(pack.plan?.hardPoints ?? []).join('；')}` });
      blocks.push({ type: 'heading', text: `二、教学流程` });
      for (const s of (pack.plan?.steps ?? [])) blocks.push({ type: 'text', text: `【${s.name}·${s.minutes} 分钟】${s.text}` });
      blocks.push({ type: 'heading', text: `三、课件页纲` });
      blocks.push({ type: 'text', text: (pack.slides ?? []).map((s) => `第 ${s.n} 页 ${s.title}：${s.bullets.join('；')}`).join('\n') });
      if (pack.tip) blocks.push({ type: 'tip', text: pack.tip });
      blocks.push({ type: 'summary', text: `板书：${(pack.plan?.board ?? []).join(' / ')}\n作业：${pack.plan?.homework ?? ''}` });
      for (const b of blocks) await lecture.addBlock(state.id, b);
      await reload();
    },
  });
  try {
    if (sessionStorage.getItem('tiku.lecture.pending') === '1') {
      sessionStorage.removeItem('tiku.lecture.pending');
      el.querySelector('[data-lecture-ai]')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      toast('已到讲义页：写个课题，点「生成教案草稿」就地取用');
    }
    // 预填当前讲义标题作课题，省得老师再抄一遍
    const laiInput = el.querySelector('[data-lai-topic]');
    if (laiInput && !laiInput.value && state.data?.title) laiInput.value = state.data.title;
  } catch { /* 无痕模式忽略 */ }

  const items = await lecture.list().catch(() => []);
  if (items.length) await open(items[0].id);
}
