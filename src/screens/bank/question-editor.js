// 新建 / 编辑题目编辑器（2026-11-15 从 bank.js 原样抽出，供题库页与录题页共用）
// ---------------------------------------------------------------------------
// 用户要求：题库里「＋ 新建题目」这一板块的所有功能搬到录题页「其他导入方式」，原样搬迁。
// 做法是把整段渲染 + 事件逻辑抽成模块，两边调用同一份代码：
//   · 题库页：编辑已有题目仍走它（行菜单「编辑」）
//   · 录题页：新增一个「手动新建题目」入口，打开的就是这同一个编辑器
// 保留：实时预览、修复格式、知识点勾选、
// 章节、年级/来源、查重、入库。
// ---------------------------------------------------------------------------
import { subjectOptionsHtml, getSubject } from '../../modules/subject/index.js';
import * as bank from '../../modules/bank/index.js';
import * as concept from '../../modules/concept/index.js';
import * as renderMod from '../../modules/render/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { installPasteSanitizer, normalizeMixedMathText } from '../../ui/clipboard.js';
import { toast } from '../../modules/shell/index.js';
import { chapterEditorField } from './chapter-wire.js';
import { collectQuestion, answersFromEditor } from './editor-model.js';
import { openConceptPicker } from './concept-picker.js';
import { renderCheckResult } from './check.js';
import { EXAM_TYPES, yearOptions, REGIONS } from '../../modules/bank/exam-meta.js';
import { scoringRuleFor, describeRule } from '../../modules/practice/scoring-rules.js';

const DIFF = { easy: '易', medium: '中', hard: '难' };
const GRADES = ['', '初一', '初二', '初三', '高一', '高二', '高三', '中职一', '中职二', '中职三'];
const SOURCES = ['', '真题', '模拟', '自编', '改编', '教材'];

/** 新建一个空题目（题库页与录题页共用同一份初始值） */
export function newQuestion(subject = 'math') {
  return {
    type: 'fill', subject, stem: '', answer: '', solution: '', optionsText: '',
    difficulty: 'medium', tags: '', grade: '', source: '', conceptIds: [],
    year: '', examType: '', region: '', blanks: '',
    chapterPath: '', visibility: 'private',
  };
}

/**
 * @param {object} ctx
 * @param {HTMLElement} ctx.host 编辑器容器（要能写 innerHTML）
 * @param {object} ctx.state 需含 editing / chapters；调用方持有
 * @param {Function} ctx.refresh 入库成功后调用（刷新列表或统计）
 * @param {object} [ctx.drawer] 可选遮罩（题库页用 makeDrawer；录题页不用）
 * @param {Function} [ctx.onClose] 关闭时回调
 * @returns {{ paint: Function, close: Function }}
 */
