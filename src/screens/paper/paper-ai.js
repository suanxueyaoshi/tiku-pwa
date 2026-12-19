// 试卷讲评页 · 就地「完整讲评包」
// 把原先锁在 AI 助理工作台的整卷讲评包搬到讲评页，与单题「💡讲评建议」形成轻 / 重两档：
//   轻量 → 每题下面的讲评建议卡（易错点+提问+变式，已就地）；
//   完整 → 本卡：整节课讲哪几个点、错因、讲评顺序、变式题，能投屏能打印。
// 铁律：错因 / 顺序从真实作答本地算；AI 只补一句措辞；变式题只从自己的题库挑；不写正式题。
import * as studio from '../../modules/assistant/studio/index.js';
import { esc, downloadText } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { withStateProgress } from '../../ui/progress.js';

const h = (s) => esc(String(s ?? ''));

/** 打印 / 投屏：新窗口塞进自带样式的 HTML（与工作台面板同一做法）。 */
function openPreview(html, title, onBlocked) {
  const w = window.open('', '_blank');
  if (!w) { onBlocked?.('浏览器拦住了新窗口：请允许弹窗，或改用「下载 HTML」'); return; }
  w.document.title = title || '预览';
  w.document.write(html);
  w.document.close();
}

async function copyText(text, onDone, onFail) {
  try {
    await navigator.clipboard.writeText(String(text ?? ''));
    onDone?.('已复制，可粘到教案或微信群');
  } catch { onFail?.('浏览器不让复制，请选中上面的文字手动复制'); }
}

export function paperAiHtml() {
  return `<div class="card paper-ai" data-paper-ai>
    <h2>✦ 完整讲评包 <span class="badge">就在这一页</span></h2>
    <p class="hint" style="margin:0 0 10px">
      每道题下面的「💡 讲评建议」看单题；这里按全班作答，一次给出<b>整节课讲哪几点、典型错因、讲评顺序、配套变式题</b>——
      生成后就在本页展开，能改能投屏，<b>不用再去 AI 助理</b>。错因和顺序从真实作答算，AI 只补一句措辞，变式题只从你自己的题库挑。
    </p>
    <div class="row" style="gap:8px;flex-wrap:wrap">
      <label class="hint">数据 <select data-pai-src style="padding:6px 9px;border:1px solid var(--line);border-radius:8px;font:inherit">
        <option value="report">最近 30 天学情</option>
      </select></label>
      <button class="btn btn-primary" data-pai-go>生成完整讲评包</button>
    </div>
    <div class="hint" data-pai-state style="margin-top:6px"></div>
    <div data-pai-out style="margin-top:10px"></div>
  </div>`;
}

/**
 * 绑定就地讲评包。
 * deps: { toast(msg) } —— 只用来弹提示，不负责跳页。
 * 返回 { makePack } 供 pending 跳转自动触发。
 */
export function bindPaperAi(el, deps = {}) {
  const root = el.querySelector('[data-paper-ai]');
  if (!root || root.dataset.bound === '1') return null;
  root.dataset.bound = '1';

  const out = root.querySelector('[data-pai-out]');
  const stateEl = root.querySelector('[data-pai-state]');
  const ctx = { pack: null };
  const setState = withStateProgress(stateEl, (t) => { if (stateEl) stateEl.textContent = t || ''; });
  const toast = (m) => deps.toast?.(m);

  async function ensurePack() {
    const c = await studio.loadContext({ withReport: true }).catch(() => ({ pool: [], report: null }));
    return c;
  }

  async function makePack() {
    setState('正在按全班作答排讲评顺序…');
    try {
      const c = await ensurePack();
      const pack = await studio.createReviewPack({ report: c.report, pool: c.pool });
      ctx.pack = pack;
      const topics = (pack.topics ?? []).map((t) => `<details class="ai-subject" ${t.order === 1 ? 'open' : ''}>
        <summary>${t.order}. ${h(t.name)} <span class="badge">错 ${h(t.wrong)} 人次 · 约 ${h(t.minutes)} 分钟</span></summary>
        <div class="ai-subject-body" style="padding:8px 10px">
          <b>典型错题</b><div class="hint">${(t.examples ?? []).map((e) => h(e.stem)).join('；') || '见学情看板'}</div>
          <b style="display:block;margin-top:6px">典型错因</b><ul style="margin:4px 0;padding-left:20px">${(t.reasons ?? []).map((r) => `<li>${h(r)}</li>`).join('')}</ul>
          <b>配套变式题（题库现成题）</b><ol style="margin:4px 0;padding-left:20px">${(t.variants ?? []).length ? t.variants.map((v) => `<li>${h(v.stem)}</li>`).join('') : '<li class="hint">这个知识点题库里还没有别的题</li>'}</ol>
        </div></details>`).join('');
      const html = studio.reviewPackHtml(pack);
      out.innerHTML = `${pack.tip ? `<div class="ai-studio-ok">${h(pack.tip)}</div>` : ''}
        ${pack.demoNote ? `<p class="hint">${h(pack.demoNote)}</p>` : ''}
        <p class="hint">建议 ${h(pack.totalMinutes)} 分钟 ｜ ${h((pack.notes ?? []).join(' '))}</p>
        ${topics || '<p class="hint">还没有错题数据：先做一次练习，或到试卷讲评里标几道「错得多」。</p>'}
        <pre class="ai-studio-pre" style="white-space:pre-wrap;max-height:220px;overflow:auto;background:#f6f8fa;border:1px solid var(--line-soft);border-radius:8px;padding:8px 10px">${h(studio.reviewPackText(pack))}</pre>
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
          <button class="btn btn-primary" data-pai-project>投屏 / 打印</button>
          <button class="btn" data-pai-copy>复制文本</button>
          <button class="btn" data-pai-download>下载 HTML</button>
        </div>`;
      setState(pack.topics?.length ? `已就地生成讲评包：${pack.topics.length} 个讲评点` : '已生成，但还没有错题数据');
      out.querySelector('[data-pai-project]')?.addEventListener('click', () => openPreview(html, '课堂讲评包', toast));
      out.querySelector('[data-pai-copy]')?.addEventListener('click', () => copyText(studio.reviewPackText(pack), toast, toast));
      out.querySelector('[data-pai-download]')?.addEventListener('click', () => { downloadText(html, '课堂讲评包.html'); toast('已下载讲评包'); });
    } catch (e) {
      setState(humanError(e));
    }
  }

  root.querySelector('[data-pai-go]')?.addEventListener('click', makePack);
  return { makePack };
}
