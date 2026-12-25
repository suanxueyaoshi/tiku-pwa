// 校对页顶部：常用工具直接放出来，不再收进「更多工具」下拉。
export function proofToolbar() {
  return `    <h1 class="h1">校对</h1>
    <p class="lede">一题一屏：左边是切出来的题（点一下就改，采用即留痕、可还原），右边是入库预览。默认<b>风险优先</b>——疑点多的先过；确认后自动下一条。快捷键：<b>J / K</b> 上下题，<b>Ctrl+Enter</b> 确认，<b>F</b> 标疑，<b>O</b> 看原页。</p>

    <div class="row" style="gap:8px;flex-wrap:wrap;margin:0 0 10px;padding:10px 12px;background:#fff;border:1px solid var(--line);border-radius:11px">
      <span class="badge ok">1 导入批次</span><span class="hint">›</span>
      <span class="badge warn">2 逐题校对</span><span class="hint">›</span>
      <span class="badge">3 批次验收</span><span class="hint">›</span>
      <span class="badge">4 入库复用</span><span class="spacer"></span>
      <span class="hint">确认仍按题逐条进行；带原件的题可回看来源，异常不会被批量略过。</span>
    </div>

    <div class="card">
      <div class="row">
        <button class="btn btn-primary" data-bulk>批量快速过</button>
        <button class="btn" data-clear>清理已处理</button>
        <button class="btn" data-wipe>清空待校对</button>
      </div>
      <details class="proof-advanced-tools" style="margin-top:8px">
        <summary>更多工具（低频操作）</summary>
        <div class="row" style="margin-top:8px;flex-wrap:wrap">
          <button class="btn btn-xs" data-batch-answer title="把「1 B」这样的答案一次贴进来">批量填答案</button>
          <button class="btn btn-xs" data-crop-ocr hidden title="切图已经按题切好了，把每题那张图单独送去识别，结果只填这一题。PDF 文字层把公式拆坏时用这个，比整页识别稳">用切图重认</button>
          <button class="btn btn-xs" data-export-feedback title="只导出老师改过的草稿（含原页、OCR 原文、改前改后），不上传">导出错例包</button>
          <button class="btn btn-xs" data-view-toggle title="切换原图优先 / 文字优先">切换原图/文字优先</button>
          <button class="btn btn-xs" data-memory title="看/停用你攒的改法规则，或从错例包重建。只给候选，采用才写草稿">改法记忆</button>
        </div>
      </details>
      <div class="row" style="margin-top:8px">
        <span class="badge" data-stat></span>
        <span class="badge" data-audit></span>
        <span class="badge" data-batch-progress title="按最近导入批次统计草稿状态"></span>
        <button class="btn btn-xs" data-cross-page hidden title="上一页末尾没写完、下一页接着写：合成一道（可撤销）">跨页合并 <span data-cross-count></span></button>
        <button class="btn btn-xs" data-drop-old hidden title="队列里除了最近一次导入，还堆着更早批次没确认的草稿（多半是同一份卷导了两次）。这里只删更早的，不动本批、不动已入库的题">清掉更早导入的 <span data-old-count></span></button>
      </div>
      <div class="row" style="margin-top:8px;gap:6px" data-type-row>
        <span class="hint">题型</span>
        <span class="row" style="gap:6px;flex-wrap:wrap" data-type-stats></span>
      </div>
      <div class="row" style="margin-top:8px;gap:6px;flex-wrap:wrap" data-risk-row>
        <span class="hint">顺序</span>
        <button class="btn btn-xs" data-sort="risk" title="疑点多的排前面，题一道不少">风险优先</button>
        <button class="btn btn-xs" data-sort="paper" title="按原卷题号顺序走">原卷顺序</button>
        <span class="hint" style="margin-left:8px">只看</span>
        <button class="btn btn-xs" data-risk="all">全部</button>
        <button class="btn btn-xs" data-risk="suspect">只看可疑</button>
        <button class="btn btn-xs" data-risk="no-source">缺原页</button>
        <button class="btn btn-xs" data-risk="formula">公式问题</button>
        <button class="btn btn-xs" data-risk="cross-page">跨页题</button>
        <button class="btn btn-xs" data-risk="flagged">已标疑</button>
        <span class="badge" data-risk-count style="margin-left:4px"></span>
        <button class="btn btn-xs" data-next-issue title="跳到当前筛选中的下一道自动检查异常题">下一处异常</button>
      </div>
    </div>
`;
}
