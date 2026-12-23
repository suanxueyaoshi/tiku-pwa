// 题库找题区改版（2026-11-15）行为级回归
// 覆盖：四个入口的查询映射、默认收起、就地展开、状态条、排序、防抖、空结果台阶。
// 不改 bank.list 语义，只验证「界面操作 → 查询条件」这条链路与静态契约。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from './lib/harness.mjs';
import { describeFilters, filterCount } from '../src/modules/bank/query.js';

const SRC = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n?/g, '\n');
const finder = SRC('src/screens/bank/finder.js');
const bank = SRC('src/screens/bank.js');
const css = SRC('src/ui/app.css');
const listMod = SRC('src/modules/bank/index.js');
const filters = SRC('src/screens/bank/filters.js');

console.log('\n题库找题区改版回归\n');

/* ---------------- ① 四个入口都是真数据 ---------------- */

await test('四个入口都有对应的真实数据来源，不是空壳', () => {
  assert.ok(finder.includes("id: 'concept'") && finder.includes('buildConceptTree'), '按考点找 → 知识树');
  assert.ok(finder.includes("id: 'chapter'") && finder.includes('buildChapterTree'), '按进度找 → 教材章节树');
  assert.ok(finder.includes("id: 'batch'") && finder.includes('bank.recentBatches()'), '按卷子找 → 真实导入批次');
  assert.ok(finder.includes("id: 'search'") && finder.includes('data-finder-only'), '直接搜 → 我常找的 / 收藏 / 最近');
  // 2026-11-15 晚：顶部常驻搜索框和「直接搜」入口名义重复，搜索框收进直接搜面板
  const topBar = finder.slice(finder.indexOf('bank-finder-top'), finder.indexOf('data-finder-ways'));
  assert.ok(!topBar.includes('data-f="keyword"'), '顶部窄条不该再有常驻搜索框');
  assert.ok(finder.includes('data-finder-searchbox hidden'), '搜索框默认藏在直接搜面板里');
  assert.ok(finder.includes("searchBox.hidden = store.way !== 'search'"), '只在「直接搜」时露出搜索框');
  assert.ok(finder.includes("way: state.q.keyword ? 'search' : 'concept'"), '带着关键词回来时自动落到直接搜');
});

await test('按卷子找：点批次会写 state.q.batchId 并回到第一页', () => {
  assert.ok(finder.includes('data-finder-batch'), '批次按钮要有');
  assert.ok(finder.includes('state.q.batchId = state.q.batchId === id'), '再点一次应取消');
  assert.ok(finder.includes('state.page = 0'), '换条件要回第一页');
});

await test('「任一个 / 同时考这几个」替代「并集 / 交集」，语义仍是 any / all', () => {
  assert.ok(finder.includes('任一个') && finder.includes('同时考这几个'));
  assert.ok(!finder.includes('>并集<') && !finder.includes('>交集<'), '界面不该再出现工程术语');
  assert.ok(finder.includes("store.mode = btn.dataset.finderMode === 'all' ? 'all' : 'any'"));
  assert.ok(finder.includes('conceptMode: store.mode'), '仍写进 conceptMode 给 bank.list');
});

/* ---------------- ② 桌面默认展开 / 窄屏收起 / 就地展开 ---------------- */

await test('桌面默认展开：左筛选常驻，窄屏仍收起，手动选择优先', () => {
  assert.ok(finder.includes("saved === '1'"), '显式打开要生效');
  assert.ok(finder.includes("saved === '0'"), '显式收起要生效');
  assert.ok(finder.includes("(min-width: 1100px)"), '桌面默认展开');
  assert.ok(finder.includes('setExpanded(store.expanded, { persist: false })'), '首次渲染不写回');
  assert.ok(css.includes('.bank-work.expanded'), '展开态样式');
  // 2026-11-15 方案一轻量版（就地两栏，不 fixed 全屏盖侧栏）：左树 sticky 通天 + flex 纵向撑满；收起态仍隐藏
  const treeAt = css.indexOf('.bank-work.expanded .bank-finder-tree {');
  const treeRule = css.slice(treeAt, css.indexOf('.bank-work.expanded .bank-finder-top {'));
  assert.ok(treeAt > 0 && /display: flex; flex-direction: column;/.test(treeRule) && /position: sticky; top: 0;/.test(treeRule),
    '展开态左树显示、纵向撑满且 sticky 通天');
  assert.ok(css.includes('.bank-finder-tree {\n  display: none;'), '收起态左树仍隐藏');
  assert.ok(finder.includes('setExpanded(true)'), '点任一入口自动展开');
});

await test('不再跳到页尾：没有 scrollIntoView 的跳转，改成就地展开', () => {
  assert.ok(!bank.includes('data-finder-jump'), '跳转按钮删了');
  assert.ok(!bank.includes("[data-finder-section]')?.scrollIntoView"), '不再滚动到检索区');
  // 空结果台阶里允许就地聚焦搜索框（同一屏），但不再有「跳页尾 → 聚焦」的成对逻辑
  assert.ok(!bank.includes('检索区已移到页面最下边'), '旧的页尾跳转注释也要清掉');
  assert.ok(finder.includes('work.classList.toggle('), '用 class 切换就地展开');
});

