// 题库新首页：检索解析、内容树、常用筛选与页面结构的回归
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';
import {
  parseSmartQuery, looksLikePlan, planToFilters, describeFilters, filterCount,
  parseSaved, addSaved,
} from '../src/modules/bank/query.js';
import {
  buildConceptTree, buildChapterTree, searchTree, flattenTree, togglePick,
  conceptMatch, cartStructure, MAX_CONCEPT_PICKS,
} from '../src/modules/bank/tree.js';

const SRC = (p) => readFileSync(join(process.cwd(), 'src', ...p.split('/')), 'utf8');
const concepts = [
  { id: 'c1', name: '导数' }, { id: 'c2', name: '导数的应用' }, { id: 'c3', name: '集合' },
];

await test('一个搜索框吃五种输入', () => {
  assert.equal(parseSmartQuery('二次函数').intent, 'plain');
  assert.equal(parseSmartQuery('二次函数').keyword, '二次函数');
  assert.equal(parseSmartQuery('#期中').tag, '期中');
  assert.equal(parseSmartQuery('标签：期中').tag, '期中');
  assert.deepEqual(parseSmartQuery('@导数', concepts).conceptIds, ['c1', 'c2']);
  assert.deepEqual(parseSmartQuery('集合', concepts).conceptIds, ['c3']);
  assert.equal(parseSmartQuery('12').questionNo, '12');
  assert.equal(parseSmartQuery('$\\frac{1}{2}$').intent, 'formula');
});

await test('整句需求识别成卷子计划，并映射到筛选条件', () => {
  assert.equal(looksLikePlan('二次函数'), false);
  assert.equal(looksLikePlan('高二数学 导数 20 题 8 选择 4 填空 中等'), true);
  assert.equal(parseSmartQuery('高二数学 导数 20 题 中等').intent, 'plan');
  const f = planToFilters({ subject: 'math', grade: '高二', difficulty: 'hard', conceptIds: ['c1'], breakdown: [{ type: 'choice', count: 8 }, { type: 'fill', count: 4 }] });
  assert.equal(f.grade, '高二');
  assert.equal(f.difficulty, 'hard');
  assert.deepEqual(f.types, ['choice', 'fill']);
  assert.deepEqual(f.conceptIds, ['c1']);
});

await test('筛选 chips 能描述旧字段与新多选，坏数据存不进常用筛选', () => {
  const chips = describeFilters({ keyword: '导数', type: 'choice' }, { types: ['fill'], conceptIds: ['c1'], conceptMode: 'all' }, { concepts: { c1: '导数' }, types: { fill: '填空' } });
  assert.ok(chips.some((c) => c.text.includes('导数')));
  assert.ok(chips.some((c) => c.text.includes('填空')));
  assert.ok(chips.some((c) => c.text.includes('知识点')));
  assert.ok(filterCount({ grade: '高二' }, { types: ['choice'] }) >= 2);
  assert.deepEqual(parseSaved('{坏 json'), []);
  assert.deepEqual(parseSaved('[{"name":"x","q":[]}]'), []);
  const saved = addSaved([], ' 高二导数 ', { grade: '高二' }, { types: ['choice'] });
  assert.equal(saved[0].name, '高二导数');
  assert.deepEqual(saved[0].extras.types, ['choice']);
  assert.equal(addSaved(saved, '高二导数', { grade: '高一' }, {}).length, 1);
});

await test('知识树带题量、父节点累加，搜索不断父链', () => {
  const { roots, byId } = buildConceptTree([
    { id: 'p', name: '函数', parentId: null, subject: 'math' },
    { id: 'c1', name: '导数', parentId: 'p', subject: 'math' },
    { id: 'c2', name: '单调性', parentId: 'p', subject: 'math' },
    { id: 'c3', name: '导数的应用', parentId: 'c1', subject: 'math' },
  ], new Map([['c1', 3], ['c2', 2]]));
  assert.equal(roots.length, 1);
  assert.equal(byId.get('p').count, 5);
  assert.equal(byId.get('c1').leaf, false);
  assert.equal(flattenTree(roots).length, 4);
  const hit = searchTree(roots, '导数');
  assert.equal(hit.length, 1, '父链要保留');
  assert.equal(flattenTree(hit).length, 3, '命中节点及其子孙保留，不相干的兄弟节点收起');
  assert.equal(searchTree(roots, '不存在的点').length, 0);
});

