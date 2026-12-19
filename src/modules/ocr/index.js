// 识图 ocr · 批 2
// 作用：图片/PDF 页面 → 文字 + 公式（LaTeX）。
// 设计：**可插拔**。换供应商只改 provider，不改上层；没有 key 时有 mock 可用。
import * as data from '../data/index.js';

export const id = 'ocr';
export const label = '识图';
export const batch = 2;

const SETTINGS_ID = 'ocr';

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/* ---------------- 配置 ---------------- */

export async function config() {
  const row = await data.get('settings', SETTINGS_ID).catch(() => null);
  return { provider: 'none', apiKey: '', ...(row?.value ?? {}) };
}

export async function setConfig(patch) {
  const cur = await config();
  const next = { ...cur, ...patch };
  await data.put('settings', { id: SETTINGS_ID, value: next });
  return next;
}

/* ---------------- 识别 ---------------- */

/**
 * 识别一张图（PNG/JPEG 字节）。
 * 返回 { text, formulas: [{ latex }], provider }
 */
export async function recognize(bytes, { mime = 'image/png' } = {}) {
  const cfg = await config();

  if (cfg.provider === 'mock') {
    return { text: '（演示）识别结果占位', formulas: [{ latex: 'x^{2}+1' }], provider: 'mock' };
  }

  if (cfg.provider === 'simpletex') {
    if (!cfg.apiKey) throw fail('E_NOT_CONFIGURED', '还没填 SimpleTex 的 key');
    const b64 = toBase64(bytes);
    const res = await fetch('https://server.simpletex.cn/api/latex_ocr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', token: cfg.apiKey },
      body: JSON.stringify({ file: `data:${mime};base64,${b64}` }),
    });
    if (!res.ok) throw fail('E_UPSTREAM', `识别服务返回 ${res.status}`);
    const json = await res.json();
    if (json.status === false) throw fail('E_UPSTREAM', json.message ?? '识别失败');
    const info = json.res?.info ?? json.info ?? [];
    const latex = Array.isArray(info) ? info.map((x) => x?.latex ?? '').join('\n') : String(info);
    return { text: '', formulas: latex ? [{ latex }] : [], provider: 'simpletex' };
  }

  throw fail('E_NOT_CONFIGURED', '还没配置识图服务（见「环境自检」页）');
}

function toBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

export function describe() {
  return { id, label, batch, implemented: true };
}
