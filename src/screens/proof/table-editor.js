// 表格人工编辑器：改字、加删行列、合并/拆分单元格；保存到草稿的 tables。
import { esc } from '../../ui/util.js';

function clone(t) {
  return {
    rows: (t.rows ?? []).map((r) => r.map((c) => String(c ?? ''))),
    spans: (t.spans ?? []).map((r) => (r ?? []).map((s) => ({ colspan: 1, rowspan: 1, skip: false, ...(s ?? {}) }))),
    cellImages: (t.cellImages ?? []).map((r) => (r ?? []).map((x) => x ?? [])),
    cellLatex: (t.cellLatex ?? []).map((r) => (r ?? []).map((x) => x ?? '')),
    colWidths: [...(t.colWidths ?? [])],
    cellStyles: (t.cellStyles ?? []).map((r) => (r ?? []).map((s) => ({ bg: '', align: 'center', ...(s ?? {}) }))),
    headerRows: Number(t.headerRows) || 0,
  };
}

function ensure(t) {
  const cols = Math.max(1, ...(t.rows ?? []).map((r) => r.length));
  if (!t.rows?.length) t.rows = [Array(cols).fill('')];
  t.rows = t.rows.map((r) => { const a = r.slice(); while (a.length < cols) a.push(''); return a; });
  t.spans = t.rows.map((r, ri) => r.map((_, ci) => ({ colspan: 1, rowspan: 1, skip: false, ...(t.spans?.[ri]?.[ci] ?? {}) })));
  t.colWidths = Array.from({ length: cols }, (_, i) => Number(t.colWidths?.[i]) || 100 / cols);
  t.cellStyles = t.rows.map((r, ri) => r.map((_, ci) => ({ bg: '', align: 'center', ...(t.cellStyles?.[ri]?.[ci] ?? {}) })));
  return t;
}

function cellAt(t, r, c) { return t.spans?.[r]?.[c] ?? { colspan: 1, rowspan: 1, skip: false }; }

