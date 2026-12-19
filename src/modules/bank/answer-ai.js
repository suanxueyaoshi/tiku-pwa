// AI 补答案候选：只产出「草稿」，绝不写题库。
// 铁律：① 这里没有任何 data.put / applyAnswer；② 没接入或模型失败就抛错，输入框保持空；
//       ③ 本次模型只传服务端白名单 id，前端不拼地址也不拼原始模型名。
import * as ai from '../ai/index.js';
import { modelsFor, VENDOR_LABEL } from '../ai/catalog.js';
import { displaySubject, SUBJECTS } from '../subject/index.js';
import { esc } from '../../ui/util.js';

/** 白名单 id → 老师看到的中文名，用于「豆包 Seed」这类提示 */
function modelName(id = '') {
  const m = modelsFor('chat').find((x) => x.id === id);
  return m ? `${VENDOR_LABEL[m.vendor]} ${m.label}` : (id || '所选模型');
}

/** 「本次模型」下拉：只列推理层白名单 id，不含 custom（custom 只能在设置页保存） */
export function candidateModelOptions(selected = '') {
  return modelsFor('chat').map((m) => {
    const name = VENDOR_LABEL[m.vendor] + ' · ' + m.label + (m.free ? '（免费）' : '');
    return `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${esc(name)}</option>`;
  }).join('');
}

