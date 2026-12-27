// 教材章节：教材 → 册 → 章 → 节
// 为什么单独一张表：知识点是"考什么"，章节是"讲到哪了"。老师按进度找题要用章节。
// 题库/校对只存两样：chapterId（最细那一节）+ chapterPath（整串，显示和筛选用）。
import * as data from '../data/index.js';
import * as search from '../search/index.js';
import * as auth from '../auth/index.js';
import { MATH_VERSION_CHAPTERS } from './chapter-versions.js';

export const DEFAULT_TEXTBOOK = '人教A版';

const VOLUME_ORDER = ['必修第一册', '必修第二册', '选择性必修第一册', '选择性必修第二册', '选择性必修第三册'];

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

export function pathOf({ textbook = DEFAULT_TEXTBOOK, volume = '', chapter = '', section = '' } = {}) {
  return [textbook, volume, chapter, section].map((x) => String(x ?? '').trim()).filter(Boolean).join(' / ');
}

/** 一行 → 章节。支持「册 | 章 | 节」「册/章/节」「教材 | 册 | 章 | 节」 */
export function parseLine(line, subject = 'math') {
  const raw = String(line ?? '').trim();
  if (!raw || raw.startsWith('#')) return null;
  let parts = raw.split(/\s*[|｜]\s*|\s*[/／]\s*|\s*>\s*/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) parts = raw.split(/\s{2,}|\t+/).map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return null;

  let textbook = DEFAULT_TEXTBOOK;
  let volume;
  let chapter;
  let section = '';
  if (parts.length >= 4) {
    [textbook, volume, chapter] = parts;
    section = parts.slice(3).join(' / ');
  } else {
    [volume, chapter, section = ''] = parts;
  }
  if (!volume || !chapter) return null;
  return { textbook, volume, chapter, section, subject, path: pathOf({ textbook, volume, chapter, section }) };
}

/* ---------------- 查 ---------------- */

function sortRows(rows) {
  const vi = (v) => {
    const i = VOLUME_ORDER.indexOf(String(v ?? ''));
    return i < 0 ? 99 : i;
  };
  return [...rows].sort((a, b) => vi(a.volume) - vi(b.volume)
    || String(a.chapter ?? '').localeCompare(String(b.chapter ?? ''), 'zh', { numeric: true })
    || String(a.section ?? '').localeCompare(String(b.section ?? ''), 'zh', { numeric: true })
    || (a.order ?? 0) - (b.order ?? 0));
}

export async function list({ subject = null } = {}) {
  await me();
  const { rows } = await data.list('chapter', { limit: 5000, order: 'createdAt', desc: false });
  return sortRows(subject ? rows.filter((r) => (r.subject || 'math') === subject) : rows);
}

export async function byPath(path) {
  const p = String(path ?? '').trim();
  if (!p) return null;
  const all = await list();
  return all.find((r) => (r.path ?? pathOf(r)) === p) ?? null;
}

/** 界面用：按"教材 → 册 → 章 → 节"分好组 */
export async function tree({ subject = null } = {}) {
  const all = await list({ subject });
  const volumes = new Map();
  for (const r of all) {
    const textbook = String(r.textbook ?? DEFAULT_TEXTBOOK);
    const vol = String(r.volume ?? '');
    const key = `${textbook}\u0000${vol}`;
    if (!volumes.has(key)) volumes.set(key, { textbook, volume: vol, chapters: new Map() });
    const chapters = volumes.get(key).chapters;
    const ch = String(r.chapter ?? '');
    if (!chapters.has(ch)) chapters.set(ch, []);
    chapters.get(ch).push(r);
  }
  return [...volumes.values()].map((v) => ({
    textbook: v.textbook,
    volume: v.volume,
    chapters: [...v.chapters.entries()].map(([chapter, sections]) => ({ chapter, sections })),
  }));
}

/* ---------------- 写 ---------------- */

export async function saveMany(lines, subject = 'math') {
  await me();
  const existing = await list();
  const seen = new Set(existing.map((r) => r.path ?? pathOf(r)));
  const errors = [];
  let created = 0;
  let skipped = 0;

  const rows = Array.isArray(lines) ? lines : String(lines ?? '').split(/\r?\n/);
  let order = existing.length;
  for (const line of rows) {
    if (!String(line ?? '').trim()) continue;
    const p = parseLine(line, subject);
    if (!p) { errors.push({ line: String(line).slice(0, 60), reason: '格式看不懂（至少要「册 | 章」）' }); continue; }
    if (seen.has(p.path)) { skipped++; continue; }
    await data.put('chapter', {
      ...p,
      order: order++,
      visibility: 'school',   // 章节是全校共用的一份
    });
    seen.add(p.path);
    created++;
  }
  return { created, skipped, errors };
}

