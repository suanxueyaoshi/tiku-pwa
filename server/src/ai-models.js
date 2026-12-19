// AI 模型目录（服务端唯一真源）
// 前端 src/modules/ai/catalog.js 是它的展示副本，tools/test-ai-setup.mjs 会断言两边 id 一致。
// 只填一把 Key 就能用：默认组合全在智谱（glm-ocr + glm-4.7-flash）。
// 想跨厂商自由组合时，可在设置页折叠区里再填第二把 Key；没填则明确报错（默认 BYOK，平台不代付）。
// 厂商改名/上新模型时，只改这里一行（并同步前端目录）。
export const VENDOR_BASE = {
  zhipu: 'https://open.bigmodel.cn/api/paas/v4',
  deepseek: 'https://api.deepseek.com',
  qwen: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  doubao: 'https://ark.cn-beijing.volces.com/api/v3',
  // 百度千帆：PaddleOCR-VL 同步端点在这里；Key 走专用槽位 paddleApiKey（BCE IAM API Key）
  paddle: 'https://qianfan.baidubce.com/v2',
};

export const VENDOR_LABEL = {
  zhipu: '智谱', deepseek: 'DeepSeek', qwen: '通义千问', doubao: '豆包', paddle: '百度千帆',
};

/** protocol: 'layout_parsing'（GLM-OCR 专用端点）| 'chat'（标准 chat/completions）| 'paddle_ocr'（千帆同步 OCR 端点） */
export const MODELS = [
  // —— 识别层：整页 / 单题 / 公式 ——
  { id: 'paddleocr-vl', label: 'PaddleOCR-VL 1.6', vendor: 'paddle', kind: 'ocr', protocol: 'paddle_ocr', model: 'paddleocr-vl-0.9b', free: false, note: '全科识别最强 · 公式/表格/手写，约 9 元/千页（需百度 Key）' },
  { id: 'glm-ocr', label: 'GLM-OCR', vendor: 'zhipu', kind: 'ocr', protocol: 'layout_parsing', model: 'glm-ocr', free: false, note: '推荐 · 整页/公式最准，约 0.001 元/页' },
  { id: 'glm-4.6v-flash', label: 'GLM-4.6V-Flash', vendor: 'zhipu', kind: 'ocr', protocol: 'chat', model: 'glm-4.6v-flash', free: true, note: '免费 · 复杂版面兜底' },
  { id: 'qwen-vl-ocr', label: 'Qwen-VL-OCR', vendor: 'qwen', kind: 'ocr', protocol: 'chat', model: 'qwen-vl-ocr', free: false, note: '文档专用' },
  { id: 'qwen3-vl-plus', label: 'Qwen3-VL-Plus', vendor: 'qwen', kind: 'ocr', protocol: 'chat', model: 'qwen3-vl-plus', free: false, note: '复杂双栏 / 表格' },
  { id: 'deepseek-flash-vision', label: 'DeepSeek Flash（看图）', vendor: 'deepseek', kind: 'ocr', protocol: 'chat', model: 'deepseek-flash', free: false, note: '原生多模态，擅长看懂图' },
  { id: 'doubao-vision', label: '豆包视觉', vendor: 'doubao', kind: 'ocr', protocol: 'chat', model: 'doubao-seed-1-6-vision', free: false, note: '火山引擎' },

  // —— 推理层：解析 / 相似题 / 讲义 / 总结 ——
  { id: 'glm-4-flash', label: 'GLM-4-Flash', vendor: 'zhipu', kind: 'chat', protocol: 'chat', model: 'glm-4-flash', free: true, note: '推荐 · 免费且稳定（晚高峰不限流）' },
  { id: 'glm-4.7-flash', label: 'GLM-4.7-Flash', vendor: 'zhipu', kind: 'chat', protocol: 'chat', model: 'glm-4.7-flash', free: true, note: '免费 · 高峰期可能被限流' },
  { id: 'glm-4.6', label: 'GLM-4.6', vendor: 'zhipu', kind: 'chat', protocol: 'chat', model: 'glm-4.6', free: false, note: '智谱旗舰，长材料更好' },
  { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', vendor: 'deepseek', kind: 'chat', protocol: 'chat', model: 'deepseek-flash', free: false, note: '推荐 · 推理强、便宜（避开白天峰段）' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat', vendor: 'deepseek', kind: 'chat', protocol: 'chat', model: 'deepseek-chat', free: false, note: '通用对话' },
  { id: 'qwen-plus', label: 'Qwen-Plus', vendor: 'qwen', kind: 'chat', protocol: 'chat', model: 'qwen-plus', free: false, note: '中文讲义整理稳' },
  { id: 'doubao-seed', label: '豆包 Seed', vendor: 'doubao', kind: 'chat', protocol: 'chat', model: 'doubao-seed-1-6', free: false, note: '火山引擎' },
];

