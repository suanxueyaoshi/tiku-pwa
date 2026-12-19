// 组卷详情的子面板：卷头与排版、双向细目表、版本历史、答题卡导出/打印。
// 不碰主文件 state；openDetail 通过 { openDetail } 回调传进来。
import * as compose from '../../modules/compose/index.js';
import { confirmAction, toastError } from '../../ui/action.js';
import { humanError } from '../../ui/errors.js';
import { toast } from '../../modules/shell/index.js';
import { esc, downloadText } from '../../ui/util.js';

/** 卷头与排版：渲染并设置学校/年级/密封线/纸张等。 */
export async function paintHeaderSettings(host, pid, { openDetail } = {}) {
  const cur = await compose.get(pid);
  const h = cur.header ?? {};
  const l = cur.layout ?? {};
  const field = (label, key, type = 'text', extra = '') => `
    <label class="field">
      <span>${label}</span>
      <input data-h="${key}" type="${type}" value="${esc(h[key] ?? '')}" ${extra}
        style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
    </label>`;
  const num = (label, key, min, max, step = 1) => `
    <label class="field">
      <span>${label}</span>
      <input data-l="${key}" type="number" min="${min}" max="${max}" step="${step}" value="${l[key] ?? ''}"
        style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
    </label>`;

  host.innerHTML = `
    <h2 style="margin:0 0 8px">卷头与排版</h2>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px">
      ${field('学校', 'school')}
      ${field('年级', 'grade')}
      ${field('班级', 'className')}
      ${field('科目', 'subject')}
      ${field('考试名称', 'examName')}
      ${field('时间（分钟）', 'duration', 'number')}
      ${field('满分', 'totalScore', 'number')}
      ${num('字号（磅）', 'fontSize', 8, 16, 0.5)}
      ${num('行距（倍）', 'lineHeight', 1.2, 2.5, 0.1)}
      ${num('每题留白行数', 'answerSpace', 0, 12)}
      ${field('水印文字（防外传）', 'watermark')}
      <label class="field">
        <span>纸张</span>
        <select data-l="paper" style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
          <option value="A4" ${(l.paper ?? 'A4') === 'A4' ? 'selected' : ''}>A4（210 × 297 mm）</option>
          <option value="A3" ${l.paper === 'A3' ? 'selected' : ''}>A3（297 × 420 mm）</option>
        </select>
      </label>
      <label class="field">
        <span>方向</span>
        <select data-l="orientation" style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
          <option value="portrait" ${(l.orientation ?? 'portrait') === 'portrait' ? 'selected' : ''}>竖版</option>
          <option value="landscape" ${l.orientation === 'landscape' ? 'selected' : ''}>横版</option>
        </select>
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:var(--f-sm);margin-top:20px">
        <input type="checkbox" data-l="columns2" ${Number(l.columns) === 2 ? 'checked' : ''}> 双栏排版
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:var(--f-sm);margin-top:20px">
        <input type="checkbox" data-h="sealLine" ${h.sealLine ? 'checked' : ''}> 试卷有密封线
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:var(--f-sm);margin-top:20px">
        <input type="checkbox" data-h="sheetSeal" ${h.sheetSeal !== false ? 'checked' : ''}> 答题卡有密封线
      </label>
      <label class="field">
        <span>离纸边多远（毫米，预览里也能直接拖）</span>
        <input data-h="sealOffset" type="number" min="0" max="40" step="1" value="${Number(h.sealOffset ?? 6)}"
          style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
      </label>
      <label class="field">
        <span>密封线上印什么字</span>
        <input data-h="sealText" value="${esc(h.sealText ?? '密封线内不要答题')}"
          style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
      </label>
      <label class="field">
        <span>密封线位置</span>
        <select data-h="sealSide" style="padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
          <option value="left" ${(h.sealSide ?? 'left') === 'left' ? 'selected' : ''}>左边</option>
          <option value="right" ${h.sealSide === 'right' ? 'selected' : ''}>右边</option>
        </select>
      </label>
    </div>
    <div style="margin-top:10px;color:var(--ink-3);font-size:var(--f-xs)">
      「姓名/班级/考号」这一行在下面单独改：
      <input data-h="byline" value="${esc(h.byline ?? '')}" style="margin-top:6px;width:100%;padding:7px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">
    </div>`;

  const save = async () => {
    const hp = {};
    const lp = {};
    host.querySelectorAll('[data-h]').forEach((el2) => {
      const k = el2.dataset.h;
      hp[k] = el2.type === 'checkbox' ? el2.checked : el2.value;
    });
    host.querySelectorAll('[data-l]').forEach((el2) => {
      const k = el2.dataset.l;
      if (k === 'columns2') lp.columns = el2.checked ? 2 : 1;
      else if (k === 'paper' || k === 'orientation') lp[k] = el2.value;
      else lp[k] = Number(el2.value);
    });
    await compose.setHeader(pid, hp).catch(() => {});
    await compose.setLayout(pid, lp).catch(() => {});
    await openDetail?.(pid);
    host.hidden = false;
    await paintHeaderSettings(host, pid, { openDetail });
  };
  host.querySelectorAll('[data-h],[data-l]').forEach((el2) => {
    el2.addEventListener('change', save);
  });
}

