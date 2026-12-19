// 双通道内容互校（纯逻辑，零 DOM / 零网络）
// ---------------------------------------------------------------------------
// A = 切题结果（draft.stem / options / no）
// B = 未切题原文片段（draft.sourceText，导入时按 lineStart/lineEnd 物化）
// 两者同出于 parsedDoc.text —— 同源，只能查「内容丢没丢 / 切分错没错」，
// 查不出「内容读错没」（一对只会一起错，例如公式解错成假 LaTeX）。
// 查错要独立来源（页面图 OCR），Word 只能另存 PDF；本模块不碰那条路。
//
// 铁律：不自动用 B 覆盖 A。本模块只产出判定 + 证据 + 候选补丁，
//       采用与否由老师在界面上点，落库走 proof.update（自带 change_log）。
//
// 三种结论：
//   consistent  两边对得上 → 不弹仲裁卡（但仍逐题人工确认才入库）
//   split       分歧（指纹对不上 / 题号漂移 / B 有正文 A 没有）→ 打疑点、并排给人点
//   bothMissing 两边都缺（B 片段没正文且 A 也空）→ 打「可能漏题」疑点

/** 归一化：剥公式定界/命令、图片表格占位、标点空白，只留可比的内容字符 */
export function normalizeForCheck(text = '') {
  return String(text ?? '')
    .replace(/\[\[(?:IMG|TBL|PAGE):\d+\]\]/g, '')
    .replace(/\$[^$]*\$/g, 'M')            // 公式整体压成占位，避免 $ 两边源码差异误报
    .replace(/\\[a-zA-Z]+\b/g, '')          // LaTeX 命令名
    .replace(/[\s\p{P}\p{S}]/gu, '')        // 空白与标点（中英文）
    .toLowerCase();
}

/** 题干指纹：归一化后取前 n 字。n 默认 30，演示页口径。 */
export function fingerprint(text = '', n = 30) {
  return normalizeForCheck(text).slice(0, n);
}

/**
 * 从 B 原文片段里剥掉题号行 / 选项骨架 / 答案解析段，抽出「题干候选」。
 * 只做减法不做改写：宁可少给，不替老师编内容。
 */
export function stemFromSource(sourceText = '') {
  const lines = String(sourceText ?? '').split('\n');
  const out = [];
  let inAnswer = false;
  for (const raw of lines) {
    const line = String(raw ?? '').trim();
    if (!line) continue;
    if (/^参考答案|评分要点|答案与解析|评分标准|^【(详解|解析|答案|点评)】/.test(line)) { inAnswer = true; continue; }
    if (inAnswer) continue;
    if (/^\s*\d{1,3}\s*[.．、]\s*$/.test(line)) continue;        // 光秃秃的题号行
    if (/^\s*[A-H]\s*[.．、:：)]/.test(line)) continue;           // 选项行
    if (/^\s*[（(]\s*\d+\s*分\s*[)）]/.test(line)) continue;      // （3 分）
    out.push(line);
  }
  return out.join('\n').trim();
}

/** B 片段里有没有「像正文」的内容（用中文 + 最小长度挡住图占位/纯符号） */
function hasBody(text = '') {
  const s = normalizeForCheck(text);
  return s.length >= 8 && /[\u4e00-\u9fa5]/.test(String(text ?? ''));
}

/**
 * 三态判定。
 * @param {object} d 草稿：{ no, stem, options, sourceText, ownedText }
 * @param {object} ctx { minFingerprint } 指纹最短长度，太短不可判定
 * @returns {{verdict:'consistent'|'split'|'bothMissing', evidence:object}}
 */
export function judgeCrossCheck(d = {}, { minFingerprint = 8 } = {}) {
  const aStem = String(d?.stem ?? '');
  const bRaw = String(d?.sourceText ?? '');
  const bStem = stemFromSource(bRaw);
  const fpA = fingerprint(aStem);
  const fpB = fingerprint(bStem || bRaw);
  const evidence = {
    no: d?.no ?? null,
    alignedRange: bRaw ? 'sourceText（导入时按行区间物化）' : '无原文片段',
    fingerprintA: fpA,
    fingerprintB: fpB,
    aHasBody: hasBody(aStem),
    bHasBody: hasBody(bStem || bRaw),
    bStem,
    diff: null,
  };

  // 两边都没正文：这一题可能压根没切出来，也没原文可对照 → 可能漏题
  if (!evidence.aHasBody && !evidence.bHasBody) {
    return { verdict: 'bothMissing', evidence };
  }
  // A 有正文 B 没正文：切题结果存在但找不到原文出处，最可疑 → 分歧
  if (evidence.aHasBody && !evidence.bHasBody) {
    return { verdict: 'split', evidence };
  }
  // 指纹太短不足以判定，保守归「分歧」让人看一眼，不假装一致
  if (fpA.length < minFingerprint || fpB.length < minFingerprint) {
    evidence.diff = '指纹过短，无法可靠判定';
    return { verdict: 'split', evidence };
  }
  // 指纹对得上（互相包含）→ 一致；对不上但题号也在漂移 → 分歧
  const match = fpA.includes(fpB) || fpB.includes(fpA);
  evidence.diff = match ? '' : `题干指纹不同：A=${fpA} / B=${fpB}`;
  return { verdict: match ? 'consistent' : 'split', evidence };
}

/**
 * 采用 B 时给草稿的补丁（不落库）。只替换题干/选项这类正文字段，
 * 保留 no / 答案 / 解析 / id / 溯源等一律不动——答案对错不是同源互校能裁的。
 * @returns {{patch:object, reasonCode:string}|null} verdict=consistent 时不给补丁
 */
export function adoptionPatch(d = {}, judge, which = 'a') {
  if (!judge || judge.verdict === 'consistent' || (which !== 'a' && which !== 'b')) return null;
  if (which === 'a') return { patch: {}, reasonCode: '' }; // 采用 A = 维持原样，只清疑点
  const bStem = String(judge.evidence?.bStem ?? '');
  if (!hasBody(bStem)) return null; // B 没正文可用，不允许"采用"出一个空题干
  return {
    patch: { stem: bStem, ownedText: bStem },
    reasonCode: judge.verdict === 'bothMissing' ? 'no-messed' : 'split-wrong',
  };
}

/** 给疑点用的说明文案（不含判定术语堆砌，老师看得懂） */
export function verdictNote(verdict) {
  if (verdict === 'consistent') return '原文与切题结果对得上';
  if (verdict === 'bothMissing') return '两边都没读到这道题的正文，可能漏题';
  return '原文与切题结果对不上，请并排看一眼定夺';
}
