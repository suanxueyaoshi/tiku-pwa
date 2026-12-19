// AI 用量本地账本：先写本机，再和服务端账本按 requestId 合并。
// 只存 token/金额/功能/耗时/关联 id，不存 prompt、图片、Key。
const KEY = 'tiku.ai.usage.v1';
const BUDGET_KEY = 'tiku.ai.budget.v1';
const MAX = 2000;

function read() {
  try {
    const rows = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(rows) ? rows : [];
  } catch { return []; }
}
function write(rows) {
  try { localStorage.setItem(KEY, JSON.stringify(rows.slice(0, MAX))); } catch { /* 配额满不阻塞 */ }
}
function num(v) { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : 0; }
function norm(row = {}) {
  const promptTokens = num(row.promptTokens ?? row.prompt_tokens);
  const completionTokens = num(row.completionTokens ?? row.completion_tokens);
  const cachedTokens = num(row.cachedTokens ?? row.cached_tokens);
  const reasoningTokens = num(row.reasoningTokens ?? row.reasoning_tokens);
  return {
    id: String(row.id || row.requestId || `local_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
    at: row.at || new Date().toISOString(),
    feature: String(row.feature || 'other'),
    ref: String(row.ref || ''),
    kind: String(row.kind || 'chat'),
    provider: String(row.provider || ''),
    modelId: String(row.modelId || row.model || ''),
    model: String(row.model || row.modelId || ''),
    promptTokens, completionTokens, cachedTokens, reasoningTokens,
    totalTokens: num(row.totalTokens) || promptTokens + completionTokens,
    costCNY: num(row.costCNY),
    savedCNY: num(row.savedCNY),
    latencyMs: num(row.latencyMs),
    status: row.status === 'error' ? 'error' : 'ok',
    errorCode: String(row.errorCode || ''),
  };
}

/** 记一条；相同 requestId 只留一条（本地重试/服务端合并都不会重复算钱）。 */
export function record(row) {
  const entry = norm(row);
  const rows = read();
  if (rows.some((x) => x.id === entry.id)) return rows.find((x) => x.id === entry.id);
  rows.unshift(entry);
  write(rows);
  return entry;
}

export function list() { return read(); }

export function merge(rows = []) {
  const all = read();
  const seen = new Set(all.map((x) => x.id));
  let added = 0;
  for (const raw of rows) {
    const row = norm(raw);
    if (seen.has(row.id)) continue;
    seen.add(row.id); all.push(row); added += 1;
  }
  all.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  write(all);
  return added;
}

/** 从服务端拉本用户账本并合并；没有服务端（纯本地）就安静返回 0。 */
export async function syncFromServer({ limit = 2000 } = {}) {
  if (typeof location === 'undefined' || typeof fetch !== 'function') return 0;
  try {
    const r = await fetch('/api/ai/usage?limit=' + String(Number(limit) || 2000), { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok || !Array.isArray(j.rows)) return 0;
    return merge(j.rows);
  } catch { return 0; }
}

export function clear() { write([]); }

export function budget() {
  try {
    const b = JSON.parse(localStorage.getItem(BUDGET_KEY) || '{}');
    return { amount: Number(b.amount) > 0 ? Number(b.amount) : 20, alertAt: Number(b.alertAt) > 0 ? Number(b.alertAt) : 80 };
  } catch { return { amount: 20, alertAt: 80 }; }
}
export function setBudget(patch = {}) {
  const cur = budget();
  const next = {
    amount: Number(patch.amount) > 0 ? Number(patch.amount) : cur.amount,
    alertAt: Math.min(100, Math.max(10, Number(patch.alertAt) || cur.alertAt)),
  };
  try { localStorage.setItem(BUDGET_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  return next;
}

/** 服务端价格表（按厂商/模型分别列价）；失败返回空表，页面会提示。 */
export async function pricing() {
  if (typeof fetch !== 'function') return [];
  try {
    const r = await fetch('/api/ai/pricing', { cache: 'no-store' });
    const j = await r.json().catch(() => ({}));
    return r.ok && j.ok && Array.isArray(j.rows) ? j.rows : [];
  } catch { return []; }
}

/** 从一次 AI 响应里取用量字段，写本地账本；服务端已写同一 requestId，页面合并后会去重。 */
export function recordResponse(payload = {}, { feature = 'other', ref = '', kind = 'chat', model = '' } = {}) {
  const usage = payload.usage || {};
  return record({
    id: payload.requestId || '',
    at: new Date().toISOString(),
    feature, ref, kind,
    provider: payload.provider || '',
    modelId: model || payload.model || '',
    model: model || payload.model || '',
    promptTokens: usage.prompt_tokens ?? usage.promptTokens ?? 0,
    completionTokens: usage.completion_tokens ?? usage.completionTokens ?? 0,
    cachedTokens: usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? usage.reasoning_tokens ?? 0,
    totalTokens: usage.total_tokens ?? 0,
    costCNY: payload.costCNY ?? 0,
    latencyMs: payload.latencyMs ?? 0,
  });
}
