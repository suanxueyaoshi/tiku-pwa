// 试卷讲评页：💡 讲评建议卡（从 paper.js 拆出）
import * as advice from '../../modules/assistant/advice.js';
import * as bank from '../../modules/bank/index.js';
import * as concept from '../../modules/concept/index.js';
import * as paper from '../../modules/paper/index.js';
import * as renderMod from '../../modules/render/index.js';
import { esc } from '../../ui/util.js';
import { confirmAction } from '../../ui/action.js';
import { humanError } from '../../ui/errors.js';
import { toast } from '../../modules/shell/index.js';
import { createProgress } from '../../ui/progress.js';

/* ---------- 💡 讲评建议卡（智能助理第 1 张卡） ----------
 * 3 个易错点 + 2 个课堂提问 + 1 道同考点变式。
 * 铁律：模型给的答案绝不采信 —— 变式题答案留空、入库走「待校对」。
 * 没连 AI 不报错：退回本地规则版演示卡。
 */
const AI_TIPS = {
  login_required: '云端 AI 要先登录：在「多设备同步」登录学校账号；本地调试请双击 start-app.cmd。',
  ai_not_configured: '服务器还没配 AI Key；按 deploy/README.md 配好即可，前端不用改。',
  need_vendor_key: '这个模型需要对应厂商的 Key：去设置里换一个模型，或补上那家的 Key。',
  ai_rate_limited: 'AI 调用太频繁，歇几秒再点一次。',
  E_TIMEOUT: '等太久了（超 2 分钟）。稍后再试，或检查网络。',
  E_NO_AI: '连不上服务端：本地调试请双击 start-app.cmd。',
  E_BAD_JSON: '模型这次返回的格式不合规，再点一次通常就好；反复出现就先看演示卡。',
};

