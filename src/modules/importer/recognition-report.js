// 识别失败可解释（2026-11-15）
// 背景：route.js 里三层 catch 把异常全吞空，云端 502 / backend_unreachable 最后只剩
// 一句「没有可用的 OCR 模型」，老师分不清是后端没起、没配 Key，还是本机没装模型。
// 本模块只做两件纯函数的事（不碰任何 IO，便于单测）：
//   ① 把每次引擎尝试标准化成结构化记录；
//   ② 把汇总翻译成「出了什么错 + 下一步怎么做」。
//
import { humanError } from '../../ui/errors.js';

// 分工：云端 HTTP 错误的人话由 ai/index.js 的 explainFailure() 统一翻译后填进
// attempt.error / attempt.tip，这里不再写第二套状态码映射，避免两套逻辑又分叉。

/** 标准化一次尝试（所有字段都是可序列化标量，能直接进日志/进度条） */
export function makeAttempt({ engine, ok = false, ms = 0, quality = '', status = 0, code = '', error = '', tip = '' } = {}) {
  return {
    engine: String(engine || 'unknown'),
    ok: Boolean(ok),
    ms: Math.max(0, Math.round(Number(ms) || 0)),
    quality: String(quality || ''),
    status: Number(status) || 0,
    code: String(code || ''),
    error: String(error || ''),
    tip: String(tip || ''),
  };
}

/** 把一个异常转成失败记录（Error / 字符串 / 未知对象都能吃） */
export function attemptFromThrown(engine, thrown, extra = {}) {
  const e = thrown instanceof Error ? thrown : (thrown && typeof thrown === 'object' ? thrown : {});
  const raw = typeof thrown === 'string' ? humanError(thrown) : humanError(thrown, '未知错误');
  return makeAttempt({
    engine,
    ok: false,
    status: Number(e.status || 0) || 0,
    code: String(e.upstreamCode || e.code || ''),
    error: raw || '未知错误',
    tip: String(e.tip || ''),
    ...extra,
  });
}

/**
 * 汇总所有尝试，产出老师能照做的 error / tip，以及可展示的引擎流水 summary。
 * 优先级：云端已翻译好的（带 tip） > 纯本机失败 > 有状态码的兜底。
 */
export function explainRecognitionFailure(attempts = []) {
  const list = (Array.isArray(attempts) ? attempts : []).map((a) => makeAttempt(a));
  const summary = list.map((a) => {
    const state = a.ok ? `成功${a.quality ? `（${a.quality}）` : ''}` : (a.error || '失败');
    return `${a.engine}：${state}${a.ms ? ` ${a.ms}ms` : ''}`;
  }).join(' → ');
  // 只要有任一引擎成功就是整体成功：本机先失败、云端兜底成功属于正常路径，
  // 不能因为前面那条失败记录就报「没有可用的 OCR 模型」。
  if (list.some((a) => a.ok)) return { error: '', tip: '', summary };
  const failed = list.filter((a) => !a.ok);
  if (!failed.length) return { error: '', tip: '', summary };

  // 云端通道已经用 explainFailure 翻译过（backend_unreachable / 503 / login_required 等）
  const explained = failed.find((a) => a.tip);
  if (explained) {
    return { error: explained.error || '识别服务没连上', tip: explained.tip, summary };
  }

  // 全是本机 / PP 尝试失败：没有 HTTP 状态可翻译，就如实说「本机没有可用模型」
  if (failed.every((a) => a.status === 0)) {
    const detail = failed.map((a) => `${a.engine}（${a.error || '未就绪'}）`).join('、');
    return {
      error: `本机和云端都没能识别出文字：${detail}`,
      tip: '本机没装模型的话，双击 start-app.cmd 启动本地 AI 服务，并在设置里贴一把自己的 API Key（默认 BYOK，平台不代付）；完全断网可改用「按图切题 + 手动框选」。',
      summary,
    };
  }

  // 有状态码却没 tip（理论上不该发生）：兜底也别再吞成「没有可用的 OCR 模型」
  const withStatus = failed.find((a) => a.status) ?? failed[0];
  return {
    error: `识别服务返回 ${withStatus.status}${withStatus.error ? `：${withStatus.error}` : ''}`,
    tip: '检查本地 AI 服务是否启动（start-app.cmd），以及服务端 AI_API_KEY / OCR_MODEL 是否配置。',
    summary,
  };
}
