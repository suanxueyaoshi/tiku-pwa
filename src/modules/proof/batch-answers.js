// 批量答案匹配：题号不是全局唯一键，必须拒绝有歧义的写入。
export function parseBatchAnswerText(input = '') {
  const answers = new Map();
  for (const line of String(input ?? '').split(/\r?\n/)) {
    const match = /^\s*(\d{1,3})\s*[.．、:：]?\s+(.+?)\s*$/.exec(line);
    if (match) answers.set(match[1], match[2].trim());
  }
  return answers;
}

/**
 * 只在待校对队列中题号唯一时匹配。
 * 多批次可能重复使用 1、2、3 等题号；遇到重复一律标记歧义，不猜批次。
 */
export function matchPendingBatchAnswers(input, drafts = []) {
  const answers = input instanceof Map ? input : parseBatchAnswerText(input);
  const byNo = new Map();
  for (const draft of drafts) {
    const no = String(draft?.no ?? '').trim();
    if (!no) continue;
    if (!byNo.has(no)) byNo.set(no, []);
    byNo.get(no).push(draft);
  }

  const matched = [];
  const ambiguous = [];
  const unmatched = [];
  for (const [no, answer] of answers) {
    const candidates = byNo.get(no) ?? [];
    if (candidates.length === 1) matched.push({ draft: candidates[0], no, answer });
    else if (candidates.length > 1) {
      ambiguous.push({
        no,
        draftIds: candidates.map((d) => d.id),
        batchIds: [...new Set(candidates.map((d) => d.batchId ?? null))],
      });
    } else unmatched.push(no);
  }
  return { matched, ambiguous, unmatched };
}
