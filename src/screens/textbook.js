// 电子课本：上传文件（PDF/PPT/Word/图片）→ 打开看 → 直接在上面批注
import * as textbook from '../modules/textbook/index.js';
import * as board from '../modules/board/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { confirmAction } from '../ui/action.js';
import { humanError } from '../ui/errors.js';

export const meta = { id: 'textbook', title: '电子课本', group: '上课', badge: '能批注' };

const KINDS = { pdf: 'PDF', image: '图片', docx: 'Word', pptx: 'PPT', doc: 'Word(旧)', ppt: 'PPT(旧)', other: '文件' };

let tbResizeHandler = null;
const state = {
  file: null,        // 当前文件记录
  strokes: [],
  tool: 'pen',
  color: '#dc2626',
  width: 3,
  drawing: null,
  erasing: false,
  annotating: false,
  dirty: false,
  timer: null,
};

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">电子课本</h1>
      <span class="badge" data-info>上传 PDF / PPT / Word / 图片</span>
      <span class="spacer"></span>
      <input type="file" data-file multiple hidden>
      <button class="btn btn-primary" data-upload>上传文件</button>
      <button class="btn" data-back hidden>返回书架</button>
    </div>

    <div class="card" data-shelf></div>
    <div class="card" data-viewer hidden></div>`;

  const shelf = el.querySelector('[data-shelf]');
  const viewer = el.querySelector('[data-viewer]');

  el.querySelector('[data-upload]').addEventListener('click', () => el.querySelector('[data-file]').click());
  el.querySelector('[data-back]').addEventListener('click', () => { closeViewer(); });

  el.querySelector('[data-file]').addEventListener('change', async (e) => {
    const files = [...(e.target.files ?? [])];
    if (!files.length) return;
    // 存之前先看一眼还剩多少空间（浏览器给的总配额）
    const q = await textbook.quota().catch(() => null);
    if (q && q.quota) {
      const need = files.reduce((n, f) => n + f.size, 0);
      if (need > q.free) {
        toast(`空间不够：要存 ${'$'}{(need / 1048576).toFixed(0)}MB，只剩 ${'$'}{(q.free / 1048576).toFixed(0)}MB`, 6000);
        return;
      }
    }
    let ok = 0;
    for (const f of files) {
      try {
        // 直接存 File（二进制原样），不做 base64 膨胀
        await textbook.addFile({ name: f.name, mime: f.type, blob: f, size: f.size });
        ok++;
      } catch (err) { toast(`${f.name}：${humanError(err)}`); }
    }
    e.target.value = '';
    if (ok) toast(`已加入 ${ok} 个文件`);
    await paintShelf();
  });

  /* ---------- 书架 ---------- */
  async function paintShelf() {
    const files = await textbook.list().catch(() => []);
    el.querySelector('[data-back]').hidden = true;
    viewer.hidden = true;
    shelf.hidden = false;
    shelf.innerHTML = files.length ? `
      <div class="row" style="margin-bottom:8px"><b>书架</b><span class="badge">${files.length} 个文件</span></div>
      <table>
        <thead><tr><th>名称</th><th style="width:90px">类型</th><th style="width:100px">大小</th><th style="width:80px">批注</th><th style="width:150px">操作</th></tr></thead>
        <tbody>
        ${files.map((f) => `<tr>
          <td>${esc(f.name)}</td>
          <td><span class="badge">${KINDS[f.kind] ?? f.kind}</span></td>
          <td>${Math.round((f.size ?? 0) / 1024)} KB</td>
          <td>${f.strokeCount ? `${f.strokeCount} 笔` : '—'}</td>
          <td class="row" style="gap:6px">
            <button class="btn" data-open="${esc(f.id)}">打开</button>
            <button class="btn" data-del="${esc(f.id)}">删除</button>
          </td>
        </tr>`).join('')}
        </tbody>
      </table>` : '<p style="color:var(--ink-3);margin:0">书架是空的。点右上「上传文件」。</p>';

    shelf.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => openFile(b.dataset.open)));
    shelf.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction('删除这个文件？批注也会一起删', { title: '删除文件', okText: '删除' }))) return;
      await textbook.removeFile(b.dataset.del);
      await paintShelf();
    }));
  }

  /* ---------- 打开文件 ---------- */
  async function openFile(fileId) {
    const f = await textbook.get(fileId);
    if (!f) { toast('文件不见了'); return; }
    state.file = f;
    state.strokes = await textbook.getStrokes(fileId);
    state.annotating = false;

    shelf.hidden = true;
    viewer.hidden = false;
    el.querySelector('[data-back]').hidden = false;
    el.querySelector('[data-info]').textContent = `${f.name} · ${KINDS[f.kind] ?? f.kind}`;

    viewer.innerHTML = `
      <div class="row" style="margin-bottom:10px;gap:6px;flex-wrap:wrap">
        <button class="btn" data-tool="pen" style="padding:4px 10px">✏️ 笔</button>
        <button class="btn" data-tool="highlighter" style="padding:4px 10px">🖍 高亮</button>
        <button class="btn" data-tool="eraser" style="padding:4px 10px">🧽 橡皮</button>
        <span style="width:1px;height:22px;background:var(--line)"></span>
        ${board.COLORS.map((c) => `<button class="btn" data-color="${c}" style="padding:0;border-color:${c};background:${c};width:24px;height:24px"></button>`).join('')}
        <input type="range" min="1" max="16" value="3" data-brush style="width:100px">
        <span class="spacer"></span>
        <label class="row" style="gap:6px;font-size:var(--f-sm);color:var(--ink-2)">
          <input type="checkbox" data-annotate> 批注模式
        </label>
        <button class="btn" data-undo>撤销</button>
        <button class="btn" data-clear>清空批注</button>
      </div>
      <div data-stage style="position:relative;background:#fff;border-radius:10px;overflow:hidden"></div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:8px 0 0">
        PDF 需要先勾「批注模式」才能在上面写（否则鼠标用来翻页）；图片和文字页可以直接写。
      </p>`;

    const stage = viewer.querySelector('[data-stage]');
    await renderContent(stage, f);

    const overlay = document.createElement('canvas');
    overlay.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;touch-action:none;cursor:crosshair;pointer-events:none';
    stage.appendChild(overlay);
    const ctx = overlay.getContext('2d');

    const fitCanvas = () => {
      const rect = stage.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      overlay.width = Math.round(rect.width * dpr);
      overlay.height = Math.round(rect.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      redraw();
    };

    function redraw() {
      const rect = stage.getBoundingClientRect();
      ctx.clearRect(0, 0, rect.width, rect.height);
      for (const s of state.strokes) drawStroke(s);
      if (state.drawing) drawStroke(state.drawing);
    }

    function drawStroke(s) {
      const pts = s.points ?? [];
      if (!pts.length) return;
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.tool === 'highlighter' ? Math.max(8, s.width * 3) : s.width;
      ctx.globalAlpha = s.tool === 'highlighter' ? 0.35 : 1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.stroke();
      ctx.restore();
    }

    const save = () => {
      state.dirty = true;
      clearTimeout(state.timer);
      state.timer = setTimeout(async () => {
        if (!state.dirty) return;
        state.dirty = false;
        await textbook.saveStrokes(state.file.id, state.strokes).catch(() => {});
      }, 500);
    };

    const ptOf = (e) => {
      const rect = stage.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    const setAnnotating = (on) => {
      state.annotating = on;
      overlay.style.pointerEvents = on || f.kind === 'image' ? 'auto' : 'none';
      overlay.style.cursor = on ? 'crosshair' : 'default';
    };
    setAnnotating(f.kind === 'image');

    overlay.addEventListener('pointerdown', (e) => {
      overlay.setPointerCapture(e.pointerId);
      const p = ptOf(e);
      if (state.tool === 'eraser') {
        state.erasing = true;
        eraseAt(p);
        redraw(); save();
        return;
      }
      state.drawing = { tool: state.tool, color: state.color, width: state.width, points: [p] };
      redraw();
    });

    overlay.addEventListener('pointermove', (e) => {
      if (state.erasing) { eraseAt(ptOf(e)); redraw(); save(); return; }
      if (!state.drawing) return;
      state.drawing.points.push(ptOf(e));
      redraw();
    });

    const finish = () => {
      if (state.erasing) { state.erasing = false; return; }
      if (!state.drawing) return;
      const s = board.normalizeStroke(state.drawing);
      state.drawing = null;
      if (s.points.length) { state.strokes.push(s); save(); }
      redraw();
    };
    overlay.addEventListener('pointerup', finish);
    overlay.addEventListener('pointercancel', finish);

    function eraseAt(p) {
      state.strokes = state.strokes.filter((s) => !board.hitStroke(s, p, 18));
    }

    viewer.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', () => {
      state.tool = b.dataset.tool;
      viewer.querySelectorAll('[data-tool]').forEach((x) => x.style.background = '');
      b.style.background = 'var(--brand-soft)';
    }));
    viewer.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => { state.color = b.dataset.color; }));
    viewer.querySelector('[data-brush]').addEventListener('input', (e) => { state.width = Number(e.target.value); });
    viewer.querySelector('[data-annotate]').addEventListener('change', (e) => {
      setAnnotating(e.target.checked);
      if (state.file.kind !== 'image') toast(e.target.checked ? '现在可以在上面写；取消勾选可以翻页' : '批注关闭，可以正常翻页');
    });
    viewer.querySelector('[data-undo]').addEventListener('click', () => { state.strokes.pop(); redraw(); save(); });
    viewer.querySelector('[data-clear]').addEventListener('click', async () => {
      if (!(await confirmAction('清空这个文件的批注？', { title: '清空批注', okText: '清空' }))) return;
      state.strokes = [];
      redraw();
      await textbook.clearStrokes(state.file.id);
    });
    viewer.querySelector('[data-tool="pen"]').style.background = 'var(--brand-soft)';

    if (tbResizeHandler) window.removeEventListener('resize', tbResizeHandler);
    tbResizeHandler = fitCanvas;
    window.addEventListener('resize', tbResizeHandler);
    fitCanvas();
    setTimeout(fitCanvas, 120);
  }

  async function renderContent(stage, f) {
    const src = textbook.urlOf(f);
    if (f.kind === 'image') {
      stage.innerHTML = `<img src="${esc(src)}" alt="${esc(f.name)}" style="display:block;width:100%;height:auto">`;
      return;
    }
    if (f.kind === 'pdf') {
      stage.innerHTML = `<embed type="application/pdf" src="${esc(src)}" style="display:block;width:100%;height:min(78vh,900px)">`;
      return;
    }
    if (f.kind === 'docx') {
      try {
        const text = await textbook.docxText(f);
        stage.innerHTML = textPage(text);
      } catch (err) {
        stage.innerHTML = fallback(humanError(err));
      }
      return;
    }
    if (f.kind === 'pptx') {
      try {
        const slides = await textbook.pptxTextAsync(f);
        const body = slides.map((s) => `<div style="margin-bottom:26px">
          <div style="color:var(--ink-3);font-size:var(--f-xs);margin-bottom:6px">第 ${s.slide} 页</div>
          ${s.texts.length ? s.texts.map((t) => `<div style="line-height:1.8">${esc(t)}</div>`).join('') : '<div style="color:var(--ink-3)">（这一页没有文字，可能是图片）</div>'}
        </div>`).join('');
        stage.innerHTML = `<div style="height:min(78vh,900px);overflow:auto;padding:24px;font-size:16px">${body}</div>`;
      } catch (err) {
        stage.innerHTML = fallback(humanError(err));
      }
      return;
    }
    stage.innerHTML = fallback('这个格式还打不开，请另存为 PDF 或图片再传');
  }

  function textPage(text) {
    return `<div style="height:min(78vh,900px);overflow:auto;padding:28px;font-size:16px;line-height:2;white-space:pre-wrap">${esc(text)}</div>`;
  }

  function fallback(msg) {
    const href = state.file ? textbook.urlOf(state.file) : '#';
    return `<div style="padding:40px;text-align:center;color:var(--ink-2)">
      <p style="margin:0 0 8px">${esc(msg)}</p>
      <a class="btn" href="${esc(href || '#')}" download="${esc(state.file?.name ?? 'file')}">下载原文件</a>
    </div>`;
  }

  function closeViewer() {
    state.file = null;
    state.strokes = [];
    paintShelf();
  }

  function readAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(fr.result);
      fr.onerror = () => reject(new Error('读文件失败'));
      fr.readAsDataURL(file);
    });
  }

  await paintShelf();
}