/** 工厂：注入页面状态与「重开本卷」回写函数，返回建议卡相关函数集合（函数体从 paper.js 原样搬来）。 */
export function createAdviceCard({ state, openPaper }) {
  async function openAdviceCard(cur) {
    const q = cur.question;
    let nodes = [];
    try { nodes = await concept.list(); } catch { /* 没建知识点也能出卡 */ }
    const ctx = advice.buildAdviceContext({
      question: q,
      item: cur,
      concepts: (q.conceptIds ?? []).map((id) => nodes.find((n) => n.id === id)?.name ?? '').filter(Boolean),
    });

    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(680px,94vw);max-height:90vh">
      <div class="row" style="margin-bottom:10px">
        <b>💡 讲评建议</b><span class="badge">第 ${state.session.index + 1} 题</span><span class="spacer"></span>
        <button class="btn" data-cancel>关闭</button>
      </div>
      <div data-body style="overflow:auto">
        <div data-advice-progress></div>
        <p class="hint" style="margin:0">正在生成建议（连了 AI 首次约 10~30 秒）…</p>
      </div>
    </div>`;
    document.body.appendChild(back);
    const close = () => { document.removeEventListener('keydown', onKey); back.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    back.querySelector('[data-cancel]').addEventListener('click', close);

    createProgress(back.querySelector('[data-advice-progress]')).busy('AI 正在分析全班作答、生成讲评建议…');
    let card;
    try {
      card = await advice.getAdvice(ctx);
    } catch (err) {
      const tip = AI_TIPS[err.code] || '稍后重试；反复失败请到「设置 → 备课工具 → AI 助理」查看接入状态。';
      const body = back.querySelector('[data-body]');
      body.innerHTML = `
        <div style="padding:10px 12px;background:#fef3f2;border-radius:10px;color:#b42318;margin-bottom:10px"><b>这一步没成功：</b>${esc(humanError(err))}</div>
        <p class="hint" style="margin:0 0 10px">${esc(tip)}</p>
        <div class="row" style="gap:6px;justify-content:flex-end">
          <button class="btn" data-demo>看本地演示卡</button>
          <button class="btn btn-primary" data-retry>再试一次</button>
        </div>`;
      body.querySelector('[data-demo]').addEventListener('click', () => renderAdviceInto(back, advice.localAdvice(ctx), ctx, cur, close));
      body.querySelector('[data-retry]').addEventListener('click', () => { close(); openAdviceCard(cur); });
      return;
    }
    renderAdviceInto(back, card, ctx, cur, close);
  }

  function renderAdviceInto(back, card, ctx, cur, close) {
    const isImagePaper = state.data?.paper?.origin === 'review-images';
    const row = (key, i, html) => `<label class="row" style="gap:8px;padding:6px 10px;border:1px solid var(--line-soft,#e4e7ec);border-radius:8px;margin-bottom:4px;cursor:pointer;align-items:flex-start;background:#fff">
      <input type="checkbox" data-adv="${key}" data-i="${i}" checked style="margin-top:5px">
      <span style="flex:1;line-height:1.8">${html}</span></label>`;
    const section = (title, list, key) => (list?.length ? `
      <div style="margin-bottom:12px">
        <div style="font-weight:700;margin-bottom:6px">${title}</div>
        ${list.map((t, i) => row(key, i, renderMod.mathStr(t))).join('')}
      </div>` : '');
    const variantBlock = card.variant ? `
      <div style="margin-bottom:12px">
        <div style="font-weight:700;margin-bottom:6px">变式题（同考点，换了数字/情境）</div>
        ${row('variant', 0, renderMod.mathStr(card.variant))}
        <p class="hint" style="margin:4px 0 0">答案<b>不自动生成</b>：送进题库「待校对」，你补上答案后才能组卷 —— 模型给的数不能直接信。</p>
      </div>` : '';

    back.querySelector('[data-body]').innerHTML = `
      ${card.demo ? `<div style="padding:8px 12px;background:#fffaeb;border-radius:10px;color:#92400e;margin-bottom:10px;font-size:var(--f-sm)">${esc(card.demoNote || '')}</div>` : (card.model ? `<p class="hint" style="margin:0 0 10px">由 ${esc(card.model)} 生成；勾选要用的条目再带走。</p>` : '')}
      ${section('学生最容易错的 3 个点', card.pitfalls, 'pitfalls')}
      ${section('课堂上抛给学生的 2 个问题', card.questions, 'questions')}
      ${variantBlock}
      <div class="row" style="gap:6px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
        ${isImagePaper ? '<button class="btn" data-adv-hint>写进本题「提示 / 解析」</button>' : ''}
        <button class="btn" data-adv-copy>复制选中内容</button>
        ${card.variant ? '<button class="btn btn-primary" data-adv-variant>变式题送题库校对</button>' : ''}
        ${card.demo ? '<button class="btn btn-primary" data-adv-retry>连接 AI 后重新生成</button>' : ''}
      </div>`;

    const pickedOf = () => {
      const pick = { pitfalls: false, questions: false, variant: false };
      back.querySelectorAll('input[data-adv]').forEach((cb) => { if (cb.checked) pick[cb.dataset.adv] = true; });
      return pick;
    };

    back.querySelector('[data-adv-hint]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const text = advice.adviceCardText(card, pickedOf());
      if (!text) { toast('先勾选要写进去的条目'); return; }
      btn.disabled = true;
      try {
        const old = String(cur.hint ?? '');
        await paper.setItemNotes(state.paperId, cur.questionId, {
          answer: cur.answer ?? '',
          hint: old ? old + '\n' + text : text,
          score: cur.score,
          answerImage: cur.answerImage ?? '',
        });
        toast('已写进这一题的「提示 / 解析」，下次讲还在', 5000);
        close();
        await openPaper(state.paperId, state.session.index);
      } catch (err) {
        toast(humanError(err, '写入失败'), 5000);
        btn.disabled = false;
      }
    });

    back.querySelector('[data-adv-copy]')?.addEventListener('click', async () => {
      const text = advice.adviceCardText(card, pickedOf());
      if (!text) { toast('先勾选要复制的条目'); return; }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('已复制，可贴到讲义 / 教案 / 聊天里');
    });

    back.querySelector('[data-adv-variant]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      const draft = {
        stem: String(card.variant),
        type: ctx.type || 'solve',
        parts: [{ answer: '', solution: '' }],
        subject: ctx.subject || 'math',
        conceptIds: ctx.conceptIds ?? [],
        stage: 'pending',
        source: '讲评建议卡（AI 生成，答案待人工补）',
      };
      try {
        await bank.save(draft);
        toast('变式题已送入题库「待校对」；在题库里补上答案就能组卷', 7000);
        close();
      } catch (err) {
        if (err.code === 'E_DUPLICATE') {
          const ok = await confirmAction('题库里已有几乎一样的题，还要再存一份？', { title: '疑似重复', okText: '仍要存' });
          if (ok) {
            try { await bank.save(draft, { force: true }); toast('已存为待校对题（重复）', 5000); close(); return; }
            catch (e2) { toast(humanError(e2, '入库失败'), 5000); }
          }
          btn.disabled = false;
        } else {
          toast(humanError(err, '入库失败'), 5000);
          btn.disabled = false;
        }
      }
    });

    back.querySelector('[data-adv-retry]')?.addEventListener('click', () => {
      close();
      openAdviceCard(cur);
    });
  }

  return { openAdviceCard, renderAdviceInto };
}
