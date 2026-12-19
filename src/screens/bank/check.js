// 题库查重结果渲染（从 bank.js 拆出）
import * as renderMod from '../../modules/render/index.js';
import { clipStem } from '../../ui/util.js';

export function renderCheckResult({ host, res }) {
  if (!host) return;
  if (!res?.enabled) { host.innerHTML = '<span class="badge">查重已关闭</span>'; return; }
  if (res.level === 'none') { host.innerHTML = '<span class="badge ok"><span class="dot ok"></span>没有相似题</span>'; return; }
  const tone = res.level === 'duplicate' ? 'bad' : res.level === 'similar' ? 'warn' : '';
  const label = res.level === 'duplicate' ? '完全重复' : res.level === 'similar' ? '高度相似' : '疑似同源';
  host.innerHTML = `
      <div class="badge ${tone}"><span class="dot ${tone === 'bad' ? 'bad' : 'wait'}"></span>${label}</div>
      <table style="margin-top:8px">
        <thead><tr><th>相似度</th><th>已有题目</th></tr></thead>
        <tbody>
        ${res.matches.map((m) => `<tr>
          <td class="mono">${m.score}%</td>
          <td>${renderMod.mathStr(clipStem(m.stem, 60))}</td>
        </tr>`).join('')}
        </tbody>
      </table>`;
}