await test('教材章节树按 path 分层；末级才能勾、最多 3 个；交集/并集命中不同', () => {
  const { roots, byId } = buildChapterTree([
    { path: '人教A版 / 必修一 / 第一章 / 集合' },
    { path: '人教A版 / 必修一 / 第一章 / 函数' },
  ]);
  assert.equal(roots[0].name, '人教A版');
  assert.equal(byId.get('人教A版 / 必修一 / 第一章').children.length, 2);
  assert.equal(flattenTree(roots).length, 5);
  assert.equal(togglePick([], '父节点', { leaf: false }).rejected, '请选到最末一级的知识点');
  let ids = [];
  for (let i = 0; i < MAX_CONCEPT_PICKS; i += 1) ids = togglePick(ids, `c${i}`, { leaf: true }).ids;
  assert.equal(ids.length, MAX_CONCEPT_PICKS);
  assert.ok(togglePick(ids, 'c9', { leaf: true }).rejected.includes('最多'));
  assert.equal(togglePick(ids, 'c1', { leaf: true }).ids.length, 2);
  assert.equal(conceptMatch(['c1'], ['c1', 'c2'], 'any'), true);
  assert.equal(conceptMatch(['c1'], ['c1', 'c2'], 'all'), false);
  assert.equal(conceptMatch([], [], 'all'), true);
});

await test('选题篮结构仪表盘：题量 + 题型/难度/科目分布', () => {
  const st = cartStructure([
    { type: 'choice', difficulty: 'easy', subject: 'math' },
    { type: 'choice', difficulty: 'hard', subject: 'math' },
    { type: 'fill', difficulty: 'easy', subject: 'chinese' },
  ]);
  assert.equal(st.total, 3);
  assert.equal(st.byType[0].key, 'choice');
  assert.equal(st.byType[0].count, 2);
  assert.equal(st.byDifficulty.find((x) => x.key === 'easy').count, 2);
  assert.equal(st.bySubject.find((x) => x.key === 'chinese').count, 1);
});

