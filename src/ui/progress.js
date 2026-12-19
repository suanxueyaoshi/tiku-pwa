// 统一进度条：所有耗时操作共用一套外观与收尾逻辑。
// 设计原则（沿用 app.css 里 .bar-indet 的注释）：拿不到真实百分比就用不确定滑动条，绝不造假数字。
// 用法：
//   const p = createProgress(host);          // host 是页面里的容器元素
//   p.busy('正在读题…');                     // 不确定进度（左右滑动）
//   p.step(3, 10, '正在识别第 3/10 页');      // 真进度，自动算百分比
//   p.set(60, '写入中…');                     // 直接给百分比
//   p.done('完成');  p.fail('失败原因');      // 收尾（文字变绿/红，进度条收起）
//   p.hide();                                // 完全移除
import { esc } from './util.js';

const KEEP = 4000; // done/fail 后保留多久再淡出

/** 在 host 里创建（或复用）统一进度条，返回控制器。 */
export function createProgress(host) {
  if (!host) throw new Error('createProgress 需要一个 host 元素');
  // 用独立属性名：answer-fill.js / cloud.js 早就把 [data-progress] 当纯文字计数器用了，
  // 复用那个选择器会把它们的文字当成进度根，整个界面会错乱。
  let root = host.querySelector('[data-uiprogress]');
  if (!root) {
    root = document.createElement('div');
    root.setAttribute('data-uiprogress', '');
    root.className = 'ui-progress';
    host.appendChild(root);
  }
  let timer = null;
  const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };

  function render({ pct = null, text = '', state = 'busy' }) {
    clear();
    root.dataset.state = state;
    const bar = pct == null
      ? '<div class="bar bar-indet" role="progressbar" aria-label="正在处理"><i></i></div>'
      : `<div class="bar" role="progressbar" aria-valuenow="${Math.max(0, Math.min(100, Math.round(pct)))}" aria-valuemin="0" aria-valuemax="100"><i style="width:${Math.max(3, Math.min(100, Math.round(pct)))}%"></i></div>`;
    const count = pct == null ? '' : `<span class="ui-progress-pct">${Math.round(pct)}%</span>`;
    root.innerHTML = `<div class="ui-progress-row"><span class="ui-progress-text">${esc(text)}</span>${count}</div>${bar}`;
    if (state === 'done' || state === 'fail') timer = setTimeout(() => { root.hidden = true; }, KEEP);
    else root.hidden = false;
  }

  return {
    el: root,
    busy(text = '正在处理…') { render({ text, state: 'busy' }); },
    set(pct, text = '') { render({ pct, text, state: 'busy' }); },
    step(cur, total, text = '') {
      const t = Math.max(1, Number(total) || 1);
      const c = Math.max(0, Number(cur) || 0);
      render({ pct: (c / t) * 100, text, state: 'busy' });
    },
    done(text = '完成') { render({ pct: 100, text, state: 'done' }); },
    fail(text = '失败') { render({ pct: null, text, state: 'fail' }); },
    hide() { clear(); root.hidden = true; root.innerHTML = ''; },
  };
}

/**
 * 给只有一句"正在…"状态文字的地方加进度：在状态元素后面插一个进度宿主，
 * 之后每次 setState(t) 同步更新进度条。返回增强后的 setState。
 * 用于 paper-ai / lecture-ai / import-ai 这类只剩文字条的界面。
 */
export function withStateProgress(stateEl, setState) {
  if (!stateEl) return setState;
  let host = stateEl.nextElementSibling;
  if (!host || host.getAttribute('data-uiprogress-host') !== '1') {
    host = document.createElement('div');
    host.setAttribute('data-uiprogress-host', '1');
    stateEl.insertAdjacentElement('afterend', host);
  }
  const p = createProgress(host);
  return (t) => {
    const text = t || '';
    setState(text);
    if (/失败|没成功|出错|错误|不对|认不出/.test(text)) p.fail(text);
    else if (/^(已|就绪|完成|计划已|这句)/.test(text) && !/正在/.test(text)) p.done(text);
    else if (/正在/.test(text)) p.busy(text);
  };
}

/** 一次性快捷调用：在 host 里闪一条完成提示，不用自己建控制器。 */
export function flashProgress(host, text, state = 'done') {
  const p = createProgress(host);
  if (state === 'fail') p.fail(text); else p.done(text);
  return p;
}
