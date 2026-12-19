// 批量标知识点：按题干里的关键词，给每道题**推荐**知识点
// 只推荐，不擅自改；老师确认后才写进去。
// 规则：题干里找"话题词"（椭圆、导数、成语、虚拟语气…）→ 在已有知识点里找名字对得上的。
//
// ⚠ 话题词是分科的：数学一套（TOPICS），语文/英语各自一套（wordlists.js）。
//   2026-11-14 实测：拿数学规则去跑英语卷，`a_?n` 命中英文 "and"、
//   `sin|cos|tan` 命中 "using"/"cost"/"standard"，41 道英语题被挂上「数列」「三角函数」。
//   P0 用学科守卫止血，P1 补上分科词表后重新开放推荐，但绝不混用。

import { wordlistFor } from './wordlists.js';

/** 每个话题：匹配题干用的正则 + 一组别名（用来和知识点名字对） */
export const TOPICS = [
  { topic: '集合', aliases: ['集合', '交集', '并集', '补集', '子集'], re: /集合|交集|并集|补集|子集|真子集|[∩∪]|∁/ },
  { topic: '复数', aliases: ['复数', '虚数', '共轭'], re: /复数|虚数|实部|虚部|共轭复数|纯虚数/ },
  { topic: '函数', aliases: ['函数', '定义域', '值域', '单调性', '奇偶性', '零点'], re: /函数|定义域|值域|单调|奇偶|周期|对称轴|零点|反函数|指数函数|对数函数|幂函数/ },
  { topic: '导数', aliases: ['导数', '导函数', '极值', '切线'], re: /导数|导函数|切线|极值|极大值|极小值|单调递增|单调递减|f'|f′/ },
  { topic: '三角函数', aliases: ['三角', '正弦', '余弦', '正切'], re: /三角函数|正弦|余弦|正切|\\sin|\\cos|\\tan|\bsin\b|\bcos\b|\btan\b/ },
  { topic: '解三角形', aliases: ['解三角形', '正弦定理', '余弦定理', '三角形'], re: /正弦定理|余弦定理|面积公式|△|\\angle|a\/\\sin/ },
  { topic: '数列', aliases: ['数列', '等差', '等比', '通项', '前n项和'], re: /数列|等差|等比|公差|公比|通项|前\s*n\s*项和|a_\{?n\}?|S_\{?n\}?/ },
  { topic: '不等式', aliases: ['不等式', '解集', '恒成立'], re: /不等式|解集|恒成立|\\geq|\\leq|≥|≤/ },
  { topic: '平面向量', aliases: ['向量', '数量积'], re: /向量|数量积|内积|共线|\\vec|\\overrightarrow/ },
  { topic: '立体几何', aliases: ['立体几何', '棱柱', '棱锥', '圆柱', '圆锥', '球', '体积', '表面积'], re: /棱柱|棱锥|棱台|圆柱|圆锥|球体|体积|表面积|二面角|线面|异面|三视图|外接球|内切球/ },
  { topic: '解析几何', aliases: ['解析几何', '椭圆', '双曲线', '抛物线', '圆锥曲线', '离心率', '焦点'], re: /椭圆|双曲线|抛物线|离心率|焦点|准线|渐近线|圆锥曲线/ },
  { topic: '直线与圆', aliases: ['直线', '圆', '斜率', '弦长'], re: /圆心|半径|斜率|截距|弦长|直线与圆|直线l|圆的方/ },
  { topic: '概率', aliases: ['概率', '随机', '分布列', '期望', '方差'], re: /概率|随机|独立|互斥|对立|条件概率|分布列|期望|方差|古典概型/ },
  { topic: '统计', aliases: ['统计', '平均数', '中位数', '频率分布', '回归'], re: /统计|平均数|中位数|众数|标准差|频率分布|直方图|回归|相关系数|抽样/ },
  { topic: '排列组合', aliases: ['排列', '组合', '计数'], re: /排列|组合|不同的排法|不同的选法|分组|C_?\{?n|A_?\{?n/ },
  { topic: '二项式', aliases: ['二项式', '展开式'], re: /二项式|展开式|通项公式/ },
  { topic: '算法', aliases: ['算法', '程序框图'], re: /程序框图|算法|流程图|循环体/ },
  { topic: '推理与证明', aliases: ['归纳', '证明', '反证法'], re: /数学归纳法|反证法|归纳|类比|合情推理/ },
  { topic: '坐标系与参数方程', aliases: ['极坐标', '参数方程'], re: /极坐标|参数方程|极径|极角/ },
  { topic: '应用题', aliases: ['应用', '实际'], re: /某工厂|某公司|成本|利润|售价|营业额|投资|方案/ },
];

const norm = (s) => String(s ?? '').replace(/\s+/g, '');

// 中文关键词要去空白（"椭 圆"），英文短语却需要空格（"reading comprehension"）。
// 所以两种形态都试一遍：紧凑版给中文/数学，折叠空白版给英文短语。
function topicsIn(text, list = TOPICS, textSpaced = text) {
  return list.filter((t) => t.re.test(text) || t.re.test(textSpaced));
}

/** 这套数学话题词表适用的学科：数学、以及未分类/老数据（显示层按数学兜底） */
export function supportsMathTopics(subject) {
  const s = String(subject ?? '').trim();
  return !s || s === 'math' || s === 'unclassified';
}

/**
 * 按学科取词表。返回 null = 这门课还没有词表，诚实不推荐。
 * 数学/未分类/老数据 → 数学表；语文/英语 → 各自的独立表；其它学科 → null。
 */
export function topicsForSubject(subject) {
  const s = String(subject ?? '').trim();
  if (supportsMathTopics(s)) return TOPICS;
  return wordlistFor(s);
}

/**
 * 给一道题推荐知识点。
 * @param {object} q 题目 { stem, options, parts, subject }
 * @param {Array<{id:string,name:string}>} concepts 已有知识点
 * @param {string} subject 学科；按自己的词表召回，数学词表绝不外借
 */
export function suggestForQuestion(q, concepts = [], subject = q?.subject || 'math') {
  const list = topicsForSubject(subject);
  // 没有对应学科的词表之前，诚实返回空建议，绝不把数学知识点挂到英语/语文题上。
  // 注意：'' / unclassified 是老数据，显示层按数学兜底，仍要参与标注（bank.save 不传 subject 时会写 unclassified）。
  if (!list) return [];
  const raw = [q?.stem, ...(q?.options ?? []), ...(q?.parts ?? []).map((p) => p?.stem)].filter(Boolean).join(' ');
  const text = norm(raw);
  const textSpaced = String(raw).replace(/\s+/g, ' ').trim();
  if (!text) return [];

  const hitTopics = topicsIn(text, list, textSpaced);
  if (!hitTopics.length) return [];

  const out = [];
  for (const c of concepts) {
    const cname = norm(c.name);
    if (!cname) continue;
    for (const t of hitTopics) {
      // 知识点名字里含别名，或别名含知识点名字（"椭圆" vs "椭圆的定义"）
      const matched = t.aliases.find((a) => cname.includes(a) || a.includes(cname));
      if (matched) {
        out.push({
          conceptId: c.id,
          name: c.name,
          score: cname === matched ? 3 : 2,
          reason: `题干出现「${matched}」`,
        });
        break;
      }
    }
  }

  out.sort((a, b) => b.score - a.score);
  return out.slice(0, 3);
}

/** 批量：返回 [{questionId, stem, current, suggestions}]；逐题按自己的学科过滤 */
export function suggestAll(questions = [], concepts = []) {
  return questions.map((q) => ({
    questionId: q.id,
    stem: String(q.stem ?? ''),
    current: q.conceptIds ?? [],
    suggestions: suggestForQuestion(q, concepts, q.subject || 'math'),
  }));
}