export async function remove(cid) {
  await me();
  await data.remove('chapter', cid);
  return { ok: true };
}

/** 把题挂到某一节上（传空字符串 = 取消章节） */
export async function assign(questionId, path) {
  await me();
  const p = String(path ?? '').trim();
  const rec = p ? await byPath(p) : null;
  await data.put('question', { id: questionId, chapterId: rec?.id ?? '', chapterPath: p });
  let indexError = '';
  try {
    const q = await data.get('question', questionId);
    if (q) await search.indexQuestion(q);
  } catch (error) { indexError = error?.message ?? String(error); }
  return { ok: true, chapterId: rec?.id ?? '', chapterPath: p, ...(indexError ? { indexPending: true, indexError } : {}) };
}

/* ---------------- 预置：人教A版高中数学 ---------------- */

const SEED = [
  ['必修第一册', [
    ['第一章 集合与常用逻辑用语', ['1.1 集合的概念', '1.2 集合间的基本关系', '1.3 集合的基本运算', '1.4 充分条件与必要条件', '1.5 全称量词与存在量词']],
    ['第二章 一元二次函数、方程和不等式', ['2.1 等式性质与不等式性质', '2.2 基本不等式', '2.3 二次函数与一元二次方程、不等式']],
    ['第三章 函数的概念与性质', ['3.1 函数的概念及其表示', '3.2 函数的基本性质', '3.3 幂函数', '3.4 函数的应用（一）']],
    ['第四章 指数函数与对数函数', ['4.1 指数', '4.2 指数函数', '4.3 对数', '4.4 对数函数', '4.5 函数的应用（二）']],
    ['第五章 三角函数', ['5.1 任意角和弧度制', '5.2 三角函数的概念', '5.3 诱导公式', '5.4 三角函数的图象与性质', '5.5 三角恒等变换', '5.6 函数 y=Asin(ωx+φ)', '5.7 三角函数的应用']],
  ]],
  ['必修第二册', [
    ['第六章 平面向量及其应用', ['6.1 平面向量的概念', '6.2 平面向量的运算', '6.3 平面向量基本定理及坐标表示', '6.4 平面向量的应用']],
    ['第七章 复数', ['7.1 复数的概念', '7.2 复数的四则运算', '7.3 复数的三角表示']],
    ['第八章 立体几何初步', ['8.1 基本立体图形', '8.2 立体图形的直观图', '8.3 简单几何体的表面积与体积', '8.4 空间点、直线、平面之间的位置关系', '8.5 空间直线、平面的平行', '8.6 空间直线、平面的垂直']],
    ['第九章 统计', ['9.1 随机抽样', '9.2 用样本估计总体', '9.3 统计分析案例']],
    ['第十章 概率', ['10.1 随机事件与概率', '10.2 事件的相互独立性', '10.3 频率与概率']],
  ]],
  ['选择性必修第一册', [
    ['第一章 空间向量与立体几何', ['1.1 空间向量及其运算', '1.2 空间向量基本定理', '1.3 空间向量及其运算的坐标表示', '1.4 空间向量的应用']],
    ['第二章 直线和圆的方程', ['2.1 直线的倾斜角与斜率', '2.2 直线的方程', '2.3 直线的交点坐标与距离公式', '2.4 圆的方程', '2.5 直线与圆、圆与圆的位置关系']],
    ['第三章 圆锥曲线的方程', ['3.1 椭圆', '3.2 双曲线', '3.3 抛物线']],
  ]],
  ['选择性必修第二册', [
    ['第四章 数列', ['4.1 数列的概念', '4.2 等差数列', '4.3 等比数列', '4.4 数学归纳法']],
    ['第五章 一元函数的导数及其应用', ['5.1 导数的概念及其意义', '5.2 导数的运算', '5.3 导数在研究函数中的应用']],
  ]],
  ['选择性必修第三册', [
    ['第六章 计数原理', ['6.1 分类加法计数原理与分步乘法计数原理', '6.2 排列与组合', '6.3 二项式定理']],
    ['第七章 随机变量及其分布', ['7.1 条件概率与全概率公式', '7.2 离散型随机变量及其分布列', '7.3 离散型随机变量的数字特征', '7.4 二项分布与超几何分布', '7.5 正态分布']],
    ['第八章 成对数据的统计分析', ['8.1 成对数据的统计相关性', '8.2 一元线性回归模型及其应用', '8.3 列联表与独立性检验']],
  ]],
];

