// 导入结果页的「录入质量报告」卡（第 0 批）
// ---------------------------------------------------------------------------
// 六个数：题数 / 缺号 / 公式渲染 / 图文绑定 / 重复题 / 空缺字段。
// 纯展示：数据由 modules/importer/quality-report.js 算好，这里只负责排版。
// 口径对齐行业交付（见 docs/录入准确性优化方案-2026-11-21.md），
// 拿不到的数显示「—」「未校验」，绝不用 0 或 100% 糊过去。
import { esc } from '../../ui/util.js';

const LEVEL_TEXT = { ok: '达标', warn: '留意', bad: '要处理', na: '不适用' };

export function qualityReportHtml(report) {
  if (!report || !(report.rows ?? []).length) return '';
  const level = report.level || 'ok';
  const rows = report.rows ?? [];
  const bad = rows.filter((r) => r.level === 'bad').length;
  const warn = rows.filter((r) => r.level === 'warn').length;
  const checked = rows.filter((r) => r.level !== 'na').length;
  const unchecked = rows.length - checked;
  const summary = bad ? `${bad} 项未达标` : (warn ? `${warn} 项需核对`
    : (checked ? (unchecked ? `${checked} 项已核验通过` : '结构自检通过') : '质量未核验'));
  return `
    <div class="qr-card" data-quality-report>
      <div class="qr-head">
        <b>录入质量报告</b>
        <span class="qr-badge ${level}">${summary}</span>
        <span class="qr-note">自动结构自检，不代表题干和答案内容正确；请对照原卷逐题核验。</span>
      </div>
      <div class="qr-grid">
        ${report.rows.map((r) => `
          <div class="qr-item ${r.level}" title="${esc(r.hint || '')}">
            <div class="qr-label">${esc(r.label)}<span class="qr-tag">${LEVEL_TEXT[r.level] ?? ''}</span></div>
            <div class="qr-value">${esc(String(r.value))}</div>
            <div class="qr-text">${esc(r.text || '')}</div>
          </div>`).join('')}
      </div>
    </div>`;
}
