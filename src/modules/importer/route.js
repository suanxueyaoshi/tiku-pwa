// 扫描页路由：对外只暴露 ocrPageSmart / UNIFIED_IMPORT_OPTIONS。
// 纯文字层不走这里；这里只处理“没有文字层”的图片/页面。
// 本地 Ollama / PP 已随本地模型一起移除，识别统一走云端整页。
import { scoreText } from './quality.js';
import { makeAttempt, attemptFromThrown, explainRecognitionFailure } from './recognition-report.js';

export const UNIFIED_IMPORT_OPTIONS = Object.freeze({
  pdfTables: true,
  ocrBadPages: true,
  pdfVectors: false,
  // 表单模式会把整页按竖排/管道分隔读（成绩单、答题卡专用）。
  // 绝不能当默认：普通试卷开了它，题号后的点号会丢、选项被 `|` 拆碎，
  // 整卷只切出 1 题（2023 中职对口模拟卷 11 份实测）。需要时由调用方显式传 true。
  pdfForms: false,
  enhance: true,
  manualFallback: true,
});

/** 云端视觉通道：统一入口唯一使用的整页识别引擎 */
export async function tryCloudPage(dataUrl, onProgress, attempts = [], prompt = '', modelId = '') {
  const t = Date.now();
  const ms = () => Date.now() - t;
  let ai = null;
  try {
    ai = await import('../ai/index.js');
    if (!ai.isReady()) {
      attempts.push(makeAttempt({ engine: 'cloud-vision', ok: false, ms: ms(), error: '云端 AI 未就绪（未登录且不是本地调试）' }));
      return null;
    }
    onProgress?.('云端视觉识别中…');
    // 单题切图识别需要更明确的提示词（只读这一题、公式用 LaTeX、选项分行）；
    // 整页导入不传，保持原来的通用提示词。
    const r = await ai.ocrPage(dataUrl, { ...(prompt ? { prompt } : {}), ...(modelId ? { modelId } : {}) });
    const text = String(r?.text ?? '').trim();
    if (!text) {
      attempts.push(makeAttempt({ engine: 'cloud-vision', ok: false, ms: ms(), error: '云端返回了空文字' }));
      return null;
    }
    attempts.push(makeAttempt({ engine: r?.model || 'cloud-vision', ok: true, ms: ms(), quality: scoreText(text, { pages: 1 }).level }));
    // 图形框来自 GLM-OCR 的版面占位，必须跟文字一起往上送，否则图片导入只会得到文字。
    return { text, engine: r?.model || 'cloud-vision', figures: r?.figures ?? [] };
  } catch (e) {
    // 502 / backend_unreachable 被吞成「没有可用的 OCR 模型」会误导老师；
    // 复用 ai.explainFailure 翻译成人话 + 下一步动作。
    const ex = ai?.explainFailure?.({
      status: Number(e?.status || 0),
      thrown: e,
      mode: 'proxy',
      upstreamCode: String(e?.upstreamCode || ''),
    }) ?? null;
    const a = attemptFromThrown('cloud-vision', e, { ms: ms() });
    attempts.push(ex ? makeAttempt({ ...a, error: ex.error, tip: ex.tip }) : a);
    if (Array.isArray(e?.attempts)) for (const ch of e.attempts) attempts.push(makeAttempt(ch));
    return null;
  }
}

/**
 * 识别一页图片。所有入口统一走 recognizePage()：云端整页 + 手动兜底。
 * 永不抛“致命错误”，失败返回 { text:'', error, tip, attempts }。
 * @param {string} dataUrl
 * @param {{onProgress?:Function, allowCloud?:boolean}} opts
 */
export async function ocrPageSmart(dataUrl, { onProgress, allowCloud = true } = {}) {
  const { recognizePage } = await import('./recognize.js');
  const r = await recognizePage(dataUrl, { onProgress, allowCloud });
  if (r.ok) {
    return {
      text: r.text,
      engine: r.engine,
      quality: r.quality,
      figures: r.figures ?? [],
      attempts: r.attempts,
      blocks: r.blocks ?? 0,
      ...(r.questions ? { questions: r.questions } : {}),
      ...(r.layout ? { layout: r.layout } : {}),
      ...(r.formulas ? { formulas: r.formulas } : {}),
      ...(r.lines ? { lines: r.lines } : {}),
      score: r.score,
      alternatives: r.alternatives,
      tier: r.tier,
      cached: r.cached,
      lowQuality: r.lowQuality,
    };
  }
  const report = explainRecognitionFailure(r.attempts);
  const tip = r.tip || report.tip;
  if (tip) onProgress?.(`${r.error || report.error} — ${tip}`);
  return {
    text: '',
    error: r.error || report.error || '没有可用的识别通道',
    tip,
    attempts: r.attempts,
    summary: report.summary,
    quality: 'none',
    tier: r.tier,
  };
}