/** 一次性铺人教A版高中数学（已有章节就不重复铺） */
const SUBJECT_SEEDS = {
  chinese: {
    textbook: '统编版语文（山东）',
    volumes: [
      ['必修上册', [
        ['第一单元 青春激扬', ['沁园春·长沙', '立在地球边上放号', '红烛', '百合花']],
        ['第二单元 劳动光荣', ['喜看稻菽千重浪', '心有一团火，温暖众人心', '“探界者”钟扬', '以工匠精神雕琢时代品质']],
        ['第三单元 生命的诗意', ['短歌行', '归园田居（其一）', '梦游天姥吟留别', '登高', '琵琶行并序']],
        ['第四单元 我们的家园', ['乡土中国']],
        ['第五单元 乡土中国', ['整本书阅读']],
        ['第六单元 学习之道', ['劝学', '师说', '反对党八股（节选）', '拿来主义']],
        ['第七单元 自然情怀', ['故都的秋', '荷塘月色', '我与地坛（节选）', '赤壁赋', '登泰山记']],
        ['第八单元 词语积累与词语解释', ['丰富词语积累', '把握古今词义的联系与区别']],
        ['古诗词诵读', ['静女', '涉江采芙蓉', '虞美人', '鹊桥仙']],
      ]],
      ['必修下册', [
        ['第一单元 中华文明之光', ['子路、曾皙、冉有、公西华侍坐', '齐桓晋文之事', '庖丁解牛', '烛之武退秦师']],
        ['第二单元 良知与悲悯', ['窦娥冤（节选）', '雷雨（节选）', '哈姆莱特（节选）']],
        ['第三单元 探索与创新', ['青蒿素：人类征服疾病的一小步', '一名物理学家的教育历程', '中国建筑的特征']],
        ['第四单元 媒介素养', ['信息时代的语文生活']],
        ['第五单元 使命与抱负', ['在《人民报》创刊纪念会上的演说', '在马克思墓前的讲话', '谏逐客书', '与妻书']],
        ['第六单元 观察与批判', ['祝福', '林教头风雪山神庙', '装在套子里的人', '促织', '变形记（节选）']],
        ['第七单元 红楼梦', ['整本书阅读《红楼梦》']],
        ['第八单元 信息时代的语文生活', ['跨媒介阅读与交流']],
      ]],
      ['选择性必修上册', [
        ['第一单元 中国革命传统作品', ['中国人民站起来了', '长征胜利万岁', '大战中的插曲', '别了，“不列颠尼亚”']],
        ['第二单元 中华传统文化经典', ['《论语》十二章', '大学之道', '人皆有不忍人之心', '《老子》四章', '五石之瓠']],
        ['第三单元 外国作家作品', ['大卫·科波菲尔（节选）', '复活（节选）', '老人与海（节选）', '百年孤独（节选）']],
        ['第四单元 逻辑思维', ['发现逻辑谬误', '采用合理的论证方法']],
      ]],
      ['选择性必修中册', [
        ['第一单元 理论与经验', ['社会历史的决定性基础', '改造我们的学习', '人的正确思想是从哪里来的', '实践是检验真理的唯一标准']],
        ['第二单元 中国革命传统', ['记念刘和珍君', '为了忘却的记念', '包身工', '荷花淀']],
        ['第三单元 历史与文化', ['屈原列传', '苏武传', '过秦论', '五代史伶官传序']],
        ['第四单元 外国戏剧', ['玩偶之家（节选）', '迷娘（之一）', '致大海', '自己之歌（节选）']],
      ]],
      ['选择性必修下册', [
        ['第一单元 诗意的探寻', ['氓', '离骚（节选）', '孔雀东南飞并序', '蜀道难', '蜀相']],
        ['第二单元 时代镜像', ['阿Q正传（节选）', '边城（节选）', '大堰河——我的保姆', '再别康桥']],
        ['第三单元 古代散文', ['陈情表', '项脊轩志', '兰亭集序', '归去来兮辞并序']],
        ['第四单元 语言积累', ['语言的积累与运用']],
      ]],
    ],
  },
  english: {
    textbook: '人教版英语（2019，山东）',
    volumes: [
      ['必修第一册', [['Welcome Unit', ['First Impressions']], ['Unit 1 Teenage Life', ['Reading and Thinking']], ['Unit 2 Travelling Around', ['Reading and Thinking']], ['Unit 3 Sports and Fitness', ['Reading and Thinking']], ['Unit 4 Natural Disasters', ['Reading and Thinking']], ['Unit 5 Languages Around the World', ['Reading and Thinking']]]],
      ['必修第二册', [['Unit 1 Cultural Heritage', ['Reading and Thinking']], ['Unit 2 Wildlife Protection', ['Reading and Thinking']], ['Unit 3 The Internet', ['Reading and Thinking']], ['Unit 4 History and Traditions', ['Reading and Thinking']], ['Unit 5 Music', ['Reading and Thinking']]]],
      ['必修第三册', [['Unit 1 Festivals and Celebrations', ['Reading and Thinking']], ['Unit 2 Morals and Virtues', ['Reading and Thinking']], ['Unit 3 Diverse Cultures', ['Reading and Thinking']], ['Unit 4 Space Exploration', ['Reading and Thinking']], ['Unit 5 The Value of Money', ['Reading and Thinking']]]],
      ['选择性必修第一册', [['Unit 1 People of Achievement', ['Reading and Thinking']], ['Unit 2 Looking into the Future', ['Reading and Thinking']], ['Unit 3 Fascinating Parks', ['Reading and Thinking']], ['Unit 4 Body Language', ['Reading and Thinking']], ['Unit 5 Working the Land', ['Reading and Thinking']]]],
      ['选择性必修第二册', [['Unit 1 Science and Scientists', ['Reading and Thinking']], ['Unit 2 Bridging Cultures', ['Reading and Thinking']], ['Unit 3 Food and Culture', ['Reading and Thinking']], ['Unit 4 Journey Across a Vast Land', ['Reading and Thinking']], ['Unit 5 First Aid', ['Reading and Thinking']]]],
      ['选择性必修第三册', [['Unit 1 Art', ['Reading and Thinking']], ['Unit 2 Healthy Lifestyle', ['Reading and Thinking']], ['Unit 3 Environmental Protection', ['Reading and Thinking']], ['Unit 4 Adversity and Courage', ['Reading and Thinking']], ['Unit 5 Poems', ['Reading and Thinking']]]],
      ['选择性必修第四册', [['Unit 1 Science Fiction', ['Reading and Thinking']], ['Unit 2 Iconic Attractions', ['Reading and Thinking']], ['Unit 3 Sea Exploration', ['Reading and Thinking']], ['Unit 4 Sharing', ['Reading and Thinking']], ['Unit 5 Launching Your Career', ['Reading and Thinking']]]],
    ],
  },
};

