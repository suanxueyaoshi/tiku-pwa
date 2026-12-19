// 自检页：证明 30 间房都能被加载，并显示各自进度
import { loadAll, MODULE_IDS } from '../modules/registry.js';
import { toast } from '../modules/shell/index.js';

export const meta = {
  devOnly: true, id: 'boot', title: '系统自检', group: '开始' };

export async function render(el) {
  el.innerHTML = `
    <h1 class="h1">系统自检</h1>
    <p class="lede">先确认“地基是通的”：30 间房能被加载、页面能跑、模块边界没串。</p>
    <div class="card" data-summary><span class="badge">正在加载模块…</span></div>
    <div class="card">
      <h2>30 间房</h2>
      <div data-table><span class="badge">…</span></div>
    </div>
    <div class="card">
      <h2>布局：先玩一下这四个开关</h2>
      <table>
        <thead><tr><th>想干什么</th><th>点哪里</th><th>快捷键</th></tr></thead>
        <tbody>
          <tr><td>收起 / 展开左侧栏（变窄成图标列）</td><td>顶栏 <span class="mono">⇤</span></td><td class="mono">Ctrl + B</td></tr>
          <tr><td>中间区域全屏（只留内容）</td><td>顶栏 <span class="mono">⛶</span></td><td class="mono">Esc 退出</td></tr>
          <tr><td>内容区 舒适宽度 / 全宽</td><td>顶栏 <span class="mono">⇔</span></td><td>—</td></tr>
          <tr><td>投影模式（字号放大一档）</td><td>顶栏 <span class="mono">Aa</span></td><td>—</td></tr>
          <tr><td>手机上打开菜单</td><td>顶栏 <span class="mono">☰</span></td><td>Esc 关</td></tr>
        </tbody>
      </table>
      <p style="color:var(--ink-3);font-size:var(--f-xs);margin:10px 0 0">
        把窗口拖窄试试：1100px 以下侧栏自动收窄，900px 以下变成抽屉。这些偏好会记住，下次打开还是你上次的样子。
      </p>
    </div>

    <div class="card">
      <h2>下一步</h2>
      <ol style="margin:0;padding-left:20px;color:var(--ink-2)">
        <li>批 1 的 9 份技术版合同（已完成）</li>
        <li>批 1 代码：<span class="mono">data → auth → account → class</span></li>
        <li>云端能力探针：能否按版本号存取对象（决定同步是一周还是三周）</li>
      </ol>
    </div>`;

  const t0 = performance.now();
  const { ok, failed } = await loadAll();
  const ms = Math.round(performance.now() - t0);

  const sum = el.querySelector('[data-summary]');
  sum.innerHTML = `
    <div class="row" style="gap:32px">
      <div class="stat"><b>${ok.length}</b><span>/ ${MODULE_IDS.length} 间房加载成功</span></div>
      <div class="stat"><b>${failed.length}</b><span>个失败</span></div>
      <div class="stat"><b>${ms}</b><span>毫秒</span></div>
    </div>
    <div class="bar" style="margin-top:14px"><i style="width:${Math.round((ok.length / MODULE_IDS.length) * 100)}%"></i></div>
    <div class="row" style="margin-top:12px">
      ${failed.length === 0
        ? '<span class="badge ok"><span class="dot ok"></span>全部通过</span>'
        : `<span class="badge bad"><span class="dot bad"></span>${failed.map((f) => f.id).join('、')} 加载失败</span>`}
      <span class="badge"><span class="dot wait"></span>业务尚未实现（骨架）</span>
    </div>`;

  const rows = ok
    .slice()
    .sort((a, b) => a.batch - b.batch || a.id.localeCompare(b.id))
    .map((m) => `<tr>
        <td class="mono">${m.id}</td>
        <td>${m.label}</td>
        <td><span class="badge">批 ${m.batch}</span></td>
        <td>${m.implemented
          ? '<span class="badge ok"><span class="dot ok"></span>已实现</span>'
          : '<span class="badge warn"><span class="dot wait"></span>骨架</span>'}</td>
      </tr>`)
    .join('');

  el.querySelector('[data-table]').innerHTML = `
    <table>
      <thead><tr><th>房间</th><th>名称</th><th>批次</th><th>状态</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;

  if (failed.length) toast(`有 ${failed.length} 个模块加载失败`, 4000);
}
