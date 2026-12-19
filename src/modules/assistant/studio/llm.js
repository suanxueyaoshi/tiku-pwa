// AI 工作台 · 可选的大模型增强层
// 铁律：模型只是「加料」，不是开关。没接 AI / 接口挂了 / 返回格式坏，一律静默退回本地规则版，
// 并且在返回值里如实标 demo + 原因，界面照常能用。绝不把模型的答案写进正式题。
import * as ai from '../../ai/index.js';
import { humanError } from '../../../ui/errors.js';

/** 从模型输出里宽容地抠出 JSON：剥围栏、截首尾括号，抠不出来返回 null。 */
export function looseJson(raw = '') {
  let t = String(raw ?? '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
  if (fence) t = fence[1].trim();
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  let j = parse(t);
  if (j !== null) return j;
  const isArr = t.startsWith('[');
  const lo = isArr ? t.indexOf('[') : t.indexOf('{');
  const hi = isArr ? t.lastIndexOf(']') : t.lastIndexOf('}');
  if (lo >= 0 && hi > lo) j = parse(t.slice(lo, hi + 1));
  return j;
}

/**
 * 要一段 JSON。fallback 由调用方给（本地规则版算出来的），保证永远有值。
 * 返回 { value, demo, model, error? }
 */
export async function askJson(messages, fallback, { timeoutMs = 60000, task = 'polish' } = {}) {
  if (!ai.isReady()) return { value: fallback, demo: true, model: '', error: '没配置 AI 接入，已用本地规则版' };
  try {
    const r = await ai.chatText(messages, { timeoutMs, task });
    const j = looseJson(r.content);
    if (j === null) return { value: fallback, demo: true, model: r.model || '', error: '模型返回的不是 JSON，已用本地规则版' };
    return { value: j, demo: false, model: r.model || '' };
  } catch (err) {
    return { value: fallback, demo: true, model: '', error: `AI 没接上（${humanError(err, '接口问题')}），已用本地规则版` };
  }
}

/** 要一段文字（教案、讲评措辞等纯文案），同样带本地兜底。 */
export async function askText(messages, fallback, { timeoutMs = 60000, task = 'polish' } = {}) {
  if (!ai.isReady()) return { text: fallback, demo: true, model: '', error: '没配置 AI 接入，已用本地模板' };
  try {
    const r = await ai.chatText(messages, { timeoutMs, task });
    const text = String(r.content ?? '').trim();
    if (!text) return { text: fallback, demo: true, model: '', error: '模型这次没回内容，已用本地模板' };
    return { text, demo: false, model: r.model || '' };
  } catch (err) {
    return { text: fallback, demo: true, model: '', error: `AI 没接上（${humanError(err, '接口问题')}），已用本地模板` };
  }
}

/** 统一状态文案：给界面显示「这一步是模型给的还是本地算的」 */
export function demoNote(r) {
  if (!r?.demo) return r?.model ? `由模型生成（${r.model}）` : '';
  return r.error || '本地规则版';
}