/** 清空某学科的全部章节（只删章节，不删题目）。 */
export async function clearSubject(subject = 'math') {
  await me();
  const rows = await list({ subject });
  for (const r of rows) await data.remove('chapter', r.id);
  return { removed: rows.length };
}

export async function seedSubjectChapters(subject = 'math') {
  await me();
  if (subject === 'math') return seedMath();
  const conf = SUBJECT_SEEDS[subject];
  if (!conf) return { created: 0, skipped: true, count: 0 };
  const existing = await list({ subject });
  const lines = [];
  for (const [volume, chapters] of conf.volumes) {
    for (const [chapter, sections] of chapters) {
      for (const section of sections) lines.push(`${conf.textbook} | ${volume} | ${chapter} | ${section}`);
    }
  }
  const r = await saveMany(lines, subject);
  return { ...r, skipped: r.created === 0, count: r.created };
}

export async function seedMath() {
  await me();
  const existing = await list({ subject: 'math' });
  const lines = [];
  for (const [volume, chapters] of SEED) {
    for (const [chapter, sections] of chapters) {
      for (const section of sections) lines.push(`${volume} | ${chapter} | ${section}`);
    }
  }
  const r = await saveMany(lines, 'math');
  return { ...r, skipped: r.created === 0, count: existing.length + r.created };
}

/** 其他版本（人教B/北师大/苏教/湘教）：只铺到「章」，节由老师自己补 */
export async function seedMathVersions() {
  await me();
  const existing = await list();
  const seen = new Set(existing.map((r) => r.path ?? pathOf(r)));
  let created = 0;
  let skipped = 0;
  let order = existing.length;
  for (const ver of MATH_VERSION_CHAPTERS) {
    for (const [volume, chapters] of ver.volumes) {
      for (const chapter of chapters) {
        const path = pathOf({ textbook: ver.textbook, volume, chapter, section: '' });
        if (seen.has(path)) { skipped++; continue; }
        await data.put('chapter', {
          textbook: ver.textbook,
          volume,
          chapter,
          section: '',
          path,
          order: order++,
          visibility: 'school',
        });
        seen.add(path);
        created++;
      }
    }
  }
  return { created, skipped, count: (await list()).length };
}

export function describe() {
  return { id: 'chapter', implemented: true };
}
