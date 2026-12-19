// AI 可选接入：默认不启用；用户自己填 OpenAI 兼容接口，费用和 Key 都由用户承担。
// 只存本机 localStorage，不上传。
//
// 配置分两块（2026-11-09 定稿的四层选型落地）：
//   - 推理块（baseUrl/apiKey/model）：AI 拆题、解析、相似题等纯文本任务
//   - 识别块（ocrBaseUrl/ocrApiKey/ocrModel）：整页/单题 OCR；三个都留空 = 复用推理块
// 推荐组合（真实试卷实测定稿）：
//   识别 = 智谱 glm-ocr（约 0.001 元/页，数学公式 131 个 100% 过质量闸）
//   推理 = deepseek-flash；免费兜底 = glm-4.6v-flash / glm-4.7-flash
// 用户也可以「自定义」任意组合任意 OpenAI 兼容接口。
const KEY = 'tiku.ai.config';
import { DEFAULT_OCR_MODEL, DEFAULT_CHAT_MODEL } from './catalog.js';
import { askConfirm } from '../../ui/ask.js';
import { humanError } from '../../ui/errors.js';
import { isLimitError, pickAltModel, runLimitSwitch } from './limit-switch.js';
import { recordResponse } from '../usage/index.js';
import { parseFigureBoxes } from '../importer/figure-boxes.js';

export const ZHIPU_BASE = 'https://open.bigmodel.cn/api/paas/v4';
export const DEEPSEEK_BASE = 'https://api.deepseek.com';

// 专用识别通道报出这些错时无需再试备用视觉通道：同一把 Key 换通道也救不回来，
// 而且备用通道（纯文字模型收图）必失败，会把真正原因盖成「服务商返回 502」。
const DEFINITIVE_OCR_ERRORS = new Set([
  'ocr_quota', 'ai_quota', 'ocr_key_invalid', 'ai_key_invalid',
  'ai_key_locked', 'need_vendor_key', 'ai_rate_limited',
]);

/** 推荐组合预设（settings 页下拉引用；Key 永远留给用户填，绝不预置） */
export const PRESETS = {
  recommended: {
    label: '推荐组合 · 智谱识别 + DeepSeek 推理（性价比最高）',
    ocr: { baseUrl: ZHIPU_BASE, model: 'glm-ocr' },
    chat: { baseUrl: DEEPSEEK_BASE, model: 'deepseek-flash' },
  },
  zhipu: {
    label: '推荐组合 · 智谱全家桶（一个 Key 通吃）',
    ocr: { baseUrl: ZHIPU_BASE, model: 'glm-ocr' },
    chat: { baseUrl: ZHIPU_BASE, model: 'glm-4.7-flash' },
  },
};

/** 当前配置命中哪个推荐预设（设置页据此回显下拉、状态栏标「推荐组合」） */
export function presetOf(c = config()) {
  for (const [k, p] of Object.entries(PRESETS)) {
    if (c.ocrBaseUrl === p.ocr.baseUrl && c.ocrModel === p.ocr.model
      && c.baseUrl === p.chat.baseUrl && c.model === p.chat.model) return k;
  }
  return 'custom';
}

export function config() {
  const fallback = { mode: 'proxy', baseUrl: '', apiKey: '', model: '', ocrBaseUrl: '', ocrApiKey: '', ocrModel: '', byok: false };
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || '{}');
    // 2026-11-11 起产品只保留「服务端代理」一种形态：
    // 老版本把 Key 明文存在浏览器里并直连厂商（会 CORS 失败、也违反厂商要求），
    // 这里一次性迁移：抹掉旧 Key、清掉直连字段、强制 proxy，避免旧配置继续捣乱。
    const legacy = Boolean(c.apiKey || c.ocrApiKey || c.mode === 'openai' || c.mode === 'none' || c.baseUrl || c.ocrBaseUrl);
    if (legacy) {
      const cleaned = { mode: 'proxy', byok: Boolean(c.byok) };
      localStorage.setItem(KEY, JSON.stringify(cleaned));
      return { ...fallback, ...cleaned };
    }
    return { ...fallback, mode: 'proxy', byok: Boolean(c.byok) };
  } catch {
    return fallback;
  }
}