await test('页面结构：新首页接线在，老钩子一个没删', () => {
  const bank = SRC('screens/bank.js');
  for (const s of ['data-bank-finder', 'mountFinder(', 'finder?.extras()', 'finder?.sync(total + cartTotal, cartTotal, total)', 'data-f="conceptSource"', 'data-clear-filters', 'openQuestionCart()', 'refreshQuestionCart()']) {
    assert.ok(bank.includes(s), `bank.js 缺 ${s}`);
  }
  assert.ok(bank.split('\n').length < 880, 'bank.js 不能回退成大文件');
  const toolbar = SRC('screens/bank/toolbar.js');
  for (const s of ['data-scope="all"', 'data-my-dedup', 'data-view', 'data-go-fill',
    'data-menu-toggle="feedback"', 'data-menu-toggle="dedup"', 'data-menu-toggle="more"']) {
    assert.ok(toolbar.includes(s), `toolbar.js 缺 ${s}`);
  }
  // 2026-11-15 工具栏去重：折叠壳、导入下拉、更多里三项重复入口、新建按钮都搬走。
  // 只看真正渲染的 HTML（注释里提到这些名字是交接说明，不算残留控件）。
  const toolbarHtml = toolbar.split('export function bankToolbar')[1] ?? '';
  for (const s of ['bank-maintain', 'data-menu-toggle="import"', 'data-card-tool', 'data-excel-import',
    'data-chapter-manage', 'data-knowledge', 'data-concept-find', 'data-new']) {
    assert.ok(!toolbarHtml.includes(s), `toolbar.js 不该再有 ${s}`);
  }
  assert.ok(!toolbar.includes('data-f="keyword"'), '搜索框应该只剩新首页那一个');
  const css = SRC('ui/app.css').replace(/\r\n/g, '\n');
  for (const s of ['.bank-finder ', '.bank-tree ', '.qcart-stats ']) assert.ok(css.includes(s), `css 缺 ${s}`);
  // 2026-11-15 改版后的结构：找题条在题目列表之前但默认收起（首屏仍是题目），
  // 点「展开找题」就地展开成左目录 / 右结果两栏，不再跳到页尾。
  const listAt = bank.indexOf('data-list');
  assert.ok(listAt > 0, '题目列表容器还在');
  assert.ok(bank.indexOf('data-bank-work') < listAt, '两栏工作区要包住找题条与题目列表');
  assert.ok(bank.indexOf('data-bank-finder') < listAt, '找题条在列表之前，默认收起只占一条');
  assert.ok(bank.indexOf('data-bank-status') < listAt, '状态条（共 N 题 + chips）要紧贴题目列表上方');
  assert.ok(bank.indexOf('data-advanced') < listAt, '更多筛选抽屉要在结果区、不在页尾');
  assert.ok(bank.indexOf('data-filter-chips-bar') > listAt, '老筛选条钩子保留但隐藏，避免两套 chips');
  assert.ok(!bank.includes('data-finder-jump'), '不再有「跳到页尾」按钮（改成就地展开）');
  for (const s of ['data-finder-toggle', 'data-finder-way', 'data-bank-work', 'data-bank-status']) {
    assert.ok(SRC('screens/bank/finder.js').includes(s), `finder.js 缺 ${s}`);
  }
  for (const w of ['concept', 'chapter', 'batch', 'search']) {
    assert.ok(SRC('screens/bank/finder.js').includes(`'${w}'`), `四个入口缺 ${w}`);
  }
  assert.ok(css.includes('.bank-work.expanded'), '展开态要有两栏网格');
  assert.ok(css.includes('display: contents'), 'finder 子块要参与外层网格');
  assert.ok(css.includes('@media print { .bank-finder-jump'), '打印时不该带找题工具');
  // 排序与防抖
  assert.ok(SRC('modules/bank/index.js').includes("sort = 'relevance'"), 'bank.list 要支持排序');
  assert.ok(SRC('modules/bank/index.js').includes('search.search({ keyword'), '相关度排序要用现成的 BM25');
  assert.ok(SRC('screens/bank/filters.js').includes('setTimeout(on, 200)'), '搜索框要 200ms 防抖');
  const cart = SRC('ui/question-cart.js');
  assert.ok(cart.includes('cartStructure(') && cart.includes('data-qcart-stats'));
  const list = SRC('modules/bank/index.js');
  for (const s of ['conceptMode', 'questionNo', 'inList(r.type, types)']) assert.ok(list.includes(s), `list() 缺 ${s}`);
  // 就地化：题库「去组卷页就地出卷」把原话带到组卷页（新键），不再绕去 AI 助理。
  assert.ok(SRC('screens/bank/finder.js').includes('tiku.compose.pending'), '题库要把出卷原话带到组卷页');
  assert.ok(SRC('screens/compose.js').includes('tiku.compose.pending'), '组卷页要接住出卷原话');
});

