// 限流换模型助手（2026-11-18 用户拍板新增）。
// 需求：遇上限流之类的错误，弹框问用户「是否同意切换模型」，
//       根据老师实际点击再决定切不切——不静默换、不擅自换。
//
// 这里只放**纯函数**：判定错误、挑备选、拼文案、拼配置补丁。
// 弹框（askConfirm）与写配置（saveSetup）的编排在调用方 ai/index.js，
// 这样本文件在 Node 测试里可直接 import，不碰 DOM、不发请求。

import { modelsFor, VENDOR_LABEL, DEFAULT_CHAT_MODEL, DEFAULT_OCR_MODEL } from './catalog.js';

/**
 * 这是不是「换模型能救」的限流类错误？
 * - model_busy：显式选模被限流（服务端不自动降级，原样报回）
 * - ai_quota / ocr_quota / xxx_quota：上游 429（访问量过大）/ 402（额度不足）
 *
 * 明确不认的（换模型救不了，弹框只会骚扰老师）：
 * - xxx_key_invalid：Key 失效/放错槽，换模型没用
 * - ai_rate_limited：本机点太快，等一下就行，换模型没用
 * - need_vendor_key：缺那家 Key，要切也得先填 Key（设置页的事）
 * - E_MODEL_MISMATCH / not_configured / timeout：不是限流
 */
export function isLimitError(code = '') {
  const c = String(code || '');
  if (!c) return false;
  if (c === 'model_busy') return true;
  if (c === 'ai_rate_limited') return false;
  if (c.endsWith('_key_invalid') || c === 'need_vendor_key') return false;
  if (c === 'E_MODEL_MISMATCH' || c.endsWith('_not_configured')) return false;
  // ai_quota / ocr_quota / probe_quota … 统一按后缀认
  if (c.endsWith('_quota')) return true;
  return false;
}

/** 模型 id → 老师看得懂的「厂商 · 模型名」 */
export function modelLabel(id = '') {
  const m = modelsFor('ocr').concat(modelsFor('chat')).find((x) => x.id === id);
  return m ? `${VENDOR_LABEL[m.vendor]} · ${m.label}` : (id || '备用模型');
}

/**
 * 挑一个备选模型。纯函数，不读服务端状态。
 * 规则（都限定同厂商优先，避免切过去却因缺 Key 报 need_vendor_key）：
 *  - chat：优先 glm-4-flash（免费、晚高峰不限流），其次 glm-4.7-flash（免费），
 *          再 deepseek-flash（付费推理强，需第二把 Key）；跳过当前失败的。
 *  - ocr ：优先 glm-ocr（付费最准、约 0.001 元/页），其次 glm-4.6v-flash（免费）；
 *          跳过当前失败的。
 * @returns {{id:string, label:string, note:string}|null}
 */
export function pickAltModel({ kind = 'chat', failedId = '' } = {}) {
  const chain = kind === 'ocr'
    ? [DEFAULT_OCR_MODEL, 'glm-4.6v-flash']
    : [DEFAULT_CHAT_MODEL, 'glm-4.7-flash', 'deepseek-flash'];
  const fails = String(failedId || '');
  const id = chain.find((m) => m !== fails && modelsFor(kind).some((x) => x.id === m));
  if (!id) return null;
  const m = modelsFor(kind).find((x) => x.id === id);
  return {
    id,
    label: `${VENDOR_LABEL[m.vendor]} · ${m.label}`,
    note: m.free ? '免费' : (id === DEFAULT_OCR_MODEL ? '约 0.001 元/页' : '按量计费'),
  };
}

/**
 * 弹框文案。说清三件事：谁被限流了、切到谁、要老师点头。
 * 费用如实写进正文（切到付费模型不能瞒着老师）。
 */
export function buildSwitchPrompt({ kind = 'chat', currentId = '', alt = null, error = '' } = {}) {
  const what = kind === 'ocr' ? '识别模型' : '回答模型';
  const cur = modelLabel(currentId);
  const to = alt ? `${alt.label}（${alt.note}）` : '备用模型';
  const reason = error === 'model_busy'
    ? '当前模型访问量过大，暂时用不了'
    : '当前模型额度不足或访问量过大';
  return {
    title: '模型被限流了',
    message: `${reason}：${cur}。\n\n要不要切换到 ${to} 再试一次？\n\n只有你点「同意切换」才会换；点「先不换」就保持现在的模型。`,
    okText: '同意切换并重试',
    cancelText: '先不换',
  };
}

/** 老师同意后写哪个配置字段 + 值（局部更新，其他配置不动） */
export function buildSwitchPatch({ kind = 'chat', task = '', altId = '' } = {}) {
  if (kind === 'ocr') return { ocrModelId: altId };
  // 本次是「按用途」发的请求 → 改这个用途的默认；否则改全局
  if (task) return { purposeModels: { [task]: altId } };
  return { chatModelId: altId };
}

/**
 * 限流换模型的完整决策编排（依赖注入，便于端到端单测，不碰 DOM/网络）。
 * @param {object}   ctx  {kind, task, currentId, error, alt}
 * @param {function} ask  () => Promise<boolean>          弹框问老师，返回是否同意
 * @param {function} save (patch) => Promise<void>        写配置（局部更新）
 * @param {function} retry (altId) => Promise<any>        用新模型重发本次请求
 * @param {object}   fail 原始错误对象（拒绝时往上抛，带 switchDeclined）
 * @returns {Promise<any>} 重试结果（带 switchedFrom/switchedTo），或抛原错
 *
 * 铁律：只有 ask() 返回 true（老师真点了「同意切换」）才 save + retry；
 *       ask() 返回 false 一律不改配置、不重试，标 switchDeclined 让上层停手。
 */
export async function runLimitSwitch(ctx, { ask, save, retry }, fail) {
  const { kind = 'chat', task = '', currentId = '', alt = null, error = '' } = ctx || {};
  if (!alt) throw fail;
  const agreed = await ask(buildSwitchPrompt({ kind, currentId, alt, error }));
  if (!agreed) {
    if (fail) fail.switchDeclined = true;
    throw fail;
  }
  await save(buildSwitchPatch({ kind, task, altId: alt.id }));
  const result = await retry(alt.id);
  return { ...result, switchedFrom: currentId, switchedTo: alt.id };
}