export function createQuestionEditor({ host, state, refresh, drawer = null, onClose = null }) {
  function close() {
    state.editing = null;
    paint();
    onClose?.();
  }

  /** 知识点 chips：勾选 + 搜索，显示成可点掉的徽章 */
  async function renderConceptChips(box) {
    const chipHost = box.querySelector('[data-concept-chips]');
    if (!chipHost) return;
    const ids = state.editing?.conceptIds ?? [];
    if (!ids.length) { chipHost.innerHTML = '<span style="color:var(--ink-3);font-size:var(--f-xs)">还没选</span>'; return; }
    const all = await concept.list().catch(() => []);
    const nameOf = (id) => all.find((c) => c.id === id)?.name ?? '(已删除)';
    chipHost.innerHTML = ids.map((id, i) => `<span class="badge" data-chip="${i}" style="cursor:pointer" title="点一下去掉">${esc(nameOf(id))} ×</span>`).join('');
    chipHost.querySelectorAll('[data-chip]').forEach((chip) => chip.addEventListener('click', () => {
      state.editing.conceptIds.splice(Number(chip.dataset.chip), 1);
      renderConceptChips(box);
    }));
  }

  function paint() {
    const box = host;
    if (!box) return;
    const d = state.editing;
    drawer?.shut();
    if (!d) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.classList.add('editor-drawer');
    drawer?.open();
    // 编辑已有变体题：优先用 parts[0].answer（存的是完整多写法：一行一个空、同空用「或」），
    // 回填成编辑器格式（| 分隔）。d.answer 只是主答案单值，直接用会丢备选写法。
    const storedFull = String(d.parts?.[0]?.answer ?? '').trim();
    if (storedFull && (Array.isArray(d.answers) && d.answers.length || /或|\n/.test(storedFull))) {
      d.answer = storedFull.replace(/或/g, '|');
    }
    box.innerHTML = `
      <div class="row" style="margin-bottom:10px">
        <h2 style="margin:0">${d.id ? '编辑题目' : '新建题目'}</h2>
        <span class="spacer"></span>
        <button class="btn" data-cancel>取消</button>
      </div>
      <div class="row" style="gap:8px;margin-bottom:8px;flex-wrap:wrap">
        <select data-e="subject" title="学科" style="padding:7px 9px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff">${subjectOptionsHtml(d.subject)}</select>
        <button class="btn" data-fix-format>🧹 修复格式</button>
      </div>
      <div class="editor-preview">
        <div class="row" style="margin-bottom:6px"><b>实时效果</b><span class="hint">点任意一段跳到对应编辑框</span></div>
        <div data-live></div>
      </div>
      <div style="display:grid;gap:10px">
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">题干（公式用 $...$）</div>
          <textarea data-e="stem" rows="5" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
            placeholder="例如：已知 $f(x)=x^3-3x$，求单调区间">${esc(d.stem)}</textarea>
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr 90px;gap:10px">
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">答案（多空一行一个；同一空多种写法用 | 分隔）</div>
            <textarea data-e="answer" rows="2" placeholder="如：\pm 1&#10;或同一空多写法：甲|乙" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical">${esc(d.answer)}</textarea>
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">题型</div>
            <select data-e="type" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              ${Object.entries(getSubject(d.subject).types).map(([k, v]) => `<option value="${k}" ${k === d.type ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">难度</div>
            <select data-e="difficulty" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              ${Object.entries(DIFF).map(([k, v]) => `<option value="${k}" ${k === d.difficulty ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </label>
        </div>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">分值</div>
          <input data-e="score" value="${d.score ?? 5}" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
        </label>
        <!-- 判分设置：一空多答案 / 按空给分。界面只呈现结果，不给一堆开关（老师不用懂 scoring-rules） -->
        <div data-scoring-box style="padding:9px 11px;border:1px dashed var(--line);border-radius:10px;background:var(--bg-2,#fff)">
          <div class="row" style="gap:10px;flex-wrap:wrap">
            <label style="flex:0 0 auto">
              <span style="font-size:var(--f-xs);color:var(--ink-3)">空数（多空题才填，留空自动数）</span>
              <input data-e="blanks" value="${esc(String(d.blanks ?? ''))}" inputmode="numeric" placeholder="自动" style="width:74px;padding:6px 9px;border:1px solid var(--line);border-radius:9px;font:inherit">
            </label>
            <div style="flex:1 1 220px;font-size:var(--f-sm);color:var(--ink-2)"><b>判分</b>：<span data-scoring-desc>按题型自动判定</span></div>
          </div>
          <div data-answer-preview style="margin-top:6px;font-size:var(--f-xs);color:var(--ink-3)"></div>
        </div>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">选项（一行一个，选择题才需要）</div>
          <textarea data-e="optionsText" rows="7" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
            placeholder="A. 第一项&#10;B. 第二项&#10;C. 第三项&#10;D. 第四项">${esc(d.optionsText ?? (d.options ?? []).join('\n'))}</textarea>
        </label>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">解析（可空）</div>
          <textarea data-e="solution" rows="8" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical">${esc(d.solution ?? '')}</textarea>
        </label>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">标签（逗号分隔）</div>
          <input data-e="tags" value="${esc(d.tags)}" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
        </label>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">年级（规矩 D68 必填）</div>
            <select data-e="grade" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              ${GRADES.map((g) => `<option value="${g}" ${g === (d.grade ?? '') ? 'selected' : ''}>${g || '（未填）'}</option>`).join('')}
            </select>
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">来源（真题/模拟/自编…）</div>
            <select data-e="source" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
              ${SOURCES.map((v) => `<option value="${v}" ${v === (d.source ?? '') ? 'selected' : ''}>${v || '（未填）'}</option>`).join('')}
            </select>
          </label>
        </div>
        <!-- 2026-11-17 真题三标签：分年份/春考夏考/地区收录。日常录题可留空，真题才填。 -->
        <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;padding:9px 11px;border:1px dashed var(--line);border-radius:10px">
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">年份</div>
            <select data-e="year" style="width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff">
              <option value="">（未标）</option>
              ${yearOptions(d.year ?? '').map((y) => `<option value="${y}" ${y === String(d.year ?? '') ? 'selected' : ''}>${y}</option>`).join('')}
            </select>
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">考试类型</div>
            <select data-e="examType" style="width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff">
              ${EXAM_TYPES.map(([v, label]) => `<option value="${v}" ${v === (d.examType ?? '') ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">地区</div>
            <input data-e="region" value="${esc(d.region ?? '')}" list="region-list" placeholder="如 山东" style="width:100%;padding:7px 9px;border:1px solid var(--line);border-radius:9px;font:inherit">
            <datalist id="region-list">${REGIONS.filter(Boolean).map((r) => `<option value="${r}"></option>`).join('')}</datalist>
          </label>
        </div>
        ${chapterEditorField(d, state.chapters ?? [])}
        <div style="margin-top:10px">
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">知识点（可多选，用于筛题和学情）</div>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <span data-concept-chips style="display:flex;gap:6px;flex-wrap:wrap"></span>
            <button class="btn" data-pick-concept>选择知识点</button>
          </div>
        </div>
      </div>
      <div data-check style="margin-top:12px"></div>
      <div class="row" style="margin-top:8px">
        <button class="btn btn-primary" data-save>${d.id ? '保存修改' : '入库'}</button>
        <button class="btn" data-precheck>先查重</button>
        <span data-save-msg style="font-size:var(--f-sm);color:var(--bad)"></span>
      </div>`;

    box.querySelectorAll('[data-e]').forEach((inp) => {
      inp.addEventListener('input', () => { state.editing[inp.dataset.e] = inp.value; });
      inp.addEventListener('change', () => { state.editing[inp.dataset.e] = inp.value; });
    });
    // 换学科时，题型下拉要跟着换成该学科的题型表
    box.querySelector('[data-e="subject"]')?.addEventListener('change', (e) => {
      const t = box.querySelector('[data-e="type"]');
      if (!t) return;
      const types = getSubject(e.target.value).types;
      t.innerHTML = Object.entries(types).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
      state.editing.type = Object.keys(types)[0];
    });

    /** 实时预览：题干 + 选项 + 答案，边改边看 */
    function paintLive() {
      const live = box.querySelector('[data-live]');
      if (!live) return;
      const e = state.editing ?? {};
      const opts = String(e.optionsText ?? '').split('\n').map((x) => x.trim()).filter(Boolean);
      live.innerHTML = `
        <div data-jump="stem">${renderMod.mathStr(e.stem ?? '') || '<span style="color:var(--ink-3)">（题干空的）</span>'}</div>
        ${opts.length ? `<div data-jump="optionsText" style="margin-top:8px">${opts.map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
        ${String(e.answer ?? '').trim() ? `<div data-jump="answer" style="margin-top:8px;color:#067647">答案：${renderMod.mathStr(e.answer)}</div>` : ''}
        ${String(e.solution ?? '').trim() ? `<div data-jump="solution" style="margin-top:8px;color:var(--ink-2)">解析：${renderMod.mathStr(e.solution)}</div>` : ''}
      `;
      // 判分说明 + 多答案预览：老师边填边看「这题会怎么判」，不用懂规则字段
      const descEl = box.querySelector('[data-scoring-desc]');
      const previewEl = box.querySelector('[data-answer-preview]');
      if (descEl) {
        const preview = collectQuestion(e, state.chapters ?? []);
        descEl.textContent = describeRule(scoringRuleFor(preview, { score: Number(e.score) || 5 }));
      }
      if (previewEl) {
        const v = answersFromEditor(e.answer ?? '');
        const lines = String(e.answer ?? '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
        const multi = lines.filter((l) => /[|｜]/.test(l)).length;
        if (!lines.length) previewEl.textContent = '';
        else if (multi) {
          const detail = lines.map((l, i) => `${i + 1}) ${l.split(/[|｜]/).map((x) => x.trim()).filter(Boolean).join(' / ')}`).join('；');
          previewEl.textContent = `将按 ${lines.length} 个空判分，同一空的多种写法都算对：${detail}`;
        } else if (lines.length > 1) {
          previewEl.textContent = `将按 ${lines.length} 个空逐空给分（一行一个空）`;
        } else {
          previewEl.textContent = `单个答案：主答案「${v.answer}」${v.answers.length > 1 ? `，另有 ${v.answers.length - 1} 种可接受写法` : ''}`;
        }
      }
    }
    paintLive();
    box.querySelectorAll('[data-e]').forEach((f) => {
      f.addEventListener('input', paintLive);
      f.addEventListener('change', paintLive);
    });
    box.querySelector('[data-live]')?.addEventListener('click', (ev) => {
      const hit = ev.target.closest('[data-jump]');
      if (!hit) return;
      const f = box.querySelector(`[data-e="${hit.dataset.jump}"]`);
      if (f) { f.focus(); f.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    });
    renderConceptChips(box);
    box.querySelector('[data-pick-concept]')?.addEventListener('click', async () => {
      const picked = await openConceptPicker(state.editing?.conceptIds ?? []);
      if (picked === null) return;
      state.editing.conceptIds = picked;
      await renderConceptChips(box);
    });

    installPasteSanitizer(box);
    box.querySelector('[data-fix-format]')?.addEventListener('click', () => {
      let n = 0;
      box.querySelectorAll('[data-e]').forEach((inp) => {
        if (!('value' in inp)) return;
        const v = normalizeMixedMathText(inp.value);
        if (v !== inp.value) { inp.value = v; state.editing[inp.dataset.e] = v; inp.dispatchEvent(new Event('input', { bubbles: true })); n += 1; }
      });
      toast(n ? `已修复 ${n} 个字段的格式` : '没有需要修复的格式', 3000);
    });
    box.querySelector('[data-cancel]')?.addEventListener('click', close);
    const collect = () => collectQuestion(state.editing, state.chapters ?? []);
    box.querySelector('[data-precheck]')?.addEventListener('click', async () => {
      const res = await bank.similarityCheck(collect());
      renderCheckResult({ host: box.querySelector('[data-check]'), res });
    });
    box.querySelector('[data-save]')?.addEventListener('click', async () => {
      const msg = box.querySelector('[data-save-msg]');
      msg.textContent = '';
      try {
        const res = await bank.save(collect());
        renderCheckResult({ host: box.querySelector('[data-check]'), res: res.check });
        if (res.check.level === 'duplicate') {
          msg.textContent = `注意：和已有题几乎一样（${res.check.matches[0].score}%），已入库`;
        }
        state.editing = null;
        paint();
        await refresh();
        onClose?.();
      } catch (err) {
        msg.textContent = humanError(err);
      }
    });
  }

  return { paint, close };
}