/* ---------------- ③ 状态条与 chips ---------------- */

await test('「共 N 题」和可删除 chips 贴在题目列表上方', () => {
  const statusAt = bank.indexOf('data-bank-status');
  const listAt = bank.indexOf('data-list');
  assert.ok(statusAt > 0 && listAt > statusAt, '状态条要在列表前');
  assert.ok(finder.includes('bank-status-count') && finder.includes('共 ${state.lastTotal'), '显示本次结果数');
  assert.ok(finder.includes('data-finder-chip'), 'chip 可点掉');
  assert.ok(finder.includes('describeFilters(state.q, extras(), names())'), '统一用 describeFilters 文案');
});

await test('条件数不再冒充结果数', () => {
  assert.ok(finder.includes('已设 ${n} 个条件'), '「更多筛选」上的数字明确说清是条件个数');
  const chips = describeFilters({ keyword: '导数', type: 'choice' }, { types: ['fill'] }, { types: { fill: '填空' } });
  assert.ok(chips.length >= 2);
  assert.equal(filterCount({ grade: '高二' }, { types: ['choice'] }), 2);
});

await test('只留题型、难度常驻；盘库字段收进「更多筛选」', () => {
  assert.ok(finder.includes("label: '题型'") && finder.includes("label: '难度'"));
  assert.ok(!finder.includes("label: '来源'"), '来源不再占常驻位（仍在更多筛选里）');
  assert.ok(bank.includes('data-advanced hidden'), '更多筛选默认收起');
  for (const s of ['data-f="conceptSource"', 'data-f="batchId"', 'data-f-retired']) {
    assert.ok(bank.includes(s), `盘库字段 ${s} 应保留在更多筛选里`);
  }
});

/* ---------------- ④ 排序 / 防抖 / 空态 ---------------- */

await test('相关度排序接上现成 BM25，且过滤语义不被绕过', () => {
  assert.ok(listMod.includes("sort = 'relevance'"), 'bank.list 支持排序');
  assert.ok(listMod.includes('search.search({ keyword, filters: q, limit: 100000 })'), '复用 BM25');
  assert.ok(listMod.includes('const rank = new Map()'), '用名次表排，而不是替换候选集');
  assert.ok(listMod.includes('out = [...out].sort'), '在所有 AND 过滤之后才排');
  assert.ok(listMod.includes("sort === 'latest'") && listMod.includes("sort === 'no'"), '最新 / 题号两个开关');
  assert.ok(finder.includes('data-finder-sort="relevance"'), '界面有可见排序开关');
});

await test('搜索框 200ms 防抖，下拉仍即时', () => {
  assert.ok(filters.includes("inp.dataset.f === 'keyword'"));
  assert.ok(filters.includes('setTimeout(on, 200)'));
  assert.ok(filters.includes('clearTimeout(timer)'));
});

await test('空结果给台阶，不是一句「没有题目」', () => {
  assert.ok(bank.includes('bank-empty-help'));
  assert.ok(bank.includes('data-empty-clear') && bank.includes('data-empty-expand'));
  assert.ok(css.includes('.bank-empty-help'));
});

await test('点「直接搜」自动聚焦搜索框，切换入口不清掉已选条件', () => {
  const wayHandler = finder.slice(finder.indexOf("hasAttribute('data-finder-way')"), finder.indexOf("hasAttribute('data-finder-mode')"));
  assert.ok(wayHandler.includes('setExpanded(true)'), '点入口就地展开');
  assert.ok(wayHandler.includes("store.way === 'search'") && wayHandler.includes('searchInput?.focus('), '点直接搜自动把光标送进搜索框');
  for (const bad of ['store.picked = []', 'store.chapter = ', 'state.q.chapterPath', 'state.q.batchId']) {
    assert.ok(!wayHandler.includes(bad), `切入口不该偷偷清掉 ${bad}；关键词 + 考点可叠加，chips 上单独去掉`);
  }
  assert.ok(bank.includes('data-finder-way="search"') && bank.includes('data-empty-expand'), '空结果台阶把人带到直接搜');
});

await test('搜索框全局唯一，且长句不再被直接吞掉', () => {
  assert.ok(!SRC('src/screens/bank/toolbar.js').includes('data-f="keyword"'), 'toolbar 不能有第二个');
  assert.ok((finder.match(/data-f="keyword"/g) ?? []).length === 1, 'finder 里也只能有一个');
  assert.ok(finder.includes('已经先按关键词搜了'), '整句需求先按关键词搜，再提示可转条件');
});

await test('老钩子一个没删（filters.js / batches / 选题篮仍接得上）', () => {
  for (const s of ['data-clear-filters', 'data-filter-chips-bar', 'data-filter-chips',
    'data-chapter-select', 'data-batch-select', 'data-concept-select',
    'data-batches', 'data-cart-open', 'data-pager', 'data-editor']) {
    assert.ok(bank.includes(s), `bank.js 缺 ${s}`);
  }
  assert.ok(bank.split('\n').length < 880, 'bank.js 不能回退成大文件');
});
