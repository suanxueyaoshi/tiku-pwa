// 只导入答案：答案常常是单独一张表（Excel/CSV/TXT），题目在另一份文件里。
// 这里只做三件事：读成 [{no, answer}] → 按题号匹配草稿 → 交给 proof 写回。
// 纯函数，能直接测；不碰界面、不发请求。

const NO_ALIASES = ['题号', '序号', '编号', 'no', 'no.', 'id'];
const ANSWER_ALIASES = ['答案', '正确答案', '参考答案', 'answer', 'key'];

const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s　:：()（）[\]【】.。、]/g, '');

/** 全角数字/字母 → 半角（老师从 Excel 复制常带全角） */
function toHalf(value) {
  return String(value ?? '').replace(/[０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** 题号归一：去"第/题"、全角/标点，只留数字 */
export function normalizeNo(value) {
  let s = toHalf(value).replace(/\u3000/g, ' ').trim();
  s = s.replace(/^第\s*/, '').replace(/\s*题\s*$/, '');
  s = s.replace(/[^\d]/g, '');
  return s;
}

/** 答案归一：去掉"答案："前缀和行尾标点，保留公式/字母/汉字 */
export function cleanAnswer(value) {
  let s = toHalf(value).replace(/\u3000/g, ' ').trim();
  s = s.replace(/^答案\s*[:：]?\s*/i, '');
  s = s.replace(/[。；;，,]\s*$/, '');
  return s.trim();
}

function splitTokens(line) {
  return String(line ?? '').split(/[\s,，、;；\t]+/).map((x) => x.trim()).filter(Boolean);
}

function isNumberRow(row) {
  const toks = row.flatMap((x) => splitTokens(x));
  return toks.length >= 2 && toks.every((t) => /^\d{1,3}$/.test(t));
}

function isReasonableAnswer(ans) {
  const s = String(ans ?? '').trim();
  if (!s || s.length > 80) return false;
  if (/^(题号|序号|答案|解析)$/.test(s)) return false;
  return true;
}

/**
 * 纯文本答案：
 *   1 B
 *   1.B 2.A 3.C
 *   1-5 BCDAB
 *   题号：1 2 3
 *   答案：B A C
 */
export function parseAnswerText(text) {
  const warnings = [];
  const map = new Map();
  const add = (no, answer) => {
    const n = normalizeNo(no);
    const a = cleanAnswer(answer);
    if (!n || !isReasonableAnswer(a)) return;
    if (map.has(n)) {
      if (map.get(n) !== a) warnings.push(`题号 ${n} 出现了两次，保留第一次的答案`);
      return;
    }
    map.set(n, a);
  };

  const raw = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r/g, '');
  const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { pairs: [], format: 'empty', warnings: ['文件里没有内容'] };

  // 去掉"题号 / 答案"表头（纯文本表头常见）
  const body = lines.filter((l) => !/^(题号|序号)\s*[：:]?\s*(答案|正确答案)?$/.test(l)
    && !/^答案\s*[：:]?$/.test(l));

  // ① 两行表：第一行全是题号，第二/多行是答案
  if (body.length >= 2 && isNumberRow(splitTokens(body[0]))) {
    const nos = splitTokens(body[0]);
    const answers = [];
    for (let i = 1; i < body.length && answers.length < nos.length; i++) answers.push(...splitTokens(body[i]));
    if (answers.length >= nos.length) {
      nos.forEach((no, i) => add(no, answers[i]));
      return { pairs: [...map].map(([no, answer]) => ({ no, answer })), format: 'two-row', warnings };
    }
  }

  // ② 区间写法：1-5 BCDAB；同一行多组「1-5 ADCBC 6-10 ADBCB 11-15 CBABC」也要全认。
  // 老版本用 ^...$ 整行匹配，一行两组就直接 0 条 —— 2022 山东春考真题答案页正是四组一行。
  for (const line of body) {
    const hits = [...line.matchAll(/(\d{1,3})\s*[-—~至到]\s*(\d{1,3})\s*[：:.．、]?\s*([A-Ha-h]{2,})/g)];
    if (!hits.length) continue;
    for (const m of hits) {
      const from = Number(m[1]);
      const to = Number(m[2]);
      const letters = m[3].toUpperCase().split('');
      if (to - from + 1 === letters.length) letters.forEach((ch, i) => add(String(from + i), ch));
      else warnings.push(`区间 ${m[1]}-${m[2]} 的答案个数对不上，已跳过`);
    }
  }

  // ③ 一行多组：1.B 2.A 3.C（有空格或分号隔开）
  for (const line of body) {
    const hits = [...line.matchAll(/(?:^|[\s,，;；])(\d{1,3})\s*[.．、:：]\s*([^\s,，;；]+)/g)];
    if (hits.length >= 2) hits.forEach((h) => add(h[1], h[2]));
  }

  // ④ 一行一题：1 B / 1. B / 1、B
  for (const line of body) {
    if (/^\d{1,3}\s*[-—~至到]\s*\d{1,3}\s*[：:.．、]?\s*[A-Ha-h]{2,}\s*$/.test(line)) continue;
    const m = /^(\d{1,3})\s*[.．、:：)）]?\s+(.+)$/.exec(line)
      || /^(\d{1,3})\s*[.．、:：)）]\s*(.+)$/.exec(line);
    if (m) add(m[1], m[2]);
  }

  // ⑤ 连写：1.B2.A3.C（只在还没读到东西时兜底）
  if (!map.size) {
    for (const m of String(text).matchAll(/(\d{1,3})\s*[.．、:：]\s*([A-Ha-h]{1,4})(?=\s|\d|$)/g)) add(m[1], m[2]);
  }

  if (!map.size) warnings.push('没读到"题号 + 答案"：每行写成「1 B」或「1.B」');
  return { pairs: [...map].map(([no, answer]) => ({ no, answer })), format: 'text', warnings };
}

