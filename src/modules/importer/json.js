// JSON 题目录入：别的 AI / 老师直接给结构化题卡时走这条路。
//
// 和 Word/PDF/图片通道的区别：不调云端 OCR、不切题、不做渲染回读。
// 文件格式就是草稿字段（no/stem/options/answer/solution/stemImages），
// 也认几组常见别名，方便把别的工具吐出来的 JSON 直接拖进来。
// 缺字段不猜：留空给校对页补，避免"编出来的答案"混进题库。
import * as auth from '../auth/index.js';
import * as proof from '../proof/index.js';
import * as data from '../data/index.js';
import { buildDraft } from './build-draft.js';
import { mergeOptionImages, normalizeOptionImages } from '../render/image-list.js';
import { attachTables } from './markers.js';
import { humanError } from '../../ui/errors.js';
import {
  applyPaddleFigureConflicts, attachPaddleImages, attachPaddleMarkdownImages,
  findMarkdownImages, isPaddleResult, parsePaddleResult,
} from './paddle-json.js';

/**
 * 同源后端固化：把 Paddle 签名图片 URL 交给服务端抓回来存成 data URL。
 * 注意绝不能在浏览器里 fetch 那个 URL——BOS 签名链接没有 CORS 头，会被拦死。
 * 服务端没启动 / 域名不在白名单 / 抓失败都返回 null，调用方退回签名 URL，
 * <img src> 照样显示，不阻塞导入。
 */