export const DEFAULT_OCR_MODEL = 'glm-ocr';
export const DEFAULT_CHAT_MODEL = 'glm-4-flash';
/** 免费模型被限流（429）时自动切到这个备用模型，老师无感 */
export const FALLBACK_CHAT_MODEL = 'glm-4-flash';

/**
 * 「按用途配模型」的用途清单（服务端唯一真源；前端 src/modules/ai/catalog.js 是展示副本，
 * tools/test-ai-purpose.mjs 会断言两边 id 完全一致）。
 * 识别类不在这里：识别统一一个模型，不按用途拆。
 * 用途只是「默认值」，任何一次调用仍可用本次显式选模覆盖。
 */
export const AI_PURPOSES = [
  { id: 'answer', label: '补答案', note: '给缺答案的题出草稿，老师确认才入库' },
  { id: 'assistant', label: '助理对话', note: '问助理、讲题思路、备课问答' },
  { id: 'advice', label: '讲评建议', note: '整卷错因分析、讲评建议（长材料）' },
  { id: 'polish', label: '出卷 / 讲评包润色', note: '一句话出卷语义、讲评包与备课包开头语' },
  // —— 第 3 批新增：就地到各工作流的四项 AI 需求。前两项当前就走云端，后两项当前是本地规则、
  //    配模型先占位，等接上云端拆题/语义理解后自动生效；界面如实标注，不把本地规则冒充 AI。
  { id: 'reason', label: '错因生成', note: '讲评包错因归类、讲评顺序的措辞润色（长材料）' },
  { id: 'content', label: '备课内容生成', note: '教案框架、课件页纲的教学重点文案' },
  { id: 'split', label: 'AI 拆题', note: '材料拆题前的语义整理（当前为本地规则，暂不联网）' },
  { id: 'find', label: '语义找题', note: '把大白话需求理解成检索条件（当前为本地检索，暂不联网）' },
];

/** 是否合法用途 id（不合法的 task 一律忽略，绝不因此换模型） */
export function isPurpose(id) {
  const s = String(id || '');
  return AI_PURPOSES.some((p) => p.id === s);
}

/**
 * 裁定「这一次该用哪个模型」——纯函数，服务端唯一裁决点，方便单测。
 * 优先级：本次显式选模 > 用途默认 > 全局默认（老师什么都没配时与旧行为一字不差）。
 * 返回 { id, custom?, purposeApplied? }；解析不出来返回 null（上层按 unknown_model 拒绝）。
 */