function findHeader(rows) {
  for (let r = 0; r < Math.min(5, rows.length); r++) {
    let noCol = -1;
    let ansCol = -1;
    (rows[r] ?? []).forEach((cell, c) => {
      const key = norm(cell);
      if (!key) return;
      if (noCol < 0 && NO_ALIASES.some((a) => key === norm(a) || (norm(a).length >= 2 && key.includes(norm(a))))) noCol = c;
      if (ansCol < 0 && ANSWER_ALIASES.some((a) => key === norm(a) || key.includes(norm(a)))) ansCol = c;
    });
    if (noCol >= 0 && ansCol >= 0) return { headerRow: r, noCol, ansCol };
  }
  return null;
}

/**
 * Excel / CSV 二维表 → [{no, answer}]
 * 支持：① 有"题号/答案"表头；② 两行表；③ 两列（题号, 答案）；④ 任意表格里扫"1.B"
 */
export function pairsFromRows(rows) {
  const warnings = [];
  const clean = (rows ?? [])
    .map((r) => (r ?? []).map((c) => String(c ?? '').trim()))
    .filter((r) => r.some(Boolean));
  if (!clean.length) return { pairs: [], format: 'empty', warnings: ['这个表是空的'] };

  const map = new Map();
  const add = (no, answer) => {
    const n = normalizeNo(no);
    const a = cleanAnswer(answer);
    if (!n || !isReasonableAnswer(a)) return;
    if (!map.has(n)) map.set(n, a);
    else if (map.get(n) !== a) warnings.push(`题号 ${n} 出现了两次，保留第一次的答案`);
  };
  const done = (format) => ({ pairs: [...map].map(([no, answer]) => ({ no, answer })), format, warnings });

  // ① 表头
  const h = findHeader(clean);
  if (h) {
    for (let i = h.headerRow + 1; i < clean.length; i++) add(clean[i][h.noCol], clean[i][h.ansCol]);
    if (map.size) return done('table');
    warnings.push('表头认出来了，但下面没有数据行');
  }

  // ② 两行表：第一行题号，第二行答案
  if (clean.length >= 2 && isNumberRow(clean[0])) {
    const nos = splitTokens(clean[0]);
    const answers = [];
    for (let i = 1; i < clean.length && answers.length < nos.length; i++) answers.push(...splitTokens(clean[i]));
    if (answers.length >= nos.length) {
      nos.forEach((no, i) => add(no, answers[i]));
      return done('two-row');
    }
  }

  // ③ 两列：题号, 答案
  const numericFirst = clean.filter((r) => normalizeNo(r[0]) && String(r[1] ?? '').trim()).length;
  if (clean[0].length >= 2 && numericFirst >= Math.max(2, Math.ceil(clean.length * 0.6))) {
    for (const row of clean) add(row[0], row[1]);
    if (map.size) return done('two-col');
  }

  // ④ 整表摊平，按文本再扫一遍
  const text = clean.map((r) => r.join(' ')).join('\n');
  const parsed = parseAnswerText(text);
  for (const p of parsed.pairs) add(p.no, p.answer);
  warnings.push(...parsed.warnings);
  return done(parsed.pairs.length ? 'scan' : 'none');
}

/**
 * 匹配：按题号把答案对到草稿上。
 * 同一个题号命中多道（材料题小题）不猜，单独列出来让老师处理。
 */
export function matchAnswers(pairs, drafts) {
  const cleaned = [];
  for (const p of pairs ?? []) {
    const no = normalizeNo(p?.no);
    const answer = cleanAnswer(p?.answer);
    if (no && answer) cleaned.push({ no, answer });
  }
  const byNo = new Map();
  for (const d of drafts ?? []) {
    const no = normalizeNo(d?.no);
    if (!no) continue;
    if (!byNo.has(no)) byNo.set(no, []);
    byNo.get(no).push(d);
  }
  const matched = [];
  const ambiguous = [];
  const unmatched = [];
  for (const p of cleaned) {
    const arr = byNo.get(p.no);
    if (!arr?.length) { unmatched.push(p.no); continue; }
    if (arr.length > 1) { ambiguous.push({ no: p.no, count: arr.length }); continue; }
    matched.push({ draft: arr[0], no: p.no, answer: p.answer });
  }
  return { total: cleaned.length, pairs: cleaned, matched, ambiguous, unmatched };
}

export function describe() {
  return { id: 'answers', implemented: true };
}
