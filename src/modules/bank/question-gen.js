// AI 出模拟题草稿（阶段 3）：按细目表生成新题的**题干**。
// 铁律（和补答案 answer-ai.js 同一条线）：
//   ① 本模块零 data.put / 零 applyAnswer —— AI 永远碰不到写库函数；
//   ② 只生成题干/选项草稿，答案与解析一律留空，交给老师填；
//   ③ 显式选了模型就绝不静默换（对不上直接报错、不出草稿）；
//   ④ 生成后先查重（similarityCheck 由上层入库前调），草稿标「未入库」。
// 用户口径：真题纯自用教研、先铺数学；"保留考点换数据"比凭空造题靠谱。
import * as ai from '../ai/index.js';
import { modelsFor, VENDOR_LABEL } from '../ai/catalog.js';
import { esc } from '../../ui/util.js';

const SYSTEM = `你是一位命题老师，按给定的双向细目表出一道新题草稿。严格遵守：
1. 只输出一个 JSON 对象，不要 Markdown、不要解释。
2. 字段：{"stem":"题干","options":["选项A","选项B","选项C","选项D"],"type":"choice|fill|solution","difficulty":"easy|medium|hard","point":"考查知识点","score":数字,"note":"一句话命题思路"}
3. 绝对不要输出 answer 或 solution 字段——答案和解析由老师人工填写，这是硬性要求。
4. 题干要完整可独立作答：条件给全、数据自洽、不出现"如图"却没有图。
5. 参考给定真题的考点和设问方式，但换情境和数字，不要照抄（避免与真题雷同）。
6. 信息不足或无法可靠命题时输出 {"error":"原因"}，不要硬编。`;

const CALL_TIMEOUT_MS = 90000;
const RETRYABLE = new Set(['model_busy', 'ai_quota', 'ai_rate_limited', 'ai_failed', 'E_BAD_CANDIDATE', 'ai_timeout', 'E_TIMEOUT']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const modelName = (id = '') => {
  const m = modelsFor('chat').find((x) => x.id === id);
  return m ? `${VENDOR_LABEL[m.vendor]} ${m.label}` : (id || '所选模型');
};

/** 「本次模型」下拉：只列白名单 id，和补答案同一口径 */
export function genModelOptions(selected = '') {
  return modelsFor('chat').map((m) => {
    const name = VENDOR_LABEL[m.vendor] + ' · ' + m.label + (m.free ? '（免费）' : '');
    return `<option value="${m.id}"${m.id === selected ? ' selected' : ''}>${esc(name)}</option>`;
  }).join('');
}

/** 宽容解析草稿：剥围栏、截括号；有 error 或有 answer/solution 都判废 */
export function parseDraft(raw = '') {
  let t = String(raw ?? '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(t);
  if (fence) t = fence[1].trim();
  const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };
  let j = parse(t);
  if (!j) {
    const lo = t.indexOf('{'); const hi = t.lastIndexOf('}');
    if (lo >= 0 && hi > lo) j = parse(t.slice(lo, hi + 1));
  }
  if (!j || typeof j !== 'object') return null;
  if (j.error) return null;
  const stem = String(j.stem ?? '').trim();
  if (!stem) return null;
  // AI 若违规吐了答案/解析就直接判废，绝不带进草稿（老师必须自己填）
  if ('answer' in j || 'solution' in j) return null;
  const type = ['choice', 'fill', 'solution'].includes(j.type) ? j.type : 'solution';
  const options = Array.isArray(j.options) ? j.options.map((o) => String(o ?? '').trim()).filter(Boolean) : [];
  return {
    stem,
    options: type === 'choice' ? options.slice(0, 4) : [],
    type,
    difficulty: ['easy', 'medium', 'hard'].includes(j.difficulty) ? j.difficulty : 'medium',
    point: String(j.point ?? '').trim(),
    score: Number.isFinite(Number(j.score)) ? Math.max(1, Math.min(20, Number(j.score))) : 5,
    note: String(j.note ?? '').trim(),
    answer: '',   // 铁律：留空
    solution: '', // 铁律：留空
    status: 'candidate', // 未入库
  };
}

/** 把细目表 + 参考真题拼成用户消息 */
export function genUserMessage(spec = {}, refs = []) {
  const bits = [
    `科目：${spec.subject || '数学'}`,
    `知识点：${spec.point || '（未指定）'}`,
    `题型：${spec.type || '（未指定）'}`,
    `难度：${spec.difficulty || '（未指定）'}`,
    `分值：${spec.score || 5}`,
  ];
  if (spec.requirement) bits.push(`特别要求：${spec.requirement}`);
  const samples = (Array.isArray(refs) ? refs : []).slice(0, 3).map((r, i) => {
    const stem = String(r?.stem ?? '').replace(/\s+/g, ' ').slice(0, 160);
    return `参考真题${i + 1}（考点：${(r?.tags ?? []).join('、') || '未标'}）：${stem}`;
  });
  return [...bits, ...samples].join('\n');
}

/**
 * 生成一道模拟题草稿。失败/模型对不上就抛错，界面保持空——和补答案一致。
 * @returns {object} 草稿（含 answer:'' solution:'' status:'candidate'）
 */
export async function generateQuestionDraft(spec = {}, modelId = '', refs = [], onRetry) {
  if (!ai.isReady()) {
    const e = new Error('AI 还没接入：先在「设置 → 配置 AI」登录云同步或填 Key');
    e.code = 'E_NO_AI';
    throw e;
  }
  const messages = [{ role: 'system', content: SYSTEM }, { role: 'user', content: genUserMessage(spec, refs) }];
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await ai.chatText(messages, { modelId, timeoutMs: CALL_TIMEOUT_MS, task: 'question-gen' });
      // 不静默换模型：老师显式选了，服务端回传的请求模型对不上就报错、不出草稿。
      const userApproved = Boolean(r.switchedTo); // 限流弹框里显式同意的例外
      if (modelId && !userApproved) {
        const got = String(r.requestedModel || '');
        if (got && got !== modelId) {
          const e = new Error(`你选的${modelName(modelId)}没用上，这次是${r.model || got}答的；本次没有生成草稿，请重试`);
          e.code = 'E_MODEL_MISMATCH'; throw e;
        }
      }
      const draft = parseDraft(r.content);
      if (!draft) {
        const e = new Error('模型这次没给出可用的题干草稿（或违规带了答案），题目保持空白，请重试');
        e.code = 'E_BAD_CANDIDATE'; throw e;
      }
      return {
        ...draft,
        subject: spec.subject || 'math',
        source: '模拟(AI辅助)',
        model: String(r.model || modelId || ''),
        score: Number(spec.score) || draft.score,
        difficulty: spec.difficulty || draft.difficulty,
        attempts: attempt,
      };
    } catch (e) {
      if (attempt < 2 && RETRYABLE.has(e.code)) {
        if (typeof onRetry === 'function') onRetry({ attempt, max: 2, error: e });
        await sleep(800);
        continue; // 同一模型重试，绝不换模型
      }
      throw e;
    }
  }
  throw new Error('生成失败，题目保持空白，请重试');
}
