// 题库演示（真数据）：证明 data 能存、能按身份隔离、能软删/恢复
// 身份来自真实登录（auth），不再手动切换
import { askPrompt } from '../ui/ask.js';
import * as data from '../modules/data/index.js';
import * as auth from '../modules/auth/index.js';
import * as renderMod from '../modules/render/index.js';
import { makeResizable } from '../ui/col-resize.js';
import * as account from '../modules/account/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc, paintPager as paintPagerShared } from '../ui/util.js';

export const meta = {
  devOnly: true, id: 'demo-bank', title: '题库演示', group: '账号与班级', badge: '真数据' };

const state = {
  me: null,
  showTrash: false,
  fullView: false,
  names: {},
  page: 0,          // 分页：第几页（从 0 开始）
  pageSize: 20,
  draft: { stem: '', answer: '', difficulty: 'medium', tags: '' },
};

const DIFF = { easy: '易', medium: '中', hard: '难' };


/** 全库视图下，把 ownerId 显示成人名 */
async function loadNames() {
  try {
    const users = await account.listUsers();
    state.names = Object.fromEntries(users.map((u) => [u.id, u.name]));
  } catch { state.names = {}; }
}

export async function render(el) {
  await data.open();
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  state.me = s.user;

  const isAdmin = s.user.role === 'admin';
  if (isAdmin) {
    const v = await account.fullBankViewState();
    state.fullView = v.on;
    await loadNames();
  }

  el.innerHTML = `
    <h1 class="h1">题库演示</h1>
    <p class="lede">这一页真的在读写的浏览器数据库。重点玩两件事：<b>换账号后看不到别人的私有题</b>、<b>删了能恢复</b>。</p>

    ${isAdmin ? `
    <div class="card" data-fullviewcard>
      <div class="row">
        <h2 style="margin:0">看全校题库</h2>
        <span class="badge" data-fv-state>${state.fullView ? '已打开' : '关闭'}</span>
        <span class="spacer"></span>
        <button class="btn" data-fv>${state.fullView ? '关闭全库视图' : '打开全库视图'}</button>
      </div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        你是管理员，可以临时看全校老师的题库。<b>每次打开都会记一条审计</b>（谁、何时、为什么）——
        这是为了将来能证明"我为什么看了"。默认关闭。
      </p>
    </div>` : ''}

    <div class="card">
      <div class="row">
        <span style="font-size:var(--f-sm);color:var(--ink-2)">当前登录</span>
        <span class="badge ok"><span class="dot ok"></span>${esc(state.me.name)}（${state.me.role === 'admin' ? '管理员' : state.me.role === 'teacher' ? '老师' : '学生'}）</span>
        ${state.fullView ? '<span class="badge warn"><span class="dot wait"></span>全库视图已打开</span>' : ''}
        <span class="spacer"></span>
        <span class="badge" data-store>数据库：连接中…</span>
        <button class="btn" data-logout>退出登录</button>
      </div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        想看隔离效果：在这建两道题 → 退出登录 → 用另一个演示账号登录 → 你会看不到对方那两道。
      </p>
    </div>

    <div class="card">
      <h2>新建一道题</h2>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px 14px">
        <label style="grid-column:1/-1">
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">题干</div>
          <textarea data-f="stem" rows="2" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
            placeholder="例如：已知集合 A={x | |x+1|>2}，则 A∩B＝"></textarea>
        </label>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">答案</div>
          <input data-f="answer" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit" placeholder="例如：B">
        </label>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">标签（逗号分隔）</div>
          <input data-f="tags" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit" placeholder="集合, 不等式">
        </label>
        <label>
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">难度</div>
          <select data-f="difficulty" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;background:#fff">
            <option value="easy">易</option>
            <option value="medium" selected>中</option>
            <option value="hard">难</option>
          </select>
        </label>
        <div style="display:flex;align-items:flex-end;gap:8px">
          <button class="btn btn-primary" data-add>存入题库</button>
          <button class="btn" data-seed>塞 3 道示例</button>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="row">
        <h2 style="margin:0">题目列表</h2>
        <span class="badge" data-count>0 条</span>
        <span class="spacer"></span>
        <button class="btn" data-trash>回收站</button>
      </div>
      <div data-table style="margin-top:12px"><span class="badge">读取中…</span></div>
      <div data-pager></div>
    </div>

    <div class="card">
      <h2>仓库状态</h2>
      <div class="row" style="gap:28px" data-store-info><span class="badge">…</span></div>
    </div>`;

  // 退出登录（真正的登出，不是切换预览）
  el.querySelector('[data-logout]').addEventListener('click', async () => {
    if (state.fullView) await account.setFullBankView(false, '退出登录自动关闭');
    await auth.logout();
    await goScreen('login');
  });

  // 管理员：开/关全库视图
  const fvBtn = el.querySelector('[data-fv]');
  if (fvBtn) {
    fvBtn.addEventListener('click', async () => {
      const next = !state.fullView;
      let reason = '';
      if (next) {
        reason = await askPrompt('为什么暂时要看全校题库？（会记进审计，可留空）', '了解全校题库覆盖情况') ?? '';
      }
      await account.setFullBankView(next, reason);
      state.fullView = next;
      await loadNames();
      await refresh();
      // 更新徽标与按钮
      el.querySelector('[data-fv-state]').textContent = next ? '已打开' : '关闭';
      el.querySelector('[data-fv-state]').className = 'badge' + (next ? ' warn' : '');
      fvBtn.textContent = next ? '关闭全库视图' : '打开全库视图';
      const bar = el.querySelector('[data-fv-bar]');
      if (bar) bar.remove();
      const cur = el.querySelector('.badge.ok');
      if (cur && next) {
        const b = document.createElement('span');
        b.className = 'badge warn';
        b.dataset.fvBar = '';
        b.innerHTML = '<span class="dot wait"></span>全库视图已打开';
        cur.after(b);
      }
    });
  }

  // 表单
  el.querySelectorAll('[data-f]').forEach((inp) => {
    inp.addEventListener('input', () => { state.draft[inp.dataset.f] = inp.value; });
  });

  el.querySelector('[data-add]').addEventListener('click', async () => {
    if (!state.draft.stem.trim()) { toast('题干不能为空'); return; }
    const { id: newId } = await data.put('question', {
      type: 'fill',
      stem: state.draft.stem.trim(),
      parts: [{ no: '', stem: '', answer: state.draft.answer.trim(), solution: '', score: 5 }],
      options: [],
      images: [],
      difficulty: state.draft.difficulty,
      tags: state.draft.tags.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      subject: 'math',
    });
    state.draft = { stem: '', answer: '', difficulty: 'medium', tags: '' };
    el.querySelector('[data-f="stem"]').value = '';
    el.querySelector('[data-f="answer"]').value = '';
    el.querySelector('[data-f="tags"]').value = '';
    await refresh(newId);
  });

  el.querySelector('[data-seed]').addEventListener('click', async () => {
    const seeds = [
      { stem: '已知集合 A={x | |x+1|>2}，B={x | x²-2x-8≤0}，则 A∩B＝', answer: 'B', difficulty: 'medium', tags: ['集合'] },
      { stem: '函数 f(x)=x³-3x 的单调递增区间是', answer: '(-∞,-1) 与 (1,+∞)', difficulty: 'medium', tags: ['导数'] },
      { stem: '从 7 人中选 2 人，至少 1 名女生的选法有几种', answer: '15', difficulty: 'hard', tags: ['组合'] },
    ];
    let lastId = null;
    for (const s of seeds) {
      const { id: sid } = await data.put('question', {
        type: 'fill', stem: s.stem,
        parts: [{ no: '', stem: '', answer: s.answer, solution: '', score: 5 }],
        options: [], images: [], difficulty: s.difficulty, tags: s.tags, subject: 'math',
      });
      lastId = sid;
    }
    await refresh(lastId);
  });

  el.querySelector('[data-trash]').addEventListener('click', async () => {
    state.showTrash = !state.showTrash;
    await refresh();
  });

  /** 分页条（共用实现） */
  function paintPager(total) {
    paintPagerShared(el.querySelector('[data-pager]'), {
      total,
      page: state.page,
      pageSize: state.pageSize,
      onPage: (p) => {
        state.page = p;
        refresh();
        el.querySelector('[data-table]')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      },
      onSize: (n) => { state.pageSize = n; state.page = 0; refresh(); },
    });
  }

  async function refresh(flashId) {
    const info = await data.storageInfo();
    el.querySelector('[data-store]').textContent = `数据库：${info.kind === 'idb' ? 'IndexedDB' : '内存'}`;
    el.querySelector('[data-store-info]').innerHTML = `
      <div class="stat"><b>${(info.usage / 1024).toFixed(1)}</b><span>KB 已用</span></div>
      <div class="stat"><b>${Object.values(info.byTable).reduce((a, b) => a + b, 0)}</b><span>条记录</span></div>
      <div class="stat"><b>${info.byTable.question ?? 0}</b><span>道题</span></div>`;

    const btn = el.querySelector('[data-trash]');
    btn.setAttribute('aria-pressed', String(state.showTrash));
    btn.textContent = state.showTrash ? '返回题目' : '回收站';

    if (state.showTrash) {
      const rows = await data.trash('question');
      el.querySelector('[data-count]').textContent = `${rows.length} 条已删除`;
      el.querySelector('[data-table]').innerHTML = rows.length ? `
        <table><thead><tr><th>题干</th><th>删除时间</th><th>操作</th></tr></thead><tbody>
        ${rows.map((r) => `<tr>
          <td style="white-space:normal;word-break:break-word">${renderMod.mathStr(String(r.stem))}</td>
          <td class="mono">${new Date(r.deletedAt).toLocaleString('zh-CN')}</td>
          <td><button class="btn" data-restore="${esc(r.id)}">恢复</button></td>
        </tr>`).join('')}
        </tbody></table>` : '<p style="color:var(--ink-3)">回收站是空的。</p>';

      // 列宽可拖动
    {
      const tbl = el.querySelector('[data-table] table');
      if (tbl) makeResizable(tbl, state.showTrash ? 'demo-trash' : 'demo-list');
    }
    el.querySelectorAll('[data-restore]').forEach((b) => b.addEventListener('click', async () => {
        const bankMod = await import('../modules/bank/index.js');
        const restored = await bankMod.restore(b.dataset.restore);
        if (restored.indexPending) toast('已恢复，但搜索索引暂未更新（已记为待补）', 6000);
        await refresh();
        el.querySelector('[data-restore]')?.focus();
      }));
      return;
    }

    const pageQuery = () => data.list('question', {
      where: { subject: 'math' },
      limit: state.pageSize,
      offset: state.page * state.pageSize,
    });
    let { rows, total } = await pageQuery();
    if (!rows.length && state.page > 0) {
      state.page = Math.max(0, Math.ceil(total / state.pageSize) - 1);
      ({ rows, total } = await pageQuery());
    }
    el.querySelector('[data-count]').textContent = `${total} 条`;
    el.querySelector('[data-table]').innerHTML = rows.length ? `
      <table><thead><tr><th style="width:520px">题干（右边竖线可拖宽）</th><th>难度</th><th>归属</th><th>版本</th><th>操作</th></tr></thead><tbody>
      ${rows.map((r) => `<tr data-qid="${esc(r.id)}">
        <td class="clickable" data-preview="${esc(r.id)}" title="点一下看完整题目" style="white-space:normal;word-break:break-word;line-height:1.65">
          <div>${renderMod.mathStr(r.stem)}</div>
          ${(r.options ?? []).length ? `<div style="margin-top:6px;color:var(--ink-2);font-size:var(--f-sm)">${(r.options ?? []).map((o) => `<div>${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
          ${(r.images ?? []).length ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">${(r.images ?? []).map((src) => `<img src="${esc(src)}" alt="题图" loading="lazy" style="height:56px;max-width:120px;object-fit:contain;border:1px solid var(--line);border-radius:6px;background:#fff">`).join('')}</div>` : ''}
        </td>
        <td><span class="badge">${DIFF[r.difficulty] ?? r.difficulty}</span></td>
        <td>${r.ownerId === state.me.id ? '<b>我</b>' : esc(state.names[r.ownerId] ?? String(r.ownerId ?? '').slice(0, 10))}</td>
        <td class="mono">r${r.rev}</td>
        <td><button class="btn" data-del="${esc(r.id)}">删除</button></td>
      </tr>`).join('')}
      </tbody></table>` : '<p style="color:var(--ink-3)">还没有题目。上面写一道，或者点「塞 3 道示例」。</p>';

    // 列表这张表也能拖列宽（和回收站分开记）
    {
      const tbl = el.querySelector('[data-table] table');
      if (tbl) makeResizable(tbl, 'demo-list');
    }
    paintPager(total);

    if (flashId) {
      const row = el.querySelector(`[data-qid="${flashId}"]`);
      if (row) { row.classList.add('row-flash'); setTimeout(() => row.classList.remove('row-flash'), 1200); }
    }

  
  /* ---------- 点题干 → 预览（渲染公式，不再是乱码） ---------- */
  el.querySelectorAll('[data-preview]').forEach((cell) => cell.addEventListener('click', async () => {
    const q = await data.get('question', cell.dataset.preview).catch(() => null);
    if (!q) { toast('这道题找不到了'); return; }
    const answer = q.parts?.[0]?.answer ?? '';
    const solution = q.parts?.[0]?.solution ?? '';

    const mask = document.createElement('div');
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
    mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(760px,94vw);max-height:86vh;overflow:auto;padding:22px">
      <div class="row" style="margin-bottom:10px">
        <b style="font-size:var(--f-lg)">题目预览</b>
        <span class="badge">${DIFF[q.difficulty] ?? q.difficulty ?? ''}</span>
        <span class="spacer"></span>
        <button class="btn" data-close>关闭</button>
      </div>
      <div data-qblock style="cursor:pointer;font-size:var(--f-md);line-height:2" title="点一下显示答案，再点一下收起">
        ${renderMod.mathStr(q.stem ?? '')}
        ${(q.tables ?? []).map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows })).join('')}
        ${(q.options ?? []).length ? `<div style="margin-top:12px">${q.options.map((o) => `<div style="line-height:1.9">${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
        ${(q.images ?? []).map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}
        <div style="margin-top:10px;color:var(--ink-3);font-size:var(--f-xs)" data-qhint>点一下这里 → 显示答案</div>
      </div>
      <div data-ablock hidden>
        ${answer ? `<div style="margin-top:14px;padding:10px 12px;background:#ecfdf3;border-radius:10px;color:#067647"><b>答案：</b>${renderMod.mathStr(answer)}</div>` : '<div style="margin-top:14px;color:var(--ink-3)">（还没有答案）</div>'}
        ${solution ? `<div style="margin-top:10px;color:var(--ink-2);font-size:var(--f-sm)"><b>解析：</b>${renderMod.mathStr(solution)}</div>` : ''}
      </div>
    </div>`;
    document.body.appendChild(mask);
      mask.querySelector('[data-qblock]').addEventListener('click', () => {
        const ab = mask.querySelector('[data-ablock]');
        const hint = mask.querySelector('[data-qhint]');
        const show = ab.hasAttribute('hidden');
        if (show) ab.removeAttribute('hidden'); else ab.setAttribute('hidden', '');
        if (hint) hint.textContent = show ? '点一下这里 → 收起答案' : '点一下这里 → 显示答案';
      });

    mask.querySelector('[data-close]').addEventListener('click', () => mask.remove());
    mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
  }));
  el.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', async () => {
      const res = await data.remove('question', b.dataset.del);
      await refresh();

      if (res.references.length) {
        toast(`已移入回收站（注意：仍被 ${res.references.length} 处引用）`, 3600);
      } else {
        toast('已移入回收站（可恢复）');
      }
    }));
  }

  await refresh();
}
