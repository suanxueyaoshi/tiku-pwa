// 统一的输入弹窗：替代浏览器原生输入框，老师看得清、手机也能用。
import { esc } from './util.js';

export function askText({  title = '请输入',
  hint = '',
  value = '',
  placeholder = '',
  type = 'text',
  multiline = false,
  okText = '确定',
  cancelText = '取消',
} = {}) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    const field = multiline
      ? `<textarea data-ask-input rows="6" placeholder="${esc(placeholder)}" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit;line-height:1.7;resize:vertical">${esc(value)}</textarea>`
      : `<input data-ask-input type="${esc(type)}" value="${esc(value)}" placeholder="${esc(placeholder)}" style="width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:10px;font:inherit">`;
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="width:min(560px,94vw)">
      <div class="row" style="margin-bottom:6px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-ask-x>关闭</button></div>
      ${hint ? `<p class="hint" style="margin:0 0 10px;white-space:pre-wrap">${esc(hint)}</p>` : ''}
      ${field}
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
        <button class="btn" data-ask-cancel>${esc(cancelText)}</button>
        <button class="btn btn-primary" data-ask-ok>${esc(okText)}</button>
      </div>
    </div>`;
    const done = (v) => { back.remove(); resolve(v); };
    back.addEventListener('click', (e) => { if (e.target === back) done(null); });
    back.querySelector('[data-ask-x]').addEventListener('click', () => done(null));
    back.querySelector('[data-ask-cancel]').addEventListener('click', () => done(null));
    back.querySelector('[data-ask-ok]').addEventListener('click', () => done(back.querySelector('[data-ask-input]').value));
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done(null);
      if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) { e.preventDefault(); done(back.querySelector('[data-ask-input]').value); }
    });
    document.body.appendChild(back);
    const input = back.querySelector('[data-ask-input]');
    input.focus();
    if (!multiline) input.select();
  });
}

/** 兼容旧输入框调用的异步版本 */
export function askPrompt(message = '', defaultValue = '') {
  const text = String(message ?? '');
  const lines = text.split('\n');
  const title = lines.shift() || '请输入';
  const hint = lines.join('\n').trim();
  return askText({ title, hint, value: String(defaultValue ?? ''), multiline: hint.length > 0 });
}

/**
 * 单选弹窗 + 可选补充说明。用于「标记有问题」的原因码：
 * 一次点击把「哪里有问题」变成结构化标签，而不是散在自由文本里。
 * @param {{title:string, hint?:string, options:Array<{id:string,label:string}>} , noteLabel?:string, okText?:string}} cfg
 * @returns {Promise<{value:string,note:string}|null>}
 */
export function askChoice({ title = '请选择', hint = '', options = [], noteLabel = '补充说明（可不填）', okText = '确定', cancelText = '取消' } = {}) {
  return new Promise((resolve) => {
    const list = Array.isArray(options) ? options : [];
    if (!list.length) { resolve(null); return; }
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="width:min(520px,94vw)">
      <div class="row" style="margin-bottom:6px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-ask-x>关闭</button></div>
      ${hint ? `<p class="hint" style="margin:0 0 10px;white-space:pre-wrap">${esc(hint)}</p>` : ''}
      <div data-choice-list style="display:grid;gap:6px;margin-bottom:10px">
        ${list.map((o, i) => `<label class="row" style="gap:8px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;cursor:pointer">
          <input type="radio" name="ask-choice" value="${esc(o.id)}" ${i === 0 ? 'checked' : ''}>
          <span>${esc(o.label)}</span>
        </label>`).join('')}
      </div>
      <label style="display:block;font-size:var(--f-sm)">${esc(noteLabel)}
        <textarea data-ask-note rows="2" placeholder="写清楚具体哪道题、哪一处，方便下次按形态归因" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--line);border-radius:9px;font:inherit;line-height:1.6;resize:vertical;margin-top:4px"></textarea>
      </label>
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px">
        <button class="btn" data-ask-cancel>${esc(cancelText)}</button>
        <button class="btn btn-primary" data-ask-ok>${esc(okText)}</button>
      </div>
    </div>`;
    const done = (v) => { back.remove(); resolve(v); };
    const picked = () => back.querySelector('input[name="ask-choice"]:checked')?.value ?? '';
    back.addEventListener('click', (e) => { if (e.target === back) done(null); });
    back.querySelector('[data-ask-x]').addEventListener('click', () => done(null));
    back.querySelector('[data-ask-cancel]').addEventListener('click', () => done(null));
    back.querySelector('[data-ask-ok]').addEventListener('click', () => done({ value: picked(), note: back.querySelector('[data-ask-note]').value }));
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') done(null);
    });
    document.body.appendChild(back);
  });
}

/** 统一确认弹窗，替代浏览器 confirm */
export function askConfirm({ title = '请确认', message = '', okText = '确定', cancelText = '取消' } = {}) {
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal ask-confirm" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="width:min(360px,92vw);padding:16px 18px">
      <div class="row" style="margin-bottom:8px"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
      <p style="margin:0;color:var(--ink-2);white-space:pre-wrap;line-height:1.7;font-size:var(--f-sm)">${esc(message)}</p>
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:12px"><button class="btn btn-xs" data-no>${esc(cancelText)}</button><button class="btn btn-primary btn-xs" data-yes>${esc(okText)}</button></div>
    </div>`;
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); done(false); }
    }
    function done(v) {
      document.removeEventListener('keydown', onKey, true);
      back.remove();
      resolve(v);
    }
    back.addEventListener('click', (e) => { if (e.target === back) done(false); });
    back.querySelector('[data-x]').addEventListener('click', () => done(false));
    back.querySelector('[data-no]').addEventListener('click', () => done(false));
    back.querySelector('[data-yes]').addEventListener('click', () => done(true));
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(back);
    // 破坏性操作默认落在「取消」，避免回车误确认
    back.querySelector('[data-no]').focus();
  });
}
