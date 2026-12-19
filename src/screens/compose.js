// 组卷：从选题篮生成 → 调顺序/分值 → 导出 Word
import { askPrompt } from '../ui/ask.js';
import { confirmAction, toastError } from '../ui/action.js';
import { humanError } from '../ui/errors.js';
import * as compose from '../modules/compose/index.js';
import * as bank from '../modules/bank/index.js';
import * as concept from '../modules/concept/index.js';
import * as renderMod from '../modules/render/index.js';
import { listTemplates } from '../modules/compose/templates.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { subjectOptionsHtml, ALL_SUBJECTS } from '../modules/subject/index.js';
import { paintHeaderSettings, mountSpecSheet, openVersionsModal, mountAnswerSheet } from './compose/detail.js';
import { mountBoard } from './compose/board.js';
import { takeComposePending } from '../ui/question-cart.js';
import { EXPORT_PANEL_CSS } from '../ui/export-panel.js';
import { openPaperExport } from './compose/export.js';
import { openPaperPreview } from '../ui/paper-preview-modal.js';
import * as registry from '../modules/standard-paper/registry.js';
import * as studio from '../modules/assistant/studio/index.js';
import { precheck } from '../modules/compose/precheck.js';


export const meta = { id: 'compose', title: '组卷', group: '备课', badge: '导出 Word' };

const DIFF = { easy: '易', medium: '中', hard: '难' };
const DIFFS = [{ v: 'easy', label: '易' }, { v: 'medium', label: '中' }, { v: 'hard', label: '难' }];

/** 按条件抽题那张表的行（题型 × 难度 × 数量） */
const PICK_ROWS = [
  { t: 'choice', label: '选择题' },
  { t: 'fill', label: '填空题' },
  { t: 'solve', label: '解答题' },
];
/** 表里填过的数要留着：收起再打开不该变回默认值 */
const pickState = { choice: [4, 3, 0], fill: [2, 1, 0], solve: [0, 1, 1] };

/** 答题卡样式记在本机（只存枚举，不联网） */
const SHEET_KEY = 'tiku.compose.sheetStyle';

/** 移出的题暂存在这里：当次组卷内可恢复，刷新页面就清空（题本身还在题库里） */
const trash = new Map();

const state = { current: null, board: null, papers: [], cartCount: 0 };

/** 首页只在内存里记住：选了哪个入口、标题、学科、搜索词、是否展开全部 */
const cpUi = { entry: 'cart', title: '', subject: '', query: '', showAll: false };

/** 首页四种成卷入口（2026-11-21 用户拍板：一句话出卷去掉，AI 助理保持现状，补回「套用旧卷」） */
const HOME_ENTRIES = [
  { id: 'cart', ico: '📦', title: '从选题篮生成', desc: '篮里挑好的题，直接成卷' },
  { id: 'criteria', ico: '🎯', title: '按条件抽题', desc: '题型 × 难度，填一张表' },
  { id: 'concept', ico: '◆', title: '按知识点抽题', desc: '选考点，从题库里抽' },
  { id: 'reuse', ico: '📄', title: '套用旧卷', desc: '拿旧卷当底稿，改改就能用' },
];

/** 首页样式（cp- 前缀，不与详情编排区的 cb-/ep- 抢类名） */
const HOME_CSS = `
.cp-matbar{display:flex;align-items:center;gap:0;flex-wrap:wrap;background:var(--surface-2);border:1px solid var(--line);
  border-radius:11px;padding:9px 14px;margin:10px 0 14px;font-size:var(--f-sm)}
.cp-mat{display:flex;align-items:baseline;gap:6px;padding-right:18px;margin-right:18px;border-right:1px solid var(--line)}
.cp-mat:last-of-type{border-right:0;margin-right:0;padding-right:0}
.cp-mat .v{font-size:17px;font-weight:700;color:var(--ink)}
.cp-mat .l{color:var(--ink-2)}
.cp-mat .s{color:var(--ink-3);font-size:var(--f-xs)}
.cp-resume{border:1px solid #bfd4ff;background:linear-gradient(100deg,#f5f9ff,#fff 62%);border-radius:12px;
  padding:13px 15px;display:flex;align-items:center;gap:12px;margin-bottom:16px;flex-wrap:wrap}
.cp-resume .ic{width:40px;height:40px;border-radius:10px;background:var(--brand-soft);border:1px solid #c7dbff;
  display:flex;align-items:center;justify-content:center;font-size:18px;flex:0 0 auto}
.cp-resume .info{min-width:200px;flex:1}
.cp-resume .t{font-weight:700;font-size:15px}
.cp-resume .s{color:var(--ink-2);font-size:var(--f-xs);margin-top:2px}
.cp-sec-h{display:flex;align-items:center;gap:8px;margin:4px 0 9px;flex-wrap:wrap}
.cp-sec-h b{font-size:15px}
.cp-sec-h .hint{color:var(--ink-3);font-size:var(--f-xs)}
.cp-search{border:1px solid var(--line);border-radius:8px;padding:6px 10px;font:inherit;font-size:var(--f-sm);
  min-width:150px;max-width:230px;background:#fff}
.cp-entries{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px}
.cp-entry{position:relative;border:1px solid var(--line);border-radius:11px;padding:11px 12px;background:#fff;
  cursor:pointer;min-height:96px;transition:border-color .14s,box-shadow .14s,background .14s}
.cp-entry:hover{border-color:#c7dbff;box-shadow:0 3px 12px rgba(37,99,235,.09)}
.cp-entry.on{border-color:var(--brand);background:var(--brand-soft);box-shadow:inset 0 0 0 1px var(--brand)}
.cp-entry .ico{font-size:17px;line-height:1}
.cp-entry .t{font-weight:700;font-size:13.5px;margin-top:6px}
.cp-entry .d{color:var(--ink-2);font-size:var(--f-xs);margin-top:4px}
.cp-entry .n{position:absolute;right:10px;top:10px;font-size:var(--f-xs);color:var(--brand)}
.cp-pane{border:1px solid var(--line);border-top:0;border-radius:0 0 11px 11px;padding:13px 15px;
  background:#fbfcfe;margin-bottom:16px}
.cp-pane .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.cp-pane input[type=text]{border:1px solid var(--line);border-radius:8px;padding:6px 9px;font:inherit;
  font-size:var(--f-sm);min-width:220px;flex:1}
.cp-pane .tip{color:var(--ink-3);font-size:var(--f-xs);margin-top:8px}
.cp-plist{display:flex;flex-direction:column;gap:7px}
.cp-row{display:grid;grid-template-columns:minmax(180px,1fr) 66px 72px 110px 230px;gap:8px;align-items:center;
  padding:9px 12px;border:1px solid var(--line);border-radius:9px;background:#fff;font-size:var(--f-sm)}
.cp-row .nm{font-weight:600;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cp-row .meta{color:var(--ink-3);font-size:var(--f-xs)}
.cp-row .ops{display:flex;gap:5px;justify-content:flex-end}
.cp-more{border:1px dashed var(--line);border-radius:9px;padding:8px;text-align:center;background:var(--surface-2);margin-top:7px}
.cp-more button{border:0;background:transparent;color:var(--brand);cursor:pointer;font:inherit;font-weight:600;font-size:var(--f-sm)}
.cp-none{padding:22px;text-align:center;color:var(--ink-3)}
@media(max-width:1180px){.cp-entries{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:900px){.cp-entries{grid-template-columns:1fr}.cp-row{grid-template-columns:1fr auto auto}.cp-row .hideS{display:none}.cp-row .ops{grid-column:1/-1;justify-content:flex-start}}
`;

