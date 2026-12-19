// AI 调用账本：服务端按用户追加 JSONL，只记 token/金额/功能/耗时，不记 prompt、图片、Key。
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './routes/shared.js';
import { costOf } from './ai-pricing.js';

const FILE = join(DATA_DIR, 'ai-usage.jsonl');

function safe(v, max = 80) {
  return String(v ?? '').replace(/[\r\n\t]/g, ' ').trim().slice(0, max);
}

/**
 * 写一条账。调用方传入原始 usage 和模型，成本在这里按价格表算，避免前端算错。
 * @param {{userId:string, requestId:string, feature?:string, ref?:string, kind?:string,
 *   provider?:string, modelId?:string, model?:string, usage?:object, latencyMs?:number,
 *   status?:string, errorCode?:string}} row
 */
export function recordAiUsage(row = {}) {
  const priced = costOf(row.modelId || row.model, row.usage || {});
  const entry = {
    id: safe(row.requestId, 80) || `srv_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    at: new Date().toISOString(),
    userId: safe(row.userId, 80),
    feature: safe(row.feature || 'other', 40),
    ref: safe(row.ref, 120),
    kind: safe(row.kind || 'chat', 20),
    provider: safe(row.provider, 20),
    modelId: safe(row.modelId, 80),
    model: safe(row.model || row.modelId, 80),
    promptTokens: priced.prompt,
    completionTokens: priced.completion,
    cachedTokens: priced.cached,
    reasoningTokens: priced.reasoning,
    totalTokens: priced.total,
    costCNY: priced.costCNY,
    savedCNY: priced.savedCNY,
    priced: priced.priced,
    latencyMs: Math.max(0, Math.round(Number(row.latencyMs) || 0)),
    status: row.status === 'error' ? 'error' : 'ok',
    errorCode: safe(row.errorCode, 80),
  };
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    appendFileSync(FILE, JSON.stringify(entry) + '\n', 'utf8');
  } catch { /* 账本写失败不阻塞 AI 调用 */ }
  return entry;
}

/** 读某个用户的账，按时间倒序；from/to 是 ISO 字符串，limit 默认 2000。 */
export function readAiUsage({ userId, from = '', to = '', limit = 2000 } = {}) {
  if (!existsSync(FILE)) return [];
  const fromMs = from ? Date.parse(from) : 0;
  const toMs = to ? Date.parse(to) : 0;
  const out = [];
  try {
    for (const line of readFileSync(FILE, 'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (userId && row.userId !== userId) continue;
      const ms = Date.parse(row.at);
      if (fromMs && ms < fromMs) continue;
      if (toMs && ms > toMs) continue;
      out.push(row);
    }
  } catch { return []; }
  out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return out.slice(0, Math.max(1, Math.min(5000, Number(limit) || 2000)));
}
