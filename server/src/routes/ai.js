// AI 域路由：BYOK 配置（setup）、连通性探活（probe）、对话（chat）、整页识别（ocr-page）、公式（formula）。
import { randomUUID } from 'node:crypto';
import { json, readBody, aiAuth, aiLimited, aiUpstreamError, aiSetups, persistAiSetups, setupOf, safeKey, resolveAi, setupStatus } from './shared.js';
import { resolveModel, resolveCustom, FALLBACK_CHAT_MODEL, DEFAULT_OCR_MODEL, AI_PURPOSES, isPurpose, IDENTIFY_PROBES, placementFor, VENDOR_LABEL } from '../ai-models.js';
import { PRICING, costOf } from '../ai-pricing.js';
import { recordAiUsage, readAiUsage } from '../ai-usage.js';
import { AIP_BASE, paddleRequestBody, paddleTextOf, paddleLayoutOf, paddleLatexOf,
  aipSubmitParams, aipTaskIdOf, aipQueryStateOf, aipLayoutOf, aipTextOf } from '../paddle.js';

/** 千帆请求头：配了 appid 才带（appid 权限的 Key 必须带，否则 invalid_appId） */
function paddleHeaders(key, setup, jsonBody = true) {
  const h = { authorization: 'Bearer ' + key };
  if (jsonBody) h['content-type'] = 'application/json';
  const appid = String(setup?.paddleAppId || '').trim();
  if (appid) h.appid = appid;
  return h;
}

/** 轮询等待：不阻塞主循环太久，单次请求内最多等 ~60 秒 */
const waitFor = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * aip 异步识别：提交 → 轮询 → 下载 markdown_url + parse_result_url。
 * 千帆同步端点失败时的备用路径；同一个百度 Key 两边都认。
 */
async function aipOcrPage(image, key, signal) {
  const submitted = await fetch(AIP_BASE + '/task', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Bearer ' + key },
    body: aipSubmitParams(image),
    signal,
  });
  const sub = aipTaskIdOf(await submitted.json().catch(() => ({})));
  if (sub.error) return { error: sub.error, detail: sub.detail };
  for (let i = 0; i < 12; i++) {
    await waitFor(i === 0 ? 5000 : 5000);
    const qr = await fetch(AIP_BASE + '/task/query', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Bearer ' + key },
      body: new URLSearchParams({ task_id: sub.taskId }).toString(),
      signal,
    });
    const state = aipQueryStateOf(await qr.json().catch(() => ({})));
    if (state.status === 'failed') return { error: state.error, detail: state.detail };
    if (state.status === 'success') {
      const mdRes = await fetch(state.markdownUrl, { signal });
      const md = aipTextOf(await mdRes.text());
      let layout = null;
      if (state.parseResultUrl) {
        try {
          const jr = await fetch(state.parseResultUrl, { signal });
          layout = aipLayoutOf(await jr.json());
        } catch { /* 坐标拿不到就退到手动框选，不影响正文 */ }
      }
      return { text: md, layout, pageInfo: { taskId: sub.taskId, via: 'aip' } };
    }
  }
  return { error: 'paddle_timeout', detail: '识别任务超时，请重试' };
}

const FEATURE_RE = /^[a-z0-9_-]{1,40}$/i;
// 探活用的 1x1 合法 PNG：千帆没有 chat/completions，只能拿最小图片打同步 OCR 端点。
// 400「图片太小」也算 Key 有效——被拒的是图片而非鉴权；401/403 才是 Key 的问题。
const PADDLE_PROBE_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
function startMeta(b = {}) {
  return {
    requestId: randomUUID(),
    t0: Date.now(),
    feature: FEATURE_RE.test(String(b.feature || '')) ? String(b.feature) : 'other',
    ref: String(b.ref || '').replace(/[\r\n\t]/g, ' ').slice(0, 120),
  };
}
function logUsage(u, meta, picked, { usage, model, kind = 'chat', status = 'ok', errorCode = '' } = {}) {
  recordAiUsage({
    userId: u?.id, requestId: meta?.requestId, feature: meta?.feature, ref: meta?.ref,
    kind, provider: picked?.vendor || '', modelId: model || picked?.id || '', model: model || picked?.model || '',
    usage, latencyMs: Date.now() - (meta?.t0 || Date.now()), status, errorCode,
  });
}

