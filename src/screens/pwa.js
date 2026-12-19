// 装桌面：把"提库"装成 App，断网也能打开
import * as pwa from '../modules/pwa/index.js';
import { confirmAction } from '../ui/action.js';
import { BUILD } from '../build-info.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';

export const meta = { id: 'pwa', title: '装桌面', group: '设置', badge: '离线可用' };


export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <h1 class="h1">装桌面</h1>
    <p class="lede">装好之后：桌面有图标、双击直接进、<b>断网也能打开</b>（数据本来就在本地）。</p>

    <div class="card">
      <div class="row" style="margin-bottom:10px">
        <b>当前状态</b>
        <span class="spacer"></span>
        <button class="btn btn-primary" data-install>安装到桌面</button>
        <button class="btn" data-update>检查更新</button>
      </div>
      <table>
        <tbody>
          <tr><td style="width:180px">浏览器支持</td><td data-k="supported"></td></tr>
          <tr><td>是否已装</td><td data-k="installed"></td></tr>
          <tr><td>能弹安装提示</td><td data-k="canInstall"></td></tr>
          <tr><td>离线缓存</td><td data-k="swControlled"></td></tr>
          <tr><td>网络</td><td data-k="online"></td></tr>
          <tr><td>当前界面版本</td><td><code>${BUILD.id}</code>（${esc(BUILD.note ?? "")}）</td></tr>
          <tr><td>有新版本待装</td><td data-k="waiting"></td></tr>
        </tbody>
      </table>
    </div>

    <div class="card">
      <h2>怎么装（按浏览器）</h2>
      <table>
        <thead><tr><th style="width:150px">浏览器</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td><b>Chrome / Edge</b></td><td>地址栏右边出现「安装」图标，点它；或右上角菜单 →「安装提库」</td></tr>
          <tr><td><b>Edge（推荐）</b></td><td>右上角「…」→ 应用 → 将此站点作为应用安装</td></tr>
          <tr><td><b>手机</b></td><td>分享按钮 →「添加到主屏幕」</td></tr>
          <tr><td><b>Safari（Mac）</b></td><td>文件 → 添加到程序坞</td></tr>
        </tbody>
      </table>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        <b>注意</b>：必须用 <code>http://127.0.0.1</code> 或 https 打开才能装。用局域网 IP（如 192.168.x.x）访问时浏览器不给装。
      </p>
    </div>


    <div class="card">
      <h2>开发者工具</h2>
      <p style="color:var(--ink-3);font-size:var(--f-sm);margin:0 0 8px">
        打开后菜单里会多出「系统自检 / 批 1 验收 / 全流程验收 / AI 演示 / 题库演示」这些自测页。
        平时用不到，出问题时才用。
      </p>
      <div class="row" style="gap:8px">
        <button class="btn" data-dev-on>显示开发者工具（重新加载）</button>
        <button class="btn" data-dev-off>隐藏开发者工具（重新加载）</button>
      </div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        也可以直接改网址：加 <span class="mono">?dev=1</span> 打开，<span class="mono">?dev=0</span> 关闭。
      </p>
    </div>

    <div class="card">
      <h2>出问题时的按钮</h2>
      <div class="row" style="gap:8px">
        <button class="btn" data-clear>清空离线缓存</button>
        <button class="btn" data-reload>重新加载页面</button>
        <button class="btn" data-force>强制刷新（注销缓存后重开）</button>
      </div>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        如果更新后还是旧界面，点「清空离线缓存」再刷新。**这只清缓存，不动你的题库。**
      </p>
    </div>`;

  const badge = (ok, yes = '是', no = '否') => ok
    ? `<span class="badge ok">${yes}</span>`
    : `<span class="badge">${no}</span>`;

  const paint = (st) => {
    el.querySelector('[data-k="supported"]').innerHTML = badge(st.supported, '支持', '不支持（换个浏览器）');
    el.querySelector('[data-k="installed"]').innerHTML = badge(st.installed, '已装（独立窗口运行）', '未装');
    el.querySelector('[data-k="canInstall"]').innerHTML = badge(st.canInstall, '可以，点上面的按钮', '暂不可用（见下面说明）');
    el.querySelector('[data-k="swControlled"]').innerHTML = badge(st.swControlled, '已接管，断网可开', '还没接管（刷新一次）');
    el.querySelector('[data-k="online"]').innerHTML = badge(st.online, '在线', '离线');
    el.querySelector('[data-k="waiting"]').innerHTML = badge(st.waiting, '有，点「检查更新」立刻切', '没有，已是最新');
    const btn = el.querySelector('[data-install]');
    btn.disabled = !st.canInstall || st.installed;
    btn.textContent = st.installed ? '已经装好了' : st.canInstall ? '安装到桌面' : '浏览器没给安装提示';
  };

  pwa.onChange(paint);
  paint(pwa.state());

  el.querySelector('[data-install]').addEventListener('click', async () => {
    const r = await pwa.promptInstall();
    if (r.ok) toast('开始安装，看看桌面');
    else toast('没装成：' + (r.reason ?? r.outcome ?? '未知'), 4000);
  });

  el.querySelector('[data-update]').addEventListener('click', async () => {
    const r = await pwa.checkUpdate();
    if (r.waiting) { toast('有新版本，正在切换…'); await pwa.applyUpdate(); }
    else toast('已经是最新版');
  });

  el.querySelector('[data-dev-on]')?.addEventListener('click', () => {
    localStorage.setItem('tiku.dev', '1');
    location.reload();
  });
  el.querySelector('[data-dev-off]')?.addEventListener('click', () => {
    localStorage.setItem('tiku.dev', '0');
    location.reload();
  });

  el.querySelector('[data-clear]').addEventListener('click', async () => {
    if (!(await confirmAction('清空离线缓存？（不动题库数据）', { title: '清空缓存', okText: '清空' }))) return;
    const r = await pwa.clearCaches();
    toast(`清了 ${r.cleared ?? 0} 份缓存，刷新后重新缓存`);
  });

  el.querySelector('[data-force]').addEventListener('click', async () => {
    if (!(await confirmAction('强制刷新会清掉离线缓存并重新加载（题库数据不受影响）。继续？', { title: '强制刷新', okText: '刷新' }))) return;
    await pwa.forceRefresh();
  });
  el.querySelector('[data-reload]').addEventListener('click', () => location.reload());
}