export function openTableEditor({ tables = [], onSave } = {}) {
  if (!tables.length) return;
  const list = tables.map(clone).map(ensure);
  let active = 0;
  let selected = new Set();
  let activeCell = null;
  let selectMode = false;
  const back = document.createElement('div');
  back.className = 'modal-back';
  const root = document.createElement('div');
  root.className = 'modal';
  root.style.cssText = 'width:min(1100px,96vw);max-height:94vh;overflow:auto';
  back.appendChild(root);
  document.body.appendChild(back);

  const close = () => back.remove();
  const key = (r, c) => `${r},${c}`;

  function render() {
    const t = list[active];
    ensure(t);
    const cols = t.rows[0].length;
    root.innerHTML = `<div class="row" style="margin-bottom:8px"><b>表格编辑</b><span class="badge">${t.rows.length} 行 × ${cols} 列</span><span class="spacer"></span><button class="btn" data-x>取消</button><button class="btn btn-primary" data-save>保存表格</button></div>
      ${list.length > 1 ? `<div class="row" style="gap:6px;margin-bottom:6px">${list.map((x, i) => `<button class="btn btn-xs" data-tab="${i}" aria-pressed="${i === active}">表 ${i + 1}</button>`).join('')}</div>` : ''}
      <p class="hint" style="margin:0 0 8px">点单元格改字；按住 Ctrl（Mac 用 ⌘）点多个格再合并；合并后点「拆分」还原。</p>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
        <button class="btn btn-xs" data-add-row>+ 行</button><button class="btn btn-xs" data-add-col>+ 列</button>
        <button class="btn btn-xs" data-del-row>删行</button><button class="btn btn-xs" data-del-col>删列</button>
        <button class="btn btn-xs" data-select-mode>${selectMode ? '退出选择' : '选择格子'}</button><button class="btn btn-xs" data-merge>合并选中</button><button class="btn btn-xs" data-split>拆分选中</button>
        <span class="hint">底色</span>
        <button class="btn btn-xs" data-bg="" title="无底色">无</button>
        <button class="btn btn-xs" data-bg="#fff7ed" style="background:#fff7ed">橙</button>
        <button class="btn btn-xs" data-bg="#eff6ff" style="background:#eff6ff">蓝</button>
        <button class="btn btn-xs" data-bg="#f0fdf4" style="background:#f0fdf4">绿</button>
        <button class="btn btn-xs" data-bg="#fee2e2" style="background:#fee2e2">红</button>
        <span class="hint">对齐</span>
        <button class="btn btn-xs" data-align="left">左</button>
        <button class="btn btn-xs" data-align="center">中</button>
        <button class="btn btn-xs" data-align="right">右</button>
        <span class="spacer"></span><span class="hint" data-sel-info></span>
      </div>
      <div style="overflow:auto"><table class="table-editor" style="border-collapse:collapse;width:100%;table-layout:fixed"><colgroup>${t.colWidths.map((w) => `<col style="width:${Number(w) || 100 / cols}%">`).join('')}</colgroup><thead><tr>${t.colWidths.map((w, i) => `<th style="border:1px solid var(--line);background:var(--line-soft);padding:2px;font-size:10px;color:var(--ink-3)">${i + 1}${i < t.colWidths.length - 1 ? `<span data-col-grip="${i}" title="拖动改列宽" style="cursor:col-resize;display:inline-block;margin-left:6px;color:var(--brand)">↔</span>` : ''}</th>`).join('')}</tr></thead><tbody>${t.rows.map((row, ri) => `<tr>${row.map((cell, ci) => {
        const s = cellAt(t, ri, ci);
        if (s.skip) return '';
        const st = t.cellStyles?.[ri]?.[ci] ?? {};
        const bg = st.bg ? `background:${st.bg};` : '';
        const align = st.align === 'left' || st.align === 'right' ? st.align : 'center';
        return `<td contenteditable="${selectMode ? 'false' : 'true'}" data-cell="${ri},${ci}" colspan="${s.colspan > 1 ? s.colspan : 1}" rowspan="${s.rowspan > 1 ? s.rowspan : 1}" class="${selected.has(key(ri, ci)) ? 'sel' : ''}" style="border:1px solid var(--line);padding:7px 9px;min-width:60px;text-align:${align};vertical-align:middle;${bg}">${esc(cell)}</td>`;
      }).join('')}</tr>`).join('')}</tbody></table></div>`;
    root.querySelectorAll('[data-cell]').forEach((td) => {
      td.addEventListener('click', (e) => {
        const [r, c] = td.dataset.cell.split(',').map(Number);
        activeCell = key(r, c);
        if (selectMode || e.ctrlKey || e.metaKey) {
          e.preventDefault();
          const k = key(r, c);
          if (selected.has(k)) selected.delete(k); else selected.add(k);
          render();
        }
      });
      td.addEventListener('input', () => {
        const [r, c] = td.dataset.cell.split(',').map(Number);
        list[active].rows[r][c] = td.textContent;
      });
    });
    root.querySelector('[data-select-mode]')?.addEventListener('click', () => { selectMode = !selectMode; selected = new Set(); render(); });
    root.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => { active = Number(b.dataset.tab); selected = new Set(); render(); }));
    root.querySelector('[data-sel-info]').textContent = selected.size ? `已选 ${selected.size} 格` : '';
    root.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', close));
    root.querySelector('[data-save]').addEventListener('click', async () => {
      try {
        await onSave?.(list);
        close();
      } catch { /* 调用方提示 */ }
    });
    root.querySelector('[data-add-row]').addEventListener('click', () => {
      const t2 = list[active]; const cols2 = t2.rows[0].length;
      t2.rows.push(Array(cols2).fill('')); t2.spans.push(Array(cols2).fill(null).map(() => ({ colspan: 1, rowspan: 1, skip: false })));
      selected = new Set(); render();
    });
    root.querySelector('[data-add-col]').addEventListener('click', () => {
      const t2 = list[active];
      t2.rows.forEach((r) => r.push('')); t2.spans.forEach((r) => r.push({ colspan: 1, rowspan: 1, skip: false }));
      selected = new Set(); render();
    });
    root.querySelector('[data-del-row]').addEventListener('click', () => {
      const t2 = list[active]; if (t2.rows.length <= 1) return;
      const at = selected.size ? Number([...selected][0].split(',')[0]) : t2.rows.length - 1;
      t2.rows.splice(at, 1); t2.spans.splice(at, 1); selected = new Set(); render();
    });
    root.querySelector('[data-del-col]').addEventListener('click', () => {
      const t2 = list[active]; if (t2.rows[0].length <= 1) return;
      const at = selected.size ? Number([...selected][0].split(',')[1]) : t2.rows[0].length - 1;
      t2.rows.forEach((r) => r.splice(at, 1)); t2.spans.forEach((r) => r.splice(at, 1)); selected = new Set(); render();
    });
    root.querySelector('[data-merge]').addEventListener('click', () => {
      if (selected.size < 2) return;
      const pts = [...selected].map((x) => x.split(',').map(Number));
      const r1 = Math.min(...pts.map((p) => p[0])); const r2 = Math.max(...pts.map((p) => p[0]));
      const c1 = Math.min(...pts.map((p) => p[1])); const c2 = Math.max(...pts.map((p) => p[1]));
      const t2 = list[active];
      const texts = [];
      for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) {
        if (t2.rows[r]?.[c]) texts.push(t2.rows[r][c]);
        t2.rows[r][c] = '';
        t2.spans[r][c] = { colspan: 1, rowspan: 1, skip: true };
      }
      t2.rows[r1][c1] = texts.join(' ');
      t2.spans[r1][c1] = { colspan: c2 - c1 + 1, rowspan: r2 - r1 + 1, skip: false };
      selected = new Set(); render();
    });
    root.querySelector('[data-split]').addEventListener('click', () => {
      const t2 = list[active];
      const at = selected.size ? [...selected][0].split(',').map(Number) : null;
      if (!at) return;
      const [r, c] = at; const s = t2.spans[r]?.[c];
      if (!s || (s.colspan <= 1 && s.rowspan <= 1)) return;
      const cs = s.colspan; const rs = s.rowspan;
      t2.spans[r][c] = { colspan: 1, rowspan: 1, skip: false };
      for (let rr = r; rr < r + rs; rr += 1) for (let cc = c; cc < c + cs; cc += 1) {
        if (rr === r && cc === c) continue;
        t2.spans[rr][cc] = { colspan: 1, rowspan: 1, skip: false };
        t2.rows[rr][cc] = '';
      }
      selected = new Set(); render();
    });

    const applyStyle = (patch) => {
      const t2 = list[active];
      const keys = selected.size ? [...selected] : (activeCell ? [activeCell] : []);
      if (!keys.length) return;
      for (const k of keys) {
        const [r, c] = k.split(',').map(Number);
        if (!t2.cellStyles[r]) t2.cellStyles[r] = [];
        t2.cellStyles[r][c] = { bg: '', align: 'center', ...(t2.cellStyles[r][c] ?? {}), ...patch };
      }
      selected = new Set(); render();
    };
    root.querySelectorAll('[data-bg]').forEach((b) => b.addEventListener('click', () => applyStyle({ bg: b.dataset.bg })));
    root.querySelectorAll('[data-align]').forEach((b) => b.addEventListener('click', () => applyStyle({ align: b.dataset.align })));

    root.querySelectorAll('[data-col-grip]').forEach((grip) => grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const i = Number(grip.dataset.colGrip);
      const t2 = list[active];
      const startX = e.clientX;
      const start = [...t2.colWidths];
      const table = root.querySelector('.table-editor');
      const total = table?.getBoundingClientRect().width || 1;
      const cols = root.querySelectorAll('.table-editor col');
      const heads = root.querySelectorAll('.table-editor thead th');
      const move = (ev) => {
        if (i < 0 || i + 1 >= start.length) return;
        const delta = ((ev.clientX - startX) / total) * 100;
        const a = Math.max(5, start[i] + delta);
        const b = Math.max(5, start[i + 1] - delta);
        if (a + b > 100) return;
        t2.colWidths[i] = a;
        t2.colWidths[i + 1] = b;
        if (cols[i]) cols[i].style.width = `${a}%`;
        if (cols[i + 1]) cols[i + 1].style.width = `${b}%`;
        if (heads[i]) heads[i].style.width = `${a}%`;
        if (heads[i + 1]) heads[i + 1].style.width = `${b}%`;
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        render();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up, { once: true });
    }));
  }
  render();
}
