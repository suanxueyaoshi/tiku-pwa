// AI 工作台 · 十个动作面板（HTML + 事件）
// 每个面板只做两件事：给一段 HTML、把事件绑到结果容器上。状态与数据都在 studio.js 的 ctx 里。
import * as studio from '../../modules/assistant/studio/index.js';
import { esc } from '../../ui/util.js';
import { mathStr } from '../../modules/render/index.js';
import { createProgress } from '../../ui/progress.js';

const h = (s) => esc(String(s ?? ''));
// AI 动作等待态：文字 + 统一不确定进度条。动作完成后调用方会整体覆盖 innerHTML，
// 进度条随之消失，不需要单独收尾。
const busyNote = (host, msg) => {
  if (!host) return note(msg);
  // 先写文字，再在同一个容器里挂进度条（createProgress 只往 host 里加自己的节点，不覆盖文字）
  host.innerHTML = note(msg);
  createProgress(host).busy(msg);
  return host.innerHTML;
};
const stemHtml = (s) => mathStr(String(s ?? ''));
const SUBJECTS = [['math', '数学'], ['chinese', '语文'], ['english', '英语'], ['unclassified', '未分类']];
const DIFFS = [['easy', '基础'], ['medium', '中等'], ['hard', '较难']];

const opt = (list, cur) => list.map(([v, l]) => `<option value="${h(v)}"${String(cur) === String(v) ? ' selected' : ''}>${h(l)}</option>`).join('');
const note = (msg, kind = '') => msg ? `<p class="ai-studio-note ${kind}">${h(msg)}</p>` : '';
const row = (label, inner) => `<label class="ai-studio-field"><span>${h(label)}</span>${inner}</label>`;

/** 打印 / 投屏：打开一个新窗口塞进自带样式的 HTML。 */
function openPreview(html, title, { print = false, onBlocked = null } = {}) {
  const w = window.open('', '_blank');
  if (!w) { onBlocked?.('浏览器拦住了新窗口：请允许弹窗，或改用「下载」'); return false; }
  w.document.title = title || '预览';
  w.document.write(html);
  w.document.close();
  if (print) setTimeout(() => { w.focus(); w.print(); }, 400);
  return true;
}

async function copyText(text, onDone, onFail) {
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    onDone?.('已复制，可以直接粘到微信群 / 教案里');
  } catch { onFail?.('浏览器不让复制，请选中上面的文字手动复制'); }
}

/** 各面板共用的「选一张卷子」下拉，异步填充一次并缓存。 */
function paperSelect(id, { label = '选一张卷子' } = {}) {
  return `<label class="ai-studio-field"><span>${h(label)}</span><select data-paper-select="${h(id)}"><option value="">加载中…</option></select></label>`;
}

async function fillPaperSelect(root, ctx) {
  const sels = root.querySelectorAll('[data-paper-select]');
  if (!sels.length) return;
  if (!ctx.state.options) ctx.state.options = await studio.listPaperOptions().catch(() => []);
  const list = ctx.state.options;
  for (const sel of sels) {
    const cur = ctx.state.paperId ?? '';
    sel.innerHTML = list.length
      ? `<option value="">请选择…</option>` + list.map((p) => `<option value="${h(p.id)}"${String(cur) === String(p.id) ? ' selected' : ''}>${h(p.title)}（${p.count} 题）</option>`).join('')
      : `<option value="">还没有卷子：先去组卷页生成一张</option>`;
  }
}

function bindPaperSelect(root, ctx, { onChange = null } = {}) {
  fillPaperSelect(root, ctx);
  root.querySelectorAll('[data-paper-select]').forEach((sel) => sel.addEventListener('change', () => {
    ctx.state.paperId = sel.value;
    if (ctx.state.lastResult && ctx.state.lastResult.paperId !== sel.value) ctx.state.lastResult = null;
    onChange?.(sel.value);
  }));
}

