// 本地改法记忆：把老师反复做的同一处改动攒成「原文 → 标准写法」查表。
// ---------------------------------------------------------------------------
// 为什么不用 case-library.js：那边把纠错塞进 AI 提示词当例子，而 GLM-OCR 主通道
// /layout_parsing 没有 prompt 参数，塞不进去；GitHub 实测里提示词路线也没测出效果，
// 真正有效的是确定性查表（ihavethereceipts，50 张小票 70.6% → 80.0%）。
//
// 三条硬规矩：
//   ① 同一个「原文 → 目标」至少出现 2 次才记（防止一次手误变成永久规则）；
//   ② 只收纯文本短片段，不碰公式（$...$、反斜杠命令）、图片表格占位、整段重写；
//   ③ 只给候选，老师点「采用」才写草稿；本模块是纯函数，不写库、不联网。
// ---------------------------------------------------------------------------
export const MEMORY_VERSION = 1;
export const MIN_HITS = 2;
export const MAX_FRAGMENT = 40;
export const MAX_RULES = 200;

const FIELDS = new Set(['stem', 'options', 'answer', 'solution']);
// 单个选项字母（A-H）不收，否则「把 A 改成 4」会把后面所有卷的选项字母改坏。
const SAFE_FRAGMENT = /^[^\$\\\n\[\]<>]{1,40}$/u;
const IDENT = /[A-Za-z0-9_]/;
const OPTION_LETTER = /^[A-Ha-h]$/;
const FORMULA_OR_PLACEHOLDER = /[$\\]|\[\[(?:IMG|TBL|PAGE):\d+\]\]/;

const str = (v) => (v == null ? '' : String(v));

/**
 * 取差异片段：先找最小公共前后缀，再向左扩到标识符边界。
 * log_a8 → log_8a 记成整段，而不是 a8 → 8a（后者误伤面大得多）。
 */
export function diffFragment(before, after, { maxLen = MAX_FRAGMENT } = {}) {
  const a = str(before);
  const b = str(after);
  if (!a || !b || a === b) return null;
  if (FORMULA_OR_PLACEHOLDER.test(a) || FORMULA_OR_PLACEHOLDER.test(b)) return null;
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre
    && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf += 1;

  let left = 0;
  while (pre - left > 0 && IDENT.test(a[pre - left - 1]) && IDENT.test(b[pre - left - 1])) left += 1;
  let from = a.slice(pre - left, a.length - suf);
  let to = b.slice(pre - left, b.length - suf);
  if (from.length > maxLen || to.length > maxLen) {
    from = a.slice(pre, a.length - suf);
    to = b.slice(pre, b.length - suf);
  }
  if (!from || !to || from === to) return null;
  if (from.length > maxLen || to.length > maxLen) return null;
  if (!SAFE_FRAGMENT.test(from) || !SAFE_FRAGMENT.test(to)) return null;
  if (OPTION_LETTER.test(from) || OPTION_LETTER.test(to)) return null;
  // 整个字段重写（前后几乎没有公共部分）不算可复用改法
  if (pre + suf < Math.min(a.length, b.length) / 3) return null;
  return { from, to };
}

/**
 * 从草稿 change_log / 错例包 changeLog 攒规则。两种字段口径都吃：
 * 草稿 {field,from,to,source,at}，错例包 {field,before,after,reason,at}。
 */
export function buildMemory(drafts = [], { minHits = MIN_HITS, now = Date.now(), limit = MAX_RULES } = {}) {
  const byKey = new Map();
  for (const d of Array.isArray(drafts) ? drafts : []) {
    const logs = Array.isArray(d?.change_log) ? d.change_log
      : (Array.isArray(d?.changeLog) ? d.changeLog : []);
    for (const e of logs) {
      const field = str(e?.field);
      if (!FIELDS.has(field)) continue;
      const diff = diffFragment(e?.from ?? e?.before, e?.to ?? e?.after);
      if (!diff) continue;
      const key = `${field}\u0000${diff.from}\u0000${diff.to}`;
      let rule = byKey.get(key);
      if (!rule) {
        rule = {
          id: key,
          field,
          from: diff.from,
          to: diff.to,
          hits: 0,
          sources: [],
          enabled: true,
          createdAt: Number(e?.at) || now,
          updatedAt: Number(e?.at) || now,
        };
        byKey.set(key, rule);
      }
      rule.hits += 1;
      rule.updatedAt = Math.max(rule.updatedAt, Number(e?.at) || now);
      const src = {
        no: str(d?.no),
        sourceFile: str(d?.sourceFile ?? d?.source_file ?? d?.sourceDocId),
        at: Number(e?.at) || 0,
      };
      if (rule.sources.length < 8 && !rule.sources.some((s) => s.no === src.no && s.sourceFile === src.sourceFile)) {
        rule.sources.push(src);
      }
    }
  }
  const rules = [...byKey.values()]
    .filter((r) => r.hits >= minHits)
    .sort((a, b) => b.hits - a.hits || b.updatedAt - a.updatedAt)
    .slice(0, limit);
  return { version: MEMORY_VERSION, minHits, updatedAt: now, total: rules.length, rules };
}