await test('就地两栏（2026-11-15 方案一轻量版）：不盖左侧导航 + 左树 sticky 通天 + 左栏宽度克制', () => {
  const css = SRC('ui/app.css').replace(/\r\n/g, '\n');
  const finder = SRC('screens/bank/finder.js');
  // 回归重点：展开态不能 fixed 铺满视口，否则最左边整排导航按钮会被盖住
  const at0 = css.indexOf('.bank-work.expanded {');
  const work = css.slice(at0, at0 + 320);
  assert.ok(at0 > 0 && !work.includes('position: fixed') && !work.includes('inset:'), '展开态不能 fixed 全屏（会盖住左侧导航按钮）');
  assert.ok(work.includes('grid-template-rows: auto 1fr'), '两行骨架：四入口 / 左右两栏（找题条已撤掉）');
  assert.ok(work.includes('grid-template-columns: 240px minmax(0, 1fr)'), '左栏收窄到 240px（2026-11-18：原 280px 显得过宽）');
  assert.ok(css.includes('.bank-work.expanded .bank-finder-tree {\n  grid-row: 2; grid-column: 1;\n  position: sticky; top: 0;'), '左树 sticky 跟着滚');
  assert.ok(css.includes('height: calc(100dvh - var(--top-h) - 2 * var(--sp-5))'), '左树撑满一屏，空白从结构上消失');
  assert.ok(css.includes('.bank-work.expanded .bank-tree-scroll'), '树滚动区在展开态要吃满左栏高度');
  assert.ok(css.includes('.bank-work.expanded .bank-status'), '状态条要吸顶');
  // 2026-11-18：左栏底部选题篮小卡删掉（与顶栏全局入口重复），树吃满整栏
  assert.ok(!css.includes('.bank-finder-basket {'), '左栏选题篮小卡样式要删干净');
  assert.ok(!finder.includes('data-finder-basket'), '左栏选题篮小卡 HTML 要删干净');
  assert.ok(!finder.includes('paintBasket'), '选题篮小卡的刷新函数要删干净');
  assert.ok(css.includes('max-width: 360px'), '窄屏单栏时找题面板要有宽度上限，不撑满整行');
  // 选题篮功能本身仍在：顶栏全局入口 + 组卷链路，不能跟着小卡一起丢
  assert.ok(SRC('screens/bank.js').includes('data-cart-open'), '题库页「查看选题篮」按钮仍在');
  assert.ok(SRC('modules/shell/index.js').includes('qcart'), '顶栏全局选题篮入口仍在');
  assert.ok(SRC('modules/compose/index.js').includes('bank.cartQuestions()'), '组卷仍从选题篮取题');
  // 题库的 900px 媒体块是文件里最后一个，取末块看回退规则
  const at = css.lastIndexOf('@media (max-width: 900px)');
  const narrow = css.slice(at, at + 1800);
  assert.ok(narrow.includes('.bank-work.expanded'), '窄屏要退回单栏');
  assert.ok(narrow.includes('position: static'), '窄屏取消 sticky 通天');
  // 轻量版：去掉全屏模式的仪式感（提示条 + 全局 ESC 监听），收起按钮仍在
  assert.ok(!finder.includes('data-finder-workbench-hint'), '不要「ESC 退出」提示条');
  assert.ok(!finder.includes("document.addEventListener('keydown', onKey)"), '不注册全局 ESC 监听');
  assert.ok(finder.includes('work.classList.toggle('), '展开/收起只切 class，不进出全屏');
});

