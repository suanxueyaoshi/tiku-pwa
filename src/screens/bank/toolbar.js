import { subjectOptions } from '../../modules/subject/index.js';

// 2026-11-15 整理（用户要求）：
//   ① 「导入 ▾」整组删掉 —— 录题页本身就是文件导入，另有「表格 / 题卡」和 Excel，属于重复入口
//   ② 补答案 / 反馈 / 查重 从折叠里释放出来，直接平铺
//   ③ 「更多 ▾」里的教材章节 / 知识树 / 按知识点找删掉（前两者侧栏已有，后者新找题区「按考点找」已有）
//   ④ 去掉 <details class="bank-maintain"> 折叠壳，里面剩下的都拿出来
//   ⑤ 「＋ 新建题目」搬去录题页「其他导入方式」（见 question-editor.js），这里不再放入口
export function bankToolbar(s, state) {
  return `    <h1 class="h1">题库</h1>
    <div class="card bank-shell">
      <!-- 2026-11-16：工具条与下方找题区同属这一张卡，中间只留一条细分隔线（见 .bank-fusion-sep） -->
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <div class="row" style="gap:4px">
          <button class="btn btn-xs" data-scope="all" aria-pressed="true">全部</button>
          <button class="btn btn-xs" data-scope="mine" aria-pressed="false">我的题目</button>
          <button class="btn btn-xs" data-scope="shared" aria-pressed="false" title="别的老师共享出来的题">公共题库</button>
          <button class="btn btn-xs" data-scope="real" aria-pressed="false" title="只筛出真题（标了春/夏考，或来源写真题/卷别）；这是题库里的一个筛选视图，不是另一个库">真题</button>
          <button class="btn btn-xs btn-primary" data-open-archive title="整卷录入的卷子，按高考卷式 A3 标准版归档查看（四页同屏，可导出 / 打印 A3、A4）">试卷归档</button>
        </div>
        <div class="row" style="gap:4px">${subjectOptions({ includeAll: true, includeUnclassified: true }).map((x) => `<button class="btn btn-xs ${state.subject === x.id ? 'btn-primary' : ''}" data-subject="${x.id}">${x.name}<span class="subj-count" data-subject-count="${x.id}"></span></button>`).join('')}</div>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-go-fill>补答案</button>
        <div style="position:relative">
          <button class="btn btn-xs" data-menu-toggle="feedback">反馈 ▾</button>
          <div data-menu-panel="feedback" hidden style="position:absolute;left:0;top:34px;z-index:20;background:#fff;border:1px solid var(--line);border-radius:10px;padding:6px;min-width:190px;box-shadow:0 10px 30px rgba(0,0,0,.12)">
            <button class="btn" data-my-feedback style="width:100%;justify-content:flex-start">我的题目反馈 <span data-my-feedback-count class="badge" hidden></span></button>
            ${s.role === 'admin' ? '<button class="btn" data-feedback-box style="width:100%;justify-content:flex-start">待处理反馈 <span data-feedback-count class="badge" hidden></span></button>' : ''}
          </div>
        </div>
        <div style="position:relative">
          <button class="btn btn-xs" data-menu-toggle="dedup">查重 ▾</button>
          <div data-menu-panel="dedup" hidden style="position:absolute;left:0;top:34px;z-index:20;background:#fff;border:1px solid var(--line);border-radius:10px;padding:6px;min-width:160px;box-shadow:0 10px 30px rgba(0,0,0,.12)">
            <button class="btn" data-my-dedup style="width:100%;justify-content:flex-start">我的题目查重</button>
            <button class="btn" data-public-dedup style="width:100%;justify-content:flex-start">公共题库去重</button>
          </div>
        </div>
        <div style="position:relative">
          <button class="btn btn-xs" data-menu-toggle="more">更多 ▾</button>
          <div data-menu-panel="more" hidden style="position:absolute;right:0;top:34px;z-index:20;background:#fff;border:1px solid var(--line);border-radius:10px;padding:6px;min-width:190px;box-shadow:0 10px 30px rgba(0,0,0,.12)">
            <button class="btn" data-autotag-fast style="width:100%;justify-content:flex-start">自动标一遍</button>
            <button class="btn" data-tag-review style="width:100%;justify-content:flex-start">知识点核对</button>
            <button class="btn" data-real-lab style="width:100%;justify-content:flex-start">真题教研台（规律 · 出模拟题）</button>
          </div>
        </div>
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:8px">
        <button class="btn btn-xs" data-only="fav" aria-pressed="false">收藏</button>
        <button class="btn btn-xs" data-only="recent" aria-pressed="false">最近</button>
        <span class="spacer"></span>
        <select data-view title="表格/卡片" style="padding:7px 9px;border:1px solid var(--line);border-radius:9px;font:inherit;background:#fff">
          <option value="table" ${state.view === 'table' ? 'selected' : ''}>表格</option>
          <option value="card" ${state.view === 'card' ? 'selected' : ''}>卡片</option>
        </select>
      </div>
      <div class="bank-fusion-sep"></div>
`;
}