/** 双向细目表：按知识点/难度统计。 */
export async function mountSpecSheet(host, paperId) {
  host.hidden = !host.hidden;
  if (host.hidden) return;
  host.innerHTML = '<span class="badge">统计中…</span>';
  const spec = await compose.specSheet(paperId).catch((e) => { host.innerHTML = `<p style="color:var(--bad);margin:0">${esc(humanError(e))}</p>`; return null; });
  if (!spec) return;
  const d = spec.byDifficulty;
  const pct = (n) => Math.round((n / Math.max(1, spec.totalScore)) * 100);
  host.innerHTML = `
    <h2 style="margin:0 0 8px">双向细目表</h2>
    <div class="row" style="gap:10px;flex-wrap:wrap;margin-bottom:10px;font-size:var(--f-sm)">
      <span class="badge">总分 ${spec.totalScore}</span>
      <span>易 ${d.easy.n} 题 / ${d.easy.score} 分（${pct(d.easy.score)}%）</span>
      <span>中 ${d.medium.n} 题 / ${d.medium.score} 分（${pct(d.medium.score)}%）</span>
      <span>难 ${d.hard.n} 题 / ${d.hard.score} 分（${pct(d.hard.score)}%）</span>
    </div>
    ${spec.rows.length ? `
    <table>
      <thead><tr><th>知识点</th><th>难度</th><th style="width:70px">题数</th><th style="width:80px">分值</th><th style="width:160px">占比</th></tr></thead>
      <tbody>${spec.rows.map((r) => `<tr>
        <td>${esc(r.name)}</td>
        <td>${r.difficulty === 'easy' ? '易' : r.difficulty === 'hard' ? '难' : '中'}</td>
        <td class="mono">${r.n}</td>
        <td class="mono">${r.score}</td>
        <td><span style="display:inline-block;height:8px;border-radius:4px;background:var(--brand);width:${Math.max(6, pct(r.score) * 1.6)}px"></span> ${pct(r.score)}%</td>
      </tr>`).join('')}</tbody>
    </table>` : '<p style="color:var(--ink-3);margin:0">这张卷子的题还没标知识点。去题库给题目标上，这里才能统计。</p>'}`;
}

/** 版本历史：弹出历史列表并支持恢复到某存档。 */
export async function openVersionsModal(paperId, { openDetail } = {}) {
  const list = await compose.listVersions(paperId).catch(() => []);
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(680px,94vw);max-height:82vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:10px"><b>版本历史</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
    ${list.length ? `<table><thead><tr><th>时间</th><th>说明</th><th>题数</th><th>总分</th><th>操作</th></tr></thead><tbody>
      ${list.map((v) => `<tr>
        <td class="mono">${new Date(v.at).toLocaleString('zh-CN')}</td>
        <td>${esc(v.note || '（未命名）')}</td>
        <td class="mono">${v.count}</td>
        <td class="mono">${v.totalScore}</td>
        <td><button class="btn" data-restore-v="${esc(v.id)}">恢复这一版</button></td>
      </tr>`).join('')}
    </tbody></table>` : '<p style="color:var(--ink-3);margin:0">还没有存档。点「存档」保存当前版本。</p>'}
  </div>`;
  document.body.appendChild(mask);
  mask.querySelector('[data-close]').addEventListener('click', () => mask.remove());
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
  mask.querySelectorAll('[data-restore-v]').forEach((b) => b.addEventListener('click', async () => {
    if (!(await confirmAction('恢复到这个存档？当前未存档的改动会丢。', { title: '恢复存档', okText: '恢复' }))) return;
    await compose.restoreVersion(paperId, b.dataset.restoreV);
    mask.remove();
    await openDetail?.(paperId);
    toast('已恢复');
  }));
}

/**
 * 答题卡：导出 / 打印 / 试卷+答题卡。
 * 样式（普通表格 / 标准题卡 / 选择密集型）由页面上的下拉决定，通过 styleOf 传进来。
 */
export function mountAnswerSheet(box, paperId, opts = {}) {
  const styleOf = opts.styleOf ?? (() => 'table');
  const style = () => (typeof styleOf === 'function' ? styleOf() : 'table');

  box.querySelector('[data-sheet]').addEventListener('click', async () => {
    try {
      const r = await compose.exportAnswerSheet(paperId, { style: style() });
      downloadText(r.text, r.fileName);
      toast(`已导出：${r.fileName}`);
    } catch (err) { toastError(err); }
  });
  box.querySelector('[data-sheet-print]').addEventListener('click', async () => {
    try {
      const r = await compose.exportAnswerSheet(paperId, { style: style() });
      const w = window.open('', '_blank');
      if (!w) { toast('浏览器拦住了新窗口；请允许弹窗，或先点「导出答题卡」'); return; }
      w.document.write(r.text);
      w.document.close();
      setTimeout(() => { w.focus(); w.print(); }, 400);
    } catch (err) { toastError(err); }
  });
  box.querySelector('[data-bundle-print]').addEventListener('click', async () => {
    try {
      const r = await compose.exportBundle(paperId, { style: style() });
      const w = window.open('', '_blank');
      if (!w) { toast('浏览器拦住了新窗口；请允许弹窗，或先点「导出答题卡」'); return; }
      w.document.write(r.text);
      w.document.close();
      setTimeout(() => { w.focus(); w.print(); }, 400);
    } catch (err) { toastError(err); }
  });
}
