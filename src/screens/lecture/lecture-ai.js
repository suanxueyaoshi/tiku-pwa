// 讲义页 · 就地「备课包」（教案框架 / 课件页纲 / 随堂提问）
// 把原先锁在 AI 助理工作台的备课包搬到讲义页：填个课题就地出草稿，逐块能改，采纳才写进讲义。
// 铁律：教案 / 页纲是本地模板打底，模型只补一句教学重点；随堂提问优先从自己题库挑；采纳 = 人工闸门，AI 不直接定稿。
import * as studio from '../../modules/assistant/studio/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { withStateProgress } from '../../ui/progress.js';

const h = (s) => esc(String(s ?? ''));

export function lectureAiHtml() {
  return `<div class="card lecture-ai" data-lecture-ai>
    <h2>✦ AI 生成教案 <span class="badge">就在这一页</span></h2>
    <p class="hint" style="margin:0 0 10px">
      写下课题，就地出<b>教案框架 + 课件页纲 + 随堂提问</b>的草稿：逐块能改，点「采纳写进讲义」才落到下面的正文里——
      <b>不用再去 AI 助理复制粘贴</b>。没连模型也能用（本地模板），接了 AI 补一句教学重点；随堂提问优先从你自己的题库挑。
    </p>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <label class="hint">课题 <input data-lai-topic placeholder="导数的应用" style="width:180px;padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>
      <label class="hint">课时 <input type="number" data-lai-min value="45" min="20" max="90" style="width:66px;padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit"> 分钟</label>
      <button class="btn btn-primary" data-lai-go>生成教案草稿</button>
    </div>
    <div class="hint" data-lai-state style="margin-top:6px"></div>
    <div data-lai-out style="margin-top:10px"></div>
  </div>`;
}

/**
 * 绑定就地备课包。
 * deps: { toast(msg), writeBlocks(pack) -> Promise, currentTopic() -> string }
 *   writeBlocks 由讲义页提供：把 pack 映射成本页的讲义块并写入当前讲义。
 * 返回 { makePack(topic?) } 供 pending 跳转自动触发。
 */
export function bindLectureAi(el, deps = {}) {
  const root = el.querySelector('[data-lecture-ai]');
  if (!root || root.dataset.bound === '1') return null;
  root.dataset.bound = '1';

  const input = root.querySelector('[data-lai-topic]');
  const minInput = root.querySelector('[data-lai-min]');
  const out = root.querySelector('[data-lai-out]');
  const stateEl = root.querySelector('[data-lai-state]');
  const ctx = { pack: null };
  const setState = withStateProgress(stateEl, (t) => { if (stateEl) stateEl.textContent = t || ''; });
  const toast = (m) => deps.toast?.(m);

  async function makePack(topic) {
    const t = String(topic ?? input?.value ?? '').trim();
    if (!t) { toast('先写一个课题，比如「导数的应用」'); input?.focus(); return; }
    if (input) input.value = t;
    setState('正在起教案框架…');
    try {
      const c = await studio.loadContext({ days: 30, withReport: true }).catch(() => ({ pool: [], report: null, concepts: [] }));
      const weak = (c.report?.weakestConcepts ?? []).map((x) => x.name ?? x.conceptId);
      const pack = await studio.createPrepPack({
        topic: t,
        minutes: Number(minInput?.value) || 45,
        wrongConcepts: weak,
        pool: c.pool,
        conceptIds: weak.length ? [] : (c.concepts ?? []).slice(0, 3).map((x) => x.id),
      });
      ctx.pack = pack;
      out.innerHTML = `${pack.demoNote ? `<p class="hint">${h(pack.demoNote)}</p>` : ''}
        <details class="ai-subject" open><summary>教案框架</summary><div class="ai-subject-body" style="padding:8px 10px">
          <b>目标</b><ul style="margin:4px 0;padding-left:20px">${pack.plan.objectives.map((x) => `<li>${h(x)}</li>`).join('')}</ul>
          <b>流程</b><ol style="margin:4px 0;padding-left:20px">${pack.plan.steps.map((s) => `<li>${h(s.name)}（${s.minutes} 分钟）：${h(s.text)}</li>`).join('')}</ol>
          <b>板书</b><div class="hint">${h((pack.plan.board ?? []).join(' / '))}</div></div></details>
        <details class="ai-subject"><summary>课件页纲（${pack.slides.length} 页）</summary><div class="ai-subject-body" style="padding:8px 10px"><ol style="margin:4px 0;padding-left:20px">${pack.slides.map((s) => `<li><b>${h(s.title)}</b>：${h(s.bullets.join('；'))}</li>`).join('')}</ol></div></details>
        <details class="ai-subject"><summary>随堂提问（题库 ${pack.warmup.fromBank} 题）</summary><div class="ai-subject-body" style="padding:8px 10px"><ul style="margin:4px 0;padding-left:20px">${pack.warmup.picked.map((q) => `<li>${h(q.stem)}</li>`).join('')}${pack.warmup.oral.map((q) => `<li>${h(q)}</li>`).join('')}</ul></div></details>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <button class="btn btn-primary" data-lai-adopt>采纳写进讲义</button>
          <button class="btn" data-lai-retry>重新生成</button>
        </div>
        <p class="hint" style="margin:6px 0 0">采纳后作为可编辑的讲义块落到正文，逐块都能再改；这里只是草稿，没有替你定稿。</p>`;
      setState(`已生成：${pack.title}`);
      out.querySelector('[data-lai-adopt]')?.addEventListener('click', async () => {
        try {
          await deps.writeBlocks?.(pack);
          toast('教案草稿已写进讲义，可逐块修改');
          out.querySelector('[data-lai-adopt]').disabled = true;
        } catch (e) { setState(humanError(e)); }
      });
      out.querySelector('[data-lai-retry]')?.addEventListener('click', () => makePack(t));
    } catch (e) {
      setState(humanError(e));
    }
  }

  root.querySelector('[data-lai-go]')?.addEventListener('click', () => makePack(input?.value));
  input?.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); makePack(input.value); } });
  return { makePack };
}
