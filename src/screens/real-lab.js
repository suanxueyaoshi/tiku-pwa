// 真题教研台（阶段 2+3）：命题规律分析 + 细目表出模拟题草稿 + 人工闸门。
// 用户口径：真题纯自用教研、先铺数学。
// 铁律：AI 只出草稿候选（答案/解析留空），老师补答案+逐关核对+点确认入库才写题库；
//       不静默换模型；查重提示不替代老师判断。报告/草稿都不写题库。
import * as bank from '../modules/bank/index.js';
import * as concept from '../modules/concept/index.js';
import { analyzePatterns, analysisLine, analysisBrief } from '../modules/bank/real-pattern.js';
import { generateQuestionDraft, genModelOptions } from '../modules/bank/question-gen.js';
import * as ai from '../modules/ai/index.js';
import { askText } from '../modules/assistant/studio/llm.js';
import { EXAM_TYPES, examTypeLabel, REGIONS } from '../modules/bank/exam-meta.js';
import { subjectOptionsHtml } from '../modules/subject/index.js';
import { answersFromEditor } from './bank/editor-model.js';
import { scoringRuleFor } from '../modules/practice/scoring-rules.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { humanError } from '../ui/errors.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'real-lab', title: '真题教研台', group: '备课', badge: '命题规律 · 出模拟题' };

const state = {
  tab: 'pattern',
  subject: 'math', year: '', examType: '', region: '',
  report: null, aiNote: '',
  spec: { point: '', type: 'choice', difficulty: 'medium', score: 5, requirement: '' },
  model: '', refs: [], draft: null, generating: false,
  checks: { fact: false, context: false, difficulty: false }, answer: '', solution: '',
};

/**
 * 把「草稿 + 老师补的答案」组装成可入库题目。
 * 单独抽成纯函数是为了让测试能直接跑 bank.validate——题库唯一硬门槛是
 * parts 必须非空、答案放 parts[0]，少一个字段 saved 必抛 E_VALIDATION。
 * 口径与 bank/editor-model.js 的 collectQuestion 完全一致（顶层 answer 是主答案，
 * parts[0].answer 供判分，一空多写法用「或」、多空一行一个空）。
 */
export function buildCandidateQuestion(draft, { answer = '', solution = '', subject = 'math', checks = {} } = {}) {
  const variant = answersFromEditor(answer);
  const score = Number(draft?.score) || 5;
  const q = {
    stem: draft?.stem ?? '', options: draft?.options ?? [], type: draft?.type ?? 'solution',
    difficulty: draft?.difficulty ?? 'medium', score,
    tags: draft?.point ? [draft.point] : [],
    subject, source: '模拟(AI辅助)',
    answer: variant.answer,
    answers: variant.answers,
    parts: [{ no: '', stem: '', answer: variant.answerFull || variant.answer, solution: solution ?? '', score }],
    aiMeta: { source: 'question-gen', model: draft?.model ?? '', verifiedAt: Date.now(), checks: { ...checks } },
  };
  q.scoring = scoringRuleFor(q, { score });
  return q;
}

/** 取当前筛选下的真题集合（复用 bank.list 的 scope=real 通道） */
async function loadRealQuestions() {
  const r = await bank.list({ scope: 'real', subject: state.subject, year: state.year, examType: state.examType, region: state.region, limit: 1000 });
  return Array.isArray(r) ? r : (r?.items ?? r?.list ?? []);
}

function filterBarHtml() {
  return `<div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:12px">
    <b>学科</b><select data-subject style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${subjectOptionsHtml(state.subject)}</select>
    <b>年份</b><select data-year style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"><option value="">全部</option>${[...new Set([new Date().getFullYear() - 1, new Date().getFullYear() - 2, new Date().getFullYear() - 3, new Date().getFullYear() - 4, new Date().getFullYear() - 5])].map((y) => `<option value="${y}"${String(state.year) === String(y) ? ' selected' : ''}>${y}</option>`).join('')}</select>
    <b>考型</b><select data-exam style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${EXAM_TYPES.map(([v, l]) => `<option value="${v}"${state.examType === v ? ' selected' : ''}>${l}</option>`).join('')}</select>
    <b>地区</b><select data-region style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"><option value="">全部</option>${REGIONS.filter(Boolean).map((r) => `<option value="${r}"${state.region === r ? ' selected' : ''}>${r}</option>`).join('')}</select>
  </div>`;
}

