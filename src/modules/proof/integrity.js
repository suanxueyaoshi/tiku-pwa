// 录入完整性即时检查（从 entry-integrity 抽成 UI 可用的纯函数）。
// 只提示，不自动改题；与 OCR 文字正确率是两回事。
const norm = (x) => String(x ?? '').replace(/^0+(?=\d)/, '').trim();

export function integrityIssues(d = {}) {
  const out = [];
  const text = `${d.stem ?? ''} ${(d.options ?? []).join(' ')}`.replace(/\s+/g, ' ').trim();
  if (!text) return [{ code: 'empty', msg: '本题正文为空，可能是切题失败' }];
  const myNo = norm(d.no);
  const cross = [...new Set([...text.matchAll(/(\d{1,2})\s*[.．、]\s*[（(]?本小题/g)].map((m) => m[1]).filter((n) => norm(n) !== myNo))];
  if (cross.length) out.push({ code: 'cross', msg: `疑似串题：混入第 ${cross.join('/')} 题` });
  if (/[，、：:]$/.test(text)) out.push({ code: 'tail', msg: '题尾停在逗号/冒号，可能被切断' });
  if (/[=＋+\-]$/.test(text)) out.push({ code: 'tail', msg: '题尾停在运算符，可能被切断' });
  if ((text.match(/\$/g) || []).length % 2) out.push({ code: 'formula', msg: '$ 公式未闭合' });
  if (/\\left(?![\s\S]*\\right)/.test(text)) out.push({ code: 'formula', msg: '\\left 未闭合' });
  if (/\\begin\{array\}\{[^}]*[clr|]+/.test(text) && !/\\end\{array\}/.test(text)) out.push({ code: 'formula', msg: 'LaTeX array 表格源码混进正文' });
  const parts = String(text).split(/[。；\n]/).map((x) => x.trim()).filter((x) => x.length >= 12);
  const seen = new Map();
  for (const p of parts) seen.set(p, (seen.get(p) || 0) + 1);
  const dup = [...seen.entries()].find(([, n]) => n > 1);
  if (dup) out.push({ code: 'repeat', msg: `重复段：${dup[0].slice(0, 30)}` });
  return out;
}

/* ---------------------------------------------------------------------------
 * 完整性检查 2.0（P1-3）：卷级检查。
 * 单题的 integrityIssues 只看一题内部；这里看整卷——题号连不连、有没有重号、
 * 有没有图没挂上、跨页碎片是不是还散着、整卷覆盖率如何。
 * 只提示、不自动改题；每条都指回具体题（byId），校对页据此标黄。
 * ------------------------------------------------------------------------- */
const noNum = (d) => {
  const m = /\d{1,3}/.exec(String(d?.no ?? ''));
  return m ? Number(m[0]) : null;
};

/**
 * @param {Array} drafts 草稿列表（本卷）
 * @param {object} o { expectedNos?:number[] 原文读到的题号真值 }
 * @returns {{issues:Array, byId:Map, summary:string, coverage:number|null}}
 */
export function paperIntegrity(drafts = [], { expectedNos = [] } = {}) {
  const list = Array.isArray(drafts) ? drafts : [];
  const issues = [];
  const byId = new Map();
  const add = (code, msg, id = null) => {
    const item = { code, msg, id };
    issues.push(item);
    if (id) byId.set(id, [...(byId.get(id) ?? []), item]);
  };

  // ① 同题号重复
  const byNo = new Map();
  for (const d of list) {
    const n = noNum(d);
    if (n == null) continue;
    if (!byNo.has(n)) byNo.set(n, []);
    byNo.get(n).push(d);
  }
  for (const [n, rows] of byNo) {
    if (rows.length > 1) {
      add('DUP_NO', `第 ${n} 题出现 ${rows.length} 次（可能重复导入或切题重复）`, rows[0].id);
      rows.slice(1).forEach((r) => add('DUP_NO', `第 ${n} 题重复`, r.id));
    }
  }

  // ② 题号不连续（只在题号密集时判；1、5、21 这种选考跳号不误报）
  const nums = [...byNo.keys()].sort((a, b) => a - b);
  if (nums.length >= 3 && nums[0] <= 5) {
    const span = nums[nums.length - 1] - nums[0] + 1;
    if (span <= nums.length * 1.5 + 3) {
      const missing = [];
      for (let n = nums[0]; n <= nums[nums.length - 1]; n += 1) if (!byNo.has(n)) missing.push(n);
      if (missing.length) add('NO_GAP', `题号不连续：缺 ${missing.slice(0, 12).join('、')}${missing.length > 12 ? '…' : ''}`);
    }
  }

  // ③ 漏题：真值题号 vs 切出题号
  let coverage = null;
  const truth = (Array.isArray(expectedNos) ? expectedNos : [])
    .map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (truth.length) {
    const cut = new Set(nums);
    const missed = truth.filter((n) => !cut.has(n));
    coverage = Math.round((1 - missed.length / truth.length) * 1000) / 10;
    if (missed.length) add('MISSED', `原文有 ${truth.length} 个题号，切出后少了 ${missed.length} 题：${missed.slice(0, 12).join('、')}${missed.length > 12 ? '…' : ''}`);
  }

  // ④ 跨页碎片未合并：pageEnd 跨页但没有 mergedFrom（本该合成一道）
  for (const d of list) {
    const from = Number(d.page ?? 0);
    const to = Number(d.pageEnd ?? from);
    if (to > from && !(Array.isArray(d.mergedFrom) && d.mergedFrom.length)) {
      add('CROSS_SPLIT', `第 ${noNum(d) ?? '?'} 题跨第 ${from}–${to} 页，仍是单题——可能没合并`, d.id);
    }
  }

  // ⑤ 图片未挂到题：正文里有 [[IMG:n]] 占位但 images 数组是空的（也要提醒，不替老师补）
  for (const d of list) {
    const text = `${d.stem ?? ''}${(d.options ?? []).join(' ')}`;
    const marks = (text.match(/\[\[IMG:\d+\]\]/g) ?? []).length;
    if (marks && !(d.images ?? []).length && !(d.stemImages ?? []).length) {
      add('IMG_UNBOUND', `第 ${noNum(d) ?? '?'} 题有 ${marks} 个图片占位，但没挂上任何图`, d.id);
    }
  }

  // ⑥ 整卷覆盖率（真值未知就明说）
  if (coverage == null) {
    add('COVERAGE_NA', `原文没读到可靠题号真值，整卷覆盖率无法计算；请对照原卷人工点数`);
  }
  return {
    issues,
    byId,
    coverage,
    summary: issues.length
      ? `整卷体检：${issues.length} 处${coverage != null ? ` · 覆盖率 ${coverage}%` : ''}`
      : `整卷体检：没发现漏题、重号、断图`,
  };
}