export function pickModelId(setup = {}, kind = 'chat', modelId = '', task = '') {
  const wanted = String(modelId || '').trim();
  if (wanted) {
    if (wanted === 'custom') {
      const c = kind === 'ocr' ? setup.ocrCustom : setup.chatCustom;
      return c ? { id: 'custom', custom: c } : null;
    }
    return resolveModel(wanted, kind) ? { id: wanted } : null;
  }
  // 用途默认只作用于推理层；且只认白名单 id，不接受 custom（自定义只在全局位保存）
  if (kind === 'chat' && isPurpose(task)) {
    const pid = String((setup.purposeModels || {})[task] || '').trim();
    if (pid && resolveModel(pid, 'chat')) return { id: pid, purposeApplied: String(task) };
  }
  const id = (kind === 'ocr' ? setup.ocrModelId : setup.chatModelId)
    || (kind === 'ocr' ? DEFAULT_OCR_MODEL : DEFAULT_CHAT_MODEL);
  if (id === 'custom') {
    const c = kind === 'ocr' ? setup.ocrCustom : setup.chatCustom;
    return c ? { id: 'custom', custom: c } : null;
  }
  return resolveModel(id, kind) ? { id } : null;
}

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

export function modelById(id) { return BY_ID.get(String(id || '')) ?? null; }

export function modelsFor(kind) { return MODELS.filter((m) => m.kind === kind); }

/** 服务端白名单解析：绝不接受前端传 Base URL，避免 SSRF */
export function resolveModel(id, kind) {
  const m = modelById(id);
  if (!m || m.kind !== kind) return null;
  return { ...m, baseUrl: VENDOR_BASE[m.vendor] };
}

/** 自定义模型名：沿用所选厂商的 Base URL，名字只允许安全字符 */
export function resolveCustom(vendor, name, kind) {
  if (!VENDOR_BASE[vendor]) return null;
  const clean = String(name || '').trim();
  if (!clean || clean.length > 80 || !/^[A-Za-z0-9._:+-]+$/.test(clean)) return null;
  return {
    id: 'custom:' + vendor + ':' + clean, label: clean, vendor, kind,
    protocol: 'chat', model: clean, free: false, note: '自定义', baseUrl: VENDOR_BASE[vendor],
  };
}

/**
 * 按厂商选 Key 槽位（纯函数）：百度千帆有专用格，不能被第二把 Key 挤掉。
 * 把规则放在这里，routes/shared.js 只负责取数，单测可脱离服务验证隔离性。
 */
export function keySlotFor(vendor, setup = {}) {
  if (vendor === 'paddle') return setup.paddleApiKey || null;
  if (vendor !== 'zhipu' && setup.secondaryApiKey) return setup.secondaryApiKey;
  return setup.apiKey || null;
}

/* ---------------- 贴 Key 自动识别（一步通） ----------------
 * 用户只贴一把 Key，系统挨家试"最小请求"，谁回 200 就是谁。
 * 所有地址/模型都来自本文件白名单，绝不接受前端传 URL（防 SSRF）。
 * 试哪家、用哪个模型试，全在这里列清楚，方便单测和以后加厂商。
 */
export const IDENTIFY_PROBES = [
  { vendor: 'zhipu', modelId: 'glm-4-flash' },
  { vendor: 'deepseek', modelId: 'deepseek-chat' },
  { vendor: 'qwen', modelId: 'qwen-plus' },
  { vendor: 'doubao', modelId: 'doubao-seed' },
];

/** 识别成功后，这把 Key 该存哪个槽位 + 推理默认给哪个模型。
 *  智谱→主位 apiKey；百度千帆→专用位 paddleApiKey；其他家→secondaryApiKey。
 *  百度必须走专用位，否则一把贴错的 Key 就能把老师原来的 DeepSeek 第二把 Key 挤掉。 */
export function placementFor(vendor) {
  if (!VENDOR_LABEL[vendor]) return null;
  const chat = MODELS.find((m) => m.kind === 'chat' && m.vendor === vendor && m.id === IDENTIFY_PROBES.find((p) => p.vendor === vendor)?.modelId);
  return {
    vendor,
    label: VENDOR_LABEL[vendor],
    field: vendor === 'zhipu' ? 'apiKey' : (vendor === 'paddle' ? 'paddleApiKey' : 'secondaryApiKey'),
    chatModelId: chat ? chat.id : DEFAULT_CHAT_MODEL,
  };
}