function patternHtml() {
  const r = state.report;
  if (!r) return `<div class="card"><button class="btn btn-primary btn-xs" data-analyze style="margin-bottom:10px">分析命题规律</button><p class="hint" data-empty>点「分析命题规律」开始，报告只在这里显示，不写库、不改正式题。</p></div>`;
  const bar = (rows, labelKey, countKey) => {
    if (!rows.length) return '<p class="hint">这一项没有可统计的数据</p>';
    const max = rows[0][countKey] || 1;
    return rows.map((x) => `<div style="margin-bottom:6px"><div class="row" style="font-size:var(--f-sm)"><span>${esc(String(x[labelKey]))}</span><span class="spacer"></span><span class="hint">${x[countKey]} 题 · ${x.pct ?? Math.round(x[countKey] / max * 100)}%</span></div><div style="height:7px;background:var(--line-soft);border-radius:6px;overflow:hidden"><i style="display:block;height:100%;background:var(--brand);width:${Math.max(6, (x[countKey] / max) * 100)}%"></i></div></div>`).join('');
  };
  const d = r.difficulties;
  return `<div class="card">
    <div class="row" style="margin-bottom:8px"><button class="btn btn-xs" data-analyze>重新分析</button><button class="btn btn-xs" data-ai-note>AI 解读（可选）</button><span class="hint">${state.aiNote ? '' : '本地统计零成本；AI 解读要联网，可不用'}</span></div>
    <b>${esc(analysisLine(r))}</b>
    ${state.aiNote ? `<div class="note" style="margin-top:10px"><b>AI 解读</b>（可选增强，报告本身是本地统计）：<div style="margin-top:5px;white-space:pre-wrap">${esc(state.aiNote)}</div></div>` : ''}
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:14px">
      <div><h3>高频考点</h3>${bar(r.concepts, 'name', 'count')}</div>
      <div><h3>常考设问</h3>${bar(r.asks, 'name', 'count')}</div>
    </div>
    <h3>难度分布</h3>
    <div class="row" style="gap:8px;flex-wrap:wrap">${['easy', 'medium', 'hard', 'unknown'].map((k) => `<span class="badge">${{ easy: '易', medium: '中', hard: '难', unknown: '未标' }[k]} ${d[k]} 题 · ${d.pct[k]}%</span>`).join('')}</div>
    <p class="hint" style="margin-top:12px">${r.coverage.withoutTags} 道真题没标考点，建议在校对页/题库补标签后再分析，结果更准。</p>
  </div>`;
}