/** 详情工作台顶栏样式（dw- 前缀） */
const DETAIL_CSS = `
.dw{position:relative;border:1px solid var(--line);border-radius:12px;background:#fff;padding:10px 12px;margin-bottom:12px}
.dw-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dw-title{border:0;background:transparent;font:inherit;font-size:17px;font-weight:700;color:var(--ink);
  cursor:pointer;padding:2px 4px;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dw-title:hover{color:var(--brand)}
.dw-stats{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.dw-drawer{position:absolute;right:10px;top:calc(100% + 6px);z-index:40;width:290px;max-height:74vh;overflow:auto;
  border:1px solid var(--line);border-radius:11px;background:#fff;box-shadow:0 12px 36px rgba(15,23,42,.16);
  padding:10px;display:flex;flex-direction:column;gap:6px}
.dw-drawer[hidden]{display:none}
.dw-g{font-size:var(--f-xs);color:var(--ink-3);padding:7px 2px 0;border-top:1px solid var(--line-soft);margin-top:2px}
.dw-chk{display:flex;align-items:center;gap:6px;font-size:var(--f-sm);color:var(--ink-2);padding:3px 2px}
`;

const archiveKeyOf = (paperId) => `compose:${paperId}`;

function trashOf(paperId) {
  if (!trash.has(paperId)) trash.set(paperId, []);
  return trash.get(paperId);
}

function sheetStyle() {
  try {
    const v = localStorage.getItem(SHEET_KEY);
    if (compose.ANSWER_SHEET_STYLES.some((s) => s.v === v)) return v;
  } catch { /* 无痕模式忽略 */ }
  return 'table';
}



