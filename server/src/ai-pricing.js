// AI 价格表：按厂商/模型分别配置，不把不同厂商揉成一个价。
// 价格单位：元 / 百万 token。cachedInput 是缓存命中的输入价（各家折扣不同）。
// 说明：这些是项目当前使用的参考刊例；实际合同价/调价直接改本文件即可，历史账不回溯。
export const PRICING = [
  // 按页计费的模型（perPage:true）不按 token 算账，costOf 会标 priced:false，绝不瞎填 0 元。
  { id: 'paddleocr-vl', provider: 'paddle', model: 'paddleocr-vl-0.9b', label: 'PaddleOCR-VL 1.6', input: 0, output: 0, cachedInput: 0, currency: 'CNY', source: '百度智能云活动价（新客约 9 元/千页）', effectiveFrom: '2026-11-27', perPage: true, note: '按页计费，不是 token 计价；费用由百度账号出账' },
  { id: 'glm-ocr', provider: 'zhipu', model: 'glm-ocr', label: 'GLM-OCR', input: 0.2, output: 0.2, cachedInput: 0.02, currency: 'CNY', source: '智谱刊例（项目实测算价）', effectiveFrom: '2026-11-01', note: '整页/公式识别；约 0.001 元/页' },
  { id: 'glm-4.6v-flash', provider: 'zhipu', model: 'glm-4.6v-flash', label: 'GLM-4.6V-Flash', input: 0, output: 0, cachedInput: 0, currency: 'CNY', source: '智谱免费模型', effectiveFrom: '2026-11-01', note: '免费，高峰期可能限流' },
  { id: 'glm-4-flash', provider: 'zhipu', model: 'glm-4-flash', label: 'GLM-4-Flash', input: 0, output: 0, cachedInput: 0, currency: 'CNY', source: '智谱免费模型', effectiveFrom: '2026-11-01', note: '免费且稳定' },
  { id: 'glm-4.7-flash', provider: 'zhipu', model: 'glm-4.7-flash', label: 'GLM-4.7-Flash', input: 0, output: 0, cachedInput: 0, currency: 'CNY', source: '智谱免费模型', effectiveFrom: '2026-11-01', note: '免费，高峰期可能限流' },
  { id: 'glm-4.6', provider: 'zhipu', model: 'glm-4.6', label: 'GLM-4.6', input: 4, output: 16, cachedInput: 0.4, currency: 'CNY', source: '智谱刊例', effectiveFrom: '2026-11-01', note: '旗舰，长材料更好' },
  { id: 'deepseek-flash', provider: 'deepseek', model: 'deepseek-flash', label: 'DeepSeek Flash', input: 1.07, output: 4.3, cachedInput: 0.107, currency: 'CNY', source: 'DeepSeek 刊例（项目实测）', effectiveFrom: '2026-11-01', note: '推理强、便宜' },
  { id: 'deepseek-chat', provider: 'deepseek', model: 'deepseek-chat', label: 'DeepSeek Chat', input: 1.07, output: 4.3, cachedInput: 0.107, currency: 'CNY', source: 'DeepSeek 刊例', effectiveFrom: '2026-11-01', note: '通用对话' },
  { id: 'qwen-plus', provider: 'qwen', model: 'qwen-plus', label: 'Qwen-Plus', input: 0.8, output: 2, cachedInput: 0.08, currency: 'CNY', source: '阿里百炼刊例', effectiveFrom: '2026-11-01', note: '中文讲义整理稳' },
  { id: 'qwen-vl-ocr', provider: 'qwen', model: 'qwen-vl-ocr', label: 'Qwen-VL-OCR', input: 0.5, output: 1.5, cachedInput: 0.05, currency: 'CNY', source: '阿里百炼刊例', effectiveFrom: '2026-11-01', note: '文档专用' },
  { id: 'qwen3-vl-plus', provider: 'qwen', model: 'qwen3-vl-plus', label: 'Qwen3-VL-Plus', input: 1, output: 4, cachedInput: 0.1, currency: 'CNY', source: '阿里百炼刊例', effectiveFrom: '2026-11-01', note: '复杂双栏/表格' },
  { id: 'deepseek-flash-vision', provider: 'deepseek', model: 'deepseek-flash', label: 'DeepSeek Flash（看图）', input: 1.07, output: 4.3, cachedInput: 0.107, currency: 'CNY', source: 'DeepSeek 刊例', effectiveFrom: '2026-11-01', note: '原生多模态' },
  { id: 'doubao-vision', provider: 'doubao', model: 'doubao-seed-1-6-vision', label: '豆包视觉', input: 0.8, output: 8, cachedInput: 0.08, currency: 'CNY', source: '火山方舟刊例', effectiveFrom: '2026-11-01', note: '视觉理解' },
  { id: 'doubao-seed', provider: 'doubao', model: 'doubao-seed-1-6', label: '豆包 Seed', input: 0.8, output: 2, cachedInput: 0.08, currency: 'CNY', source: '火山方舟刊例', effectiveFrom: '2026-11-01', note: '通用对话' },
];

const BY_ID = new Map(PRICING.map((p) => [p.id, p]));

/** 按模型 id 或模型名找价格；自定义模型找不到就返回 null（记账标 priced:false，不瞎算） */
export function priceFor(model) {
  const key = String(model || '');
  if (BY_ID.has(key)) return BY_ID.get(key);
  return PRICING.find((p) => p.model === key || key.includes(p.model)) ?? null;
}

export function tokensOf(usage = {}) {
  const prompt = Number(usage.prompt_tokens ?? usage.promptTokens ?? 0) || 0;
  const completion = Number(usage.completion_tokens ?? usage.completionTokens ?? 0) || 0;
  const cached = Number(
    usage.prompt_tokens_details?.cached_tokens
    ?? usage.cached_tokens
    ?? usage.cachedTokens
    ?? 0,
  ) || 0;
  const reasoning = Number(
    usage.completion_tokens_details?.reasoning_tokens
    ?? usage.reasoning_tokens
    ?? usage.reasoningTokens
    ?? 0,
  ) || 0;
  return { prompt, completion, cached, reasoning, total: prompt + completion };
}

/** 单次调用成本：缓存命中部分按 cachedInput 价，推理 token 按输出价。 */
export function costOf(model, usage) {
  const p = priceFor(model);
  const t = tokensOf(usage);
  if (!p) return { ...t, costCNY: 0, savedCNY: 0, priced: false };
  // 按页计费（PaddleOCR-VL）：响应里没有 token 用量，按 token 算出来的一律是假数，宁可不算。
  if (p.perPage) return { ...t, costCNY: 0, savedCNY: 0, priced: false };
  const billedInput = Math.max(0, t.prompt - t.cached);
  const cost = (billedInput * p.input + t.cached * p.cachedInput + (t.completion + t.reasoning) * p.output) / 1e6;
  const saved = t.cached * Math.max(0, p.input - p.cachedInput) / 1e6;
  return { ...t, costCNY: Math.round(cost * 1e6) / 1e6, savedCNY: Math.round(saved * 1e6) / 1e6, priced: true };
}
