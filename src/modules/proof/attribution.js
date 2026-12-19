// 题干-答案-解析归属一致性（三因子校验）
// ---------------------------------------------------------------------------
// 行业的「题目-答案-解析对应」工程化：位置 + ID + 内容指纹三因子。
// 咱们是单机、Word 无页面图，不能假装页面坐标——按手头真有的数据落：
//   · 题号因子：sourceText 切片首行题号 ↔ 草稿 no（最硬的串题证据）
//   · 指纹因子：题干归一化指纹 ↔ 原文切片指纹（互相包含 = 对得上）
//   · 归属因子：解析块自带的题号标记 ↔ 草稿 no
// 页码 / bbox 有就附在证据里，没有就不提，绝不编造坐标。
//
// 铁律：只在题号因子**明确不符**时报 —— 那是有原文硬证据的串题。
//       指纹/归属只作证据文字，不单独触发，避免把「公式源码差异」「解析引公式」
//       这类正常情况误报成张冠李戴。只提示、不拦入库（和 auditDraft 一致）。
//
// 纯函数：不碰 data、不联网、不改入参。
//
import { fingerprint } from './cross-check.js';

/** 取一个串里的第一个行首题号；没有返回 null */
function headNo(text = '') {
  const line = String(text ?? '').split('\n').find((l) => /\d/.test(l)) ?? '';
  const m = /^\s*(\d{1,3})\s*[.．、]/.exec(line.trim());
  return m ? Number(m[1]) : null;
}

/** 草稿题号归一（'12-2' → 12） */
function qNo(d = {}) {
  const m = String(d?.no ?? '').match(/(\d{1,3})/);
  return m ? Number(m[1]) : null;
}

/** 解析块开头若自带题号标记，取出来（正常解析不会有，有就是强信号） */
function solutionNo(text = '') {
  const m = /^\s*(\d{1,3})\s*[.．、]\s*\S/.exec(String(text ?? '').trim());
  return m ? Number(m[1]) : null;
}

/**
 * 校验一条草稿的归属一致性。
 * @returns {null|{level:'warn', msg:string, cat:'attribution', factors:object}} 一致返回 null
 */
export function checkAttribution(d = {}) {
  const no = qNo(d);
  const src = String(d?.sourceText ?? '').trim();
  // 没原文切片就没法对——双通道 B 缺失时同样是 na，不瞎猜
  if (no == null || !src) return null;
  const srcNo = headNo(src);
  if (srcNo == null || srcNo === no) return null;

  // 指纹：题干与原文切片互相包含即对得上（沿用双通道判据）
  const stemFp = fingerprint(String(d?.stem ?? ''));
  const srcFp = fingerprint(src);
  const agrees = stemFp && srcFp && (srcFp.includes(stemFp) || stemFp.includes(srcFp));

  // 归属：解析块自带题号，指向别题是第二重证据
  const solNo = solutionNo(String(d?.solution ?? ''));

  const bits = [`原文切片开头是第 ${srcNo} 题，这道题却记成第 ${no} 题`];
  if (agrees) bits.push('题干和原文对得上（指纹一致）');
  else if (stemFp && srcFp) bits.push('题干和原文指纹对不上');
  if (solNo != null) bits.push(solNo === no ? `解析标的是第 ${no} 题` : `解析标的是第 ${solNo} 题`);
  const page = d?.pageEnd && d?.pageEnd !== d?.page ? `${d.page}–${d.pageEnd}` : (d?.page ?? null);
  if (page != null) bits.push(`第 ${page} 页`);

  return {
    level: 'warn',
    msg: `${bits.join('；')}——答案/解析可能串到了别的题，回原卷核对`,
    cat: 'attribution',
    factors: { no, srcNo, fingerprintAgree: Boolean(agrees), solutionNo: solNo, page: page ?? null, bbox: d?.bbox ?? null },
  };
}

/**
 * 批量校验；给质量报告用。
 * @returns {{checked:number, issues:Array<{id,no,msg}>}}
 */
export function checkAttributionBatch(drafts = []) {
  const list = Array.isArray(drafts) ? drafts : [];
  const issues = [];
  let checked = 0;
  for (const d of list) {
    if (d?.sourceText) checked += 1;
    const hit = checkAttribution(d);
    if (hit) issues.push({ id: d.id, no: qNo(d), msg: hit.msg, factors: hit.factors });
  }
  return { checked, issues };
}