const actions = {
  /* ---------- ① 一句话出卷：先给一张可改的计划，老师点头才成卷 ---------- */
  paper: {
    html(c) {
      const p = c.state.plan;
      if (!p) return `<div class="ai-studio-sub"><h3>一句话出卷</h3><p class="hint">在上面输入框写一句，比如「高二数学 导数 20题 8选择4填空4解答 中等」，助理会先给一张可改的计划。</p></div>`;
      const mix = studio.TYPES.map((t) => {
        const n = (p.breakdown ?? []).find((x) => x.type === t.id)?.count ?? 0;
        return row(t.label, `<input type="number" min="0" max="60" value="${n}" data-plan-mix="${h(t.id)}" style="width:64px">`);
      }).join('');
      return `<div class="ai-studio-sub">
        <h3>卷子计划 <span class="badge">${p.source === 'ai' ? '模型补了语义' : '本地规则版'}</span></h3>
        <p class="ai-studio-plan">${h(studio.describePlan(p)).replace(/\n/g, '<br>')}</p>
        ${note(c.state.aiNote)}
        <div class="ai-studio-grid">
          ${row('标题', `<input data-plan-title value="${h(p.title)}">`)}
          ${row('科目', `<select data-plan-subject>${opt(SUBJECTS, p.subject)}</select>`)}
          ${row('年级', `<input data-plan-grade value="${h(p.grade)}" placeholder="高二">`)}
          ${row('教材', `<input data-plan-book value="${h(p.textbook)}" placeholder="人教版">`)}
          ${row('班级', `<input data-plan-class value="${h(p.className)}" placeholder="3 班">`)}
          ${row('总题数', `<input type="number" min="1" max="60" value="${p.count}" data-plan-count style="width:74px">`)}
          ${row('难度', `<select data-plan-diff>${opt(DIFFS, p.difficulty)}</select>`)}
          ${row('知识点（逗号隔开）', `<input data-plan-concepts value="${h(p.conceptNames.join('、'))}" placeholder="导数、单调性">`)}
          ${mix}
        </div>
        <div class="ai-studio-btns">
          <button class="btn btn-primary" data-plan-create>按此计划成卷</button>
          <button class="btn" data-plan-reseed>换一批题</button>
          <button class="btn" data-act="memory">记住这些偏好</button>
        </div>
        <p class="hint">改完直接点「按此计划成卷」；也可以继续在输入框说「再难一点」「换成填空题」「多加 2 道」。</p>
        <div data-plan-out></div>
      </div>`;
    },
    bind(root, c) {
      const read = () => {
        const p = { ...(c.state.plan ?? {}) };
        const v = (sel) => root.querySelector(sel)?.value ?? '';
        p.title = v('[data-plan-title]');
        p.subject = v('[data-plan-subject]');
        p.grade = v('[data-plan-grade]');
        p.textbook = v('[data-plan-book]');
        p.className = v('[data-plan-class]');
        p.count = Number(v('[data-plan-count]')) || p.count;
        p.difficulty = v('[data-plan-diff]');
        p.conceptNames = v('[data-plan-concepts]').split(/[、,，\s]+/).filter(Boolean);
        p.breakdown = studio.TYPES.map((t) => ({ type: t.id, count: Number(root.querySelector(`[data-plan-mix="${t.id}"]`)?.value ?? 0) || 0 }))
          .filter((x) => x.count > 0);
        return studio.normalizePlan(p);
      };
      const save = () => { c.state.plan = read(); return c.state.plan; };
      root.querySelectorAll('[data-plan-mix], [data-plan-count]').forEach((i) => i.addEventListener('change', save));
      const create = async (seed) => {
        const p = save();
        const out = root.querySelector('[data-plan-out]');
        busyNote(out, '正在从你自己的题库挑题…');
        try {
          const r = await studio.createFromPlan(p, { pool: c.state.context?.pool, seed });
          c.state.paperId = r.id;
          c.state.lastResult = r;
          c.setProfile(studio.profileFromPlan(p));
          c.setProfile(studio.pushHistory(c.state.profile, { action: 'paper', text: p.title }));
          const miss = r.warnings.length ? `<br><span class="hint">${h(r.warnings.join('；'))}</span>` : '';
          out.innerHTML = `<div class="ai-studio-ok"><b>已成卷：${h(r.title)}</b><br>
            从题库挑了 ${r.picked} 题${r.short ? `，还差 ${r.short} 题（题库里符合条件的不够）` : ''}${miss}</div>
            <div class="ai-studio-btns">
              <button class="btn btn-primary" data-go-compose>去组卷页看</button>
              <button class="btn" data-act="export">拿去导出 / 打印</button>
              <button class="btn" data-act="swap">换掉不合适的题</button>
              <button class="btn" data-act="parallel">照这份再出一份</button>
            </div>`;
          c.toast(`已生成「${r.title}」`, 4000);
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      };
      root.querySelector('[data-plan-create]')?.addEventListener('click', () => create(c.state.seed ?? 1));
      root.querySelector('[data-plan-reseed]')?.addEventListener('click', () => {
        c.state.seed = Date.now() % 100000 + 1;
        create(c.state.seed);
      });
    },
  },

  /* ---------- ② 换一题 ---------- */
  swap: {
    html() {
      return `<div class="ai-studio-sub"><h3>换一题</h3>
        <p class="hint">选一张卷子，点某道题的「换一题」，给 10 道同考点同难度的备选，点一下就替换。</p>
        ${paperSelect('swap')}
        <div class="ai-studio-btns"><button class="btn" data-swap-load>读出卷子里的题</button></div>
        <div data-swap-list class="ai-studio-list"></div></div>`;
    },
    bind(root, c) {
      bindPaperSelect(root, c, { onChange: () => { root.querySelector('[data-swap-list]').innerHTML = ''; } });
      const load = async () => {
        const list = root.querySelector('[data-swap-list]');
        const id = root.querySelector('[data-paper-select]')?.value;
        if (!id) { list.innerHTML = note('先选一张卷子', 'bad'); return; }
        c.state.paperId = id;
        busyNote(list, '正在读题…');
        const r = await studio.paperQuestions(id).catch((e) => ({ error: c.humanError(e) }));
        if (r.error) { list.innerHTML = note(r.error, 'bad'); return; }
        c.state.swapPaper = r;
        list.innerHTML = r.rows.map((x, i) => `<div class="ai-studio-q">
          <div class="ai-studio-qstem"><b>${i + 1}.</b> ${x.q ? stemHtml(x.q.stem) : h('（题目已删除）')}</div>
          <div class="ai-studio-btns"><button class="btn btn-xs" data-swap-pick="${i}">换一题</button>
          ${x.q ? `<button class="btn btn-xs" data-explain-q="${h(x.q.id)}">看原题</button>` : ''}</div>
          <div data-swap-cand="${i}"></div></div>`).join('');
        list.querySelectorAll('[data-swap-pick]').forEach((b) => b.addEventListener('click', () => showCandidates(root, c, Number(b.dataset.swapPick))));
        list.querySelectorAll('[data-explain-q]').forEach((b) => b.addEventListener('click', () => c.showExplain(b.dataset.explainQ)));
      };
      root.querySelector('[data-swap-load]')?.addEventListener('click', load);
    },
  },

  /* ---------- ③ 照旧卷出同款卷 / AB 卷 ---------- */
  parallel: {
    html() {
      return `<div class="ai-studio-sub"><h3>同款卷 / AB 卷</h3>
        <p class="hint">照一份旧卷出题目不重样的新卷。「同款」保持考点与难度；「AB 卷」整体抬一档难度并打乱顺序。</p>
        ${paperSelect('parallel')}
        <div class="ai-studio-btns">
          <label class="hint"><input type="radio" name="ai-parallel-mode" value="same" checked> 同款卷</label>
          <label class="hint"><input type="radio" name="ai-parallel-mode" value="ab"> AB 卷（更难）</label>
          <button class="btn btn-primary" data-parallel-go>生成新卷</button>
        </div><div data-parallel-out></div></div>`;
    },
    bind(root, c) {
      bindPaperSelect(root, c);
      root.querySelector('[data-parallel-go]')?.addEventListener('click', async () => {
        const id = root.querySelector('[data-paper-select]')?.value;
        const out = root.querySelector('[data-parallel-out]');
        if (!id) { out.innerHTML = note('先选一张卷子', 'bad'); return; }
        const mode = root.querySelector('[name="ai-parallel-mode"]:checked')?.value ?? 'same';
        busyNote(out, '正在照着旧卷找不重样的题…');
        try {
          c.state.paperId = id;
          const r = await studio.createParallelPaper(id, { mode, seed: Date.now() % 100000 + 1, pool: c.state.context?.pool });
          out.innerHTML = `<div class="ai-studio-ok"><b>已生成：${h(r.title)}</b><br>
            ${r.replaced} / ${r.items.length} 道换成了题库里别的题${r.warnings.length ? `<br><span class="hint">${h(r.warnings.join('；'))}</span>` : ''}</div>
            <div class="ai-studio-btns"><button class="btn btn-primary" data-go-compose>去组卷页看</button><button class="btn" data-act="export">导出 / 打印</button></div>`;
          c.toast('新卷已生成', 4000);
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ④ 材料直接变题 ---------- */
  material: {
    html() {
      return `<div class="ai-studio-sub"><h3>材料直接变题</h3>
        <p class="hint">${h(studio.TEXT_HINT)}<br>${h(studio.FILE_HINT)}</p>
        <textarea data-mat-text rows="5" placeholder="1. 已知函数 f(x)=…，求…&#10;2. …&#10;&#10;参考答案&#10;1. …" style="width:100%;box-sizing:border-box"></textarea>
        <div class="ai-studio-btns">
          <label class="hint">科目 <select data-mat-subject>${opt(SUBJECTS, 'unclassified')}</select></label>
          <label class="btn" style="cursor:pointer">选文件<input type="file" data-mat-file accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,.webp" hidden></label>
          <span data-mat-filename class="hint"></span>
        </div>
        <div class="ai-studio-btns">
          <button class="btn" data-mat-preview>先预览切几道题</button>
          <button class="btn btn-primary" data-mat-go>切成题目草稿</button>
        </div><div data-mat-out></div></div>`;
    },
    bind(root, c) {
      // 「未分类」不是合法入库科目，界面上展示成「自动判断」
      const subj = root.querySelector('[data-mat-subject]');
      if (subj) subj.innerHTML = `<option value="auto">自动判断</option>` + opt(SUBJECTS.slice(0, 3), '');
      let file = null;
      const fileInput = root.querySelector('[data-mat-file]');
      fileInput?.addEventListener('change', () => {
        file = fileInput.files?.[0] ?? null;
        root.querySelector('[data-mat-filename]').textContent = file ? `已选：${file.name}` : '';
      });
      const subject = () => subj?.value || 'auto';
      const text = () => root.querySelector('[data-mat-text]')?.value ?? '';
      const show = (r) => {
        const out = root.querySelector('[data-mat-out]');
        const warn = (r.warnings ?? []).length ? `<br><span class="hint">${h(r.warnings.slice(0, 4).join('；'))}</span>` : '';
        return `<div class="ai-studio-ok"><b>${h(r.title || '材料')}</b>：切出 ${r.parsed ?? r.created ?? 0} 道${r.answered ? `，其中 ${r.answered} 道带回原卷答案` : ''}${warn}
          <br><span class="hint">${h(r.note ?? '')}</span></div>
          <div class="ai-studio-btns"><button class="btn btn-primary" data-go-proof>去「待校对」逐题确认</button></div>`;
      };
      root.querySelector('[data-mat-preview]')?.addEventListener('click', () => {
        const out = root.querySelector('[data-mat-out]');
        const r = studio.previewText(text(), { subject: subject() });
        out.innerHTML = r.questions.length
          ? `<p class="hint">预览：切出 ${r.questions.length} 题（还没入库）</p>` + r.questions.slice(0, 8).map((q) => `<div class="ai-studio-q"><b>${q.no}.</b> ${stemHtml(q.stem)}${q.hasAnswer ? ' <span class="badge ok">带答案</span>' : ''}</div>`).join('') + note(r.warnings.slice(0, 3).join('；'))
          : note(r.warnings.join('；') || '没切出题目', 'bad');
      });
      root.querySelector('[data-mat-go]')?.addEventListener('click', async () => {
        const out = root.querySelector('[data-mat-out]');
        busyNote(out, '正在切题…');
        try {
          let r;
          if (file) {
            const buf = await file.arrayBuffer();
            r = await studio.fromFile(file.name, new Uint8Array(buf), { subject: subject() });
          } else r = await studio.fromText(text(), { subject: subject() });
          out.innerHTML = show(r);
          c.toast(`已切出 ${r.created ?? r.parsed} 道题，去待校对确认`, 4000);
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ⑤ 错题变作业 ---------- */
  homework: {
    html(c) {
      return `<div class="ai-studio-sub"><h3>错题变作业</h3>
        <p class="hint">按班级共性错题，一次出「基础版 / 提升版」两套卷。数据来源可以选最近 30 天学情，或刚录入的批改结果。</p>
        <div class="ai-studio-btns">
          <label class="hint">数据 <select data-hw-src><option value="report">最近 30 天学情</option><option value="grading"${c.state.lastGrading ? ' selected' : ''}>本次批改结果</option></select></label>
          <label class="hint">每套 <input type="number" data-hw-count min="3" max="30" value="8" style="width:64px"> 题</label>
          <button class="btn btn-primary" data-hw-go>生成两套巩固卷</button>
        </div><div data-hw-out></div></div>`;
    },
    bind(root, c) {
      root.querySelector('[data-hw-go]')?.addEventListener('click', async () => {
        const out = root.querySelector('[data-hw-out]');
        const src = root.querySelector('[data-hw-src]')?.value ?? 'report';
        const count = Number(root.querySelector('[data-hw-count]')?.value) || 8;
        busyNote(out, '正在按错题找同知识点的题…');
        try {
          const report = src === 'grading' && c.state.lastGrading ? c.state.lastGrading : c.state.context?.report;
          const r = await studio.createHomeworkPapers({ report, pool: c.state.context?.pool, count });
          const paper = (x, label) => x ? `<button class="btn btn-xs" data-go-compose>${label}：${h(x.title)}（${x.count} 题）</button>` : `<span class="hint">${label}没生成（题库里没题）</span>`;
          out.innerHTML = `${r.wrong.length ? `<p class="hint">共性错题 ${r.wrong.length} 道；最该补：${h(r.topics.map((t) => `${t.name}（错 ${t.wrong} 人次）`).join('、') || '题目没挂知识点')}</p>` : ''}
            <div class="ai-studio-btns">${paper(r.basicPaper, '基础版')}${paper(r.advancedPaper, '提升版')}</div>
            ${note(r.warnings.slice(0, 3).join('；'))}
            <div class="ai-studio-btns"><button class="btn" data-act="review">据此生成讲评包</button></div>`;
          c.toast('两套巩固卷已生成', 4000);
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ⑥ 讲评包 ---------- */
  review: {
    html() {
      return `<div class="ai-studio-sub"><h3>讲评包</h3>
        <p class="hint">给「这节课讲哪 3 个点、典型错因、讲评顺序、配 2 道变式题」，能直接投屏或打印。</p>
        <div class="ai-studio-btns">
          <label class="hint">数据 <select data-rv-src><option value="report">最近 30 天学情</option><option value="grading">本次批改结果</option></select></label>
          <button class="btn btn-primary" data-rv-go>生成讲评包</button>
        </div><div data-rv-out></div></div>`;
    },
    bind(root, c) {
      root.querySelector('[data-rv-go]')?.addEventListener('click', async () => {
        const out = root.querySelector('[data-rv-out]');
        const src = root.querySelector('[data-rv-src]')?.value ?? 'report';
        busyNote(out, '正在排讲评顺序…');
        try {
          const report = src === 'grading' && c.state.lastGrading ? c.state.lastGrading : null;
          const pack = await studio.createReviewPack({ report, pool: c.state.context?.pool });
          c.state.reviewPack = pack;
          const topics = (pack.topics ?? []).map((t) => `<details class="ai-subject"><summary>${t.order}. ${h(t.name)} <span class="badge">错 ${t.wrong} 人次 · ${t.minutes} 分钟</span></summary>
            <div class="ai-subject-body"><b>典型错因</b><ul>${t.reasons.map((r) => `<li>${h(r)}</li>`).join('')}</ul>
            <b>配套变式题</b><ol>${t.variants.length ? t.variants.map((v) => `<li>${stemHtml(v.stem)}</li>`).join('') : '<li class="hint">题库里这个知识点还没有别的题</li>'}</ol></div></details>`).join('');
          out.innerHTML = `${pack.tip ? `<div class="ai-studio-ok">${h(pack.tip)}</div>` : ''}
            ${note(pack.demoNote || (pack.demo ? '本地规则版（没连 AI）' : ''))}
            <p class="hint">建议 ${pack.totalMinutes} 分钟 ｜ ${h((pack.notes ?? []).join(' '))}</p>
            ${topics || note('还没有错题数据：先做一次练习，或到「批改回流」录入结果。', 'bad')}
            <pre data-rv-text class="ai-studio-pre">${h(studio.reviewPackText(pack))}</pre>
            <div class="ai-studio-btns">
              <button class="btn btn-primary" data-rv-project>投屏 / 打印</button>
              <button class="btn" data-rv-copy>复制文本</button>
              <button class="btn" data-rv-download>下载 HTML</button>
            </div>`;
          const html = studio.reviewPackHtml(pack);
          out.querySelector('[data-rv-project]')?.addEventListener('click', () => openPreview(html, '课堂讲评包', { print: false, onBlocked: c.toast }));
          out.querySelector('[data-rv-copy]')?.addEventListener('click', () => copyText(studio.reviewPackText(pack), c.toast, c.toast));
          out.querySelector('[data-rv-download]')?.addEventListener('click', () => { c.downloadText(html, '课堂讲评包.html'); c.toast('已下载讲评包'); });
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ⑦ 助理记事儿 ---------- */
  memory: {
    html(c) {
      const p = c.state.profile ?? {};
      return `<div class="ai-studio-sub"><h3>助理记事儿</h3>
        <p class="hint">记住一次，以后说「出一份导数练习」就自动带上年级、教材、班级。也支持接着说「再难一点」「换成填空题」「多加 2 道」。</p>
        <div class="ai-studio-grid">
          ${row('年级', `<input data-mem-grade value="${h(p.grade)}" placeholder="高二">`)}
          ${row('教材', `<input data-mem-book value="${h(p.textbook)}" placeholder="人教版">`)}
          ${row('班级', `<input data-mem-class value="${h(p.className)}" placeholder="3 班">`)}
          ${row('常用科目', `<select data-mem-subject>${opt(SUBJECTS, p.subject)}</select>`)}
        </div>
        <div class="ai-studio-btns"><button class="btn btn-primary" data-mem-save>记住</button><button class="btn" data-mem-clear>忘掉</button></div>
        ${note(studio.profileSummary(p))}
        ${(p.history ?? []).length ? `<p class="hint">最近做过：${h(p.history.slice(-4).map((x) => x.text || x.action).join(' → '))}</p>` : ''}
        <div data-mem-out></div></div>`;
    },
    bind(root, c) {
      root.querySelector('[data-mem-save]')?.addEventListener('click', () => {
        const v = (s) => root.querySelector(s)?.value ?? '';
        c.setProfile({ grade: v('[data-mem-grade]'), textbook: v('[data-mem-book]'), className: v('[data-mem-class]'), subject: v('[data-mem-subject]') });
        root.querySelector('[data-mem-out]').innerHTML = note('记住了：' + studio.profileSummary(c.state.profile), 'ok');
        c.toast('助理记住了');
      });
      root.querySelector('[data-mem-clear]')?.addEventListener('click', () => {
        c.setProfile(studio.clearProfile(), { replace: true });
        c.render('memory');
      });
    },
  },

  /* ---------- ⑧ 批改回流 ---------- */
  grading: {
    html() {
      return `<div class="ai-studio-sub"><h3>批改回流</h3>
        <p class="hint">把纸质卷的批改结果一次录进来，自动汇总全班错因，直接喂给「错题作业」和「讲评包」。</p>
        ${paperSelect('grading', { label: '批的是哪张卷子' })}
        <pre class="ai-studio-format">${h(studio.GRADING_HINT)}</pre>
        <textarea data-gd-text rows="5" placeholder="张三 1√ 2× 3√&#10;李四 1√ 2√ 3×" style="width:100%;box-sizing:border-box"></textarea>
        <div class="ai-studio-btns"><button class="btn btn-primary" data-gd-go>录入并汇总</button><button class="btn" data-gd-sample>填个示例</button></div>
        <div data-gd-out></div></div>`;
    },
    bind(root, c) {
      bindPaperSelect(root, c);
      root.querySelector('[data-gd-sample]')?.addEventListener('click', () => {
        root.querySelector('[data-gd-text]').value = '张三 1√ 2× 3√\n李四 1√ 2√ 3×\n王五 1× 2× 3√';
      });
      root.querySelector('[data-gd-go]')?.addEventListener('click', async () => {
        const out = root.querySelector('[data-gd-out]');
        const paperId = root.querySelector('[data-paper-select]')?.value;
        if (!paperId) { out.innerHTML = note('先选一张卷子', 'bad'); return; }
        const parsed = studio.parseGradingText(root.querySelector('[data-gd-text]')?.value ?? '');
        if (!parsed.rows.length) { out.innerHTML = note('没读到学生记录。' + (parsed.errors[0] ?? ''), 'bad'); return; }
        out.innerHTML = note(`读到 ${parsed.rows.length} 个学生，正在写入作答记录…`);
        try {
          const { rows } = await studio.paperQuestions(paperId);
          const questionMap = {};
          for (const x of rows) if (x.q) questionMap[x.q.id] = x.q;
          const r = await studio.applyGrading({ paperId, rows: parsed.rows, questionMap });
          const summary = await studio.summarizeGrading({ paperId });
          c.state.lastGrading = summary;
          c.state.paperId = paperId;
          out.innerHTML = `<div class="ai-studio-ok">录入 ${r.created.length} 人；${summary.overview.wrong} 个错题、正确率 ${summary.overview.avgRate}%。
            ${r.failures.length ? `<br><span class="hint">${h(r.failures.slice(0, 3).join('；'))}</span>` : ''}
            ${parsed.errors.length ? `<br><span class="hint">${h(parsed.errors.slice(0, 3).join('；'))}</span>` : ''}</div>
            <p class="hint">最该讲的：${h((summary.weakestConcepts ?? []).slice(0, 3).map((x) => `${x.name ?? x.conceptId} ${x.rightRate}%`).join('、') || '题目还没挂知识点')}</p>
            <div class="ai-studio-btns">
              <button class="btn btn-primary" data-act="homework">据此出巩固作业</button>
              <button class="btn" data-act="review">据此生成讲评包</button>
              <button class="btn" data-go-bank>去题库看学情</button>
            </div>`;
          c.toast('批改结果已回流', 4000);
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ⑨ 能直接用 ---------- */
  export: {
    html() {
      return `<div class="ai-studio-sub"><h3>能直接用</h3>
        <p class="hint">一个地方拿到 Word、试卷、答题卡、答案解析、发给学生的文本；HTML 类都能直接打印。</p>
        ${paperSelect('export')}
        <div class="ai-studio-btns">${studio.FORMATS.map((f) => `<button class="btn" data-dl="${h(f.id)}" title="${h(f.desc)}">${h(f.label)}</button>`).join('')}</div>
        <div class="ai-studio-btns"><button class="btn btn-primary" data-dl-print>一键打印试卷＋答题卡</button></div>
        <div data-dl-out></div></div>`;
    },
    bind(root, c) {
      bindPaperSelect(root, c);
      const id = () => root.querySelector('[data-paper-select]')?.value ?? '';
      root.querySelectorAll('[data-dl]').forEach((b) => b.addEventListener('click', async () => {
        if (!id()) { root.querySelector('[data-dl-out]').innerHTML = note('先选一张卷子', 'bad'); return; }
        const out = root.querySelector('[data-dl-out]');
        busyNote(out, '正在生成…');
        try {
          const r = await studio.deliver(id(), b.dataset.dl);
          if (r.kind === 'bytes') c.download(r.bytes, r.fileName, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
          else c.downloadText(r.text, r.fileName);
          out.innerHTML = note(`已生成「${r.fileName}」${r.missing?.length ? `；有 ${r.missing.length} 道题已删除，导出时略过` : ''}`, 'ok');
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      }));
      root.querySelector('[data-dl-print]')?.addEventListener('click', async () => {
        if (!id()) { root.querySelector('[data-dl-out]').innerHTML = note('先选一张卷子', 'bad'); return; }
        try {
          const r = await studio.deliver(id(), 'bundle');
          studio.printHtml(r.text, { onBlocked: c.toast });
        } catch (e) { root.querySelector('[data-dl-out]').innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },

  /* ---------- ⑩ 备课杂活 ---------- */
  prep: {
    html(c) {
      return `<div class="ai-studio-sub"><h3>备课杂活</h3>
        <p class="hint">教案框架、课件页纲、随堂提问一次出齐；随堂提问优先从你自己的题库挑。</p>
        <div class="ai-studio-btns">
          <label class="hint">课题 <input data-prep-topic placeholder="导数的应用" style="width:160px"></label>
          <label class="hint">课时 <input type="number" data-prep-min value="45" min="20" max="90" style="width:64px"> 分钟</label>
          <button class="btn btn-primary" data-prep-go>出备课包</button>
        </div><div data-prep-out></div></div>`;
    },
    bind(root, c) {
      root.querySelector('[data-prep-go]')?.addEventListener('click', async () => {
        const out = root.querySelector('[data-prep-out]');
        const topic = root.querySelector('[data-prep-topic]')?.value?.trim() ?? '';
        if (!topic) { out.innerHTML = note('先写一个课题，比如「导数的应用」', 'bad'); return; }
        busyNote(out, '正在出备课包…');
        try {
          const weak = (c.state.context?.report?.weakestConcepts ?? []).map((x) => x.name ?? x.conceptId);
          const pack = await studio.createPrepPack({
            topic, grade: c.state.profile?.grade, subject: c.state.profile?.subject,
            minutes: Number(root.querySelector('[data-prep-min]')?.value) || 45,
            wrongConcepts: weak, pool: c.state.context?.pool,
            conceptIds: weak.length ? [] : (c.state.context?.concepts ?? []).slice(0, 3).map((x) => x.id),
          });
          c.state.prepPack = pack;
          out.innerHTML = `${note(pack.demoNote || (pack.demo ? '本地模板（没连 AI）' : '模型补了教学重点'))}
            <details class="ai-subject" open><summary>教案框架</summary><div class="ai-subject-body">
              <b>目标</b><ul>${pack.plan.objectives.map((x) => `<li>${h(x)}</li>`).join('')}</ul>
              <b>流程</b><ol>${pack.plan.steps.map((s) => `<li>${h(s.name)}（${s.minutes} 分钟）：${h(s.text)}</li>`).join('')}</ol></div></details>
            <details class="ai-subject"><summary>课件页纲（${pack.slides.length} 页）</summary><div class="ai-subject-body"><ol>${pack.slides.map((s) => `<li><b>${h(s.title)}</b>：${h(s.bullets.join('；'))}</li>`).join('')}</ol></div></details>
            <details class="ai-subject"><summary>随堂提问（题库 ${pack.warmup.fromBank} 题）</summary><div class="ai-subject-body"><ul>${pack.warmup.picked.map((q) => `<li>${stemHtml(q.stem)}</li>`).join('')}${pack.warmup.oral.map((q) => `<li>${h(q)}</li>`).join('')}</ul></div></details>
            <pre class="ai-studio-pre">${h(studio.prepPackText(pack))}</pre>
            <div class="ai-studio-btns"><button class="btn btn-primary" data-prep-print>打印 / 投屏</button>
              <button class="btn" data-prep-copy>复制文本</button><button class="btn" data-prep-download>下载 HTML</button></div>`;
          const html = studio.prepPackHtml(pack);
          out.querySelector('[data-prep-print]')?.addEventListener('click', () => openPreview(html, pack.title, { onBlocked: c.toast }));
          out.querySelector('[data-prep-copy]')?.addEventListener('click', () => copyText(studio.prepPackText(pack), c.toast, c.toast));
          out.querySelector('[data-prep-download]')?.addEventListener('click', () => { c.downloadText(html, '备课包.html'); c.toast('已下载备课包'); });
        } catch (e) { out.innerHTML = note(c.humanError(e), 'bad'); }
      });
    },
  },
};

/** ② 展示 10 个候选题（抽出来单独写，避免面板 bind 过长） */
function showCandidates(root, c, index) {
  const box = root.querySelector(`[data-swap-cand="${index}"]`);
  const rows = c.state.swapPaper?.rows ?? [];
  const x = rows[index];
  if (!x?.q) { box.innerHTML = note('这道题已从题库删除，没法找同类题'); return; }
  const used = rows.map((r) => r.q?.id).filter(Boolean);
  const list = studio.rankSwapCandidates(x.q, c.state.context?.pool, { usedIds: used, limit: 10 });
  if (!list.length) { box.innerHTML = note('题库里没有可换的题：先录几道同知识点的题'); return; }
  box.innerHTML = `<div class="ai-studio-cand"><p class="hint">10 道备选（按同考点 / 同难度排）：</p>` +
    list.map((r) => `<div class="ai-studio-q"><div class="ai-studio-qstem">${stemHtml(r.q.stem)}</div>
      <div class="ai-studio-btns"><span class="badge">${h(r.reasons)}</span>
      <button class="btn btn-xs" data-swap-take="${h(r.q.id)}" data-swap-old="${h(x.q.id)}">用它替换</button></div></div>`).join('') + `</div>`;
  box.querySelectorAll('[data-swap-take]').forEach((b) => b.addEventListener('click', async () => {
    busyNote(box, '正在替换…');
    try {
      await studio.replaceQuestion(c.state.paperId, b.dataset.swapOld, b.dataset.swapTake);
      c.toast('已换题，重新读一下卷子就能看到');
      root.querySelector('[data-swap-load]')?.click();
    } catch (e) { box.innerHTML = note(c.humanError(e), 'bad'); }
  }));
}

export const PANELS = actions;
