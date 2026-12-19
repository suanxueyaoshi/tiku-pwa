// 全局悬浮 AI 助理：常驻右下角，挂在外壳之外的 body 上，切屏/全屏/打开弹层都不会被移除。
// 面板内容复用 screens/assistant.js 的对话主线（同源，不写第二套问助理逻辑）；
// 由 app.css 的 .ai-panel-body 作用域隐藏会话列表/任务卡，只留对话+输入框。
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from './util.js';
import { humanError } from './errors.js';

let instance = null;

export function mountAiAssistant() {
  if (instance) return instance;

  const root = document.createElement('div');
  root.className = 'ai-dock';
  root.innerHTML = `
    <aside class="ai-panel" data-ai-panel hidden aria-label="AI 助理">
      <div class="ai-panel-head">
        <b>✦ AI 助理</b>
        <span class="badge" title="班级诊断与出题建议在本机算；问助理、AI 补题需要配置接入">本地分析可用</span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-ai-settings title="配置 AI 接入">配置</button>
        <button class="btn btn-xs" data-ai-full title="在完整页面打开 AI 助理">完整页</button>
        <button class="btn btn-xs" data-ai-x aria-label="收起 AI 助理">收起</button>
      </div>
      <div class="ai-panel-body" data-ai-body></div>
    </aside>
    <button class="ai-fab" data-ai-open type="button" aria-label="打开 AI 助理" aria-expanded="false">✦ AI 助理</button>`;
  document.body.appendChild(root);

  const panel = root.querySelector('[data-ai-panel]');
  const body = root.querySelector('[data-ai-body]');
  const fab = root.querySelector('[data-ai-open]');
  let loaded = false;
  let loading = false;

  const close = () => {
    panel.hidden = true;
    root.classList.remove('open');
    fab.setAttribute('aria-expanded', 'false');
  };

  async function load() {
    if (loaded || loading) return;
    loading = true;
    body.innerHTML = '<p class="hint" style="margin:10px">正在装载 AI 助理…</p>';
    try {
      const screen = await import('../screens/assistant.js');
      body.innerHTML = '';
      await screen.render(body);
      loaded = true;
    } catch (e) {
      body.innerHTML = `<p class="hint" style="margin:10px;color:#b42318">AI 助理没能加载：${esc(humanError(e, '稍后重试'))}<br>可以点上面的「完整页」试试。</p>`;
    } finally {
      loading = false;
    }
  }

  const open = async () => {
    if (!panel.hidden) return;
    let s = null;
    try { s = await auth.session(); } catch { s = null; }
    if (!s) { toast('先登录，再用 AI 助理'); await goScreen('login'); return; }
    // 助理是备课工具：和独立页面 goScreen('assistant') 的角色边界保持一致，
    // 面板直接 render 不能成为绕过权限的旁路。
    if (s.role === 'student') { toast('AI 助理是老师的备课工具'); return; }
    panel.hidden = false;
    root.classList.add('open');
    fab.setAttribute('aria-expanded', 'true');
    await load();
  };

  fab.addEventListener('click', () => { if (panel.hidden) open().catch(() => {}); else close(); });
  root.querySelector('[data-ai-x]').addEventListener('click', close);
  root.querySelector('[data-ai-settings]').addEventListener('click', () => { close(); goScreen('settings'); });
  root.querySelector('[data-ai-full]').addEventListener('click', () => { close(); goScreen('assistant'); });
  // 助理里「去组卷页 / 去题库补答案」会切主内容，顺手收起面板，别挡住目标页。
  body.addEventListener('click', (e) => {
    if (e.target.closest('[data-go-compose], [data-go-bank]')) setTimeout(close, 0);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) close();
  });

  /** 换账号后调用：重新渲染，避免沿用上一个人的题库数据 */
  const refresh = async () => {
    loaded = false;
    body.innerHTML = '';
    if (!panel.hidden) await load();
  };

  instance = { root, panel, fab, open, close, refresh };
  return instance;
}

