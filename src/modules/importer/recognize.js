// 识别层：统一入口 recognizePage()。
// 产品已统一走云端整页识别；本地 Ollama / PP 已随本地模型一起移除。
// ① 云端整页 → 质量闸打分 → 低分提示校对；
// ② 按图哈希缓存，重复识别同一页不再重复计费；
// ③ 云端不可用时停在「按图切题」，不静默上云、也不假装成功。
import { scoreText, collectSplitStats, withSplitQuality } from './quality.js';
import { assessLatex } from '../render/normalize.js';
import { makeAttempt, attemptFromThrown, explainRecognitionFailure } from './recognition-report.js';
import { tryCloudPage } from './route.js';

export const CACHE_KEY = 'tiku.ocr.pageCache';
export const CACHE_LIMIT = 40;
export const ARBITRATE_GAP = 8;
export const LOW_QUALITY = 45;
// 低于这个分才加跑第二引擎：正常的页不重复花钱。
export const SECOND_ENGINE_BELOW = 65;

/** 图片指纹：只采样头/中/尾，别把几 MB 的 dataURL 整个扫一遍 */
export function imageHash(dataUrl) {
  const s = String(dataUrl ?? '');
  const mid = Math.floor(s.length / 2);
  const sample = s.length > 2048 ? s.slice(0, 512) + s.slice(mid, mid + 512) + s.slice(-512) : s;
  let h = 0x811c9dc5;
  for (let i = 0; i < sample.length; i += 1) {
    h ^= sample.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${s.length.toString(36)}-${h.toString(16).padStart(8, '0')}`;
}

/** 把整页文字按题号切成「伪题目」，让 collectSplitStats 有可量的切题指标 */
function pseudoQuestions(text) {
  const out = [];
  let cur = null;
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = /^\s*(\d{1,3})\s*[.．、]/.exec(line);
    if (m) {
      if (cur) out.push(cur);
      cur = { no: Number(m[1]), stem: line.trim() };
    } else if (cur) cur.stem += `\n${line}`;
  }
  if (cur) out.push(cur);
  return out;
}

/** 第三闸：公式能不能正常渲染。没抽到公式就不扣分 */
function latexSignal(text) {
  const parts = String(text ?? '').match(/\$[^$\n]+\$/g) ?? [];
  let bad = 0;
  for (const p of parts) {
    const r = assessLatex(p.slice(1, -1));
    if (r?.level !== 'ok') bad += 1;
  }
  return { total: parts.length, bad };
}

/**
 * 三道质量闸合成一个分数：文字通顺度 + 切题完整度 + 公式可渲染率。
 * 注意：续页题号常从 12、35 开始，collectSplitStats 的 missing 会误判，这里只取计数与占位符。
 */
export function engineQuality(text) {
  const base = scoreText(text, { pages: 1 });
  const qs = pseudoQuestions(text);
  const raw = collectSplitStats(qs, text);
  const split = { count: qs.length, sourceNos: raw.sourceNos, missing: 0, placeholders: raw.placeholders };
  const withSplit = withSplitQuality(base, split);
  const latex = latexSignal(text);
  let score = withSplit.score;
  const reasons = [...(withSplit.reasons ?? [])];
  if (latex.total >= 2 && latex.bad / latex.total > 0.3) {
    score -= 15;
    reasons.push(`${latex.bad}/${latex.total} 处公式渲染有问题`);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  return {
    score,
    level: score >= 75 ? 'good' : score >= LOW_QUALITY ? 'medium' : 'poor',
    reasons, split, latex,
  };
}

/** 候选结果仲裁：现在只有云端一个引擎，保留接口便于以后加引擎 */
export function arbitrate(candidates, gap = ARBITRATE_GAP) {
  const ok = (Array.isArray(candidates) ? candidates : [])
    .filter((c) => c && String(c.text ?? '').trim())
    .sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
  if (!ok.length) return { winner: null, alternatives: [], reason: '没有返回可用文字', lowQuality: true };
  const winner = ok[0];
  const alternatives = ok.slice(1)
    .filter((x) => (winner.score ?? 0) - (x.score ?? 0) <= gap && (x.score ?? 0) >= LOW_QUALITY)
    .map((x) => ({ engine: x.engine, score: x.score, preview: String(x.text).slice(0, 200) }));
  const lowQuality = (winner.score ?? 0) < LOW_QUALITY;
  const reason = alternatives.length
    ? `${winner.engine} 与 ${alternatives[0].engine} 质量接近（${winner.score} / ${alternatives[0].score} 分）`
    : `${winner.engine} 质量分 ${winner.score}${lowQuality ? '，偏低，建议重点校对或重扫这一页' : ''}`;
  return { winner, alternatives, reason, lowQuality };
}

export function readCache(hash) {
  try {
    const all = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
    const hit = all?.[hash];
    return hit?.text ? { ...hit } : null;
  } catch { return null; }
}

export function writeCache(hash, entry) {
  // 缓存被写坏 / 旧版本格式不对时自愈成空表，别让识别功能一起跟着坏
  let all = {};
  try {
    const parsed = JSON.parse(localStorage.getItem(CACHE_KEY) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) all = parsed;
  } catch { all = {}; }
  try {
    all[hash] = entry;
    const keys = Object.keys(all);
    if (keys.length > CACHE_LIMIT) {
      keys.sort((a, b) => (all[a].ts ?? 0) - (all[b].ts ?? 0));
      for (const k of keys.slice(0, keys.length - CACHE_LIMIT)) delete all[k];
    }
    localStorage.setItem(CACHE_KEY, JSON.stringify(all));
  } catch { /* 配额满 / 隐私模式：不缓存也能识别 */ }
}

async function probeCloud() {
  try {
    const ai = await import('../ai/index.js');
    const ready = Boolean(ai.isReady?.());
    let source = '';
    try { const st = await ai.setupState?.(); source = String(st?.source ?? ''); } catch { /* 没登录拿不到 source 也能用 */ }
    return { ready, source };
  } catch { return { ready: false, source: '' }; }
}

async function runEngine(label, fn, dataUrl, onProgress) {
  const attempts = [];
  let r = null;
  const t = Date.now();
  try { r = await fn(dataUrl, onProgress, attempts); }
  catch (e) { attempts.push(attemptFromThrown(label, e, { ms: Date.now() - t })); }
  const text = String(r?.text ?? '').trim();
  if (!text) return { attempts, result: null };
  const quality = engineQuality(text);
  if (!attempts.some((a) => a.ok)) attempts.push(makeAttempt({ engine: r?.engine || label, ok: true, ms: Date.now() - t, quality: quality.level }));
  return {
    attempts,
    result: { ...r, text, engine: r?.engine || label, score: quality.score, quality, ms: Date.now() - t },
  };
}

/**
 * 识别一页图片：所有入口（图片 / PDF 差页 / 答案卷 / PDF 当图片）都走这里。
 * 永不抛致命错误；失败返回结构化 error / tip / attempts / tier。
 */
export async function recognizePage(dataUrl, { onProgress, allowCloud = true, force = false, prompt = '' } = {}) {
  const hash = imageHash(dataUrl);
  if (!force) {
    const hit = readCache(hash);
    if (hit) {
      onProgress?.('这一页上次识别过，直接用缓存（不重复调用模型、不重复计费）');
      return { ok: true, cached: true, ...hit, attempts: [], alternatives: [], candidates: [] };
    }
  }

  const attempts = [];
  const cloud = await probeCloud();
  if (!allowCloud || !cloud.ready) {
    const error = !allowCloud ? '本次不允许联网识别' : '云端 AI 未就绪（检查设置页的 AI 连接）';
    attempts.push(makeAttempt({ engine: 'cloud-vision', ok: false, error }));
    const report = explainRecognitionFailure(attempts);
    return {
      ok: false, text: '', quality: 'none', score: 0, attempts, candidates: [], alternatives: [],
      tier: 'manual', cached: false,
      error,
      tip: '按图切题手动录入不联网；要用云端识别，先在设置页配好 Key / 启动 8787 后端。',
      summary: report.summary,
    };
  }

  onProgress?.('云端整页识别中…');
  const cloudResult = await runEngine('cloud-vision', (url, cb, at) => tryCloudPage(url, cb, at, prompt), dataUrl, onProgress);
  const allAttempts = [...attempts, ...cloudResult.attempts];
  let candidates = cloudResult.result ? [cloudResult.result] : [];
  // 准确率优先：第一引擎分数偏低时，再跑一次另一家识别做仲裁。
  // 失败不覆盖第一结果；没有第二把 Key 时服务端返回 503，这里静默保留第一结果。
  if (candidates[0] && Number(candidates[0].score) < SECOND_ENGINE_BELOW) {
    const current = String(candidates[0].engine || '');
    const second = /paddle/i.test(current) ? 'glm-ocr' : 'paddleocr-vl';
    onProgress?.(`第一引擎置信度 ${candidates[0].score}，加跑 ${second} 复核…`);
    const secondResult = await runEngine('cloud-vision-2', (url, cb, at) => tryCloudPage(url, cb, at, prompt, second), dataUrl, onProgress);
    allAttempts.push(...secondResult.attempts);
    if (secondResult.result) candidates.push(secondResult.result);
  }
  const { winner, alternatives, reason, lowQuality } = arbitrate(candidates);
  onProgress?.(reason);
  if (!winner) {
    const report = explainRecognitionFailure(allAttempts);
    return {
      ok: false, text: '', quality: 'none', score: 0, attempts: allAttempts, candidates: [], alternatives: [],
      tier: 'manual', cached: false,
      error: report.error || '这一页没能识别出文字',
      tip: report.tip || '检查网络和设置页的云端 AI 连接；完全离线就用「按图切题」手动录入。',
      summary: report.summary,
    };
  }

  const out = {
    ok: true,
    text: winner.text,
    engine: winner.engine,
    quality: winner.quality.level,
    score: winner.score,
    qualityDetail: winner.quality,
    blocks: winner.blocks ?? 0,
    tier: 'cloud',
    lowQuality,
    alternatives,
    attempts: allAttempts,
    candidates: candidates.map((c) => ({ engine: c.engine, score: c.score, quality: c.quality.level, ms: c.ms })),
    cached: false,
  };
  if (winner.questions) out.questions = winner.questions;
  if (winner.figures?.length) out.figures = winner.figures;
  if (winner.layout) out.layout = winner.layout;
  if (winner.formulas) out.formulas = winner.formulas;
  if (winner.lines) out.lines = winner.lines;
  writeCache(hash, {
    text: out.text, engine: out.engine, quality: out.quality, score: out.score,
    tier: out.tier, figures: out.figures ?? [], ts: Date.now(),
  });
  return out;
}