await test('找题区瘦身 + 工具条融合（2026-11-16）：删两行灰字/空蓝条、两张卡合一、入口行压扁', () => {
  const bank = SRC('screens/bank.js');
  const toolbar = SRC('screens/bank/toolbar.js');
  const css = SRC('ui/app.css').replace(/\r\n/g, '\n');
  const finder = SRC('screens/bank/finder.js');
  // ① 两行灰字说明整行删掉
  assert.ok(!bank.includes('先说这次按什么找'), '顶部那行灰色说明文字要删掉');
  assert.ok(!toolbar.includes('这里只显示'), '工具栏卡片里的说明文字要删掉');
  assert.ok(bank.includes('data-bank-work'), '删文案不能把找题区一起删了');
  // ② 蓝色虚线空条：hidden 要真的生效，且不再用品牌蓝描边 / 蓝底
  assert.ok(css.includes('.bank-finder-plan[hidden] { display: none; }'), '空计划条的 hidden 要真隐藏');
  const planAt = css.indexOf('.bank-finder-plan {');
  const planRule = css.slice(planAt, css.indexOf('/* 四个入口', planAt));
  assert.ok(!planRule.includes('var(--brand)') && !planRule.includes('var(--brand-soft)'), '计划条不再有蓝色虚线/蓝底');
  assert.ok(finder.includes('data-finder-plan'), '功能保留：整句出卷需求时仍给「按条件筛选 / 去组卷页就地出卷」');
  // ③ 工具条与找题区融合成一张连续的卡：外壳由 toolbar.js 开、bank.js 闭合，中间一条细线
  assert.ok(toolbar.includes('class="card bank-shell"'), '工具条不再自带独立卡片，改开融合外壳');
  assert.ok(toolbar.includes('class="bank-fusion-sep"'), '工具条与找题区之间留一条分隔线');
  assert.ok(bank.includes('class="bank-work" data-bank-work'), '找题区去掉自己的 card 壳，进同一张卡');
  assert.ok(css.includes('.bank-shell {'), '外壳卡样式要在');
  assert.ok(css.includes('.bank-fusion-sep {'), '细分隔线样式要在');
  assert.ok(css.includes('.bank-work { display: block; padding: 0; }'), '找题区不再自带卡片内边距');
  // ④ 四个入口压扁：图标与标题同行、说明一行，上下左右都收紧
  assert.ok(css.includes('.tabs4 { display: flex; gap: 6px; flex-wrap: wrap; margin: 2px 0 4px;'), '入口行上下间距收紧');
  assert.ok(css.includes('padding: 5px 9px;'), '入口按钮上下左右 padding 收窄');
  assert.ok(css.includes('min-width: 118px;'), '入口按钮最小宽度收窄');
  assert.ok(css.includes('flex: 0 1 auto; min-width: 118px;'), '2026-11-18：入口按钮按内容宽度、不再平分撑满整行');
  assert.ok(css.includes('.tab4 .ic { display: inline;'), '图标与标题同一行，按钮不再三行撑高');
  assert.ok(css.includes('grid-template-rows: auto 1fr; gap: 8px;'), '展开态两栏间距同步收紧');
  // 2026-11-16 再收紧：左上角「展开找题 / 清空」撤掉，挪进状态条「更多筛选」前；灰字提示删掉
  assert.ok(!finder.includes('class="bank-finder-top"'), '左上角那条独立找题条整条撤掉');
  assert.ok(!css.includes('.bank-finder-top {'), '空掉的找题条样式也删掉');
  assert.ok(!finder.includes('还没圈条件'), '「还没圈条件…」那行灰字要删掉');
  const statusBody = finder.slice(finder.indexOf('function paintStatus()'), finder.indexOf('function extras()'));
  assert.ok(statusBody.includes('data-finder-toggle') && statusBody.includes('data-finder-clear-all'), '两个按钮挪进状态条');
  assert.ok(statusBody.indexOf('data-finder-toggle') < statusBody.indexOf('data-finder-more'), '排在「更多筛选」前面');
  assert.ok(finder.includes("el.addEventListener('click'"), '按钮被状态条重绘，事件委托要挂在常驻 el 上');
  assert.ok(finder.includes("const btn = el.querySelector('[data-finder-toggle]')"), 'setExpanded 要从状态条里找按钮');
});

await test('左目录跟随顶部科目（2026-11-16）：语文/英语的考点与教材能显示', () => {
  const bank = SRC('screens/bank.js');
  const finder = SRC('screens/bank/finder.js');
  // 左树按当前科目拉数据，「全部科目」才不过滤——和 bank.list 的 subject 口径一致
  assert.ok(/import \{[^}]*ALL_SUBJECTS[^}]*\} from '\.\.\/\.\.\/modules\/subject\/index\.js'/.test(finder), '要认识「全部科目」哨兵值');
  assert.ok(finder.includes('const subject = state.subject === ALL_SUBJECTS ? null : state.subject;'), '左树取当前科目');
  assert.ok(finder.includes('concept.list(subject ? { subject } : {})'), '知识点按科目拉');
  assert.ok(finder.includes('chapter.list(subject ? { subject } : {})'), '教材按科目拉');
  // 切科目时清掉跨科考点/章节并重画左树，否则残留数学考点 → 语文下 0 题
  assert.ok(finder.includes('setSubject() {'), 'finder 要有换科目的出口');
  assert.ok(finder.includes('store.picked = [];') && finder.includes("state.q.chapterPath = '';"), '换科目清掉旧考点/章节');
  const at = bank.indexOf('[data-subject]');
  const handler = bank.slice(at, at + 420);
  assert.ok(handler.includes('finder?.setSubject?.()'), '顶部科目按钮要通知 finder 重画左树');
});