function specHtml() {
  const d = state.draft;
  const checkBox = (k, label) => `<label style="display:flex;gap:6px;align-items:center;font-size:var(--f-sm);margin-bottom:5px"><input type="checkbox" data-check="${k}"${state.checks[k] ? ' checked' : ''}> ${label}</label>`;
  const ready = state.checks.fact && state.checks.context && state.checks.difficulty && state.answer.trim();
  return `<div class="card">
    <h3>双向细目表（先定考什么）</h3>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <label>知识点 <input data-spec="point" value="${esc(state.spec.point)}" placeholder="如：函数与导数" style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>
      <label>题型 <select data-spec="type" style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${[['choice', '选择题'], ['fill', '填空题'], ['solution', '解答题']].map(([v, l]) => `<option value="${v}"${state.spec.type === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>难度 <select data-spec="difficulty" style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${[['easy', '易'], ['medium', '中'], ['hard', '难']].map(([v, l]) => `<option value="${v}"${state.spec.difficulty === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      <label>分值 <input data-spec="score" type="number" min="1" max="20" value="${state.spec.score}" style="width:64px;padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>
    </div>
    <label style="display:block;font-size:var(--f-sm);margin-top:8px">特别要求（可选） <input data-spec="requirement" value="${esc(state.spec.requirement)}" placeholder="如：保留考点换数据、不要照抄真题" style="width:100%;padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>
    <div class="row" style="gap:8px;margin-top:10px;flex-wrap:wrap">
      <label>本次模型 <select data-model style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">${genModelOptions(state.model)}</select></label>
      <button class="btn btn-primary btn-xs" data-gen ${state.generating ? 'disabled' : ''}>${state.generating ? '生成中…' : 'AI 出草稿'}</button>
      <span class="hint" style="margin:0">${ai.isReady() ? '' : '未接入 AI（可在设置里配置）；草稿生成需要 AI。'}</span>
    </div>
  </div>
  ${d ? `<div class="card">
    <div class="row"><b>草稿候选</b><span class="tag warn">未入库</span><span class="tag">${esc(d.source)}</span><span class="spacer"></span><span class="hint">${esc(d.note || '')}</span></div>
    <div style="margin:10px 0;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--line-soft)">${esc(d.stem)}${(d.options || []).length ? `<div style="margin-top:6px">${d.options.map((o, i) => `<div>${'ABCD'[i]}. ${esc(o)}</div>`).join('')}</div>` : ''}</div>
    <div class="note warn">答案与解析由 AI 故意留空——必须老师自己填，这是硬规矩。</div>
    <div class="row" style="gap:20px;flex-wrap:wrap;margin-top:10px">
      <label style="flex:1;min-width:220px">答案 <textarea data-answer rows="2" placeholder="老师填写" style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc(state.answer)}</textarea></label>
      <label style="flex:1;min-width:220px">解析 <textarea data-solution rows="2" placeholder="老师填写（可选）" style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc(state.solution)}</textarea></label>
    </div>
    <h3>人工闸门（三关全过 + 填了答案才能入库）</h3>
    ${checkBox('fact', '事实关：题干条件自洽、数据算得出答案')}
    ${checkBox('context', '情境关：和真题不雷同、没有照抄')}
    ${checkBox('difficulty', '难度关：符合细目表要求的难度')}
    <div class="row" style="gap:8px;margin-top:10px"><button class="btn btn-primary btn-xs" data-commit ${ready ? '' : 'disabled'} title="${ready ? '写回题库并留痕' : '先填答案、勾满三关'}">确认入库</button><span class="hint">${ready ? '入库后可在组卷里选用' : '三关没过或答案没填，按钮不会亮'}</span></div>
  </div>` : ''}`;
}

export async function render(el) {
  const s = await bank.list({ scope: 'real', subject: state.subject, limit: 1 });
  void s;
  el.innerHTML = `<div class="row" style="margin-bottom:10px">
      <h1 class="h1" style="margin:0">真题教研台</h1><span class="badge">自用教研 · 先铺数学</span>
      <span class="spacer"></span><button class="btn" data-back>回题库</button>
    </div>
    <p class="lede">分析真题命题规律、按细目表出模拟题草稿。<b>AI 出的只是草稿，答案留空，必须你补齐并逐关核对后才入库。</b></p>
    <div class="tabs" style="display:flex;gap:8px;margin-bottom:14px">
      <button class="btn btn-xs ${state.tab === 'pattern' ? 'btn-primary' : ''}" data-tab="pattern">命题规律</button>
      <button class="btn btn-xs ${state.tab === 'gen' ? 'btn-primary' : ''}" data-tab="gen">细目表出模拟题</button>
    </div>
    ${filterBarHtml()}
    <div data-panel>${state.tab === 'pattern' ? patternHtml() : specHtml()}</div>`;

  const panel = el.querySelector('[data-panel]');
  const reload = async () => {
    if (state.tab === 'pattern') {
      const list = await loadRealQuestions();
      state.report = analyzePatterns(list);
      state.aiNote = '';
      panel.innerHTML = patternHtml();
      bindPanel();
    } else {
      const list = await loadRealQuestions();
      state.refs = list.slice(0, 30); // 参考真题池（只取题干前160字喂 AI）
      panel.innerHTML = specHtml();
      bindPanel();
    }
  };
  const bindPanel = () => {
    panel.querySelector('[data-analyze]')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true; e.currentTarget.textContent = '分析中…';
      await reload();
    });
    panel.querySelector('[data-ai-note]')?.addEventListener('click', async (e) => {
      if (!ai.isReady()) { toast('未接入 AI；本地统计已经可用'); return; }
      e.currentTarget.disabled = true; e.currentTarget.textContent = 'AI 解读中…';
      try {
        const r = await askText([
          { role: 'system', content: '你是教研员。根据给定的真题统计，用大白话给出2-3条教学建议，不要编数据，200字以内。' },
          { role: 'user', content: analysisBrief(state.report) },
        ], '', { task: 'pattern' });
        state.aiNote = r.text || r.error || '';
        panel.innerHTML = patternHtml(); bindPanel();
      } catch (err) { toast('AI 解读失败：' + humanError(err)); e.currentTarget.disabled = false; e.currentTarget.textContent = 'AI 解读（可选）'; }
    });
    panel.querySelectorAll('[data-spec]').forEach((i) => i.addEventListener('input', () => {
      const k = i.dataset.spec; state.spec[k] = (k === 'score') ? Number(i.value) : i.value;
    }));
    panel.querySelector('[data-model]')?.addEventListener('change', (e) => { state.model = e.target.value; });
    panel.querySelector('[data-gen]')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true; e.currentTarget.textContent = '生成中…'; state.generating = true;
      try {
        const d = await generateQuestionDraft({ ...state.spec, subject: state.subject }, state.model, state.refs);
        // 入库前查重（只提示不拦；老师最终把关）
        const near = await bank.similarityCheck({ stem: d.stem }).catch(() => null);
        state.draft = d; state.answer = ''; state.solution = '';
        state.checks = { fact: false, context: false, difficulty: false };
        panel.innerHTML = specHtml(); bindPanel();
        if (near && ['duplicate', 'similar', 'related'].includes(near.level)) toast(`草稿已出；查重提示：和已有题${near.level === 'duplicate' ? '几乎一样' : '相似'}，请确认不雷同`);
        else toast('草稿已出：答案留空，请补齐并过三关');
      } catch (err) { toast('生成失败：' + humanError(err)); e.currentTarget.disabled = false; e.currentTarget.textContent = 'AI 出草稿'; }
      finally { state.generating = false; }
    });
    panel.querySelectorAll('[data-check]').forEach((i) => i.addEventListener('change', () => {
      state.checks[i.dataset.check] = i.checked;
      const ready = state.checks.fact && state.checks.context && state.checks.difficulty && state.answer.trim();
      const btn = panel.querySelector('[data-commit]');
      if (btn) btn.disabled = !ready;
    }));
    panel.querySelector('[data-answer]')?.addEventListener('input', (e) => {
      state.answer = e.target.value;
      const ready = state.checks.fact && state.checks.context && state.checks.difficulty && state.answer.trim();
      const btn = panel.querySelector('[data-commit]');
      if (btn) btn.disabled = !ready;
    });
    panel.querySelector('[data-solution]')?.addEventListener('input', (e) => { state.solution = e.target.value; });
    panel.querySelector('[data-commit]')?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        const q = buildCandidateQuestion(state.draft, {
          answer: state.answer, solution: state.solution, subject: state.subject, checks: state.checks,
        });
        await bank.save(q);
        state.draft = null; state.answer = ''; state.solution = '';
        state.checks = { fact: false, context: false, difficulty: false };
        panel.innerHTML = specHtml(); bindPanel();
        toast('已入库，可在组卷里选用（来源标为 模拟(AI辅助)）');
      } catch (err) { toast('入库失败：' + humanError(err)); e.currentTarget.disabled = false; }
    });
  };

  // 常驻绑定
  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', async () => {
    state.tab = b.dataset.tab;
    await render(el);
  }));
  el.querySelector('[data-back]')?.addEventListener('click', () => goScreen('bank'));
  el.querySelector('[data-subject]')?.addEventListener('change', (e) => { state.subject = e.target.value; render(el); });
  el.querySelector('[data-year]')?.addEventListener('change', (e) => { state.year = e.target.value; render(el); });
  el.querySelector('[data-exam]')?.addEventListener('change', (e) => { state.examType = e.target.value; render(el); });
  el.querySelector('[data-region]')?.addEventListener('change', (e) => { state.region = e.target.value; render(el); });

  // 首次：gen tab 需要真题当参考池就先加载；pattern tab 等老师点「分析」再算（零成本但不白算）
  if (state.tab === 'gen' && !state.refs.length) await loadRealQuestions().then((list) => { state.refs = list.slice(0, 30); });
  bindPanel();
}