export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  const cartCount = (await bank.cart()).length;
  state.cartCount = cartCount;

  el.innerHTML = `
    <style>${HOME_CSS}${DETAIL_CSS}${EXPORT_PANEL_CSS}</style>
    <h1 class="h1">组卷</h1>
    <p class="lede">接着上次的卷子改，或者用题库素材快速造一张。</p>

    <div data-home>
      <div class="cp-matbar" data-matbar></div>
      <div data-resume></div>
      <div class="cp-sec-h"><b>新建一张卷子</b><span class="hint">点一种方式，下面才展开对应的操作</span></div>
      <div class="cp-entries" data-entries></div>
      <div class="cp-pane" data-pane hidden></div>
      <div class="cp-sec-h"><b>我的卷子</b><span class="badge" data-count></span>
        <span class="spacer"></span>
        <input class="cp-search" data-paper-q placeholder="搜卷名…" aria-label="搜索卷名">
      </div>
      <div class="cp-plist" data-papers><span class="badge">读取中…</span></div>
      <div data-more></div>
    </div>

    <div class="card" data-detail hidden></div>`;

  const chosenSubject = () => cpUi.subject;

  /* ---------------- 首页：入口卡 + 点开才出现的对应操作区 ---------------- */

  function paintEntries() {
    const host = el.querySelector('[data-entries]');
    host.innerHTML = HOME_ENTRIES.map((e) => `
      <div class="cp-entry${cpUi.entry === e.id ? ' on' : ''}" data-entry="${e.id}" role="button" tabindex="0">
        <div class="ico">${e.ico}</div>
        <div class="t">${e.title}</div>
        <div class="d">${e.desc}</div>
        ${e.id === 'cart' ? `<span class="n">${state.cartCount} 题可用</span>` : ''}
      </div>`).join('');
    host.querySelectorAll('[data-entry]').forEach((card) => {
      const pick = () => { cpUi.entry = card.dataset.entry; paintEntries(); paintPane(); };
      card.addEventListener('click', pick);
      card.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pick(); }
      });
    });
  }

  const titleField = () => `<label class="row" style="gap:6px;flex:2;min-width:220px">试卷标题
    <input type="text" data-title placeholder="如 高二数学十月月考（一）" value="${esc(cpUi.title)}"></label>`;
  const subjectField = () => `<label class="row" style="gap:6px">学科
    <select data-compose-subject style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
      ${subjectOptionsHtml(ALL_SUBJECTS, { includeAll: true })}</select></label>`;

  function paintPane() {
    const host = el.querySelector('[data-pane]');
    host.hidden = false;
    if (cpUi.entry === 'cart') {
      host.innerHTML = `<div class="row">${titleField()}${subjectField()}
        <button class="btn btn-primary" data-from-cart ${state.cartCount ? '' : 'disabled'}>从选题篮生成（${state.cartCount} 题）</button>
      </div><div class="tip">篮里的题在「题库」里加；成卷后就能在下面直接拖动编排。</div>`;
    } else if (cpUi.entry === 'criteria') {
      host.innerHTML = `<div class="row">${titleField()}${subjectField()}</div><div data-pick data-pick-box></div>`;
      paintPick(host.querySelector('[data-pick]'));
    } else if (cpUi.entry === 'concept') {
      host.innerHTML = `<div class="row">${titleField()}${subjectField()}
        <button class="btn btn-primary" data-by-concept>选知识点抽题</button>
      </div><div class="tip">选考点后还能定题型和数量；没铺过知识点会提示先铺一套。</div>`;
    } else {
      const papers = sortedPapers();
      host.innerHTML = papers.length
        ? `<div class="row">${titleField()}
            <label class="row" style="gap:6px;flex:1;min-width:220px">拿哪张卷当底稿
              <select data-reuse-from style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff;max-width:320px">
                ${papers.map((p) => `<option value="${esc(p.id)}">${esc(p.title)}（${(p.items ?? []).length} 题）</option>`).join('')}
              </select></label>
            <button class="btn btn-primary" data-reuse-go>套用生成新卷</button>
          </div><div class="tip">卷头、版式和题目原样复制成一张新卷，改它不影响底稿；题还是题库里那些题，不复制题目本身。</div>`
        : `<div class="tip">还没有旧卷可套。先用左边三种方式做一张，再回来套它。</div>`;
      host.querySelector('[data-reuse-go]')?.addEventListener('click', async () => {
        const sourceId = host.querySelector('[data-reuse-from]')?.value;
        if (!sourceId) { toast('先选一张底稿'); return; }
        const btn = host.querySelector('[data-reuse-go]');
        btn.disabled = true;
        try {
          const { id } = await compose.duplicate(sourceId, { title: cpUi.title.trim() || undefined });
          state.current = id;
          cpUi.title = '';
          await refresh();
          toast('已从旧卷套用一张新卷');
        } catch (err) { toastError(err); }
        btn.disabled = false;
      });
    }
    const t = host.querySelector('[data-title]');
    t?.addEventListener('input', () => { cpUi.title = t.value; });
    const s = host.querySelector('[data-compose-subject]');
    if (s) {
      s.value = cpUi.subject;
      s.addEventListener('change', () => { cpUi.subject = s.value; });
    }
    host.querySelector('[data-from-cart]')?.addEventListener('click', fromCart);
    host.querySelector('[data-by-concept]')?.addEventListener('click', () => { byConcept().catch(toastError); });
  }

  async function fromCart() {
    const title = cpUi.title.trim() || '未命名试卷';
    try {
      const { id } = await compose.fromCart({ title });
      state.current = id;
      cpUi.title = '';
      await refresh();
      toast('已生成卷子');
    } catch (err) { toastError(err); }
  }

  // 按条件抽题：从"写死 3/2/1"改成一张表（题型 × 难度 × 数量），总题数实时算
  function paintPick(host) {
    host.innerHTML = `
      <table style="max-width:760px">
        <thead><tr><th style="width:110px">题型</th><th>易</th><th>中</th><th>难</th><th style="width:80px">小计</th></tr></thead>
        <tbody>
          ${PICK_ROWS.map((r) => `<tr>
            <td>${r.label}</td>
            ${DIFFS.map((d, k) => `<td><input data-pick="${r.t}" data-d="${d.v}" type="number" min="0" max="50" value="${pickState[r.t][k]}"
              style="width:64px;padding:5px 8px;border:1px solid var(--line);border-radius:8px;font:inherit"></td>`).join('')}
            <td class="mono" data-pick-sub="${r.t}">0</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <div class="row" style="gap:10px;flex-wrap:wrap;margin-top:10px">
        <span class="badge">预计 <b data-pick-total>0</b> 题</span>
        <span class="badge" data-pick-diff></span>
        <span style="color:var(--ink-3);font-size:var(--f-xs)">学科跟随上面选的那个；库里不够会提示差几道</span>
        <span class="spacer"></span>
        <button class="btn" data-pick-cancel>收起</button>
        <button class="btn btn-primary" data-pick-go>按这张表抽题</button>
      </div>`;

    const valOf = (t, d) => {
      const inp = host.querySelector(`[data-pick="${t}"][data-d="${d}"]`);
      return Math.max(0, Math.min(50, Math.round(Number(inp?.value) || 0)));
    };

    const paint = () => {
      let total = 0;
      const byDiff = { easy: 0, medium: 0, hard: 0 };
      for (const r of PICK_ROWS) {
        let sub = 0;
        for (const d of DIFFS) {
          const n = valOf(r.t, d.v);
          sub += n;
          byDiff[d.v] += n;
        }
        pickState[r.t] = DIFFS.map((d) => valOf(r.t, d.v));
        total += sub;
        const cell = host.querySelector(`[data-pick-sub="${r.t}"]`);
        if (cell) cell.textContent = sub;
      }
      host.querySelector('[data-pick-total]').textContent = total;
      host.querySelector('[data-pick-diff]').textContent = `难度：易 ${byDiff.easy} / 中 ${byDiff.medium} / 难 ${byDiff.hard}`;
      host.querySelector('[data-pick-go]').disabled = total === 0;
    };

    const criteria = () => {
      const list = [];
      for (const r of PICK_ROWS) {
        for (const d of DIFFS) {
          const n = valOf(r.t, d.v);
          if (n > 0) list.push({ type: r.t, difficulty: d.v, count: n });
        }
      }
      return list;
    };

    paint();
    host.querySelectorAll('[data-pick]').forEach((inp) => inp.addEventListener('input', paint));
    host.querySelector('[data-pick-cancel]').addEventListener('click', () => { el.querySelector('[data-pane]').hidden = true; });
    host.querySelector('[data-pick-go]').addEventListener('click', async () => {
      const list = criteria();
      if (!list.length) { toast('表里全是 0，先把想要的数量填上'); return; }
      const btn = host.querySelector('[data-pick-go]');
      btn.disabled = true;
      const title = cpUi.title.trim() || '按表抽题';
      try {
        const { id } = await compose.generate({ title, subject: chosenSubject(), criteria: list });
        state.current = id;
        cpUi.title = '';
        await refresh();
        toast('已按这张表抽题');
      } catch (err) { toastError(err); }
      btn.disabled = false;
    });
  }

  async function byConcept() {
    try {
      const all = await concept.list();
      if (!all.length) {
        if (await confirmAction('还没有知识点。现在铺一套常用数学知识点？', { title: '铺知识点', okText: '铺一套' })) {
          const r = await concept.seed('math');
          toast(`已建 ${r.created} 个知识点，再点一次这个按钮`);
        }
        return;
      }

      // 只列"可点的"（一级 + 二级都列，带缩进）
      const byParent = new Map();
      for (const c of all) {
        const k = c.parentId ?? null;
        if (!byParent.has(k)) byParent.set(k, []);
        byParent.get(k).push(c);
      }
      const flat = [];
      const walk = (pid, depth, prefix) => {
        for (const c of byParent.get(pid) ?? []) {
          flat.push({ c, depth, label: `${'　'.repeat(depth)}${prefix}${c.name}` });
          walk(c.id, depth + 1, '');
        }
      };
      walk(null, 0, '');

      const usage = await concept.usage().catch(() => new Map());
      const listText = flat.map((x, i) => `${i + 1}. ${x.label}${usage.get(x.c.id) ? `（${usage.get(x.c.id)} 题）` : ''}`).join('\n');
      const picked = await askPrompt(`按哪些知识点抽题？（填序号，可多选，逗号分隔）\n${listText.slice(0, 1800)}`, '1');
      if (!picked) return;

      const chosen = String(picked).split(/[,，\s]+/).map((x) => Number(x) - 1).filter((i) => flat[i]);
      if (!chosen.length) { toast('没选到有效的知识点'); return; }

      // 父级要连子孙一起抽
      const ids = [];
      for (const i of chosen) {
        for (const id of concept.withDescendants(all, flat[i].c.id)) {
          if (!ids.includes(id)) ids.push(id);
        }
      }

      const countRaw = await askPrompt('抽几道题？', '10');
      if (countRaw === null) return;
      const count = Math.max(1, Math.min(100, Number(countRaw) || 10));

      const typeRaw = await askPrompt('只要哪种题型？（留空=不限）\nchoice=单选 multi=多选 judge=判断 fill=填空 solve=解答', '');
      const type = ['choice', 'multi', 'judge', 'fill', 'solve'].includes(String(typeRaw ?? '').trim())
        ? String(typeRaw).trim() : '';

      const title = await askPrompt('这张卷子叫什么？', `${flat[chosen[0]].c.name}专项`);
      if (title === null) return;

      const paper = await compose.generateFromConcepts({
        title: title || '知识点组卷',
        subject: chosenSubject(),
        conceptIds: ids,
        count,
        type,
        seed: Date.now() % 100000,
      });
      state.current = paper.id;
      await refresh();
      toast(paper.short
        ? `只抽到 ${paper.picked} 道（库里不够，差 ${paper.short} 道）`
        : `已生成：${paper.picked} 道题`, 4500);
    } catch (err) { toastError(err); }
  }

  /* ---------------- 首页：素材条 / 继续上次 / 我的卷子（带搜索） ---------------- */

  const sortedPapers = () => [...state.papers].sort((a, b) =>
    (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));

  function paintMatbar() {
    const papers = state.papers;
    const recent = sortedPapers()[0];
    const when = recent
      ? new Date(recent.updatedAt ?? recent.createdAt ?? Date.now()).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : '还没有';
    el.querySelector('[data-matbar]').innerHTML = `
      <div class="cp-mat"><span class="v">${state.cartCount}</span><span class="l">题在选题篮</span><span class="s">随时可用</span></div>
      <div class="cp-mat"><span class="v">${papers.length}</span><span class="l">张我的卷子</span><span class="s">最近 ${when}</span></div>
      <div class="cp-mat"><span class="v">A3</span><span class="l">默认归档版式</span><span class="s">导出可换纸</span></div>
      <span class="spacer"></span><span class="meta">双击导出的 Word 就能打开</span>`;
  }

  function paintResume() {
    const host = el.querySelector('[data-resume]');
    const papers = sortedPapers();
    if (!papers.length) { host.innerHTML = ''; return; }
    const p = papers[0];
    const n = (p.items ?? []).length;
    const score = (p.items ?? []).reduce((a, it) => a + (Number(it.score) || 0), 0);
    const when = new Date(p.updatedAt ?? p.createdAt ?? Date.now()).toLocaleDateString('zh-CN');
    host.innerHTML = `
      <div class="cp-resume">
        <div class="ic">📝</div>
        <div class="info">
          <div class="t">继续上次：${esc(p.title)}</div>
          <div class="s"><b>${n} 题 · ${score} 分</b> · 最近编辑 ${when} · 篮里还有 ${state.cartCount} 题可加</div>
        </div>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-resume-go>继续编辑 →</button>
      </div>`;
    host.querySelector('[data-resume-go]').addEventListener('click', async () => {
      await openDetail(p.id);
      el.querySelector('[data-detail]')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
  }

  function paintList() {
    const host = el.querySelector('[data-papers]');
    const q = cpUi.query.trim().toLowerCase();
    const all = sortedPapers().filter((p) => !q || String(p.title ?? '').toLowerCase().includes(q));
    el.querySelector('[data-count]').textContent = `${state.papers.length} 张`;
    const shown = cpUi.showAll ? all : all.slice(0, 3);
    host.innerHTML = shown.length ? shown.map((p) => {
      const n = (p.items ?? []).length;
      const score = (p.items ?? []).reduce((a, it) => a + (Number(it.score) || 0), 0);
      const when = new Date(p.updatedAt ?? p.createdAt ?? Date.now()).toLocaleDateString('zh-CN');
      return `<div class="cp-row">
        <div class="nm" title="${esc(p.title)}">📝 ${esc(p.title)}</div>
        <div class="meta hideS">${n} 题</div>
        <div class="meta hideS">${score} 分</div>
        <div class="meta hideS">${when}</div>
        <div class="ops">
          <button class="btn btn-xs" data-preview-paper="${esc(p.id)}" title="按试卷归档同款 A3 卷面预览，不改题目">预览</button>
          <button class="btn btn-xs" data-open="${esc(p.id)}">打开</button>
          <button class="btn btn-xs" data-export-paper="${esc(p.id)}" title="纸张、内容、格式、保存位置一次选完">导出…</button>
          <button class="btn btn-xs" data-del-paper="${esc(p.id)}">删除</button>
        </div>
      </div>`;
    }).join('') : `<div class="cp-none">${q ? '没有卷名匹配的卷子，换个词试试' : '还没有卷子。上面选一种方式新建一张。'}</div>`;

    host.querySelectorAll('[data-preview-paper]').forEach((b) => b.addEventListener('click', () => {
      openPaperPreview(b.dataset.previewPaper, {
        onOpen: () => { openDetail(b.dataset.previewPaper).catch(toastError); },
      }).catch(toastError);
    }));
    host.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', async () => {
      await openDetail(b.dataset.open);
      el.querySelector('[data-detail]')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    }));
    host.querySelectorAll('[data-export-paper]').forEach((b) => b.addEventListener('click', () => openPaperExport(b.dataset.exportPaper)));
    host.querySelectorAll('[data-del-paper]').forEach((b) => b.addEventListener('click', async () => {
      await compose.remove(b.dataset.delPaper);
      if (state.current === b.dataset.delPaper) { state.current = null; el.querySelector('[data-detail]').hidden = true; }
      await refresh();
    }));
    const more = el.querySelector('[data-more]');
    more.innerHTML = all.length > 3
      ? `<div class="cp-more"><button data-more-toggle>${cpUi.showAll ? '收起 ▲' : `查看全部 ${all.length} 张 ▾`}</button></div>` : '';
    more.querySelector('[data-more-toggle]')?.addEventListener('click', () => { cpUi.showAll = !cpUi.showAll; paintList(); });
  }

  async function refresh() {
    state.papers = await compose.list();
    try { state.cartCount = (await bank.cart()).length; } catch { /* 无痕模式忽略 */ }
    paintMatbar();
    paintResume();
    paintEntries();
    paintPane();   // 套用旧卷的底稿下拉要等卷子读出来才有内容
    paintList();
    if (state.current) await openDetail(state.current);
  }

  /**
   * 按题型套分面板（第二批）：一行一个题型，填一个分值点「套用」，这一类全部重算。
   * 「一键补齐差额」只加不减：差多少加到最后一题（优先解答题），超了就如实报超了多少。
   */
  async function paintScore(host, paperId) {
    host.hidden = false;
    host.innerHTML = '<span class="badge">统计中…</span>';
    let t;
    try { t = await compose.scoreTable(paperId); } catch (err) {
      host.innerHTML = `<p style="color:var(--bad);margin:0">${esc(humanError(err))}</p>`;
      return;
    }
    const gap = t.gap;
    const qn = t.rows.reduce((n, r) => n + r.count, 0);
    const gapTag = !t.declared
      ? '<span class="badge">卷头还没设满分</span>'
      : gap === 0
        ? `<span class="badge" style="background:#e8f6ee;border-color:#bfe3cd;color:#067647">正好 ${t.declared} 分</span>`
        : `<span class="badge" style="background:var(--warn-soft);border-color:#f3d9ab;color:var(--warn)">距满分 ${t.declared} ${gap > 0 ? `还差 ${gap}` : `超了 ${-gap}`} 分</span>`;

    host.innerHTML = `
      <h2 style="margin:0 0 4px">按题型套分</h2>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:0 0 10px">填好点「套用」，这一类的每道题都按这个分值重算；已挂评分规则的题会同步每空分值。</p>
      <table style="max-width:680px">
        <thead><tr><th>题型</th><th style="width:70px">题数</th><th style="width:120px">每题分值</th><th style="width:90px">小计</th><th style="width:80px"></th></tr></thead>
        <tbody>
        ${t.rows.map((r) => `<tr>
          <td>${esc(r.label)}</td>
          <td class="mono">${r.count}</td>
          <td><input data-sc-type="${esc(r.type)}" type="number" min="0" step="0.5" value="${r.score}"
            style="width:78px;padding:5px 8px;border:1px solid var(--line);border-radius:8px;font:inherit"></td>
          <td class="mono">${r.sum}</td>
          <td><button class="btn btn-xs" data-sc-apply="${esc(r.type)}">套用</button></td>
        </tr>`).join('')}
        </tbody>
      </table>
      <div class="row" style="gap:10px;flex-wrap:wrap;margin-top:12px">
        <span class="badge">合计 <b>${t.total}</b> 分 / ${qn} 题</span>
        ${gapTag}
        <span class="spacer"></span>
        <button class="btn btn-xs" data-sc-apply-all>全部套用</button>
        <button class="btn btn-xs" data-sc-fix-gap ${gap > 0 ? '' : 'disabled'} title="把差的分加到最后一题（优先解答题）；超了不硬凑">一键补齐差额</button>
      </div>`;

    // 套完分要刷新明细表，同时**别把面板关掉**（老师的视线还在这张表上）
    const rerender = async () => {
      await openDetail(paperId);
      const fresh = el.querySelector('[data-detail] [data-score-box]');
      if (fresh) await paintScore(fresh, paperId);
      await refreshList();
    };

    host.querySelectorAll('[data-sc-apply]').forEach((b) => b.addEventListener('click', async () => {
      const type = b.dataset.scApply;
      const inp = host.querySelector(`[data-sc-type="${type}"]`);
      try {
        const r = await compose.applyScoreByType(paperId, type, inp?.value);
        toast(r.touched ? `已把 ${r.touched} 道题改成 ${Number(inp?.value) || 0} 分` : '这一类没有题');
        await rerender();
      } catch (err) { toastError(err); }
    }));

    host.querySelector('[data-sc-apply-all]').addEventListener('click', async () => {
      try {
        let n = 0;
        for (const r of t.rows) {
          const inp = host.querySelector(`[data-sc-type="${r.type}"]`);
          const res = await compose.applyScoreByType(paperId, r.type, inp?.value);
          n += res.touched ?? 0;
        }
        toast(`已套用到 ${n} 道题`);
        await rerender();
      } catch (err) { toastError(err); }
    });

    host.querySelector('[data-sc-fix-gap]').addEventListener('click', async () => {
      try {
        const r = await compose.fillScoreGap(paperId);
        toast(r.applied ? `已补齐 ${r.applied} 分，现在正好 ${r.total} 分` : '分值已经对上了');
        await rerender();
      } catch (err) { toastError(err, 6000); }
    });
  }

  async function openDetail(paperId, opts = {}) {
    const p = await compose.get(paperId);
    // 卷子在别处被删了（或换了账号），别让整页崩在「读 items」上
    if (!p) {
      state.current = null;
      const box = el.querySelector('[data-detail]');
      if (box) { box.hidden = true; box.innerHTML = ''; }
      toast('这张卷子找不到了（可能已被删除），刷新列表看看');
      return;
    }
    // 讲评卷（按题号切题 / 按图切题）的题只在卷子自己的 item 里，不在题库里；
    // 统一走 previewQuestions 取题面，否则详情里的「试卷预览」会整卷显示「题目已删除」。
    const ids = (p.items ?? []).map((it) => it.questionId);
    const resolved = await compose.previewQuestions(p);
    const map = {};
    (p.items ?? []).forEach((it, i) => {
      map[it.questionId ?? `missing_${i}`] = resolved[i];
    });
    state.current = paperId;
    state.questions = map;

    const totalScore = (p.items ?? []).reduce((n, it) => n + (Number(it.score) || 0), 0);
    const declared = Number(p.header?.totalScore) || 0;
    const diffCount = { easy: 0, medium: 0, hard: 0 };
    for (const it of p.items ?? []) {
      const d = map[it.questionId]?.difficulty;
      if (d === 'easy' || d === 'medium' || d === 'hard') diffCount[d] += 1;
    }
    const check = precheck(p, map, { content: 'teacher' });
    const issueN = check.problems.length;

    // 归档状态：存过一次就显示「已归档」，再点是更新这份档案，不会重复建卷
    let archived = null;
    try {
      archived = (await registry.listArchives()).find((a) => a.key === archiveKeyOf(paperId)) ?? null;
    } catch { archived = null; }

    const bin = trashOf(paperId);
    const binHtml = bin.length ? `<div class="trash-bar">
      <b>已移出 ${bin.length} 题</b>
      <span style="color:var(--ink-3);font-size:var(--f-xs)">关掉页面就清空 · 题还在题库里，没有删</span>
      <span class="spacer"></span>
      ${bin.map((t, k) => `<button class="btn btn-xs" data-restore="${k}" title="放回原来的位置">↩ ${esc(t.stem || '这题')}</button>`).join('')}
      <button class="btn btn-xs" data-trash-clear>清空</button>
    </div>` : '';

    const box = el.querySelector('[data-detail]');
    // 拖完一道题会整块重画：不记住滚动位置的话，页面会跳回顶部（长卷子特别难受）
    const keepY = opts.keepScroll ? window.scrollY : -1;
    // 重画前先把上一块卷面的监听摘掉（拖拽/撤销都挂在 window 上，不摘会越积越多）
    state.board?.destroy?.();
    state.board = null;
    box.hidden = false;
    box.innerHTML = `
      <div class="dw">
      <div class="dw-top">
        <button class="dw-title" data-rename title="点这里改卷名">${esc(p.title)}</button>
        <span class="dw-stats" data-top-stats>
          <span class="badge">${ids.length} 题</span>
          <span class="badge" ${declared && declared !== totalScore ? 'style="background:var(--warn-soft);border-color:#f3d9ab;color:var(--warn)"' : ''}>${totalScore} 分${declared ? ` / 卷头 ${declared}` : ''}</span>
          <span class="badge">易 ${diffCount.easy} · 中 ${diffCount.medium} · 难 ${diffCount.hard}</span>
          <span class="badge" ${issueN ? 'style="background:var(--warn-soft);border-color:#f3d9ab;color:var(--warn)"' : ''}>${issueN ? `${issueN} 处疑点` : '体检通过'}</span>
        </span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-undo title="撤销上一步（Ctrl+Z）">↶ 撤销</button>
        <button class="btn btn-xs" data-archive title="把当前状态存成一个版本">存版本</button>
        <button class="btn btn-xs" data-more>⋯ 更多</button>
        <button class="btn btn-primary" data-export title="纸张、内容、格式、保存位置一次选完">⤓ 导出 Word</button>
        <div class="dw-drawer" data-more-box hidden>
          <div class="dw-g">卷子设置</div>
          <button class="btn btn-xs" data-toggle-settings>卷头与排版</button>
          <button class="btn btn-xs" data-score-toggle>按题型套分</button>
          <button class="btn btn-xs" data-spec>双向细目表</button>
          <label class="dw-chk"><input type="checkbox" data-answers ${p.withAnswers ? 'checked' : ''}> 默认附答案页</label>
          <div class="dw-g">版本与归档</div>
          <button class="btn btn-xs" data-versions>查看历史</button>
          <button class="btn btn-xs" data-to-archive title="把这张卷的题挂进试卷归档；之后可在归档里改名、导双版本">${archived ? '已归档 ✓ 更新' : '存进试卷归档'}</button>
          <div class="dw-g">导入 / 答题卡</div>
          <div class="row" style="gap:6px;flex-wrap:wrap;margin:2px 0 4px">
            <button class="btn btn-xs" data-tpl-quick="midterm" title="选择题/填空/解答三段，期中常用">期中卷</button>
            <button class="btn btn-xs" data-tpl-quick="exam150" title="150 分整卷结构，期末常用">期末卷</button>
            <button class="btn btn-xs" data-sheet-preset title="按当前答题卡样式导出">答题卡</button>
          </div>
          <select data-tpl style="padding:5px 8px;border:1px solid var(--line);border-radius:7px;font:inherit;max-width:190px">
            <option value="">选一套现成格式…</option>
            ${listTemplates().map((t) => `<option value="${t.key}">${esc(t.name)}</option>`).join('')}
          </select>
          <button class="btn btn-xs" data-tpl-apply>套用</button>
          <input type="file" accept=".docx,.doc" data-import-file hidden>
          <button class="btn btn-xs" data-import>上传卷子替换</button>
          <label class="dw-chk"><input type="checkbox" data-strip> 不要答案</label>
          <label class="dw-chk">答题卡样式
            <select data-sheet-style style="padding:5px 8px;border:1px solid var(--line);border-radius:7px;font:inherit">
              ${compose.ANSWER_SHEET_STYLES.map((s) => `<option value="${s.v}" ${s.v === sheetStyle() ? 'selected' : ''}>${esc(s.label)}</option>`).join('')}
            </select>
          </label>
          <button class="btn btn-xs" data-sheet>导出答题卡</button>
          <button class="btn btn-xs" data-sheet-print>打印答题卡</button>
          <button class="btn btn-xs" data-bundle-print>打印试卷+答题卡</button>
        </div>
      </div>
      <div data-score-box hidden class="card" style="margin-bottom:10px"></div>
      <div data-settings hidden class="card" style="margin-bottom:10px"></div>
      <div data-spec-box hidden class="card" style="margin-bottom:10px"></div>
      ${binHtml}
      <div data-board></div>
      </div>`;

    box.querySelector('[data-export]').addEventListener('click', () => openPaperExport(paperId));

    /* ---------- 顶栏：改名 / 更多抽屉 / 撤销 ---------- */
    box.querySelector('[data-rename]').addEventListener('click', async () => {
      const name = await askPrompt('给这张卷子改名：', p.title);
      if (name === null) return;
      try {
        await compose.renamePaper(paperId, name);
        await openDetail(paperId);
        await refreshList();
        toast('卷名已更新');
      } catch (err) { toastError(err); }
    });
    box.querySelector('[data-more]').addEventListener('click', (e) => {
      const drawer = box.querySelector('[data-more-box]');
      drawer.hidden = !drawer.hidden;
      e.currentTarget.textContent = drawer.hidden ? '⋯ 更多' : '✕ 收起';
    });
    box.querySelector('[data-undo]').addEventListener('click', () => state.board?.undo?.());

    /* ---------- 答题卡样式（三选，记在本机） ---------- */
    box.querySelector('[data-sheet-style]').addEventListener('change', (e) => {
      try { localStorage.setItem(SHEET_KEY, e.target.value); } catch { /* 无痕模式忽略 */ }
    });

    /* ---------- 右栏「调整」与「更多」抽屉共用的一套动作 ---------- */
    const actions = {
      settings: () => {
        const host = box.querySelector('[data-settings]');
        host.hidden = !host.hidden;
        if (!host.hidden) paintHeaderSettings(host, paperId, { openDetail });
      },
      score: async () => {
        const host = box.querySelector('[data-score-box]');
        if (!host.hidden) { host.hidden = true; return; }
        await paintScore(host, paperId);
      },
      spec: () => mountSpecSheet(box.querySelector('[data-spec-box]'), paperId),
      sheet: () => box.querySelector('[data-sheet]')?.click(),
    };
    state.detailActions = actions;
    box.querySelector('[data-score-toggle]').addEventListener('click', () => actions.score().catch(toastError));
    box.querySelector('[data-toggle-settings]').addEventListener('click', actions.settings);
    box.querySelector('[data-spec]').addEventListener('click', actions.spec);

    /* ---------- 存进试卷归档（第三批） ---------- */
    box.querySelector('[data-to-archive]').addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      try {
        const r = await registry.attachMany({ key: archiveKeyOf(paperId), title: p.title, questionIds: ids });
        toast(r.kept
          ? `已存进试卷归档「${p.title}」：${r.count} 题（其中 ${r.kept} 题仍归原卷，不会被抢走）`
          : `已存进试卷归档「${p.title}」：${r.count} 题。去题库 → 试卷归档就能改名、导双版本`, 5600);
        await openDetail(paperId);
      } catch (err) { toastError(err); }
      b.disabled = false;
    });

    /* ---------- 回收区：移出的题能放回去（当次组卷内） ---------- */
    box.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
      const list = trashOf(paperId);
      const k = Number(b.dataset.restore);
      const rec = list[k];
      if (!rec) return;
      list.splice(k, 1);
      try {
        await compose.insertItem(paperId, rec.item, rec.index);
        // 恢复回卷子，就别再留在试题篮里了（否则同一道题在两个筐里都算着）
        await bank.cartRemove(rec.item.questionId).catch(() => {});
        await openDetail(paperId);
        await refreshList();
        toast('已放回原来的位置');
      } catch (err) { toastError(err); }
    }));
    box.querySelector('[data-trash-clear]')?.addEventListener('click', async () => {
      trash.set(paperId, []);
      await openDetail(paperId);
    });

    /* ---------- 存档 / 版本 ---------- */
    box.querySelector('[data-archive]').addEventListener('click', async () => {
      const note = await askPrompt('给这次存档起个名字（可空）：', `第 ${new Date().toLocaleDateString('zh-CN')} 版`);
      if (note === null) return;
      try {
        const r = await compose.archive(paperId, note);
        toast(`已存档：${note || r.id}`);
      } catch (err) { toastError(err); }
    });

    box.querySelector('[data-versions]').addEventListener('click', () => openVersionsModal(paperId, { openDetail }));

    /* ---------- 答题卡（样式由上面的下拉决定） ---------- */
    mountAnswerSheet(box, paperId, { styleOf: sheetStyle });

    // 版式预设：期中 / 期末 / 答题卡
    box.querySelector('[data-sheet-preset]')?.addEventListener('click', () => box.querySelector('[data-sheet]')?.click());
    box.querySelectorAll('[data-tpl-quick]').forEach((b) => b.addEventListener('click', async () => {
      const key = b.dataset.tplQuick;
      try {
        const r = await compose.applyTemplate(paperId, key);
        toast(`已套用${b.textContent}：${r.count} 道题重新分段、给分值`);
        await openDetail(paperId);
        await refreshList();
      } catch (err) { toastError(err); }
    }));

    // 套用模板
    box.querySelector('[data-tpl-apply]').addEventListener('click', async () => {
      const key = box.querySelector('[data-tpl]')?.value;
      if (!key) { toast('先选一套模板'); return; }
      try {
        const r = await compose.applyTemplate(paperId, key);
        toast(`已套用模板：${r.count} 道题重新分段、给分值`);
        await openDetail(paperId);
        await refreshList();
      } catch (err) { toastError(err); }
    });

    // 上传卷子替换
    box.querySelector('[data-import]').addEventListener('click', () => box.querySelector('[data-import-file]').click());
    box.querySelector('[data-import-file]').addEventListener('change', async (e) => {
      const f = e.target.files?.[0];
      e.target.value = '';
      if (!f) return;
      const strip = box.querySelector('[data-strip]')?.checked ?? false;
      if (!(await confirmAction('会用这份文件里的题目替换当前卷子（原题仍在题库里，不会丢）。继续？', { title: '替换卷子', okText: '继续' }))) return;
      try {
        toast('正在读取…（大文件要等几秒）', 6000);
        const buf = await f.arrayBuffer();
        const r = await compose.importIntoPaper(paperId, {
          fileName: f.name,
          bytes: new Uint8Array(buf),
          keepAnswers: !strip,
        });
        toast(`已替换：${r.count} 道题${strip ? '（不印答案）' : '（保留答案）'}`);
        await openDetail(paperId);
        await refreshList();
      } catch (err) { toast(`读取失败：${humanError(err)}`, 6000); }
    });

    box.querySelector('[data-answers]').addEventListener('change', async (e) => {
      await compose.setWithAnswers(paperId, e.target.checked);
    });

    /* ---------- 卷面编排：拖拽改顺序 / 移出到篮 / 从篮加入 / 拖到橙条换题 ---------- */
    // 数据落库与重排都在子组件里，这里只把「写库、刷新、回收区」三件事接给它。
    state.board?.destroy?.();
    state.board = await mountBoard(box.querySelector('[data-board]'), {
      paperId,
      paper: p,
      questions: map,
      onChange: async () => { await paintTopStats(paperId); },
      onListChange: async () => { await refreshList(); },
      trashPush: (rec) => { trashOf(paperId).push(rec); },
      onAdjust: (kind) => state.detailActions?.[kind]?.(),
    });
    if (keepY >= 0) requestAnimationFrame(() => window.scrollTo(0, keepY));
  }

  /** 拖完/改完分只刷顶部数字，不推倒整个详情（编排区自己局部重绘） */
  async function paintTopStats(paperId) {
    const p = await compose.get(paperId);
    if (!p) return;
    const qids = (p.items ?? []).map((it) => it.questionId);
    const qmap = {};
    for (const qid of qids) {
      try { qmap[qid] = await bank.get(qid); } catch { qmap[qid] = null; }
    }
    const total = (p.items ?? []).reduce((n, it) => n + (Number(it.score) || 0), 0);
    const declared = Number(p.header?.totalScore) || 0;
    const d = { easy: 0, medium: 0, hard: 0 };
    for (const qid of qids) {
      const k = qmap[qid]?.difficulty;
      if (k === 'easy' || k === 'medium' || k === 'hard') d[k] += 1;
    }
    const issueN = precheck(p, qmap, { content: 'teacher' }).problems.length;
    const host = el.querySelector('[data-detail] [data-top-stats]');
    if (!host) return;
    host.innerHTML = `
      <span class="badge">${qids.length} 题</span>
      <span class="badge" ${declared && declared !== total ? 'style="background:var(--warn-soft);border-color:#f3d9ab;color:var(--warn)"' : ''}>${total} 分${declared ? ` / 卷头 ${declared}` : ''}</span>
      <span class="badge">易 ${d.easy} · 中 ${d.medium} · 难 ${d.hard}</span>
      <span class="badge" ${issueN ? 'style="background:var(--warn-soft);border-color:#f3d9ab;color:var(--warn)"' : ''}>${issueN ? `${issueN} 处疑点` : '体检通过'}</span>`;
  }

  async function refreshList() {
    state.papers = await compose.list();
    el.querySelector('[data-count]').textContent = `${state.papers.length} 张`;
    paintResume();
    paintList();
  }

  // 搜索只重画卷子列表，不碰下面正在编排的详情
  el.querySelector('[data-paper-q]').addEventListener('input', (e) => {
    cpUi.query = e.target.value;
    cpUi.showAll = false;
    paintList();
  });

  /**
   * AI 助理 / 题库跨页带过来的出卷原话：首页已按用户要求去掉「一句话出卷」输入框，
   * 但跳转仍有效——后台直接成卷并打开，不再展示一个重复的 AI 台。
   */
  async function quickMake(text) {
    try {
      const pool = await studio.loadPool().catch(() => []);
      const r = await studio.route(text, {
        profile: studio.loadProfile(),
        context: { concepts: [], pool },
        hasPlan: false, useAi: true,
      });
      if (!r.plan) { toast('这句没认出是出卷需求，可以手动选一种方式新建'); return; }
      const plan = studio.applyProfile(r.plan, studio.loadProfile());
      const made = await studio.createFromPlan(plan, { pool, seed: Date.now() % 100000 });
      await refresh();
      state.current = made.id;
      await openDetail(made.id);
      toast(`已按这句话成卷：${made.title}（${made.picked} 题）`);
    } catch (err) { toastError(err); }
  }

  try {
    const pending = sessionStorage.getItem('tiku.compose.pending');
    if (pending) {
      sessionStorage.removeItem('tiku.compose.pending');
      await quickMake(pending);
    }
  } catch { /* 无痕模式忽略 */ }

  paintPane();
  await refresh();

  // 试题篮「去组卷中心」自动带入：把勾选的题直接生成卷子并打开详情，不用再点一次按钮。
  const cartPending = takeComposePending();
  if (cartPending) {
    try {
      const { id } = await compose.fromCart({ title: '试题篮组卷', ids: cartPending.ids });
      state.current = id;
      await refresh();
      await openDetail(id);
      toast('已把试题篮里勾选的题带进组卷');
    } catch (err) { toastError(err); }
  }
}
