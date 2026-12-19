// 可直接入库率（first-pass yield）——端到端的「识别质量总分」
// ---------------------------------------------------------------------------
// 行业里唯一有商业意义的端到端指标：这批草稿里，有多少题老师一眼扫过、一个字没改
// 就确认入库了。八个分指标（题数/缺号/公式…）各说各话，这个数回答「整体到底行不行」。
//
// 口径（定死，别改）：
//   · 分母 = 已确认入库的草稿（status=approved）。没确认的不算——那是还没走完流程。
//   · 老师改过 = change_log 里有 source==='teacher' 的条目。
//     proof.update 的 diffEdit 只在字段值真变了才记日志，所以「点确认时原样提交」
//     不会产生 teacher 日志。采用互校 B / AI 认公式 / 中档规则建议，都走 proof.update，
//     也都会留下 teacher 日志——一律算「改过」，保守口径。
//   · 改过的题里，因疑点标记(None)等没留 change_log 的，不算改过：标记只是提醒，不是改内容。
//   · 分母为 0 时 rate=null（诚实说「还没确认过题」，绝不报 0% 或 100%）。
//
// 纯函数：不碰 data、不联网、不改入参，对任何输入都返回结构完整的结果。
//

/** 一条草稿是不是「没改就过」 */
export function isFirstPass(d = {}) {
  if (d?.status !== 'approved') return false;
  const logs = Array.isArray(d?.change_log) ? d.change_log : [];
  return !logs.some((x) => x?.source === 'teacher');
}

/**
 * 统计可直接入库率。
 * @param {Array} drafts 草稿全集（status=all）
 * @returns {{approved:number, firstPass:number, edited:number, rate:number|null}}
 */
export function firstPassStats(drafts = []) {
  const list = Array.isArray(drafts) ? drafts : [];
  const approved = list.filter((d) => d?.status === 'approved');
  const firstPass = approved.filter(isFirstPass).length;
  return {
    approved: approved.length,
    firstPass,
    edited: approved.length - firstPass,
    rate: approved.length ? Math.round((firstPass / approved.length) * 1000) / 10 : null,
  };
}

/** 一行人话，给统计条/toast 用；没确认过题就明说，不编数字 */
export function firstPassLine(s) {
  if (!s || s.approved === 0) return '可直接入库 —（还没确认过题）';
  return `可直接入库 ${s.rate}% · ${s.firstPass}/${s.approved} 没改就过`;
}
