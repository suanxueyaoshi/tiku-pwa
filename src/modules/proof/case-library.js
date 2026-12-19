// 案例库即时闭环（方案第 4 层，2026-11-22）
// ---------------------------------------------------------------------------
// 老师的修正不该改完就没了。这里把 change_log 里「从什么改成什么」按**形态指纹**
// 攒成案例，下次 AI 认公式时挑同形态的几条当参考（检索式 few-shot，不训模型）。
//
// 三条硬约束：
//   ① 不足 CASE_MIN_COUNT 条同类真案例就**不喂**——一条老师随手改的东西当范例，
//      比不喂更糟；界面要明确说「案例库未就绪」，不许静默假装用了案例。
//   ② 只抽成对的公式片段；前后数量对不上就不配对（和 formula-ai 的硬规矩一致），
//      绝不做「按顺序硬套」这种看不出来的错。
//   ③ 案例只是参考，AI 结果仍要老师点「采用」才写草稿——和 AI 入库同一条铁律。
//
// 纯函数，不碰数据库、不联网。数据库读取在调用方做。
// ---------------------------------------------------------------------------
import { RULES_VERSION } from '../parser/thresholds.js';

/** 同形态至少攒够 3 条真修正才进 prompt；每次最多带 3 条，防止挤掉正文 */
export const CASE_MIN_COUNT = 3;
export const CASE_LIMIT = 3;
export const CASE_VERSION = 1;

const CASE_FIELDS = new Set(['stem', 'options', 'answer', 'solution']);
const MATH_RE = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/g;

