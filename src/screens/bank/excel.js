// 「从 Excel 导入题库」弹窗：选文件 → 选表/编码/列 → 预览 → 导入
import * as importer from '../../modules/importer/index.js';
import * as proof from '../../modules/proof/index.js';
import { toastError } from '../../ui/action.js';
import {
  parseCsv, parseWorkbook, decodeBytes, mapColumns, rowsToQuestions,
} from '../../modules/importer/xlsx.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';

const FIELD_LABEL = {
  no: '题号', stem: '题干（必填）', a: 'A', b: 'B', c: 'C', d: 'D', e: 'E',
  answer: '答案', solution: '解析', concept: '知识点', chapter: '章节',
  difficulty: '难度', type: '题型', score: '分值', source: '来源',
};
const FIELDS = Object.keys(FIELD_LABEL);

/**
 * 打开导入弹窗。
 * @param {{ onDone?: () => void }} opts
 */
export function openExcelImport({ onDone } = {}) {
  const state = {
    fileName: '', raw: null, isCsv: false, workbook: null, sheets: [],
    sheetName: '', rows: [], mapping: {}, skipHeader: -1, encoding: 'utf-8',
    lastImport: null,   // { ids, created } 本次导入的草稿，供「撤销本次导入」用
    lastReport: null,   // { created, answers, parsed, chapterMatched, chapterUnmatched } 最近一次导入报告
  };

  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(900px,96vw);max-height:90vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:8px">
      <b style="font-size:var(--f-lg)">从 Excel / CSV 导入题库</b>
      <span class="spacer"></span>
      <button class="btn" data-close>关闭</button>
    </div>
    <p class="hint" style="margin:0 0 10px">
      这一步<b>不用识别、不花钱</b>：表格里怎么写的，就怎么进题库。<br>
      自动认不出列名也没关系，下面可以<b>手动指列</b>。
    </p>
    <div class="row" style="gap:8px;margin-bottom:10px;flex-wrap:wrap">
      <input type="file" accept=".xlsx,.xls,.csv,.txt,.tsv" data-file>
      <button class="btn" data-download-template>下载表格模板（CSV）</button>
    </div>
    <div data-controls></div>
    <div data-out></div>
  </div>`;
  document.body.appendChild(mask);

  const out = mask.querySelector('[data-out]');
  const controls = mask.querySelector('[data-controls]');
  mask.querySelector('[data-close]').addEventListener('click', () => mask.remove());
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });

  mask.querySelector('[data-download-template]').addEventListener('click', () => {
    const csv = [
      '题号,题干,A,B,C,D,答案,解析,知识点,难度',
      '1,"已知集合 A={1,2}，B={2,3}，则 A∩B=","{2}","{1}","{3}","{1,2}",A,"取公共元素","集合",易',
      '2,"函数 f(x)=x^2 的单调递增区间是","(-∞,0)","(0,+∞)","[0,+∞)","R",B,"对称轴右边递增","函数",中',
      '3,"求 sin30° 的值","","","","",,"先化成特殊角","三角函数",易',
    ].join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '提库-题库导入模板.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  });

  function prepareRows(auto = true) {
    if (!state.rows.length) return;
    if (auto) {
      const m = mapColumns(state.rows);
      state.mapping = m.mapping;
      state.skipHeader = m.headerRow >= 0 ? m.headerRow : -1;
    }
  }

  function columnOptions(selected) {
    const first = state.rows[0] ?? [];
    return `<option value="">（不用）</option>${first.map((cell, i) =>
      `<option value="${i}" ${Number(selected) === i ? 'selected' : ''}>第${i + 1}列：${esc(String(cell ?? '').slice(0, 14))}</option>`).join('')}`;
  }

  function render() {
    const hasFile = !!state.fileName;
    controls.innerHTML = hasFile ? `
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:8px">
        ${state.isCsv ? `<label class="row" style="gap:5px;font-size:var(--f-sm)">CSV 编码
          <select data-encoding style="padding:5px 8px;border:1px solid var(--line);border-radius:7px;font:inherit">
            <option value="utf-8" ${state.encoding === 'utf-8' ? 'selected' : ''}>UTF-8（默认）</option>
            <option value="gbk" ${state.encoding === 'gbk' ? 'selected' : ''}>GBK（中文 Excel 常见）</option>
            <option value="gb18030" ${state.encoding === 'gb18030' ? 'selected' : ''}>GB18030</option>
          </select></label>` : ''}
        ${state.sheets.length > 1 ? `<label class="row" style="gap:5px;font-size:var(--f-sm)">工作表
          <select data-sheet style="padding:5px 8px;border:1px solid var(--line);border-radius:7px;font:inherit">
            ${state.sheets.map((s) => `<option value="${esc(s.name)}" ${s.name === state.sheetName ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select></label>` : ''}
        <label class="row" style="gap:5px;font-size:var(--f-sm)"><input type="checkbox" data-header ${state.skipHeader >= 0 ? 'checked' : ''}> 第一行是表头</label>
        <span class="badge">${esc(state.fileName)}</span>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px 10px;padding:10px;background:var(--line-soft);border-radius:10px;margin-bottom:10px">
        ${FIELDS.map((f) => `<label style="font-size:var(--f-xs);min-width:0">${FIELD_LABEL[f]}
          <select data-map="${f}" style="width:100%;padding:4px 6px;border:1px solid var(--line);border-radius:6px;font:inherit;font-size:var(--f-xs);background:#fff">${columnOptions(state.mapping[f])}</select>
        </label>`).join('')}
      </div>` : '';

    if (!hasFile) { out.innerHTML = ''; return; }
    const questions = rowsToQuestions(state.rows, state.mapping, { skipHeader: state.skipHeader });
    const missing = state.mapping.stem == null;
    const noAnswer = questions.filter((q) => !q.answer).length;
    // 查重：题干完全相同的算重复，导入前提示（不拦截，交老师判断）
    const seen = new Map();
    const dupStems = [];
    for (const q of questions) {
      const k = String(q.stem ?? '').trim();
      if (!k) continue;
      if (seen.has(k)) dupStems.push(k.slice(0, 24));
      else seen.set(k, 1);
    }
    out.innerHTML = `
      <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <span class="badge ${questions.length ? 'ok' : 'warn'}"><span class="dot ${questions.length ? 'ok' : 'warn'}"></span>读到 ${questions.length} 题</span>
        <span class="badge ${noAnswer ? 'warn' : ''}">缺答案 ${noAnswer} 道</span>
        ${dupStems.length ? `<span class="badge warn" title="${esc(dupStems.slice(0, 6).join(' / '))}">疑似重复 ${dupStems.length} 道</span>` : ''}
        ${missing ? '<span class="badge bad">还没选“题干”列</span>' : ''}
        ${state.isCsv && state.rows.some((r) => r.some((x) => String(x).includes('\uFFFD'))) ? '<span class="badge warn">有乱码：试一下 GBK 编码</span>' : ''}
      </div>
      ${dupStems.length ? `<p class="hint" style="margin:0 0 8px;color:#8a6100">有 ${dupStems.length} 道题题干重复：${esc(dupStems.slice(0, 4).join('、'))}${dupStems.length > 4 ? '…' : ''}。重复的不拦你导入，但建议先看一眼。</p>` : ''}
      <table>
        <thead><tr><th style="width:60px">题号</th><th>题干</th><th style="width:70px">选项</th><th style="width:70px">答案</th><th style="width:80px">知识点</th></tr></thead>
        <tbody>
        ${questions.slice(0, 8).map((q) => `<tr>
          <td class="mono">${esc(String(q.no ?? ''))}</td>
          <td style="white-space:normal">${esc(String(q.stem).slice(0, 80))}</td>
          <td>${(q.options ?? []).length}</td>
          <td class="mono">${esc(q.answer || '—')}</td>
          <td>${esc((q.tags ?? []).join('、') || '—')}</td>
        </tr>`).join('')}
        </tbody>
      </table>
      <p class="hint" style="margin:8px 0 0">上面是前 8 行预览（列映射对了再往下走）。列映射错了回到上面「手动指列」改。</p>
      <div class="row" style="margin-top:12px;gap:8px;flex-wrap:wrap">
        <button class="btn" data-trial ${questions.length ? '' : 'disabled'}>试导 5 条（不写题库）</button>
        <button class="btn btn-primary" data-do-import ${questions.length && !missing ? '' : 'disabled'}>正式导入这 ${questions.length} 道题</button>
        ${state.lastImport ? `<button class="btn" data-undo-import>撤销上次导入（${state.lastImport.created} 条）</button>` : ''}
        <span class="hint">导入后进「校对」确认，才入库</span>
      </div>
      <div data-trial-out></div>
      <div data-report>${state.lastReport ? reportHtml(state.lastReport) : ''}</div>`;
    bindInside();
  }

  function reportHtml(r) {
    return `<div class="card" style="margin:10px 0 0;padding:10px 12px;background:var(--ok-soft);border-color:#bfe3c8">
      <b style="font-size:var(--f-sm);color:var(--ok)">✓ 导入完成 · 报告</b>
      <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
        <span class="badge ok">新增草稿 ${r.created}</span>
        <span class="badge">带回答案 ${r.answers}</span>
        <span class="badge">读到 ${r.parsed} 道</span>
        ${r.chapterMatched ? `<span class="badge ok">章节对上 ${r.chapterMatched}</span>` : ''}
        ${r.chapterUnmatched ? `<span class="badge warn">章节没对上 ${r.chapterUnmatched}</span>` : ''}
      </div>
      <p class="hint" style="margin:8px 0 0">这些都进了「待校对」，逐条确认才入库。导错了可点上方「撤销上次导入」。</p>
      <div class="row" style="margin-top:8px;gap:8px"><button class="btn" data-report-go-proof>去「校对」确认</button><button class="btn" data-report-close>完成</button></div>
    </div>`;
  }

  function bindInside() {
    controls.querySelector('[data-encoding]')?.addEventListener('change', async (e) => {
      state.encoding = e.target.value;
      await loadCsv();
      render();
    });
    controls.querySelector('[data-sheet]')?.addEventListener('change', (e) => {
      state.sheetName = e.target.value;
      state.rows = state.sheets.find((s) => s.name === state.sheetName)?.rows ?? [];
      prepareRows(true);
      render();
    });
    controls.querySelector('[data-header]')?.addEventListener('change', (e) => {
      state.skipHeader = e.target.checked ? 0 : -1;
      render();
    });
    controls.querySelectorAll('[data-map]').forEach((sel) => sel.addEventListener('change', (e) => {
      const key = sel.dataset.map;
      state.mapping[key] = e.target.value === '' ? null : Number(e.target.value);
      render();
    }));
    // 试导 5 条：只展示前 5 条会生成什么，绝不写库
    out.querySelector('[data-trial]')?.addEventListener('click', () => {
      const questions = rowsToQuestions(state.rows, state.mapping, { skipHeader: state.skipHeader });
      const five = questions.slice(0, 5);
      const tOut = out.querySelector('[data-trial-out]');
      if (!tOut) return;
      tOut.innerHTML = `<div class="card" style="margin:10px 0 0;padding:10px 12px;background:var(--brand-soft);border-color:#c7dbff">
        <b style="font-size:var(--f-sm)">试导结果 · 前 ${five.length} 条（仅预览，没写题库）</b>
        <table style="margin-top:8px"><thead><tr><th style="width:50px">题号</th><th>题干</th><th style="width:60px">答案</th></tr></thead><tbody>
        ${five.map((q) => `<tr><td class="mono">${esc(String(q.no ?? ''))}</td><td>${esc(String(q.stem).slice(0, 56))}</td><td class="mono">${esc(q.answer || '—')}</td></tr>`).join('')}
        </tbody></table>
        <p class="hint" style="margin:8px 0 0">这 5 条只是看列映射对不对，不计入题库。确认没问题再点「正式导入」。</p>
      </div>`;
    });

    out.querySelector('[data-do-import]')?.addEventListener('click', async () => {
      const btn = out.querySelector('[data-do-import]');
      btn.disabled = true;
      btn.textContent = '导入中…';
      try {
        const r = await importer.importSheet(state.raw, {
          fileName: state.fileName,
          sheetName: state.sheetName,
          mapping: state.mapping,
          encoding: state.encoding,
          skipHeader: state.skipHeader,
        });
        state.lastImport = { ids: r.createdIds ?? [], created: r.created };
        state.lastReport = {
          created: r.created, answers: r.answers, parsed: r.parsed,
          chapterMatched: r.chapterMatched, chapterUnmatched: r.chapterUnmatched,
        };
        render();
        onDone?.();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = '重试';
        toastError(err, 6000);
      }
    });

    // 报告区按钮
    out.querySelector('[data-report-go-proof]')?.addEventListener('click', () => {
      mask.remove();
      import('../../modules/shell/index.js').then((m) => m.goScreen('proof'));
    });
    out.querySelector('[data-report-close]')?.addEventListener('click', () => { mask.remove(); onDone?.(); });

    out.querySelector('[data-undo-import]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      const ids = state.lastImport?.ids ?? [];
      if (!ids.length) { toast('没有可撤销的导入'); return; }
      btn.disabled = true; btn.textContent = '撤销中…';
      try {
        const res = await proof.removeDrafts(ids);
        state.lastImport = null;
        state.lastReport = null;
        toast(`已撤销 ${res.removed} 条草稿`, 5000);
        render();
        onDone?.();
      } catch (err) {
        btn.disabled = false; btn.textContent = '撤销上次导入';
        toastError(err, 5000);
      }
    });
  }

  async function loadCsv() {
    if (!state.raw) return;
    const text = decodeBytes(state.raw, state.encoding);
    state.rows = parseCsv(text);
    prepareRows(true);
  }

  mask.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    state.fileName = file.name;
    state.raw = new Uint8Array(await file.arrayBuffer());
    state.isCsv = /\.(csv|txt|tsv)$/i.test(file.name);
    state.workbook = null;
    state.sheets = [];
    state.sheetName = '';
    state.lastImport = null;
    state.lastReport = null;
    out.innerHTML = '<span class="badge">读取中…</span>';
    try {
      if (state.isCsv) {
        await loadCsv();
      } else {
        const wb = await parseWorkbook(state.raw);
        state.workbook = wb;
        state.sheets = wb.sheets;
        state.sheetName = wb.sheets[0]?.name ?? '';
        state.rows = wb.sheets[0]?.rows ?? [];
        prepareRows(true);
      }
      render();
    } catch (err) {
      out.innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(err))}</span>`;
    }
  });
}
