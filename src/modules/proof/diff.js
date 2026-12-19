// 逐词对比：原文 vs 切出来的
// 目的：让老师**只看不一样的那几个词**，不用整段比。
// 做法：把两边切成 token（数字/中文串/英文/LaTeX 命令/单个符号），做最长公共子序列，
//       只在"原文有、题里没有"和"题里有、原文没有"的地方标出来。

const TOKEN_RE = /\d+(?:\.\d+)?|\\[a-zA-Z]+|[\u4e00-\u9fa5]+|[A-Za-z]+|\s+|[\s\S]/g;

// 公式包裹符与 LaTeX 命令前缀不参与比对：
// 导入时 tanA 会被包成 $\tanA$，逐字符比会把「$」和反斜杠当成原文没有的内容，
// 于是校对页天天报「题里多出：$tanA $」——实际一个字都没多。
const NOISE_RE = /^\$$/;
const normToken = (t) => t.replace(/^\\/, '');

export function tokenize(text) {
  return String(text ?? '').match(TOKEN_RE) ?? [];
}

/** 最长公共子序列，返回匹配上的下标对 */
function lcsPairs(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return [];

  // 只保留"有内容"的 token 参与比较，空白不参与
  const idxA = [];
  const idxB = [];
  for (let i = 0; i < n; i++) if (a[i].trim()) idxA.push(i);
  for (let j = 0; j < m; j++) if (b[j].trim()) idxB.push(j);

  const rows = idxA.length;
  const cols = idxB.length;
  const dp = Array.from({ length: rows + 1 }, () => new Int32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      dp[i][j] = normToken(a[idxA[i]]) === normToken(b[idxB[j]])
        ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const pairs = [];
  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (normToken(a[idxA[i]]) === normToken(b[idxB[j]])) {
      pairs.push([idxA[i], idxB[j]]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * 对比两段文字。
 * 返回 { source: [{text, kind}], parsed: [{text, kind}] }
 *   kind: 'same' 一致 / 'missing' 原文有但题里没有 / 'extra' 题里有但原文没有
 */
export function diffText(sourceText, parsedText) {
  const a = tokenize(sourceText);
  const b = tokenize(parsedText);
  const pairs = lcsPairs(a, b);

  const matchedA = new Set(pairs.map((p) => p[0]));
  const matchedB = new Set(pairs.map((p) => p[1]));

  const build = (tokens, matched, missKind) => {
    const out = [];
    tokens.forEach((t, i) => {
      const kind = matched.has(i) || !t.trim() || NOISE_RE.test(t) ? 'same' : missKind;
      const last = out[out.length - 1];
      if (last && last.kind === kind) last.text += t;
      else out.push({ text: t, kind });
    });
    return out;
  };

  return {
    source: build(a, matchedA, 'missing'),
    parsed: build(b, matchedB, 'extra'),
  };
}

/** 有多少 token 不一致（用来判断"差得多不多"） */
export function diffStats(sourceText, parsedText) {
  const d = diffText(sourceText, parsedText);
  const missing = d.source.filter((x) => x.kind === 'missing').reduce((n, x) => n + x.text.trim().length, 0);
  const extra = d.parsed.filter((x) => x.kind === 'extra').reduce((n, x) => n + x.text.trim().length, 0);
  return { missing, extra };
}