await test('工具条常驻按钮只绑一次（2026-11-16：收藏 / 范围点了没反应的修复）', () => {
  const src = SRC('screens/bank.js');
  assert.ok(src.includes('let wiredPersistent = false;'), '要有「只绑一次」的守卫标记');
  assert.ok(src.indexOf('let wiredPersistent') < src.indexOf('async function refresh()'), '守卫变量要在 refresh 之前声明');
  const guardAt = src.indexOf('if (!wiredPersistent) {');
  assert.ok(guardAt > 0, '常驻按钮的事件绑定必须放在守卫里');
  const guard = src.slice(guardAt, src.indexOf('wireBatch(', guardAt));
  assert.ok(guard.includes('wireOnlyTabs({ el, state, refresh })'), '收藏 / 最近只在守卫里绑一次');
  assert.ok(guard.includes("el.querySelectorAll('[data-scope]').forEach((b)"), '全部 / 我的题目 / 公共题库只在守卫里绑一次');
  assert.ok(guard.includes('data-cart-open'), '查看选题篮也只绑一次');
  assert.equal((src.match(/wireOnlyTabs\(\{ el, state, refresh \}\)/g) ?? []).length, 1, 'wireOnlyTabs 调用只能有一处');
  assert.ok(guard.includes("el.querySelectorAll('[data-scope]').forEach((x) => x.setAttribute('aria-pressed'"), '点范围按钮后要同步高亮，不能靠重复绑定刷新');
});

await test('方案A 分科目显示（2026-11-16）：科目按钮带题量 + 混排学科角标', () => {
  const toolbar = SRC('screens/bank/toolbar.js');
  const bank = SRC('screens/bank.js');
  const views = SRC('screens/bank/views.js');
  const cards = SRC('screens/bank/cards.js');
  const bankMod = SRC('modules/bank/index.js');
  const css = SRC('ui/app.css').replace(/\r\n/g, '\n');
  // ① 科目按钮带题量：统计复用列表过滤口径，异步回填、防连点竞态
  assert.ok(toolbar.includes('data-subject-count="${x.id}"'), '科目按钮要有题量占位');
  assert.ok(bankMod.includes('export async function subjectCounts('), '题量统计要复用同一套过滤口径');
  assert.ok(bankMod.includes("list({ ...q, subject: ALL_SUBJECTS, sort: '', limit: 100000, offset: 0 })"), '统计要覆盖全部科目且不额外排序');
  assert.ok(bank.includes('paintSubjectCounts(q);'), '刷新列表时回填科目题量');
  assert.ok(bank.includes('let countSeq = 0;'), '快速连点只认最后一次统计结果');
  // ② 混排学科角标：只在全部科目时显示，未分类带原判定值
  assert.ok(views.includes('export function subjectTagHtml('), '共享的学科角标渲染');
  assert.ok(views.includes('subjectLabel(q?.subject, q?.subjectRaw)'), '未分类要带原判定值，不冒充一门课');
  assert.ok(bank.includes('subjectTagHtml(r, state.subject === ALL_SUBJECTS)'), '表格只在全部科目混排时显示角标');
  assert.ok(cards.includes('showSubject = false') && cards.includes('subjectTagHtml(r, showSubject)'), '卡片视图同样支持角标');
  assert.ok(!bank.includes('subjectLabel(r.subject, r.subjectRaw)'), '题型列下的科目灰字已被角标替换，不重复显示');
  // ③ 四色 + 题量徽标样式
  for (const s of ['math', 'chinese', 'english', 'unclassified']) {
    assert.ok(css.includes(`.subj-tag.subj-${s}`), `${s} 角标要有配色`);
  }
  assert.ok(css.includes('.subj-count'), '题量徽标要有样式');
});