function replaceOnce(text, rule) {
  const s = str(text);
  if (!s.includes(rule.from)) return { hit: false, value: s };
  return { hit: true, value: s.split(rule.from).join(rule.to) };
}

/**
 * 给一张草稿找「按你以前的改法」候选。只返回补丁建议，输入对象一个字节都不改。
 * options 是数组，逐项匹配后整体给回，交给校对页走既有的 valuePatch + 采用闸门。
 */
export function suggestEdits(draft = {}, memory = {}, { limit = 3, fields = ['stem', 'options'] } = {}) {
  const rules = (Array.isArray(memory?.rules) ? memory.rules : []).filter((r) => r && r.enabled !== false);
  const out = [];
  for (const field of fields) {
    const value = draft?.[field];
    if (field === 'options') {
      if (!Array.isArray(value)) continue;
      const next = value.map((o) => str(o));
      let matched = null;
      for (const rule of rules.filter((r) => r.field === 'options')) {
        let n = 0;
        for (let i = 0; i < next.length; i += 1) {
          const r = replaceOnce(next[i], rule);
          if (r.hit) { next[i] = r.value; n += 1; }
        }
        if (n) matched = { rule, count: n };
      }
      if (matched && next.some((o, i) => o !== str(value[i]))) {
        out.push({
          field, from: [...value], to: next, rule: 'memory',
          why: `你以前把「${matched.rule.from}」改成「${matched.rule.to}」（${matched.rule.hits} 次）`,
          hits: matched.rule.hits,
        });
      }
      continue;
    }
    if (typeof value !== 'string' && value != null) continue;
    for (const rule of rules.filter((r) => r.field === field)) {
      const r = replaceOnce(str(value), rule);
      if (!r.hit || r.value === str(value)) continue;
      out.push({
        field, from: str(value), to: r.value, rule: 'memory',
        why: `你以前把「${rule.from}」改成「${rule.to}」（${rule.hits} 次）`,
        hits: rule.hits,
      });
    }
  }
  out.sort((a, b) => b.hits - a.hits);
  return out.slice(0, limit);
}

/**
 * 重建时合并：新算出的规则 + 用户停用过的旧规则。
 * 不能整库覆盖——否则老师刚停用一条，下次重建又把它放出来。
 * 停用的旧规则即使这次没被算出也留着，保留 enabled:false。
 */
export function mergeKeepDisabled(current = {}, fresh = {}) {
  const disabled = new Map(
    (Array.isArray(current?.rules) ? current.rules : [])
      .filter((r) => r && r.enabled === false)
      .map((r) => [String(r.id ?? ''), r]),
  );
  const rules = (Array.isArray(fresh?.rules) ? fresh.rules : [])
    .map((r) => (disabled.has(String(r.id)) ? { ...r, enabled: false } : r));
  const ids = new Set(rules.map((r) => String(r.id)));
  for (const [id, r] of disabled) if (!ids.has(id)) rules.push(r);
  rules.sort((a, b) => (b.hits ?? 0) - (a.hits ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  return {
    version: MEMORY_VERSION,
    minHits: Number(fresh?.minHits) || Number(current?.minHits) || MIN_HITS,
    updatedAt: Number(fresh?.updatedAt) || Date.now(),
    total: rules.length,
    rules,
  };
}

/** 把记忆库变成人能读的一行，给看板/弹窗用 */
export function memoryLine(memory = {}) {
  const n = Number(memory.total ?? (Array.isArray(memory.rules) ? memory.rules.length : 0));
  if (!n) return `还没有攒够改法（同一处要改 ${MIN_HITS} 次才记）`;
  return `已记住 ${n} 条改法：只给候选，点采用才生效`;
}