/** 从模型输出里宽容地抠出候选：剥围栏、截首尾括号，解析不出就返回 null */
export function parseCandidate(raw = '') {
  let t = String(raw ?? '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
  if (fence) t = fence[1].trim();
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  let j = parse(t);
  if (!j) {
    const lo = t.indexOf('{'); const hi = t.lastIndexOf('}');
    if (lo >= 0 && hi > lo) j = parse(t.slice(lo, hi + 1));
  }
  if (!j || typeof j.answer !== 'string' || !j.answer.trim()) return null;
  let confidence = Number(j.confidence);
  if (!Number.isFinite(confidence)) confidence = 0.5;
  confidence = Math.min(1, Math.max(0, confidence));
  return {
    answer: j.answer.trim(),
    solution: String(j.solution ?? '').trim(),
    confidence,
  };
}

/* ---------------- 抗抖动：同一模型自动重试 ----------------
 * 上游偶发限流 / 空回复 / 超时很常见，一次失败就把题目空着让老师干等，体验很差。
 * 铁律不变：重试用的还是老师选的**同一个模型**，绝不静默降级换模型。
 * 只有「可恢复」的错误才重试；配置错、模型对不上，重试一万次也没用，直接报。
 */
const RETRYABLE_CODES = new Set([
  'model_busy',      // 所选模型被限流（服务端显式选模不降级，原样报回）
  'ai_quota',        // 上游 429/402
  'ai_rate_limited', // 本机点太快
  'E_BAD_CANDIDATE', // 模型这次没吐出可解析的 JSON
  'ai_failed',       // 上游抖动
]);
const TIMEOUT_CODES = new Set(['ai_timeout', 'E_TIMEOUT']);
const NON_RETRYABLE_CODES = new Set([
  'E_NO_AI', 'E_MODEL_MISMATCH', 'need_vendor_key', 'model_key_invalid',
  'ai_not_configured', 'unknown_model', 'ai_key_invalid',
]);
const RETRY_GAP_MS = 1500;      // 两次之间歇 1.5 秒，给上游限流窗口恢复的时间
const CALL_TIMEOUT_MS = 95000;  // 单次略高于服务端 90s，保证由服务端先回中文错误码
const TOTAL_BUDGET_MS = 150000; // 总时长封顶，超时重试也不让老师干等超过约 2.5 分钟

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

/** 这次失败值不值得再用同一模型试一次？spentMs = 已经花掉的时间 */
function shouldRetry(e, spentMs) {
  const code = String(e?.code || '');
  if (NON_RETRYABLE_CODES.has(code)) return false;
  // 老师在「模型被限流」弹框里点了「先不换」：尊重决定，别再用同一模型重试反复弹框
  if (e?.switchDeclined) return false;
  if (RETRYABLE_CODES.has(code)) return true;
  if (TIMEOUT_CODES.has(code)) {
    // 超时重试要留够下一次的时间；预算不够就别让老师再陪等一轮
    return (TOTAL_BUDGET_MS - spentMs) > RETRY_GAP_MS + 20000;
  }
  return false; // 未知错误保守处理，不盲目重试
}

const SYSTEM = [
  '你是一位严谨的 K12 学科老师，任务是给题库里缺答案的题目补「参考答案 + 解析」，供老师核实后决定是否入库。',
  '只输出一个 JSON 对象，字段：answer（最终答案；选择题给选项字母加内容，解答题给最终结果）、solution（简明分步解析）、confidence（0~1 的数字，表示你对自己答案的把握）。',
  '不确定就如实降低 confidence，绝不凭空编造；不要把题干复述进 answer。',
  '数学公式用 LaTeX 并用 $ 包裹；其它学科用纯文本。',
  '不要输出 JSON 以外的任何文字、解释或 Markdown 围栏。',
].join('\n');

function userMessage(q) {
  const p = q.parts?.[0] ?? {};
  const sid = displaySubject(q.subject);
  const lines = [
    '学科：' + (SUBJECTS[sid]?.name ?? '未分类'),
    '题型：' + (String(q.type ?? '').trim() || '未标注'),
    '题干：' + String(q.stem ?? '').trim(),
  ];
  const options = q.options ?? [];
  if (options.length) {
    lines.push('选项：\n' + options.map((o, i) => String.fromCharCode(65 + i) + '. ' + o).join('\n'));
  }
  if (String(p.hint ?? '').trim()) lines.push('提示：' + String(p.hint).trim());
  lines.push('请给出这道题的答案与简明解析。');
  return lines.join('\n');
}

/**
 * 生成一份候选答案。返回值只用于填输入框和候选卡，调用方必须让老师点「确认入库」才写库。
 * 铁律：老师显式选了模型却没用上（服务端忽略/静默降级/旧版本），必须报错，
 *       绝不能拿别的模型的答案冒充所选模型——宁可不生成，也不能误导。
 * 抗抖动：可恢复错误用同一模型最多再试 1 次（onRetry 回调让界面提示「正在重试」）；
 *         每次尝试都重新校验模型一致性，绝不因为重试就放过模型对不上的情况。
 * @param {function} [onRetry] 重试前回调 ({attempt, max})，用于界面提示
 * @returns {{answer:string, solution:string, confidence:number, model:string, requestedModel:string, fallback:object|null, attempts:number}}
 */
export async function generateCandidate(q, modelId = '', onRetry) {
  if (!ai.isReady()) {
    const e = new Error('AI 还没接入：先在「设置 → 配置 AI」登录云同步或填 Key');
    e.code = 'E_NO_AI';
    throw e;
  }
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: userMessage(q) },
  ];
  const started = Date.now();
  const maxAttempts = 2;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const r = await ai.chatText(messages, { modelId, timeoutMs: CALL_TIMEOUT_MS, task: 'answer' });
      // 限流弹框里老师点了「同意切换」→ chatText 已改配置并用备用模型重发，
      // r.switchedTo 就是老师点头的那个模型：这是显式同意，不是静默降级，放行一致性检查。
      const userApprovedSwitch = Boolean(r.switchedTo);
      // 显式选了模型，但服务端回传的请求模型对不上（旧服务端不回显、或换了模型）：报错。
      // 兼容：老服务端不返回 requestedModel 字段时，用实际 model 名做一次兜底判断是否同一个。
      if (modelId && !userApprovedSwitch) {
        const got = r.requestedModel || '';
        if (got && got !== modelId) {
          const e = new Error(`你选的${modelName(modelId)}没用上，这次是${r.model || modelName(got)}答的；本次没有生成候选，请重试或换个模型`);
          e.code = 'E_MODEL_MISMATCH'; throw e;
        }
        if (!got && r.model && !sameModel(r.model, modelId)) {
          const e = new Error(`你选的${modelName(modelId)}没用上，这次是 ${r.model} 答的；请重启服务端更新后再试（旧版本不认本次模型）`);
          e.code = 'E_MODEL_MISMATCH'; throw e;
        }
      }
      const parsed = parseCandidate(r.content);
      if (!parsed) {
        const e = new Error('模型这次没给出可用的答案，题目保持空白，请重试或手工补');
        e.code = 'E_BAD_CANDIDATE';
        throw e;
      }
      return {
        ...parsed,
        model: String(r.model || modelId || ''),
        requestedModel: String(r.requestedModel || modelId || ''),
        fallback: r.fallback || null,
        switchedFrom: r.switchedFrom || '',
        switchedTo: r.switchedTo || '',
        attempts: attempt,
      };
    } catch (e) {
      const spent = Date.now() - started;
      const canTryAgain = attempt < maxAttempts && shouldRetry(e, spent);
      if (!canTryAgain) throw e;
      if (typeof onRetry === 'function') onRetry({ attempt, max: maxAttempts, error: e });
      await sleep(RETRY_GAP_MS);
    }
  }
  // 循环必然 return 或 throw，这行只为满足静态检查
  throw new Error('生成失败，题目保持空白，请重试或手工补');
}

/** 服务端真实模型名 vs 前端白名单 id：能对应上才算同一个（如 doubao-seed ↔ doubao-seed-1-6） */
function sameModel(actual, id) {
  const a = String(actual || '').toLowerCase();
  const want = String(id || '').toLowerCase();
  if (!a || !want) return true; // 信息不足时不误判
  if (a === want) return true;
  // 常见：id 是模型名前缀（doubao-seed → doubao-seed-1-6），或反过来
  if (a.startsWith(want) || want.startsWith(a)) return true;
  return false;
}
