import { esc } from '../../ui/util.js';
// 模型目录（展示副本）。服务端 server/src/ai-models.js 是唯一真源：
// 前端只传目录里的 id，Base URL / 协议 / 真实模型名全由服务端决定（防篡改、防 SSRF）。
// tools/test-ai-setup.mjs 会断言两边 id 集合完全一致，改模型请两处同步。
export const VENDOR_LABEL = {
  zhipu: '智谱', deepseek: 'DeepSeek', qwen: '通义千问', doubao: '豆包', paddle: '百度千帆',
};

export const DEFAULT_OCR_MODEL = 'glm-ocr';
export const DEFAULT_CHAT_MODEL = 'glm-4-flash';

export const MODELS = [
  // —— 识别层 ——
  { id: 'paddleocr-vl', label: 'PaddleOCR-VL 1.6', vendor: 'paddle', kind: 'ocr', free: false, note: '全科识别最强 · 公式/表格/手写，约 9 元/千页（需百度 Key）' },
  { id: 'glm-ocr', label: 'GLM-OCR', vendor: 'zhipu', kind: 'ocr', free: false, note: '推荐 · 整页/公式最准，约 0.001 元/页' },
  { id: 'glm-4.6v-flash', label: 'GLM-4.6V-Flash', vendor: 'zhipu', kind: 'ocr', free: true, note: '免费 · 复杂版面兜底' },
  { id: 'qwen-vl-ocr', label: 'Qwen-VL-OCR', vendor: 'qwen', kind: 'ocr', free: false, note: '文档专用' },
  { id: 'qwen3-vl-plus', label: 'Qwen3-VL-Plus', vendor: 'qwen', kind: 'ocr', free: false, note: '复杂双栏 / 表格' },
  { id: 'deepseek-flash-vision', label: 'DeepSeek Flash（看图）', vendor: 'deepseek', kind: 'ocr', free: false, note: '原生多模态，擅长看懂图' },
  { id: 'doubao-vision', label: '豆包视觉', vendor: 'doubao', kind: 'ocr', free: false, note: '火山引擎' },

  // —— 推理层 ——
  { id: 'glm-4-flash', label: 'GLM-4-Flash', vendor: 'zhipu', kind: 'chat', free: true, note: '推荐 · 免费且稳定（晚高峰不限流）' },
  { id: 'glm-4.7-flash', label: 'GLM-4.7-Flash', vendor: 'zhipu', kind: 'chat', free: true, note: '免费 · 高峰期可能被限流' },
  { id: 'glm-4.6', label: 'GLM-4.6', vendor: 'zhipu', kind: 'chat', free: false, note: '智谱旗舰，长材料更好' },
  { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', vendor: 'deepseek', kind: 'chat', free: false, note: '推荐 · 推理强、便宜（避开白天峰段）' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat', vendor: 'deepseek', kind: 'chat', free: false, note: '通用对话' },
  { id: 'qwen-plus', label: 'Qwen-Plus', vendor: 'qwen', kind: 'chat', free: false, note: '中文讲义整理稳' },
  { id: 'doubao-seed', label: '豆包 Seed', vendor: 'doubao', kind: 'chat', free: false, note: '火山引擎' },
];

export function modelsFor(kind) { return MODELS.filter((m) => m.kind === kind); }
export function modelById(id) { return MODELS.find((m) => m.id === id) ?? null; }

/**
 * 「按用途配模型」的用途清单（展示副本）。
 * 真源在 server/src/ai-models.js 的 AI_PURPOSES，两边 id/顺序必须一致，
 * tools/test-ai-purpose.mjs 会断言。识别类不在这里：识别统一一个模型。
 */
export const AI_PURPOSES = [
  { id: 'answer', label: '补答案', note: '给缺答案的题出草稿，老师确认才入库' },
  { id: 'assistant', label: '助理对话', note: '问助理、讲题思路、备课问答' },
  { id: 'advice', label: '讲评建议', note: '整卷错因分析、讲评建议（长材料）' },
  { id: 'polish', label: '出卷 / 讲评包润色', note: '一句话出卷语义、讲评包与备课包开头语' },
  // 第 3 批新增四项：前两项当前就走云端，后两项当前本地规则、配模型先占位（界面如实标注）。
  { id: 'reason', label: '错因生成', note: '讲评包错因归类、讲评顺序的措辞润色（长材料）' },
  { id: 'content', label: '备课内容生成', note: '教案框架、课件页纲的教学重点文案' },
  { id: 'split', label: 'AI 拆题', note: '材料拆题前的语义整理（当前为本地规则，暂不联网）' },
  { id: 'find', label: '语义找题', note: '把大白话需求理解成检索条件（当前为本地检索，暂不联网）' },
];

/** 每个用途的推荐模型（只作提示文案，不自动写库；老师不配就走全局兜底） */
export const PURPOSE_RECOMMEND = {
  answer: 'glm-4-flash',
  assistant: 'glm-4-flash',
  advice: 'glm-4.6',
  polish: 'qwen-plus',
  reason: 'glm-4.6',
  content: 'qwen-plus',
  split: 'glm-4.6',
  find: 'glm-4-flash',
};

/** 下拉选项 HTML（已转义，可直接拼进模板字符串） */
export function modelOptions(kind, selected) {
  return modelsFor(kind).map((m) => {
    const tag = m.free ? '〔免费〕' : '';
    return `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${esc(VENDOR_LABEL[m.vendor] + ' · ' + m.label + tag)}</option>`;
  }).join('') + `<option value="custom"${selected === 'custom' ? ' selected' : ''}>自定义模型名（高级）</option>`;
}

/**
 * 用途级下拉：只列白名单对话模型 + 「跟全局默认」。
 * 故意不含「自定义模型名」：自定义只在全局位保存，用途里塞未校验的名字会被服务端拒绝。
 */
export function purposeModelOptions(selected = '') {
  const cur = String(selected || '');
  return `<option value=""${cur ? '' : ' selected'}>跟全局默认</option>`
    + modelsFor('chat').map((m) => {
      const tag = m.free ? '〔免费〕' : '';
      return `<option value="${m.id}"${m.id === cur ? ' selected' : ''}>${esc(VENDOR_LABEL[m.vendor] + ' · ' + m.label + tag)}</option>`;
    }).join('');
}

/** 助理对话「本次模型」下拉：默认跟设置页，只影响当前会话，不改全局配置 */
export function sessionModelOptions(selected = '') {
  const cur = String(selected || '');
  return `<option value=""${cur ? '' : ' selected'}>跟设置页</option>`
    + modelsFor('chat').map((m) => {
      const tag = m.free ? '〔免费〕' : '';
      return `<option value="${m.id}"${m.id === cur ? ' selected' : ''}>${esc(VENDOR_LABEL[m.vendor] + ' · ' + m.label + tag)}</option>`;
    }).join('');
}