function hash32(s = '') {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

const short = (s, n = 160) => {
  const v = String(s ?? '').replace(/\s+/g, ' ').trim();
  return v.length > n ? `${v.slice(0, n)}…` : v;
};

/** 抽出一串文字里的公式段（只收真公式，填空横线不算） */
export function formulasOf(text = '') {
  const out = [];
  const src = String(text ?? '');
  MATH_RE.lastIndex = 0;
  let m;
  while ((m = MATH_RE.exec(src))) {
    const v = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').trim();
    if (!v || /^_{2,}$/.test(v) || /^\\?_\\?$/.test(v)) continue;
    out.push(v);
  }
  return out;
}

/**
 * 形态指纹：来源形态 + 公式特征 + 当时的标记原因。
 * 不把题号/页码塞进去——同一份卷里第 3 题和第 17 题的错法常常是同一类。
 */
export function shapeFingerprint(d = {}) {
  const src = String(d.source_file ?? d.sourceFile ?? d.sourceDocId ?? '');
  const ext = (/\.(pdf|docx?|txt|png|jpe?g|webp)\b/i.exec(src)?.[1] ?? (src ? 'other' : 'unknown')).toLowerCase();
  const raw = `${String(d.sourceText ?? '')}\n${String(d.stem ?? '')}`;
  const f = [];
  if (/\\d?frac/.test(raw)) f.push('frac');
  if (/\\sqrt/.test(raw)) f.push('sqrt');
  // 文字层里残留的 `√` 是还没被规则认成 \sqrt 的形态，和已经正确的 \sqrt 不是一类
  if (/√/.test(raw)) f.push('radical');
  if (/\[\[IMG:\d+\]\]/.test(raw)) f.push('img');
  if (/〔公式〕|【公式】/.test(raw)) f.push('blank');
  if (/\\begin\{cases\}/.test(raw)) f.push('cases');
  if (/[\\^_]\{/.test(raw)) f.push('script');
  if (/∈|∀|∅|⊆|≥|≤/.test(raw)) f.push('symbol');
  const reason = String(d.flagReason ?? '').trim() || 'none';
  return [ext, f.join('+') || 'plain', reason].join('|');
}

/** 原文件指纹：同一份卷的同类题聚在一起；缺字段时明确标 unknown，不编 */
export function fileFingerprint(d = {}) {
  const src = String(d.source_file ?? d.sourceFile ?? d.sourceDocId ?? '');
  if (!src) return 'unknown';
  return `f${hash32(`${src}|${d.page ?? ''}`)}`;
}

/** 去掉形态指纹里的原因码，用来做「同来源同公式特征」的次级匹配 */
const looseKey = (fp) => String(fp ?? '').split('|').slice(0, 2).join('|');

/**
 * 从一道草稿的全部 change_log 里抽出可复用的案例。
 * 一条草稿可能产生多个案例（题干改公式 + 答案改错），都保留，各自独立计数。
 */
export function casesFromDraft(d = {}) {
  const logs = Array.isArray(d.change_log) ? d.change_log : [];
  const edits = logs.filter((e) => CASE_FIELDS.has(e?.field)
    && String(e.source ?? 'teacher') === 'teacher'
    && String(e.from ?? '') !== String(e.to ?? '')
    && String(e.from ?? '').trim() && String(e.to ?? '').trim());
  if (!edits.length) return [];
  const fp = shapeFingerprint(d);
  const ff = fileFingerprint(d);
  return edits.map((e, i) => {
    const before = formulasOf(e.from);
    const after = formulasOf(e.to);
    // 数量对不上就不配对：按位置硬套会从中间开始全错，而且看不出来
    const pairs = before.length && before.length === after.length
      ? before.map((b, k) => ({ before: short(b, 120), after: short(after[k], 120) })).filter((p) => p.before !== p.after)
      : [];
    return {
      id: `${d.id ?? 'draft'}:${e.field}:${i}`,
      fingerprint: fp,
      looseKey: looseKey(fp),
      fileFingerprint: ff,
      field: e.field,
      before: short(e.from),
      after: short(e.to),
      pairs,
      reason: String(d.flagReason ?? ''),
      rulesVersion: String(d.rulesVersion ?? RULES_VERSION),
      aiModel: String(d.aiModel ?? ''),
      at: Number(e.at ?? d.flaggedAt ?? 0) || 0,
    };
  }).filter((c) => c.field === 'stem' ? c.pairs.length > 0 : true);
}

/**
 * 攒案例库。不去数据库，只吃草稿数组。
 * @returns {{version:number, rulesVersion:string, total:number, groups:Array<{fingerprint,count,cases}>}}
 */
export function buildCaseLibrary(drafts = [], { limit = 200 } = {}) {
  const byFp = new Map();
  const seen = new Set();
  for (const d of Array.isArray(drafts) ? drafts : []) {
    for (const c of casesFromDraft(d)) {
      const key = `${c.fingerprint}|${c.field}|${c.before}|${c.after}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!byFp.has(c.fingerprint)) byFp.set(c.fingerprint, []);
      byFp.get(c.fingerprint).push(c);
    }
  }
  const groups = [...byFp.entries()].map(([fingerprint, cases]) => ({
    fingerprint,
    looseKey: looseKey(fingerprint),
    count: cases.length,
    updatedAt: Math.max(0, ...cases.map((c) => c.at)),
    cases: cases.sort((a, b) => b.at - a.at).slice(0, limit),
  })).sort((a, b) => b.count - a.count || b.updatedAt - a.updatedAt);
  return {
    version: CASE_VERSION,
    rulesVersion: RULES_VERSION,
    total: groups.reduce((n, g) => n + g.count, 0),
    groups,
  };
}

/**
 * 挑 few-shot。三级召回：完全同形态 → 同来源同公式特征 → 不喂。
 * @returns {{examples:Array, source:'exact'|'shape'|'none', count:number, need:number, reason:string}}
 */
export function selectExamples(library = {}, { fingerprint = '', limit = CASE_LIMIT, min = CASE_MIN_COUNT } = {}) {
  const groups = Array.isArray(library.groups) ? library.groups : [];
  const total = Number(library.total ?? groups.reduce((n, g) => n + g.count, 0));
  const miss = (reason) => ({ examples: [], source: 'none', count: total, need: min, reason });
  if (!total || total < min) return miss(`案例库未就绪：只有 ${total} 条同类修正，需 ≥${min} 条`);
  const exact = groups.find((g) => g.fingerprint === fingerprint && g.count >= min);
  if (exact) return {
    examples: exact.cases.slice(0, limit), source: 'exact', count: exact.count, need: min, reason: '',
  };
  const lk = looseKey(fingerprint);
  const near = groups.find((g) => g.looseKey === lk && g.count >= min);
  if (near) return {
    examples: near.cases.slice(0, limit), source: 'shape', count: near.count, need: min, reason: '',
  };
  return miss(`这一形态只有 ${exact?.count ?? 0} 条案例，不足 ${min} 条，不喂参考以免带偏`);
}

/** 拼进 AI prompt 的案例段。没案例就返回空串，保证老调用方的 prompt 一字不变。 */
export function formatCaseExamples(examples = []) {
  const rows = (Array.isArray(examples) ? examples : [])
    .flatMap((c) => (Array.isArray(c?.pairs) ? c.pairs : []))
    .slice(0, CASE_LIMIT);
  if (!rows.length) return '';
  const lines = rows.map((p, i) => `${i + 1}. 原稿公式 ${p.before} → 老师改成 ${p.after}`);
  return [
    '',
    '--- 同类卷既往修正案例（仅供参考，不要照抄） ---',
    ...lines,
    '这些例子只说明这类卷常见的错法；本次必须以你看到的图片为准。',
  ].join('\n');
}

/** 看板/提示用的一句话 */
export function caseLibraryLine(sel = {}) {
  if (sel.examples?.length) {
    return `已带 ${sel.examples.length} 条同类修正案例（${sel.source === 'exact' ? '同形态' : '同来源同特征'}）`;
  }
  return sel.reason || '没有可用案例';
}