export function setConfig(patch = {}) {
  const next = { ...config(), ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

/** 识别任务实际生效的配置：识别块留空处回退推理块 */
export function ocrConfig(c = config()) {
  return {
    baseUrl: c.ocrBaseUrl || c.baseUrl,
    apiKey: c.ocrApiKey || c.apiKey,
    model: c.ocrModel || c.model,
  };
}

/** GLM-OCR 专用模型：必须走 /layout_parsing 端点（chat/completions 对它 400，实测） */
export function isGlmOcr(model) {
  // 不用 /glm-ocr/i 正则：静态检查器会把正则标志 i 误判成未声明标识符
  return String(model || '').toLowerCase().includes('glm-ocr');
}

/** 本地预览（localhost）时后端 AI_LOCAL_OPEN=1 会放行匿名请求，不用先登录 */
function localTrial() {
  return typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/.test(location.hostname);
}

export function isReady(c = config()) {
  if (c.mode === 'proxy') {
    try {
      const cloud = JSON.parse(localStorage.getItem('tiku.cloud.config') || '{}');
      if (cloud.server && cloud.token) return true;
      return localTrial();
    } catch { return localTrial(); }
  }
  if (c.mode !== 'openai') return false;
  const chatOk = /^https?:\/\//.test(c.baseUrl) && c.apiKey && c.model;
  const o = ocrConfig(c);
  const ocrOk = /^https?:\/\//.test(o.baseUrl) && o.apiKey && o.model;
  return chatOk || ocrOk;
}

/**
 * GLM-OCR 输出的是整页 Markdown（## 标题 / <div> 居中块 / ![](page=N,bbox=…) 图片占位），
 * 直接喂切题器会切 0 题（实测）。此函数剥掉装饰、保留正文（含 $…$ LaTeX），
 * 并修正两处实测的版面顺序问题。对普通 chat 模型的纯文本输出无副作用。
 *
 * 版面纠错（2026-11-09 智谱真实卷实测）：
 *  ① 侧栏「卷一（选择题，共55分）」会被排到「一、英语知识运用」大题标题**之后**，
 *     导致英语切题器按卷切块时把正文全部吞进 preamble → 0 题。卷标记对切题
 *     无实质作用（只影响 part 字段），统一丢弃。
 *  ② 首题题号会被粘到上一行行尾（「…共25分）1」）、点号留在下行行首（「. --Mum…」），
 *     把数字还给下一题后，春考 p01 从 0 题恢复到 25 题。
 */
// GLM-OCR 会把表格返回成一行 <table>…</table> HTML，夹在题干和选项中间。
// 旧版 cleanMd 原样留着它，splitPaper 把整段当题干吞掉，选项就切不出来
// （2026 新卷第 8 题：分布列在题干里，A/B/C/D 全丢）。转成紧凑文本行，
// 表格内容保住，选项行重新独立。这里只认 table/tr/td，够 OCR 输出用。
function htmlTablesToText(text) {
  return String(text ?? '').replace(/<table\b[\s\S]*?<\/table>/gi, (block) => {
    const rows = [...block.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
      [...m[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
        .map((c) => c[1].replace(/<[^>]+>/g, '').trim()),
    ).filter((r) => r.length && r.some((x) => x));
    return rows.length ? `\n【表】${rows.map((r) => r.join(' | ')).join('\n')}\n` : '';
  });
}
// 同一行题号被 GLM-OCR 读两遍（一次普通公式、一次 \mathrm{}）时，
// 保留一条，否则第二遍会把表格/选项一起挤到下一题边界。
function dedupeRepeatQuestionLines(lines) {
  const out = [];
  const keyOf = (s) => /^\s*(\d{1,3})\s*[.．、](.*)$/.exec(String(s ?? '').trim());
  const plain = (s) => String(s ?? '').replace(/\\(?:mathrm|left|right)\b/g, '')
    .replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
  for (const line of lines) {
    // 两遍题干之间常夹一个空行，比较时要跳过它，否则去重永远不生效
    let prev = null;
    for (let k = out.length - 1; k >= 0; k -= 1) {
      if (String(out[k] ?? '').trim()) { prev = out[k]; break; }
    }
    if (prev) {
      const a = keyOf(prev), b = keyOf(line);
      if (a && b && a[1] === b[1]) {
        const pa = plain(a[2]);
        const pb = plain(b[2]);
        if (pa.length >= 20 && pb.length >= 20 && (pa === pb || pa.includes(pb) || pb.includes(pa))) continue;
      }
    }
    out.push(line);
  }
  return out;
}
export function cleanMd(text) {
  const lines = dedupeRepeatQuestionLines(htmlTablesToText(String(text ?? ''))
    .split('\n')
    .map((l) => l.replace(/^#{1,6}\s*/, ''))
    .filter((l) => !/^<\/?div[^>]*>\s*$/.test(l))
    .filter((l) => !/^卷[一二三四]\s*[（(]/.test(l.trim()))
    .map((l) => l.replace(/!\[\]\(page=\d+,bbox=\[[^\]]*\]\)/g, '').trim()));
  return lines.join('\n')
    .replace(/([)）])(\d{1,2})(\n+)\.\s*/g, '$1$3$2. ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((x) => (typeof x === 'string' ? x : x?.text ?? '')).join('\n');
  return '';
}

function mdOf(data) {
  const md = data?.md_results;
  return String(Array.isArray(md) ? md.join('\n') : (md ?? ''));
}

async function ocrPageOnce(dataUrl, { prompt, modelId = '', timeoutMs = 120000, feature = 'import', ref = '' } = {}) {
  const c = config();
  if (c.mode === 'proxy') {
    const { server, token } = cloudInfo();
    if (!server) { const e = new Error('连不上服务端'); e.code = 'E_NO_AI'; throw e; }
    const authHeader = token ? { authorization: 'Bearer ' + token } : {};
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    // 2026-11-15：两条通道的失败不能再静默吞掉。502 / backend_unreachable 必须带出
    // 「本地后端没启动 + 双击 start-app.cmd」，否则老师只看到「没有可用的 OCR 模型」。
    const failedChannel = (engine, { status = 0, code = '', message = '' } = {}) => ({
      engine, ok: false, status, code, error: message,
    });
    const throwExplained = (channels, status, upstreamCode, thrown) => {
      const ex = explainFailure({ status, thrown, mode: 'proxy', upstreamCode });
      const e = new Error(ex.error);
      e.status = status;
      e.upstreamCode = upstreamCode;
      e.tip = ex.tip;
      e.attempts = channels;
      throw e;
    };
    let ocrFailure = null;
    try {
      // 优先走服务器专用识别通道（OCR_MODEL 配了 glm-ocr 时走 /layout_parsing）；
      // 服务器没配 OCR_MODEL（503）或通道失败 → 退回 /api/ai/chat 通用视觉模型。
      try {
        const r = await fetch(server + '/api/ai/ocr-page', {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...authHeader },
          body: JSON.stringify({ image: dataUrl, feature, ref, ...(modelId ? { modelId } : {}) }),
          signal: ctrl.signal,
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok && String(j.text || '').trim()) {
          recordResponse(j, { feature, ref, kind: 'ocr', model: j.model || 'server-ocr' });
          // 图片框在清洗前先读走：cleanMd 会把 ![](page=,bbox=) 占位整行剥掉。
          return {
            text: cleanMd(j.text), figures: j.figures ?? parseFigureBoxes(j.text, j.layout), model: j.model || 'server-ocr',
            // 版面坐标：按图切题据此自动成框，不能再丢（和图片框同一类坑）
            layoutDetails: j.layout ?? null, pageInfo: j.pageInfo ?? null,
            usage: j.usage, requestId: j.requestId, costCNY: j.costCNY, latencyMs: j.latencyMs,
          };
        }
        const code = typeof j.error === 'string' ? j.error : '';
        ocrFailure = failedChannel('server-ocr', {
          status: r.status, code, message: code || `专用识别通道返回 ${r.status}`,
        });
        // 额度不足 / Key 失效这类「确定性错误」：同一把 Key 换备用通道也不会好，
        // 而备用通道是纯文字模型收图必失败，它的报错会把真正原因盖成
        // 「服务商返回 502」（2026-12-05 实测）。这里直接抛出真正的错。
        if (DEFINITIVE_OCR_ERRORS.has(code)) throwExplained([ocrFailure], r.status, code, null);
      } catch (thrown) {
        if (thrown?.attempts) throw thrown;
        ocrFailure = failedChannel('server-ocr', { message: String(thrown?.message || thrown || '专用识别通道连不上') });
      }
      const r = await fetch(server + '/api/ai/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...authHeader },
        body: JSON.stringify({ feature, ref, messages: [{ role: 'user', content: [
          { type: 'text', text: prompt || '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。' },
          { type: 'image_url', image_url: { url: dataUrl } },
        ] }] }),
        signal: ctrl.signal,
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) {
        const code = typeof j.error === 'string' ? j.error : '';
        throwExplained([
          ocrFailure,
          failedChannel('proxy-chat', { status: r.status, code, message: code || `AI 代理返回 ${r.status}` }),
        ], r.status, code, null);
      }
      recordResponse(j, { feature, ref, kind: 'ocr', model: j.model || 'proxy' });
      return {
        text: cleanMd(j.content), figures: [], model: 'proxy',
        usage: j.usage, requestId: j.requestId, costCNY: j.costCNY, latencyMs: j.latencyMs,
      };
    } catch (thrown) {
      // fetch 本身抛错（连不上 / 超时）也要带上两条通道的记录，别只剩一句 fetch failed
      if (thrown?.attempts) throw thrown;
      const code = String(thrown?.upstreamCode || '');
      const status = Number(thrown?.status || 0);
      throwExplained([
        ocrFailure ?? failedChannel('server-ocr', { message: '专用识别通道未返回文字' }),
        failedChannel('proxy-chat', { status, code, message: String(thrown?.message || '通用视觉通道连不上') }),
      ], status, code, thrown);
    } finally {
      clearTimeout(timer);
    }
  }
  if (!isReady(c)) {
    const e = new Error('没有配置 AI 接入');
    e.code = 'E_NO_AI';
    throw e;
  }
  const o = ocrConfig(c);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // glm-ocr：专用 /layout_parsing 端点，file 传 dataURL，结果在 md_results
    if (isGlmOcr(o.model)) {
      const res = await fetch(`${o.baseUrl.replace(/\/$/, '')}/layout_parsing`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}` },
        body: JSON.stringify({ model: o.model, file: dataUrl }),
        signal: ctrl.signal,
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(humanError(j.error?.message || `AI 接口返回 ${res.status}`));
      const raw = mdOf(j);
      const text = cleanMd(raw);
      if (!text) throw new Error('AI 接口没有返回文字');
      return { text, figures: parseFigureBoxes(raw, j.layout), model: o.model };
    }
    // 通用视觉大模型：chat/completions 整页转写
    const res = await fetch(`${o.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${o.apiKey}` },
      body: JSON.stringify({
        model: o.model,
        max_tokens: 8192,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: prompt || '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。' },
            { type: 'image_url', image_url: { url: dataUrl } },
          ],
        }],
      }),
      signal: ctrl.signal,
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error?.message || `AI 接口返回 ${res.status}`);
    const text = cleanMd(textOf(j.choices?.[0]?.message?.content));
    if (!text) throw new Error('AI 接口没有返回文字');
    return { text, figures: [], model: o.model };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('AI 接口超时');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 整页识别（带「限流换模型」弹框，2026-11-18 用户拍板）。
 * 服务端专用识别通道被限流（ocr_quota）时，过去直接报「没有可用识别模型」，
 * 现在弹框问老师要不要换一个识别模型再试——同样按实际点击决定切不切。
 * 同意 → 改 ocrModelId + 用新模型重发；拒绝 → 打 switchDeclined 原样抛错。
 * 只在代理模式 + 浏览器弹框；noSwitch 防止重试再弹、死循环。
 */
/** 单张公式图：只取 LaTeX，不写题；失败抛错，由导入层保留原图。 */
export async function formulaImage(dataUrl, { modelId = '', timeoutMs = 120000 } = {}) {
  const { server, token } = cloudInfo();
  if (!server) { const e = new Error('连不上服务端'); e.code = 'E_NO_AI'; throw e; }
  const authHeader = token ? { authorization: 'Bearer ' + token } : {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(server + '/api/ai/formula', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeader },
      body: JSON.stringify({ image: dataUrl, ...(modelId ? { modelId } : {}) }),
      signal: ctrl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok || !String(j.latex || '').trim()) {
      const e = new Error(j.error || `公式识别失败 ${r.status}`);
      e.status = r.status;
      e.code = j.error || 'formula_failed';
      throw e;
    }
    return { latex: String(j.latex).trim(), model: j.model || '' };
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('公式识别超时');
    throw e;
  } finally { clearTimeout(timer); }
}

export async function ocrPage(dataUrl, opts = {}) {
  const { noSwitch = false } = opts;
  try {
    return await ocrPageOnce(dataUrl, opts);
  } catch (e) {
    const code = String(e.upstreamCode || e.code || '');
    const canAsk = !noSwitch && isLimitError(code)
      && typeof document !== 'undefined' && config().mode === 'proxy';
    if (!canAsk) throw e;
    const failedId = String(e.model || e.attempts?.[0]?.engine || '');
    const alt = pickAltModel({ kind: 'ocr', failedId });
    if (!alt) throw e;
    return runLimitSwitch(
      { kind: 'ocr', task: '', currentId: failedId, alt, error: code },
      {
        ask: promptArg => askConfirm(promptArg),
        save: patch => saveSetup(patch),
        retry: altId => ocrPageOnce(dataUrl, { ...opts, modelId: altId, noSwitch: true }),
      },
      e,
    );
  }
}

/* ---------------- 纯文本对话（服务端代理） ----------------
 * 供智能助理等功能用：messages 为 [{role, content}]，content 可为字符串或
 * 多模态数组（text + image_url），与 /api/ai/chat 端点约定一致。
 * Key 在服务器上，浏览器不碰；失败原样抛，由调用方决定怎么解释。
 */
async function chatTextOnce(messages, { prompt = '', timeoutMs = 120000, modelId = '', task = '', feature = '', ref = '' } = {}) {
  const { server, token } = cloudInfo();
  if (!server) { const e = new Error('连不上服务端'); e.code = 'E_NO_AI'; throw e; }
  const authHeader = token ? { authorization: 'Bearer ' + token } : {};
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(server + '/api/ai/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...authHeader },
      // task 是用途（answer/assistant/advice/polish），决定设置页里这类任务的默认模型；
      // modelId 是本次显式选模，优先级永远高于 task。两者都不传就完全跟随全局默认。
      // 绝不在前端拼 Base URL / 原始模型名——服务端白名单解析。
      body: JSON.stringify({
        messages,
        ...(modelId ? { modelId } : {}),
        ...(task ? { task } : {}),
        feature: feature || task || 'chat',
        ...(ref ? { ref } : {}),
      }),
      signal: ctrl.signal,
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) {
      // 提示文案只认 code（走 humanError 汉化）；上游英文原文仅留作排查，绝不显示给老师
      const e = new Error(j.error || ('AI 代理返回 ' + r.status));
      e.code = j.error || 'E_AI_HTTP_' + r.status;
      e.detail = String(j.detail || '');
      // 让上层能说清「你选的豆包没用上，实际是 glm-4-flash」——不静默吞掉模型差异
      e.requestedModel = String(j.requestedModel || '');
      e.usedModel = String(j.model || '');
      e.vendorLabel = String(j.vendorLabel || '');
      throw e;
    }
    recordResponse(j, { feature: feature || task || 'chat', ref, kind: 'chat', model: j.model || '' });
    return {
      content: String(j.content ?? ''),
      model: String(j.model || ''),
      requestedModel: String(j.requestedModel || ''),
      purpose: String(j.purpose || ''),
      fallback: j.fallback || null,
      usage: j.usage,
      requestId: j.requestId,
      costCNY: j.costCNY,
      latencyMs: j.latencyMs,
    };
  } catch (err) {
    if (err.name === 'AbortError') throw Object.assign(new Error('AI 接口超时'), { code: 'E_TIMEOUT' });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 纯文本对话（带「限流换模型」弹框，2026-11-18 用户拍板）。
 *
 * 服务端对显式选模被限流会回 model_busy / ai_quota：过去直接报错让老师干等，
 * 现在弹框问「要不要切到备用模型再试一次」，**根据老师实际点击决定切不切**：
 *  - 同意 → 用 buildSwitchPatch 局部改配置（只动这一个用途/全局位），
 *    再用新模型重发本次请求；成功结果带 switchedFrom/switchedTo，
 *    让上层（补答案的 E_MODEL_MISMATCH 检查）认出这是老师点头的切换、不是静默降级。
 *  - 拒绝 → 原样抛错并打 switchDeclined 标记，上层别再自动重试骚扰老师。
 *
 * 防死循环：只在第一发弹框；重试那一发带 noSwitch=true，即使又限流也只是报错。
 * 只在代理模式 + 浏览器环境弹框（本地直连/Node 测试没有服务端配置可改、也不该弹）。
 */
export async function chatText(messages, opts = {}) {
  const { modelId = '', task = '', noSwitch = false } = opts;
  try {
    return await chatTextOnce(messages, opts);
  } catch (e) {
    const canAsk = !noSwitch && isLimitError(e.code)
      && typeof document !== 'undefined' && config().mode === 'proxy';
    if (!canAsk) throw e;
    const currentId = modelId || e.requestedModel || '';
    const alt = pickAltModel({ kind: 'chat', failedId: currentId });
    if (!alt) throw e;
    return runLimitSwitch(
      { kind: 'chat', task, currentId, alt, error: e.code },
      {
        ask: buildSwitchPromptArg => askConfirm(buildSwitchPromptArg),
        save: patch => saveSetup(patch),
        retry: altId => chatTextOnce(messages, { ...opts, modelId: altId, noSwitch: true }),
      },
      e,
    );
  }
}

/* ---------------- 连通性自检（回答「到底接没接上」） ----------------
 * 背景：设置页原来的「已配置」只判断字段填没填齐，不证明接口能通。
 * 实测（2026-11-10）：智谱/DeepSeek 等国内大模型 API 不允许浏览器直连
 * （OPTIONS 预检不返回 CORS 头），BYOK 直连模式会被浏览器拦掉；
 * 而且 Key 会过期。所以必须真实打一次才算数。
 */
const TEST_KEY = 'tiku.ai.lastTest';
// 1x1 透明 PNG：只用来探活，不产生有意义的识别内容
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export function lastTest() {
  try { return JSON.parse(localStorage.getItem(TEST_KEY) || 'null'); } catch { return null; }
}

export function setTestResult(r) {
  try { localStorage.setItem(TEST_KEY, JSON.stringify(r)); } catch { /* 无痕模式忽略 */ }
  return r;
}

/** 把底层失败翻译成老师能看懂的话 + 下一步怎么做（纯函数，可单测） */
export function explainFailure({ status = 0, thrown, missingKey = false, mode = 'openai', upstreamCode = '' } = {}) {
  if (missingKey) {
    return { error: '这一块还没填 API Key', tip: '打开「配置 AI」补齐 Key；或者选「智谱全家桶」两处填同一个 Key。' };
  }
  const code = String(upstreamCode || '');
  if (code === 'login_required') {
    return {
      error: '云端服务要求登录（或本地服务还是旧版）',
      tip: '这不是 Key 的问题。线上版用学校账号登录即可；本地调试双击 start-app.cmd 重启服务。',
    };
  }
  if (code === 'not_found') {
    return { error: '云端服务还是旧版（缺新接口）', tip: '由平台更新，不用你操作；本地调试重新双击 start-app.cmd。' };
  }
  if (code === 'backend_unreachable') {
    return { error: '本地后端没启动', tip: '双击 start-app.cmd（一次起好前端和后端），再回来点检查。' };
  }
  if (code === 'ai_key_locked') {
    return {
      error: 'AI Key 已锁定',
      tip: '别人重置过这个账号的密码，需要账号本人重新粘贴一次 Key 才能继续用；管理员不能代用。',
    };
  }
  if (code === 'need_vendor_key') {
    return {
      error: '这个模型需要对应厂商的 Key',
      tip: '换到别的厂商模型时，请在「想换模型？」里再填那家的 Key；或者换回智谱系模型，用主 Key 那一把就够了。',
    };
  }
  if (code.endsWith('_key_invalid')) {
    return {
      error: '服务器上的 API Key 无效或已失效（上游 401 · 错误码 1000）',
      tip: '「身份验证失败」通常是 Key 被删除，或你新建了 Key 导致旧的立即失效。去 open.bigmodel.cn/apikey/platform 点「添加新的 API Key」重建，用弹窗的复制按钮拿完整两段式字符串；然后重新运行 npm run ai:proxy 并粘贴新 Key。',
    };
  }
  // 本机防刷（每分钟探活上限）与上游限流是两回事：前者换模型、等备用模型都没用。
  // 必须排在 429 通用分支前面，否则会显示成「模型访问量过大、服务端会自动切备用模型」，
  // 把「点太快」误导成「智谱限流」，老师会一直重试、越试越久。
  if (code === 'ai_rate_limited') {
    return {
      error: '点得太快，被本机防刷拦了一下（HTTP 429）',
      tip: '不是模型限流，也不是 Key 的问题：一分钟内探活有上限，每点一次「检查」占 2 次。等 1 分钟再点一次即可。',
    };
  }
  if (code === 'ocr_quota') {
    return {
      error: '识别额度不足（服务商说：余额不足或没有可用资源包）',
      tip: '不是 Key 失效，也不是题坏了：到智谱控制台给 GLM-OCR 充值或买资源包；也可以在「设置 → AI 识别与解析」换一把有额度的 Key，然后点「只重导失败页」。',
    };
  }
  if (code.endsWith('_quota')) {
    return { error: '这个模型当前访问量过大或额度不足', tip: '服务端会自动切换备用免费模型；也可以稍后重试，或在「换模型」里选 GLM-4-Flash。' };
  }
  const name = thrown ? String(thrown.name || '') : '';
  const msg = thrown ? String(thrown.message || '').toLowerCase() : '';
  if (name === 'AbortError') return { error: '请求超时', tip: '检查网络；服务端冷启动或整页识别可能要十几秒，稍后重试。' };
  if (status === 401 || status === 403) {
    return { error: `API Key 无效或已失效（HTTP ${status}）`, tip: '到厂商控制台重建 Key；创建时弹窗只完整显示一次，务必用「复制」按钮拿两段式完整字符串。' };
  }
  if (status === 402) return { error: `额度不足（HTTP ${status}）`, tip: '检查账户余额 / 免费额度。' };
  if (status === 429) return { error: `这个模型当前访问量过大（HTTP ${status}）`, tip: '服务端会自动切到备用免费模型；也可稍后重试，或在「换模型」里选 GLM-4-Flash。' };
  if (status === 404) return { error: `接口或模型名不对（HTTP ${status}）`, tip: '核对 Base URL 与模型名；glm-ocr 必须配 open.bigmodel.cn/api/paas/v4。' };
  if (status === 503) return { error: 'AI 还没配置好', tip: '默认 BYOK：到「设置 → AI 识别与解析」贴一把你自己的 API Key，点「自动识别并配置」。平台不代付。' };
  if (status >= 500) return { error: `服务商返回 ${status}`, tip: '对方服务暂时故障，稍后重试；也可换一个供应商。' };
  // status 0 / TypeError / Failed to fetch：浏览器预检被拦或断网
  if (name === 'TypeError' || status === 0 || msg.includes('failed to fetch') || msg.includes('network')) {
    return {
      error: mode === 'proxy' ? '云端服务没连上' : '浏览器直连被跨域拦截（CORS）或网络不通',
      tip: mode === 'proxy'
        ? '线上版由平台维护，不用你操作；本地调试双击 start-app.cmd（一次起好前端和后端）即可。'
        : '国内大模型 API 大多不允许浏览器直连，系统已统一走服务端代理；本地请双击 start-app.cmd。',
    };
  }
  return { error: '接口没有返回预期结果', tip: '打开「配置 AI」核对 Base URL、Key、模型名，再测一次。' };
}

async function callJson(url, headers, body, signal) {
  try {
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  } catch (thrown) {
    return { status: 0, data: {}, thrown };
  }
}

function okResult(model, t0, extra) {
  return { ok: true, model, ms: Date.now() - t0, error: '', tip: '', ...(extra || {}) };
}
function failResult(model, t0, info) {
  return { ok: false, model, ms: Date.now() - t0, error: info.error, tip: info.tip };
}

/**
 * 真实探测「识别」和「推理」两条链路。不写死任何供应商，按当前配置走。
 * 返回 { ok, mode, at, ocr:{ok,model,ms,error,tip}, chat:{...} }
 */
export async function testConnection(c = config(), { timeoutMs = 15000 } = {}) {
  const t0 = Date.now();
  // 三种「没启用」要分开说，否则用户填了字段却仍看到「没启用」会不知道改哪里
  const why = (() => {
    if (c.mode === 'none') return {
      error: 'AI 接入被手动关闭了',
      tip: '打开「高级设置」→ 最上面的「模式」改成「走云同步代理」，点「保存」。老师通常不需要动这里。',
    };
    if (c.mode === 'proxy' && !isReady(c)) return {
      error: '还没登录云同步',
      tip: '在「多设备同步」页登录（学校给的账号）后，云端识别会自动可用，不用填任何 Key。单机版不走云端，直接用本机识别即可。',
    };
    if (!isReady(c)) return {
      error: '配置没填齐（Base URL / API Key / 模型名 有一块是空的）',
      tip: '这是高级选项（自带账号）。普通老师请改回「走云同步代理」，登录后就能用，不需要填 Key。',
    };
    return null;
  })();
  if (why) {
    return setTestResult({ ok: false, mode: c.mode, at: t0, ocr: failResult('', t0, why), chat: failResult('', t0, why), secondary: { ok: false, configured: false, model: '', ms: 0, error: why.error, tip: '' } });
  }
  const { server, token } = cloudInfo();
  const proxy = c.mode === 'proxy';
  // 本地试用（AI_LOCAL_OPEN）没有 token 也能调；线上版带登录 token
  const aiHeaders = { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) };
  const o = ocrConfig(c);
  // 代理模式的 Key 在服务器，前端只要求已登录（isReady 已校验），不再检查本地字段
  const hasKey = (x) => proxy ? true
    : Boolean(x.apiKey && (x.baseUrl.startsWith('http://') || x.baseUrl.startsWith('https://')) && x.model);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);

  // 代理模式：识别 / 对话 / 第二把 Key 三档共用同一次 probe 响应，别打三次
  const probeP = proxy ? callJson(server + '/api/ai/probe', aiHeaders, {}, ctrl.signal) : null;

  const probeOcr = async () => {
    const start = Date.now();
    if (!hasKey(o)) return failResult(o.model || DEFAULT_OCR_MODEL, start, explainFailure({ missingKey: true, mode: c.mode }));
    let r;
    if (proxy) {
      // 服务端 probe 现在会真验 OCR 通道自己的 Key（用该厂商对话端点探活，
      // 避开小图被 /layout_parsing 拒收），ocrKeyOk=false 时必须报红，别再
      // 拿识别模型名字冒充绿灯——此前 DeepSeek Key 错进主位导致智谱 OCR 401
      // 却显示全绿，害用户以为能用。
      r = await probeP;
      if (r.status === 200 && r.data.ok) {
        if (r.data.ocrKeyOk === false) {
          return failResult(String(r.data.ocrModel || DEFAULT_OCR_MODEL), start,
            { message: r.data.ocrKeyError || '识别 Key 无效', tip: '识别用的 Key 和对话不是同一把（或已失效）。到「配置 AI」把智谱两段式 Key（xxx.yyy）贴进第一格「主 Key」；DeepSeek 的 sk- Key 贴第二格，别放反。' });
        }
        return okResult(String(r.data.ocrModel || DEFAULT_OCR_MODEL), start);
      }
    } else if (isGlmOcr(o.model)) {
      r = await callJson(o.baseUrl.replace(/\/$/, '') + '/layout_parsing',
        { 'content-type': 'application/json', authorization: 'Bearer ' + o.apiKey },
        { model: o.model, file: TINY_PNG }, ctrl.signal);
      if (r.status === 200) return okResult(o.model || DEFAULT_OCR_MODEL, start);
    } else {
      r = await callJson(o.baseUrl.replace(/\/$/, '') + '/chat/completions',
        { 'content-type': 'application/json', authorization: 'Bearer ' + o.apiKey },
        { model: o.model, max_tokens: 8, messages: [{ role: 'user', content: '回复OK' }] }, ctrl.signal);
      if (r.status === 200) return okResult(o.model || DEFAULT_OCR_MODEL, start);
    }
    return failResult(o.model || DEFAULT_OCR_MODEL, start, explainFailure({ status: r?.status ?? 0, thrown: r?.thrown, mode: c.mode, upstreamCode: r?.data?.error }));
  };

  const probeChat = async () => {
    const start = Date.now();
    const chat = { baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model };
    if (!hasKey(chat)) return failResult(chat.model || DEFAULT_CHAT_MODEL, start, explainFailure({ missingKey: true, mode: c.mode }));
    let r;
    if (proxy) {
      r = await callJson(server + '/api/ai/chat', aiHeaders,
        { messages: [{ role: 'user', content: '回复OK两个字母' }] }, ctrl.signal);
    } else {
      r = await callJson(chat.baseUrl.replace(/\/$/, '') + '/chat/completions',
        { 'content-type': 'application/json', authorization: 'Bearer ' + chat.apiKey },
        { model: chat.model, max_tokens: 8, messages: [{ role: 'user', content: '回复OK两个字母' }] }, ctrl.signal);
    }
    const text = proxy ? String(r.data?.content ?? '') : String(r.data?.choices?.[0]?.message?.content ?? '');
    if (r.status === 200 && (text.trim() || proxy)) return okResult(chat.model || DEFAULT_CHAT_MODEL, start);
    return failResult(chat.model || DEFAULT_CHAT_MODEL, start, explainFailure({ status: r?.status ?? 0, thrown: r?.thrown, mode: c.mode, upstreamCode: r?.data?.error }));
  };

  const probeSecondary = async () => {
    const start = Date.now();
    // 第二把 Key 只在代理模式由服务端代管；直连模式（高级自带账号）没有「第二把」概念
    if (!proxy) return { ok: true, configured: false, model: '未启用', ms: 0, error: '', tip: '' };
    const r = await probeP;
    const sec = r.data?.secondary;
    if (r.status !== 200 || !r.data?.ok || !sec) {
      return failResult('第二把 Key', start, explainFailure({ status: r?.status ?? 0, thrown: r?.thrown, mode: c.mode }));
    }
    if (!sec.configured) return { ok: true, configured: false, model: '未配置（可选）', ms: Date.now() - start, error: '', tip: '' };
    if (sec.ok) return okResult(`${sec.label || sec.vendor} · ${sec.model || '已接通'}`, start, { configured: true, vendor: sec.vendor });
    return failResult(sec.label || '第二把 Key', start, {
      error: sec.error || '第二把 Key 无效',
      tip: '到「配置 AI」把别家 Key（sk- 开头）重新贴进第二格「第二把 Key」，保存后再测。智谱两段式 Key 放第一格。',
    });
  };

  try {
    const [ocr, chat, secondary] = await Promise.all([probeOcr(), probeChat(), probeSecondary()]);
    // 第二把 Key 是可选的：没配置不算失败；配了却不通用它拉红整体。
    const overall = ocr.ok && chat.ok && !(secondary.configured && !secondary.ok);
    return setTestResult({ ok: overall, mode: c.mode, at: Date.now(), ocr, chat, secondary });
  } finally {
    clearTimeout(timer);
  }
}

/* ---------------- 一把 Key 就能用：设置交给服务端代管 ----------------
 * 老师只在设置页粘贴一次 Key，前端立刻 POST 给服务端，本地不保留明文；
 * 之后所有 AI 请求都走同源服务端端点，所以没有 CORS 问题、也不违反
 * 智谱「Key 不得暴露于浏览器」的要求。
 */
function cloudInfo() {
  let token = '', legacyServer = '';
  try {
    const c = JSON.parse(localStorage.getItem('tiku.cloud.config') || '{}');
    token = String(c.token || '');
    legacyServer = String(c.server || '').replace(/\/$/, '');
  } catch { /* 无痕模式忽略 */ }
  // AI 请求一律同源：线上前后端同域；本地由 dev-server 把 /api/* 转发到 8787。
  // 忽略旧配置里可能残留的跨端口 server 地址，彻底消除 CORS 预检失败。
  // 无 DOM 环境（Node 测试）才回退到配置里的地址。
  const server = typeof location !== 'undefined' ? location.origin : legacyServer;
  return { server, token };
}

async function setupCall(method, body) {
  const { server, token } = cloudInfo();
  if (!server) { const e = new Error('连不上服务端'); e.code = 'E_NO_SERVER'; throw e; }
  const r = await fetch(server + '/api/ai/setup', {
    method,
    headers: { ...(token ? { authorization: 'Bearer ' + token } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = j.error === 'unknown_model' ? '这个模型不在支持列表里'
      : j.error === 'invalid_key' ? 'Key 格式不对，请重新复制完整字符串'
        : (j.error || ('保存失败（HTTP ' + r.status + '）'));
    throw new Error(msg);
  }
  return j;
}

/** 读取脱敏后的当前配置（永不返回 Key 明文） */
export async function setupState() { return setupCall('GET'); }

/** 保存「一把 Key + 可选模型组合」；本地只留 byok 标记，绝不存 Key */
export async function saveSetup(patch = {}) {
  const j = await setupCall('POST', patch);
  setConfig({
    mode: 'proxy', byok: Boolean(j.hasKey),
    apiKey: '', ocrApiKey: '', baseUrl: '', ocrBaseUrl: '', model: '', ocrModel: '',
  });
  return j;
}

/**
 * 贴 Key 一步通：把 Key 交给服务端挨家试，返回识别出的厂商和该怎么存。
 * 前端不碰任何厂商地址、不判断 Key 格式（那是服务端白名单的事）。
 * 只识别不保存；调用方拿到结果后再 saveSetup() 落库。
 */
export async function identifyKey(apiKey) {
  const { server, token } = cloudInfo();
  if (!server) { const e = new Error('连不上服务端'); e.code = 'E_NO_SERVER'; throw e; }
  const r = await fetch(server + '/api/ai/identify', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify({ apiKey: String(apiKey ?? '') }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error === 'invalid_key' ? 'Key 格式不对，请重新复制完整字符串' : (j.error || `识别失败（HTTP ${r.status}）`));
    e.code = j.error || 'identify_failed';
    throw e;
  }
  return j;
}

/** 清除自带 Key；平台不代付，清除后需重新贴 Key 才能用 AI */
export async function clearSetup() {
  const j = await setupCall('POST', { clear: true });
  setConfig({ mode: 'proxy', byok: false, apiKey: '', ocrApiKey: '' });
  return j;
}
