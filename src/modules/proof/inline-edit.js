// 即时改题的纯逻辑层（方案第 1~3 批共用）
// ---------------------------------------------------------------------------
// 界面只管画，判断全在这里：
//   · 字段取值 / 写回 patch（options 在界面是一段多行文本，在草稿里是数组）
//   · 识别原值（change_log 第一条 from，取不到就用打开本题时的快照）
//   · 低置信片段切段（不拆 $...$，避免把公式劈成半截）
//   · 原卷行定位（Word 卷走原文行号；PDF 文字层同样有 sourceText，不造假坐标）
//   · 同形态批量候选（形态指纹完全相同 + 原值完全相同才收，只给候选不自动改）
//
// 铁律：这里只出候选/快照，绝不写库、不自动采用、不自动入库。
// ---------------------------------------------------------------------------
import { shapeFingerprint } from './case-library.js';

export const EDIT_FIELDS = Object.freeze(['stem', 'optionsText', 'answer', 'solution']);
const FIELD_MAP = Object.freeze({
  stem: 'stem', optionsText: 'options', answer: 'answer', solution: 'solution',
});

/** 界面字段名 → 草稿字段名 */
export function draftField(field) {
  return FIELD_MAP[field] ?? '';
}

/** 草稿 → 界面编辑值（options 数组摊成多行文本） */
export function draftValue(d = {}, field = '') {
  if (field === 'optionsText') return (Array.isArray(d.options) ? d.options : []).join('\n');
  return String(d?.[field] ?? '');
}

/** 界面值 → 写回草稿的 patch（只含这一个字段） */
export function valuePatch(field = '', value = '') {
  if (field === 'optionsText') return { options: String(value ?? '').split('\n') };
  return { [field]: String(value ?? '') };
}

/** 打开本题时的四个字段快照：还原时用，老数据/无日志时的兜底 */
export function fieldSnapshot(d = {}) {
  const out = {};
  for (const f of EDIT_FIELDS) out[f] = draftValue(d, f);
  return out;
}

/**
 * 识别原值：优先 change_log 里这个字段第一条 from（真正的导入原值）；
 * options 的日志被压成「N 项」不能还原，就退回本次打开时的快照。
 * @returns {{ok:boolean, value:string, source:'change_log'|'snapshot'|'none'}}
 */
export function recognitionOriginal(d = {}, field = '', snapshot = null) {
  const df = draftField(field);
  const logs = Array.isArray(d?.change_log) ? d.change_log : [];
  // options/tags 这类重字段在 change_log 里被压成「3 项」，不是真值，不能拿来还原
  const first = logs.find((x) => x && x.field === df && typeof x.from === 'string'
    && !/^\d+\s*项$/.test(x.from) && x.from !== '');
  if (first) return { ok: true, value: first.from, source: 'change_log' };
  if (snapshot && typeof snapshot[field] === 'string') {
    return { ok: true, value: snapshot[field], source: 'snapshot' };
  }
  return { ok: false, value: '', source: 'none' };
}

/**
 * 把一段文字切成 公式段 / 正文段，并标出可疑段。
 * 关键：切点和 mathStr 的定界符一致，绝不把 $...$ 劈开——
 * 劈开会得到半截公式，比不标还糟（老师已经反馈过一次半截公式）。
 * @returns {Array<{type:'math'|'text', text:string, suspect:boolean, label:string}>}
 */
export function suspectSegments(text = '') {
  const src = String(text ?? '');
  const re = /\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$/g;
  const out = [];
  let i = 0;
  let m;
  const pushText = (raw) => {
    if (!raw) return;
    // 正文里的可疑点：机器占位、裸根号、断掉的填空、漏出来的 LaTeX
    if (raw.includes('〔公式〕') || raw.includes('【公式】')) out.push({ type: 'text', text: raw, suspect: true, label: '公式没解出来' });
    else if (/√\s*\d/.test(raw)) out.push({ type: 'text', text: raw, suspect: true, label: '裸根号：原卷可能是矢量笔画' });
    else if (/\\[a-zA-Z]+\{[^}]*\}/.test(raw)) out.push({ type: 'text', text: raw, suspect: true, label: '公式源码漏到正文' });
    else out.push({ type: 'text', text: raw, suspect: false, label: '' });
  };
  while ((m = re.exec(src))) {
    if (m.index > i) pushText(src.slice(i, m.index));
    const inner = m[1] ?? m[2] ?? m[3] ?? m[4] ?? '';
    const bad = /(^|[^\\])√|〔公式〕|【公式】|\^\{\}|\_\{\}/.test(inner);
    out.push({
      type: 'math',
      text: m[0],
      suspect: bad,
      label: bad ? '根号/公式可疑：对照原页确认' : '',
    });
    i = m.index + m[0].length;
  }
  if (i < src.length) pushText(src.slice(i));
  return out;
}

/**
 * 同形态批量候选：形态指纹完全相同 + 这个字段的当前值完全相同。
 * 两个都卡死是为了「同样的错法」才批量，避免拿一条修正去套完全不同的题。
 * @returns {Array<object>} 候选草稿（只出候选，调用方必须二次确认后才写）
 */
export function batchTargets(drafts = [], current = {}, field = '', before = '', { limit = 20 } = {}) {
  const src = String(before ?? '');
  // 空值也允许批量：把「没答案」批量补成 B 正是常见场景；
  // 靠「形态指纹相同 + 当前值确实等于这个空值」两道闸门防误伤，且必须二次确认。
  if (!current?.id || !EDIT_FIELDS.includes(field)) return [];
  const fp = shapeFingerprint(current);
  const out = [];
  for (const d of Array.isArray(drafts) ? drafts : []) {
    if (!d?.id || d.id === current.id) continue;
    if (d.status && d.status !== 'pending') continue;
    if (shapeFingerprint(d) !== fp) continue;
    if (draftValue(d, field) !== src) continue;
    out.push(d);
    if (out.length >= limit) break;
  }
  return out;
}

/** 批量确认文案：把要改的题号列清楚，老师能核对再点确定 */
export function batchSummary(targets = [], field = '', after = '') {
  const labels = { stem: '题干', optionsText: '选项', answer: '答案', solution: '解析' };
  const nos = targets.slice(0, 8).map((d) => d.no ?? '?').join('、');
  const more = targets.length > 8 ? `…共 ${targets.length} 道` : '';
  return `把同形态的 ${targets.length} 道题的「${labels[field] ?? field}」也改成：\n${String(after ?? '').slice(0, 120)}\n\n题号：${nos}${more}\n\n只改草稿并记 change_log，不会自动入库；每道仍要你逐题确认。`;
}