export async function handleAi(req, res, url) {
  const { pathname } = url;

  // 只填一把 Key 就能用：保存用户自带 Key + 选中的模型；GET 返回脱敏状态
  if (pathname === '/api/ai/setup' && (req.method === 'GET' || req.method === 'POST')) {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (req.method === 'GET') return json(res, 200, setupStatus(u));
    const b = await readBody(req, 64 * 1024);
    if (b.clear) { delete aiSetups[u.id]; persistAiSetups(); return json(res, 200, setupStatus(u)); }
    // 模型必须来自服务端白名单：绝不接受前端传 Base URL（防 SSRF）
    const picks = [['ocr', b.ocrModelId, b.ocrCustom], ['chat', b.chatModelId, b.chatCustom]];
    for (const [kind, id, custom] of picks) {
      if (id && id !== 'custom' && !resolveModel(id, kind)) return json(res, 400, { ok: false, error: 'unknown_model', field: kind + 'ModelId' });
      if (id === 'custom' && !resolveCustom(custom?.vendor, custom?.name, kind)) return json(res, 400, { ok: false, error: 'invalid_custom_model' });
    }
    const next = { ...setupOf(u.id) };
    let keyChanged = false;
    for (const field of ['apiKey', 'secondaryApiKey', 'paddleApiKey']) {
      if (typeof b[field] !== 'string') continue;
      const raw = b[field].trim();
      // 留空 = 保持不变。清除必须走显式的 clear:true，
      // 避免第三方调用或误传空串把用户已保存的 Key 清掉。
      if (!raw) continue;
      const k = safeKey(raw);
      if (!k) return json(res, 400, { ok: false, error: 'invalid_key', field });
      next[field] = k;
      keyChanged = true;
    }
    if (keyChanged) next.locked = false;
    // appid 是标识不是密钥，明文存即可；留空串 = 不设置（清掉）
    if (typeof b.paddleAppId === 'string') {
      const v = b.paddleAppId.trim();
      if (v) {
        if (!/^app-[A-Za-z0-9_-]{1,64}$/.test(v)) return json(res, 400, { ok: false, error: 'invalid_appid', field: 'paddleAppId' });
        next.paddleAppId = v;
      } else delete next.paddleAppId;
    }
    for (const kind of ['ocr', 'chat']) {
      const idKey = kind + 'ModelId', customKey = kind + 'Custom';
      if (typeof b[idKey] === 'string' && b[idKey]) {
        next[idKey] = b[idKey];
        if (b[idKey] === 'custom' && b[customKey]) next[customKey] = { vendor: b[customKey].vendor, name: String(b[customKey].name || '').trim() };
        else delete next[customKey];
      }
    }
    // 按用途配模型：只认白名单对话模型 id；空串 = 跟全局默认（删掉该键）。
    // 不接受 custom——自定义模型名只允许存在全局位，避免用途里塞进未校验的名字。
    if (b.purposeModels && typeof b.purposeModels === 'object') {
      const purpose = { ...(next.purposeModels || {}) };
      for (const p of AI_PURPOSES) {
        const raw = b.purposeModels[p.id];
        if (typeof raw !== 'string') continue;
        const id = raw.trim();
        if (!id) { delete purpose[p.id]; continue; }
        if (!resolveModel(id, 'chat')) return json(res, 400, { ok: false, error: 'unknown_model', field: 'purposeModels.' + p.id });
        purpose[p.id] = id;
      }
      if (Object.keys(purpose).length) next.purposeModels = purpose;
      else delete next.purposeModels;
    }
    aiSetups[u.id] = next;
    persistAiSetups();
    return json(res, 200, setupStatus(u));
  }

  // 轻量连通性探活：最小文本请求验证 Key / 网络 / 服务端链路。
  // 实测（2026-11-11）：GLM-OCR 的 /layout_parsing 会拒收 1x1 或纯色小图
  // （400「仅支持 PDF/JPG/PNG…」），真实试卷页却正常返回 2220 字，
  // 所以「检查识别是否可用」不能用图片去打 OCR 端点，否则必然误报故障。
  if (req.method === 'POST' && pathname === '/api/ai/probe') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const picked = resolveAi(u, 'chat');
    if (picked.error === 'ai_key_locked') return json(res, 423, { ok: false, error: 'ai_key_locked' });
    // 先报「没配 Key」再算限流：反过来的话，连着点几次检查就会先撞 429，
    // 把真正的原因（还没贴 Key）盖成「模型访问量过大」，老师会一直重试。
    // resolveAi 只读本地配置、不打上游，放在限流前面不会被用来绕过防刷。
    if (picked.error) return json(res, 503, { ok: false, error: picked.error });
    if (aiLimited(u.id, 10)) return json(res, 429, { ok: false, error: 'ai_rate_limited' });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      // 探活只用稳定模型验证「Key + 网络 + 服务端链路」：
      // 智谱用户固定用 glm-4-flash（免费且晚高峰不限流），不撞用户选的
      // 可能被限流的模型，避免两次串行重试把 15 秒超时耗尽。
      const verifyModel = picked.vendor === 'zhipu' ? FALLBACK_CHAT_MODEL : picked.model;
      const r = await fetch(picked.baseUrl + '/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
        body: JSON.stringify({ model: verifyModel, max_tokens: 8, messages: [{ role: 'user', content: '回复OK' }] }),
        signal: controller.signal,
      });
      const data = await r.json().catch(() => ({}));
      if (!r.ok) return json(res, 502, aiUpstreamError(r, data, 'probe'));
      // 真正验证「识别」通道的 Key：OCR 与对话可能用不同槽位的 Key
      // （如 OCR=智谱存 apiKey、对话=DeepSeek 存 secondaryApiKey）。此前只验
      // 对话 Key 就把识别标绿，导致「DeepSeek Key 错进主位、智谱 OCR 401」
      // 却显示全绿，误导用户。这里用 OCR 自己的 Key 打该厂商的稳定对话模型
      // （Key 是厂商级的，对话通即证明这把 Key 对该厂商有效），避开小图被
      // /layout_parsing 拒收的坑，又能抓出过期/放错槽位的 Key。
      let ocrKeyOk = true, ocrKeyError = '';
      const ocr = resolveAi(u, 'ocr');
      if (ocr.error) {
        ocrKeyOk = false;
        ocrKeyError = ocr.error === 'ocr_not_configured' ? '识别没有可用 Key' : ocr.error;
      } else if (ocr.vendor === 'paddle') {
        // 百度千帆不提供 chat/completions，上面那套「打对话端点验 Key」对它无效。
        // 用 1x1 合法小图打同步 OCR：401/403 = Key 无效或放错格；400（图太小）= Key 已被接受。
        const pc = new AbortController();
        const pt = setTimeout(() => pc.abort(), 15000);
        try {
          const pr = await fetch(ocr.baseUrl + '/ocr/paddleocr', {
            method: 'POST',
            headers: paddleHeaders(ocr.key, setupOf(u.id)),
            body: JSON.stringify(paddleRequestBody(PADDLE_PROBE_PNG, ocr.model)),
            signal: pc.signal,
          });
          if (pr.status === 401 || pr.status === 403) {
            ocrKeyOk = false;
            ocrKeyError = '百度 Key 无效，或没贴在「百度千帆 Key」专用格子里';
          }
          await pr.json().catch(() => ({}));
        } catch (e) {
          ocrKeyOk = false;
          ocrKeyError = e.name === 'AbortError' ? '百度识别探活超时' : '百度识别连不上';
        } finally { clearTimeout(pt); }
      } else {
        // 找到该厂商最稳的对话探活模型（Key 是厂商级的，对话通即证明 Key 有效）
        const probeId = (ocr.vendor === 'zhipu' ? FALLBACK_CHAT_MODEL : null)
          || IDENTIFY_PROBES.find((p) => p.vendor === ocr.vendor)?.modelId;
        const verifyOcrModel = resolveModel(probeId, 'chat')?.model || ocr.model;
        const oc = new AbortController();
        const ot = setTimeout(() => oc.abort(), 15000);
        try {
          const or = await fetch(ocr.baseUrl.replace(/\/$/, '') + '/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + ocr.key },
            body: JSON.stringify({ model: verifyOcrModel, max_tokens: 8, messages: [{ role: 'user', content: '回复OK' }] }),
            signal: oc.signal,
          });
          if (!or.ok) {
            const od = await or.json().catch(() => ({}));
            const up = aiUpstreamError(or, od, 'ocr');
            ocrKeyOk = false;
            ocrKeyError = or.status === 401 || or.status === 403
              ? '识别 Key 无效或放错位置（这把 Key 不被 ' + (VENDOR_LABEL[ocr.vendor] || ocr.vendor) + ' 接受）'
              : (up.error === 'ocr_quota' ? '识别 Key 额度不足' : '识别通道请求失败（HTTP ' + or.status + '）');
          }
        } catch (e) {
          ocrKeyOk = false;
          ocrKeyError = e.name === 'AbortError' ? '识别 Key 探活超时' : '识别通道连不上';
        } finally { clearTimeout(ot); }
      }
      // 第三档：第二把 Key（非智谱厂商）。此前「测试连接」只验识别 + 全局对话，
      // 两条都走主位智谱 Key，第二把 Key 填了/失效/放错都看不出来——用户以为
      // DeepSeek 能用，实际补答案全挂。这里用第二把 Key 挨家打各厂商探活端点，
      // 哪家认就是哪家；并行发起、各家 8s 超时，不拖慢整体。
      const su = setupOf(u.id);
      let secondary = { configured: Boolean(su.secondaryApiKey), ok: false, vendor: '', label: '', error: '' };
      if (su.secondaryApiKey) {
        const attempts = IDENTIFY_PROBES.map((probe) => {
          const m = resolveModel(probe.modelId, 'chat');
          if (!m) return Promise.resolve({ probe, ok: false });
          const sc = new AbortController();
          const st = setTimeout(() => sc.abort(), 8000);
          return fetch(m.baseUrl + '/chat/completions', {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: 'Bearer ' + su.secondaryApiKey },
            body: JSON.stringify({ model: m.model, max_tokens: 8, messages: [{ role: 'user', content: '回复OK' }] }),
            signal: sc.signal,
          }).then(async (r) => { await r.json().catch(() => ({})); return { probe, ok: r.ok }; })
            .catch(() => ({ probe, ok: false }))
            .finally(() => clearTimeout(st));
        });
        const results = await Promise.all(attempts);
        const hit = results.find((x) => x.ok);
        if (hit) {
          secondary.ok = true;
          secondary.vendor = hit.probe.vendor;
          secondary.label = VENDOR_LABEL[hit.probe.vendor] || hit.probe.vendor;
          secondary.model = hit.probe.modelId;
        } else {
          secondary.error = '第二把 Key 哪家厂商都不认——可能已失效、复制不完整，或填错了格子（别家 Key 应贴第二格）';
        }
      }
      return json(res, 200, {
        ok: true, model: verifyModel, ocrModel: ocr.model || DEFAULT_OCR_MODEL,
        source: picked.source, ocrKeyOk, ...(ocrKeyError ? { ocrKeyError } : {}),
        secondary,
      });
    } catch (e) {
      return json(res, 504, { ok: false, error: e.name === 'AbortError' ? 'probe_timeout' : 'probe_failed' });
    } finally { clearTimeout(timer); }
  }

  // 贴 Key 一步通：拿这把 Key 挨家试最小请求，谁回 200 就是谁的。
  // 只识别 + 验证，不保存——前端拿到结果后再走 /api/ai/setup 保存，职责单一。
  // 关键：地址/模型全来自 IDENTIFY_PROBES 白名单，绝不接前端传的 URL（防 SSRF）。
  if (req.method === 'POST' && pathname === '/api/ai/identify') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (aiLimited(u.id, 8)) return json(res, 429, { ok: false, error: 'ai_rate_limited' });
    // 探活多个厂商，比通用限流略宽但仍防暴力试 Key
    const b = await readBody(req, 64 * 1024);
    const key = safeKey(b.apiKey);
    if (!key) return json(res, 400, { ok: false, error: 'invalid_key' });
    const tried = [];
    for (const probe of IDENTIFY_PROBES) {
      const m = resolveModel(probe.modelId, 'chat');
      if (!m) continue;
      const place = placementFor(probe.vendor);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const r = await fetch(m.baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify({ model: m.model, max_tokens: 8, messages: [{ role: 'user', content: '回复OK' }] }),
          signal: controller.signal,
        });
        await r.json().catch(() => ({}));
        tried.push({ vendor: probe.vendor, label: VENDOR_LABEL[probe.vendor], ok: r.ok });
        if (r.ok) {
          return json(res, 200, {
            ok: true, vendor: probe.vendor, label: VENDOR_LABEL[probe.vendor],
            chatModelId: place.chatModelId, field: place.field, tried,
          });
        }
      } catch {
        tried.push({ vendor: probe.vendor, label: VENDOR_LABEL[probe.vendor], ok: false });
      } finally { clearTimeout(timer); }
    }
    // 全试完没一家认：不猜、不硬塞，明确让老师重贴或选厂商
    return json(res, 200, { ok: false, error: 'key_not_recognized', tried });
  }

  if (req.method === 'POST' && pathname === '/api/ai/chat') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    // 补答案是「一题一请求」的连档活：旧上限 10 次/分，老师连着补几道 + 前端自动重试
    // 很容易撞墙，反而制造失败。放宽到 30 次/分；真正的滥用由 429 上游限流兜底。
    if (aiLimited(u.id, 30)) return json(res, 429, { ok: false, error: 'ai_rate_limited' });
    const b = await readBody(req, 20 * 1024 * 1024);
    const meta = startMeta(b);
    // 「本次模型」只认服务端白名单 id；不传就看用途默认，再回落设置页全局——老调用完全不受影响。
    // 传了 'custom' 也拒绝：自定义模型名只能在设置页保存，不能由单次请求塞进来。
    const wanted = typeof b.modelId === 'string' && b.modelId.length <= 80 ? b.modelId : '';
    // task = 用途（answer/assistant/advice/polish）。不合法就当没传，绝不让脏值影响选模。
    const task = isPurpose(b.task) ? String(b.task) : '';
    const picked = resolveAi(u, 'chat', wanted, task);
    // requestedModel = 老师「以为」自己用的模型；model = 实际用的。两者不一致必须能看出来。
    const requestedModel = wanted || picked.id || '';
    // 只要模型是「老师明确指定过的」——本次手选，或设置页给这类任务配过——就不许静默换模型。
    // 用途默认也是一种明确选择：配了 4.6 却悄悄退到 flash，同样属于误导。
    const explicit = Boolean(wanted) || Boolean(picked.purposeApplied);
    if (picked.error === 'ai_key_locked') return json(res, 423, { ok: false, error: 'ai_key_locked', requestedModel });
    if (picked.error === 'need_vendor_key') return json(res, 503, { ok: false, error: 'need_vendor_key', vendorLabel: picked.vendorLabel, requestedModel });
    if (picked.error === 'ai_not_configured' || picked.error === 'ocr_not_configured') return json(res, 503, { ok: false, error: picked.error, requestedModel });
    if (picked.error) return json(res, 400, { ok: false, error: picked.error, requestedModel });
    const messages = Array.isArray(b.messages) ? b.messages.slice(0, 20) : [];
    if (!messages.length) return json(res, 400, { ok: false, error: 'missing_messages' });
    // 带图片（整页/单题识别）的请求输出长、推理慢：超时放宽到 180s；
    // 纯文本对话 60s→90s：旗舰模型（glm-4.6 等）偶发排队 >60s，旧值误判成超时，
    // 实测正常 10~12s，放宽只救慢请求、不放过真卡死。前端 chatText 本地超时
    // 120s，此处须短于它，保证是服务端先回中文错误码而不是前端 fetch 超时。
    const hasImage = messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p?.type === 'image_url'));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), hasImage ? 180000 : 90000);
    try {
      const send = async (model) => {
        const r = await fetch(picked.baseUrl + '/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
          body: JSON.stringify({ model, messages, temperature: 0.2 }),
          signal: controller.signal,
        });
        return { r, data: await r.json().catch(() => ({})) };
      };
      let usedModel = picked.model;
      let fallback = null;
      let { r, data } = await send(usedModel);
      // 免费模型晚高峰常被限流（实测 429「该模型当前访问量过大」）。
      // 关键：老师「本次显式选了模型」时绝不静默换模型回答——那会让人以为豆包答的，
      // 其实是 glm-4-flash。直接报错说清楚；只有跟随设置页的调用才自动降级，且如实回传。
      if (r.status === 429 && picked.vendor === 'zhipu' && usedModel !== FALLBACK_CHAT_MODEL) {
        if (explicit) {
          const whose = wanted ? '你选的模型' : '这类任务在设置页配的模型';
          logUsage(u, meta, picked, { kind: 'chat', model: usedModel, status: 'error', errorCode: 'model_busy' });
          return json(res, 502, { ok: false, error: 'model_busy', requestedModel, model: usedModel, detail: `${whose}（${requestedModel}）当前被限流，本次没有换成别的模型；请稍后重试或换一个模型` });
        }
        fallback = { from: usedModel, to: FALLBACK_CHAT_MODEL, reason: 'rate_limited' };
        usedModel = FALLBACK_CHAT_MODEL;
        ({ r, data } = await send(usedModel));
      }
      if (!r.ok) {
        const up = aiUpstreamError(r, data, 'ai');
        // 显式选了模型却 401/403：几乎都是「这把 Key 不属于该模型厂商」
        // （比如只填了智谱 Key 却选豆包）。给精准中文码，别把上游英文甩给老师。
        if (explicit && (r.status === 401 || r.status === 403)) {
          logUsage(u, meta, picked, { kind: 'chat', model: usedModel, status: 'error', errorCode: 'model_key_invalid' });
          return json(res, 502, { ok: false, error: 'model_key_invalid', requestedModel, model: usedModel });
        }
        logUsage(u, meta, picked, { kind: 'chat', model: usedModel, status: 'error', errorCode: up.error || `http_${r.status}` });
        return json(res, 502, { ...up, requestedModel, model: usedModel });
      }
      const usage = data.usage ?? null;
      const cost = costOf(usedModel, usage);
      logUsage(u, meta, picked, { kind: 'chat', model: usedModel, usage });
      return json(res, 200, {
        ok: true,
        content: data.choices?.[0]?.message?.content ?? '',
        model: usedModel,
        requestedModel,
        ...(picked.purposeApplied ? { purpose: picked.purposeApplied } : {}),
        ...(fallback ? { fallback } : {}),
        ...(usage ? { usage } : {}),
        requestId: meta.requestId,
        latencyMs: Date.now() - meta.t0,
        costCNY: cost.costCNY,
      });
    } catch (e) {
      logUsage(u, meta, picked, { kind: 'chat', status: 'error', errorCode: e.name === 'AbortError' ? 'ai_timeout' : 'ai_failed' });
      return json(res, 504, { ok: false, error: e.name === 'AbortError' ? 'ai_timeout' : 'ai_failed' });
    } finally { clearTimeout(timer); }
  }

  // GLM-OCR 整页/单题识别代理（2026-11-09 真实 key 实测定稿的推荐识别层）。
  // glm-ocr 不走 chat/completions（实测返回 400），必须用专用端点 /layout_parsing：
  // body { model, file: dataURL }，结果在 md_results（整页 Markdown，含图片占位）。
  // 其它模型（通用视觉大模型）走 chat/completions 整页转写，与前端 ai.ocrPage 提示词一致。
  if (req.method === 'POST' && pathname === '/api/ai/ocr-page') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    // 批量导入一次最多 20 页，OCR 通道单独放宽，别让第 11 页撞上 10 次/分钟的通用限流
    if (aiLimited(u.id, 30)) return json(res, 429, { ok: false, error: 'ai_rate_limited' });
    const b = await readBody(req, 20 * 1024 * 1024);
    // 显式模型只接受白名单 id；第二引擎/指定识别模型都走这里，不能从前端传 Base URL。
    const wantedModel = typeof b.modelId === 'string' ? b.modelId.trim().slice(0, 80) : '';
    const picked = resolveAi(u, 'ocr', wantedModel);
    if (picked.error === 'ai_key_locked') return json(res, 423, { ok: false, error: 'ai_key_locked' });
    if (picked.error === 'need_vendor_key') return json(res, 503, { ok: false, error: 'need_vendor_key', vendorLabel: picked.vendorLabel });
    if (picked.error === 'ai_not_configured' || picked.error === 'ocr_not_configured') return json(res, 503, { ok: false, error: picked.error });
    if (picked.error) return json(res, 400, { ok: false, error: picked.error });
    const meta = startMeta(b);
    if (!b.image || !String(b.image).startsWith('data:image/')) return json(res, 400, { ok: false, error: 'missing_image' });
    const base = picked.baseUrl.replace(/\/$/, '');
    const controller = new AbortController();
    // 整页识别输出长（实测密排 A4 ≈ 4000 token/页）：180s，与 /api/ai/chat 带图档一致
    const timer = setTimeout(() => controller.abort(), 180000);
    try {
      let text = '', usage = null, layout = null, pageInfo = null;
      if (picked.protocol === 'layout_parsing') {
        const r = await fetch(base + '/layout_parsing', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
          body: JSON.stringify({ model: picked.model, file: String(b.image) }),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          logUsage(u, meta, picked, { kind: 'ocr', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          return json(res, 502, aiUpstreamError(r, data, 'ocr'));
        }
        text = String(Array.isArray(data.md_results) ? data.md_results.join('\n') : (data.md_results ?? ''));
        usage = data.usage ?? null;
        // layout_details 带每块文字的 bbox_2d（按图切题据此自动定位题号）。
        // 以前整块丢掉，扫描图只能手动框；这里原样透传，前端按内容识别题号。
        layout = data.layout_details ?? null;
        pageInfo = data.data_info ?? null;
      } else if (picked.protocol === 'paddle_ocr') {
        // 主：千帆同步端点（快）。配了 appid 的 Key 必须带 appid 头。
        const setup = setupOf(u.id);
        const r = await fetch(base + '/ocr/paddleocr', {
          method: 'POST',
          headers: paddleHeaders(picked.key, setup),
          body: JSON.stringify(paddleRequestBody(String(b.image), picked.model)),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          text = paddleTextOf(data);
          layout = paddleLayoutOf(data);
          pageInfo = { ...(data.result ?? {}), via: 'qianfan' };
          usage = data.usage ?? null;
        } else {
          // 备：千帆报 invalid_appId（Key 绑了 appid 但没配/没权限）时，自动走 aip 异步端点。
          // 同一个百度 Key 两边都认；有的账号只开了其中一边。
          logUsage(u, meta, picked, { kind: 'ocr', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          const fallback = await aipOcrPage(String(b.image), picked.key, controller.signal);
          if (fallback.error) {
            return json(res, 502, {
              ok: false, error: fallback.error,
              detail: fallback.detail,
              hint: '千帆同步端点未通过；备用端点也失败。请在百度控制台确认已开通「文档解析(PaddleOCR-VL)」且账号有额度，或在设置页填 appid。',
              upstream: r.status, upstreamCode: String(data?.error?.code || ''),
            });
          }
          text = fallback.text;
          layout = fallback.layout;
          pageInfo = fallback.pageInfo;
        }
      } else {
        const r = await fetch(base + '/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
          body: JSON.stringify({
            model: picked.model,
            max_tokens: 8192,
            temperature: 0,
            messages: [{ role: 'user', content: [
              { type: 'text', text: '请把这张试卷页上的全部文字按顺序读出来，数学公式用 LaTeX 并用 $ 包起来。不要解释。' },
              { type: 'image_url', image_url: { url: String(b.image) } },
            ] }],
          }),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          logUsage(u, meta, picked, { kind: 'ocr', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          return json(res, 502, aiUpstreamError(r, data, 'ocr'));
        }
        const content = data.choices?.[0]?.message?.content;
        text = String(Array.isArray(content) ? content.map((x) => x?.text ?? '').join('\n') : (content ?? ''));
        usage = data.usage ?? null;
      }
      if (!text.trim()) {
        logUsage(u, meta, picked, { kind: 'ocr', usage, status: 'error', errorCode: 'ocr_empty' });
        return json(res, 502, { ok: false, error: 'ocr_empty' });
      }
      const cost = costOf(picked.id, usage);
      logUsage(u, meta, picked, { kind: 'ocr', usage });
      return json(res, 200, {
        ok: true, text, model: picked.model,
        ...(usage ? { usage } : {}),
        ...(layout ? { layout } : {}),
        ...(pageInfo ? { pageInfo } : {}),
        requestId: meta.requestId,
        latencyMs: Date.now() - meta.t0,
        costCNY: cost.costCNY,
      });
    } catch (e) {
      logUsage(u, meta, picked, { kind: 'ocr', status: 'error', errorCode: e.name === 'AbortError' ? 'ocr_timeout' : 'ocr_failed' });
      return json(res, 504, { ok: false, error: e.name === 'AbortError' ? 'ocr_timeout' : 'ocr_failed' });
    } finally { clearTimeout(timer); }
  }

  if (req.method === 'POST' && pathname === '/api/ai/formula') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    if (aiLimited(u.id)) return json(res, 429, { ok: false, error: 'ai_rate_limited' });
    const picked = resolveAi(u, 'ocr');
    if (picked.error === 'ai_key_locked') return json(res, 423, { ok: false, error: 'ai_key_locked' });
    if (picked.error === 'need_vendor_key') return json(res, 503, { ok: false, error: 'need_vendor_key', vendorLabel: picked.vendorLabel });
    if (picked.error === 'ai_not_configured' || picked.error === 'ocr_not_configured') return json(res, 503, { ok: false, error: picked.error });
    if (picked.error) return json(res, 400, { ok: false, error: picked.error });
    const b = await readBody(req, 20 * 1024 * 1024);
    const meta = startMeta(b);
    if (!b.image || !String(b.image).startsWith('data:image/')) return json(res, 400, { ok: false, error: 'missing_image' });
    const base = picked.baseUrl.replace(/\/$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    try {
      let raw = '';
      let usage = null;
      if (picked.protocol === 'layout_parsing') {
        // GLM-OCR 走专用 /layout_parsing（chat/completions 对它一律 400，实测 2026-11-09）；
        // 单公式小图会返回含 $...$ 的 Markdown，剥壳后即 LaTeX。
        const r = await fetch(base + '/layout_parsing', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
          body: JSON.stringify({ model: picked.model, file: String(b.image) }),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          logUsage(u, meta, picked, { kind: 'formula', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          return json(res, 502, aiUpstreamError(r, data, 'ocr'));
        }
        raw = String(Array.isArray(data.md_results) ? data.md_results.join('\n') : (data.md_results ?? ''));
        usage = data.usage ?? null;
      } else if (picked.protocol === 'paddle_ocr') {
        const r = await fetch(base + '/ocr/paddleocr', {
          method: 'POST',
          headers: paddleHeaders(picked.key, setupOf(u.id)),
          body: JSON.stringify(paddleRequestBody(String(b.image), picked.model)),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (r.ok) {
          raw = paddleLatexOf(paddleTextOf(data));
        } else {
          logUsage(u, meta, picked, { kind: 'formula', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          // 同整页识别：千帆不通就走 aip 异步端点，从识别正文里剥公式
          const fallback = await aipOcrPage(String(b.image), picked.key, controller.signal);
          if (fallback.error) {
            return json(res, 502, { ok: false, error: fallback.error, detail: fallback.detail,
              hint: '千帆公式识别未通过，备用端点也失败。请确认百度账号开通了「文档解析(PaddleOCR-VL)」且有额度，或设置页填 appid。' });
          }
          raw = paddleLatexOf(fallback.text);
        }
        usage = data.usage ?? null;
      } else {
        const r = await fetch(base + '/chat/completions', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + picked.key },
          body: JSON.stringify({
            model: picked.model,
            temperature: 0,
            max_tokens: 600,
            messages: [{ role: 'user', content: [
              { type: 'text', text: '把图片里的数学公式转成 LaTeX。只输出 LaTeX 本身，不要解释，不要 $ 符号。没有公式就输出空。' },
              { type: 'image_url', image_url: { url: String(b.image) } },
            ] }],
          }),
          signal: controller.signal,
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) {
          logUsage(u, meta, picked, { kind: 'formula', status: 'error', errorCode: aiUpstreamError(r, data, 'ocr').error });
          return json(res, 502, aiUpstreamError(r, data, 'ocr'));
        }
        raw = String(data.choices?.[0]?.message?.content ?? '');
        usage = data.usage ?? null;
      }
      const fence = String.fromCharCode(96, 96, 96);
      let latex = raw.split(fence).join('').trim();
      // glm-ocr 的 md 输出里公式带 $ 包裹：优先取第一个 $...$ 片段，否则整体剥 $
      const m = latex.match(/\$([^$]{1,})\$/);
      if (m) latex = m[1].trim();
      latex = latex.replace(/^\$+/, '').replace(/\$+$/, '').trim();
      if (!latex || /^（?无）?$/.test(latex)) {
        logUsage(u, meta, picked, { kind: 'formula', usage, status: 'error', errorCode: 'no_formula' });
        return json(res, 422, { ok: false, error: 'no_formula' });
      }
      const cost = costOf(picked.id, usage);
      logUsage(u, meta, picked, { kind: 'formula', usage });
      return json(res, 200, {
        ok: true, latex, model: picked.model,
        ...(usage ? { usage } : {}),
        requestId: meta.requestId,
        latencyMs: Date.now() - meta.t0,
        costCNY: cost.costCNY,
      });
    } catch (e) {
      logUsage(u, meta, picked, { kind: 'formula', status: 'error', errorCode: e.name === 'AbortError' ? 'ocr_timeout' : 'ocr_failed' });
      return json(res, 504, { ok: false, error: e.name === 'AbortError' ? 'ocr_timeout' : 'ocr_failed' });
    } finally { clearTimeout(timer); }
  }

  // 价格表：只读，供「AI 用量」页展示；按模型分别列输入/输出/缓存价。
  if (req.method === 'GET' && pathname === '/api/ai/pricing') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    return json(res, 200, { ok: true, rows: PRICING });
  }

  // 本用户的 AI 账本：本地账本之外，云同步/多设备从这里合并；不返回 prompt/图片/Key。
  if (req.method === 'GET' && pathname === '/api/ai/usage') {
    const u = aiAuth(req); if (!u) return json(res, 401, { ok: false, error: 'login_required' });
    const rows = readAiUsage({
      userId: u.id,
      from: String(url.searchParams.get('from') || ''),
      to: String(url.searchParams.get('to') || ''),
      limit: Number(url.searchParams.get('limit') || 2000),
    });
    return json(res, 200, { ok: true, rows });
  }

  return false;
}