async function bakeImageViaServer(url) {
  // Node（自检脚本）里没有同源后端概念，直接退回签名 URL，避免凭空发请求拖慢测试。
  if (typeof location === 'undefined' || !location.origin) return null;
  try {
    let token = '';
    try { token = String(JSON.parse(localStorage.getItem('tiku.cloud.config') || '{}').token || ''); } catch { /* 无痕模式 */ }
    const query = new URLSearchParams({ url }).toString();
    const r = await fetch(`${location.origin}/api/ai/fetch-image?${query}`, {
      cache: 'no-store',
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && typeof j.dataUrl === 'string' && /^data:image\//i.test(j.dataUrl)) return j.dataUrl;
  } catch { /* 后端没启动：退回签名 URL，图照样显示 */ }
  return null;
}

const asText = (v) => (v == null ? '' : String(v));
const pick = (o, names) => {
  for (const n of names) if (o[n] != null && o[n] !== '') return o[n];
  return undefined;
};
const asArray = (v) => (Array.isArray(v) ? v : (v == null ? [] : [v]));

/** 选项：['A. 2', ...] / [{key:'A',text:'2'}] / {A:'2',B:'3'} / 一整段带换行的文字 */
function normalizeOptions(v) {
  if (v == null) return [];
  if (typeof v === 'string') {
    return v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  }
  if (Array.isArray(v)) {
    return v.map((x) => {
      if (x == null) return '';
      if (typeof x !== 'object') return String(x).trim();
      const key = asText(pick(x, ['key', 'label', 'name', 'option'])).trim();
      const text = asText(pick(x, ['text', 'content', 'value', 'stem'])).trim();
      return key && text ? `${key}. ${text}` : (text || key);
    }).filter(Boolean);
  }
  if (typeof v === 'object') {
    return Object.entries(v)
      .filter(([k]) => /^[A-Ha-h]$/.test(k))
      .map(([k, t]) => `${k}. ${asText(t)}`);
  }
  return [];
}

/** 图片：只认 data URL 和 http(s)，本地路径浏览器读不到，明确告诉老师 */
function normalizeImages(v, warnings) {
  const out = [];
  for (const item of asArray(v)) {
    const s = asText(item && typeof item === 'object' ? pick(item, ['dataUrl', 'url', 'src', 'data']) : item).trim();
    if (!s) continue;
    if (/^data:image\//i.test(s) || /^https?:\/\//i.test(s)) {
      if (!out.includes(s)) out.push(s);
    } else {
      warnings.push(`图片「${s.slice(0, 40)}」不是 data:image/... 或 http(s) 链接，已跳过；JSON 里请放这两种地址`);
    }
  }
  return out;
}

const TYPE_MAP = {
  '选择题': 'choice', '单选': 'choice', 'choice': 'choice', 'single': 'choice',
  '填空题': 'fill', '填空': 'fill', 'fill': 'fill',
  '解答题': 'solution', '解答': 'solution', '解答题（证明）': 'solution', 'solution': 'solution',
  '判断题': 'judge', 'judge': 'judge',
  '材料题': 'material', 'material': 'material',
};

/** 顶层结构：数组 / {questions:[...]} / {data:{questions:[...]}} / 单题对象 */
function extractQuestions(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  for (const key of ['questions', '题目', 'items', 'list', 'data', 'data.questions']) {
    const v = key.includes('.')
      ? raw[key.split('.')[0]]?.[key.split('.')[1]]
      : raw[key];
    if (Array.isArray(v)) return v;
  }
  if (pick(raw, ['stem', 'question', '题干', '题目'])) return [raw];
  return [];
}

function normalizeQuestion(raw, idx, warnings) {
  if (!raw || typeof raw !== 'object') return null;
  const stem = asText(pick(raw, ['stem', 'question', 'questionText', 'content', '题干'])).trim();
  const options = normalizeOptions(pick(raw, ['options', 'choices', '选项', 'optionsText']));
  if (!stem && !options.length) return null;
  const no = asText(pick(raw, ['no', 'number', '题号', 'id', 'index'])).trim() || String(idx + 1);
  const answer = asText(pick(raw, ['answer', 'answerKey', 'correct', 'key', '答案'])).trim();
  const solution = asText(pick(raw, ['solution', 'analysis', 'explanation', '解析', '解答'])).trim();
  const rawType = asText(pick(raw, ['type', 'questionType', '题型'])).trim().toLowerCase();
  const type = TYPE_MAP[rawType] || rawType || (options.length ? 'choice' : 'fill');
  const images = normalizeImages(pick(raw, ['stemImages', 'images', 'figures', '图片', 'image']), warnings);
  // 选项图必须是二维数组（校对页按 optionImages[i] 渲染），不能像题干图那样拍平。
  const optionImages = normalizeOptionImages(pick(raw, ['optionImages', '选项图片']));
  const tables = asArray(pick(raw, ['tables', '表格']))
    .map((x) => {
      if (!x) return null;
      if (typeof x === 'object') {
        // 结构化表格（Paddle/W directly parsed）必须原样保留，拧成字符串就没法渲染了。
        if (Array.isArray(x.rows) && x.rows.length) return x;
        const u = pick(x, ['dataUrl', 'html', 'url']);
        return u == null ? null : asText(u);
      }
      return asText(x);
    })
    .filter(Boolean);
  const tags = asArray(pick(raw, ['tags', '知识点', 'knowledge']))
    .map((x) => asText(x && typeof x === 'object' ? (x.name ?? x.tag) : x).trim())
    .filter(Boolean);
  return {
    no, stem, options, answer, solution, type,
    score: Number(pick(raw, ['score', '分值']) ?? 5) || 5,
    difficulty: asText(pick(raw, ['difficulty', '难度']) || 'medium'),
    tags, subject: asText(pick(raw, ['subject', '学科']) || ''),
    grade: asText(pick(raw, ['grade', '年级']) || ''),
    year: asText(pick(raw, ['year', '年份']) || ''),
    examType: asText(pick(raw, ['examType', '考试类型']) || ''),
    region: asText(pick(raw, ['region', '地区']) || ''),
    chapterId: asText(pick(raw, ['chapterId', '章节']) || ''),
    images,
    // 校对页只认 stemImages；images 和 stemImages 都写，图才不会变成"孤儿图"
    stemImages: images,
    optionImages,
    tables,
    sourceText: asText(pick(raw, ['sourceText', 'material', '材料']) || [stem, ...options].join('\n')),
    page: pick(raw, ['page', '页码']) ?? null,
  };
}

/** 同题号：取最长题干、选项/图片/知识点并集、答案优先前者 */
function mergeByNo(list) {
  const out = [];
  const union = (a, b) => {
    const r = [...asArray(a), ...asArray(b)];
    return r.filter((x, i) => x && r.indexOf(x) === i);
  };
  for (const q of list) {
    const at = out.findIndex((x) => String(x.no) === String(q.no));
    if (at < 0) { out.push(q); continue; }
    const prev = out[at];
    out[at] = {
      ...prev,
      stem: prev.stem.length >= q.stem.length ? prev.stem : q.stem,
      options: union(prev.options, q.options),
      images: union(prev.images, q.images),
      stemImages: union(prev.stemImages, q.stemImages),
      optionImages: mergeOptionImages(prev.optionImages, q.optionImages),
      tables: union(prev.tables, q.tables),
      tags: union(prev.tags, q.tags),
      answer: prev.answer || q.answer,
      solution: prev.solution.length >= q.solution.length ? prev.solution : q.solution,
    };
  }
  return out;
}

async function pendingCount() {
  const rows = await data.list('draft', { where: { status: 'pending' }, limit: 5000 })
    .then((r) => r.rows ?? []).catch(() => []);
  return rows.length;
}

/**
 * 把 JSON 文件直接建成草稿。返回结构与 importFile 其它通道一致，页面不用分支渲染。
 * @param {string} fileName 文件名（只用于来源标注）
 * @param {Uint8Array} bytes 文件字节
 * @param {{subject?:string}} opts
 */
export async function importJson(fileName, bytes, opts = {}) {
  const s = await auth.session();
  if (!s) throw new Error('请先登录');

  let raw;
  try {
    const txt = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '').trim();
    raw = JSON.parse(txt);
  } catch (e) {
    throw new Error(`JSON 读不了：${humanError(e, '格式不对')}。确认是合法 JSON，别把 Word 文档改成 .json 后缀。`);
  }

  const warnings = [];
  const parseSubject = opts.subject && opts.subject !== 'auto' ? opts.subject : 'auto';
  // PaddleOCR-VL 的结果 JSON 也走这个入口：把 parsing_res_list 拼回整页再切题。
  const paddle = parsePaddleResult(raw, { subject: parseSubject });
  // Paddle 表格块已转成结构化 tables + [[TBL:n]] 占位，这里把占位挂回题目，
  // 校对页才画得出真表格（不是题干里几行竖线文字）。
  const items = paddle ? attachTables(paddle.questions, paddle.tables) : extractQuestions(raw);
  if (!items.length && isPaddleResult(raw)) {
    throw new Error('PaddleOCR 结果里没找到题号（1. 2. 3.）：这份 JSON 可能只有图片没有文字层，请改用原图录入。');
  }
  const list = items.map((q, i) => normalizeQuestion(q, i, warnings)).filter(Boolean);
  if (!list.length) {
    throw new Error('JSON 里没找到题目：要有 questions 数组，每题至少给 stem（题干）或 options（选项）。');
  }
  if (list.length < items.length) {
    warnings.push(`有 ${items.length - list.length} 条没有题干也没有选项，已跳过`);
  }
  const questions = applyPaddleFigureConflicts(mergeByNo(list), paddle?.imageBlocks ?? []);
  if (questions.length < list.length) {
    warnings.push(`同题号重复 ${list.length - questions.length} 条，已合并：题干取最长、选项和图片合并`);
  }
  if (paddle?.missingOptions?.length) {
    const names = paddle.missingOptions.map((x) => `第 ${x.no} 题 ${x.label} 选项`);
    warnings.push(`${names.join('、')}：Paddle 结果里没有这一项的文字也没有图（版面检测到、解析没出来），已留占位，请对照原卷在校对页补，别按其他选项猜`);
  }
  if (paddle?.imageCount) {
    let remaining = paddle.imageBlocks ?? [];
    let attached = 0;
    // Paddle 服务导出的 markdown.images 本来就带图片（base64 或签名 URL），优先直接拿来用。
    // 签名 URL 原样进草稿（<img> 能显示），同源后端能固化时就换成 data URL 防过期。
    const fromJson = await attachPaddleMarkdownImages(questions, remaining, findMarkdownImages(raw), {
      fetchImage: typeof opts.fetchImage === 'function' ? opts.fetchImage : bakeImageViaServer,
    });
    attached += fromJson.attached;
    remaining = fromJson.remaining;
    if (fromJson.baked) warnings.push(`其中 ${fromJson.baked} 张已固化为本地图片，不会随签名链接过期`);
    // 链接过期 / 跨域拉不到时，用老师同时选的原页图按 block_bbox 裁。
    if (remaining.length && Array.isArray(opts.pageImages) && opts.pageImages.length) {
      const cropped = await attachPaddleImages(questions, remaining, {
        pageImages: opts.pageImages,
        cropper: opts.cropper,
      });
      attached += cropped.attached;
      remaining = cropped.remaining;
    }
    if (attached) warnings.push(`已补回 ${attached} 张题图`);
    const unassignedCount = remaining.filter((x) => x?.unassigned).length;
    const missingCount = remaining.length - unassignedCount;
    if (unassignedCount) {
      warnings.push(`${unassignedCount} 张图的题目归属无法唯一确定，已保持未归属；候选题已标记「题图归属冲突」，请老师对照原页人工确认`);
    }
    if (missingCount) {
      warnings.push(`还有 ${missingCount} 张图没补上：JSON 里这张图既没内容也没可用链接，点「选原图补图」选同一张原页图再导一次即可`);
    }
  }
  const title = asText(paddle?.title ?? raw?.title ?? raw?.name ?? '').trim()
    || String(fileName ?? '').replace(/\.json$/i, '');
  const subject = opts.subject && opts.subject !== 'auto' ? opts.subject : '';
  const built = questions.map((q) => buildDraft({
    ...q,
    subject: q.subject || subject,
    sourceText: q.sourceText,
  }, { source: `JSON 导入 · ${fileName ?? ''}`, title }));

  const added = await proof.addDrafts(built);
  if (added.skipped) warnings.push(`队列里已有 ${added.skipped} 道同样的题（题号+题干），没有重复新增`);
  else if (added.refreshed) warnings.push(`同题号的旧草稿有 ${added.refreshed} 条已用这次的图刷新`);
  if (!questions.some((q) => q.answer)) warnings.push('这份 JSON 没带答案，需要到校对页补');

  return {
    kind: 'json',
    title,
    questions: questions.length,
    parsed: questions.length,
    created: added.created,
    skipped: added.skipped,
    refreshed: added.refreshed ?? 0,
    pending: await pendingCount(),
    answers: questions.filter((q) => q.answer).length,
    warnings,
  };
}

/** 给页面下载用的示例文件，字段带齐，照着改最稳 */
export function jsonTemplate() {
  const obj = {
    title: '示例：2022 山东春考数学（片段）',
    questions: [
      {
        no: 1,
        stem: '已知集合 A={0,1}，则 A 的所有子集个数是（ ）',
        options: ['A. 2', 'B. 3', 'C. 4', 'D. 8'],
        answer: 'C',
        solution: '子集个数为 2^2=4，故选 C。',
        type: 'choice',
        score: 5,
        difficulty: 'medium',
      },
      {
        no: 2,
        stem: '函数 f(x)=√(x-1) 的定义域是 ______',
        answer: '[1,+∞)',
        type: 'fill',
        images: ['data:image/png;base64,这里是题图的 base64；也可以用 http(s) 图片链接'],
      },
    ],
    _字段说明: {
      questions: '题目数组；也可以直接给一个数组。',
      stem: '题干，必填。选项可以没有（就是填空题）。',
      options: '选项数组，如 ["A. 2","B. 3"]；也认 {key,text} 对象和 {A:"2",B:"3"}。',
      answer: '答案；solution 写解析。没有就留空，到校对页补。',
      images: '题图地址，必须是 data:image/... 或 http(s)://...；本地文件路径读不到。',
      type: 'choice / fill / solution；也认中文「选择题」「填空题」「解答题」。',
      no: '题号；不写就按数组顺序编号。',
      subject: 'math / chinese / english 等；不写就按页面选的学科。',
    },
  };
  return JSON.stringify(obj, null, 2);
}
