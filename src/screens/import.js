// 导入：粘贴试卷文本 → 本地规则切题 → 生成草稿（进校对队列）
import * as importer from '../modules/importer/index.js';
import { toastError } from '../ui/action.js';
import * as proof from '../modules/proof/index.js';
import * as auth from '../modules/auth/index.js';
import * as data from '../modules/data/index.js';
import { parseAnswerText, pairsFromRows, matchAnswers } from '../modules/importer/answers.js';
import { qualityLabel, collectSplitStats } from '../modules/importer/quality.js';
import { subjectOptions, subjectName } from '../modules/subject/index.js';
import { parseCsv, parseXlsx } from '../modules/importer/xlsx.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { mountBatchImport } from './import/batch.js';
import { openAnswerFix } from './import/answer-fix.js';
import { answerDataFromPdf, answerDataFromImage, answerPairsFromPdf, answerPairsFromImage } from './import/answers-ui.js';
import { qualityReportHtml } from './import/quality-card.js';
import { probePdfMode } from '../modules/importer/pdf-mode.js';
import { diagnoseInput } from '../modules/importer/diagnose.js';
import { resolvePdfStrategy } from '../modules/importer/pdf-strategy.js';
import { createQuestionEditor, newQuestion } from './bank/question-editor.js';
import { loadChapters } from './bank/chapter-wire.js';
import { importAiHtml, bindImportAi } from './import/import-ai.js';
export { answerDataFromPdf, answerDataFromImage, answerPairsFromPdf, answerPairsFromImage };

export const meta = { id: 'import', title: '录题', group: '备课', badge: '文件/拍照/表格' };

const SUBJECT_DESC = {
  math: '选择 / 填空 / 解答',
  chinese: '语文专用切题：阅读材料组 / 文言文译文 / 古诗 / 默写 / 作文例文，自动建材料组',
  english: '英语专用切题：阅读理解（多篇章材料组）/ 完形·七选五 / 补全对话·短文填空（共享材料）/ 书面表达',
};

// 学科选择：默认「自动判定」而不是数学。以前硬编码 math，英语/语文卷只要没手动点
// 就会被静默存成数学题（老师点过英语但切页/重绘后又丢了选择，也会退回 math）。
// 选择记在 localStorage，页面重绘、切页、刷新都保持。
const SUBJECT_KEY = 'tiku.import.subject';
const SUBJECT_IDS_UI = [...subjectOptions().map((x) => x.id), 'auto'];
function readSubject() {
  try {
    const v = localStorage.getItem(SUBJECT_KEY);
    return SUBJECT_IDS_UI.includes(v) ? v : 'auto';
  } catch { return 'auto'; }
}
function saveSubject(v) {
  try { localStorage.setItem(SUBJECT_KEY, v); } catch { /* 隐私模式下不记也能用 */ }
}
function subjectLabelOf(v) {
  return v === 'auto' ? '自动判定（按整卷内容）' : subjectName(v);
}

// 录入入口点击埋点：纯本地 localStorage，不联网、不上传。
// 目的是一个月后能回答"老师到底用哪些入口、哪些没人用"，好决定保留/收起哪些。
const ENTRY_COUNT_KEY = 'tiku.import.entryCount';
const ENTRY_IDS = ['file', 'paste', 'camera', 'batch', 'table', 'answer', 'new', 'ai', 'json'];
function countEntry(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(ENTRY_COUNT_KEY) || '{}');
    const data = {};
    for (const k of ENTRY_IDS) data[k] = Number(raw[k]) || 0;
    if (!(id in data)) return data;
    data[id] += 1;
    data._first = raw._first || Date.now();
    data._last = Date.now();
    localStorage.setItem(ENTRY_COUNT_KEY, JSON.stringify(data));
    return data;
  } catch { return null; }
}
function readEntryCount() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENTRY_COUNT_KEY) || '{}');
    const data = {};
    for (const k of ENTRY_IDS) data[k] = Number(raw[k]) || 0;
    data._first = raw._first || 0;
    data._last = raw._last || 0;
    return data;
  } catch { return Object.fromEntries(ENTRY_IDS.map((k) => [k, 0])); }
}



const SAMPLE = `一、选择题
1. 已知集合 A={x | |x+1|>2}，B={x | x²-2x-8≤0}，则 A∩B＝
A. [-2,1]
B. (1,4]
C. [-1,2)
D. (2,4]
答案：B
解析：由 |x+1|>2 得 x<-3 或 x>1，再与 B 求交。

2. 函数 f(x)=x³-3x 的单调递增区间是
A. (-∞,-1)
B. (-1,1)
C. (1,+∞)
D. (-∞,-1) 与 (1,+∞)
答案：D

二、填空题
3. 已知 sinα=3/5，且 α 为第三象限角，则 cos(π+α)=____。
答案：4/5

4. 从 7 人中选 2 人，至少 1 名女生的选法有____种。
答案：15`;

export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  const initialSubject = readSubject();
  el.innerHTML = `
    <h1 class="h1">题目录入</h1>

    <!-- P1-2 入口收敛：主界面只留四个，其余收进「更多方式」 -->
    <div class="intake-entries" data-intake-entries>
      <button class="entry-card" data-entry="upload" title="Word / PDF / MD / 图片，拖进来或点选择">
        <span class="entry-ico">↑</span><b>上传试卷</b>
        <span class="entry-sub">Word / PDF / MD / 图片</span>
      </button>
      <button class="entry-card" data-entry="card" title="JSON 题卡 / Excel 表格">
        <span class="entry-ico">▤</span><b>已有题卡</b>
        <span class="entry-sub">JSON / Excel</span>
      </button>
      <button class="entry-card" data-entry="answer" title="只有答案文件，补到已录入的题上">
        <span class="entry-ico">✓</span><b>只补答案</b>
        <span class="entry-sub">给已录入的题配对答案</span>
      </button>
      <button class="entry-card" data-entry="new" title="一题一题手动建">
        <span class="entry-ico">＋</span><b>手动新建</b>
        <span class="entry-sub">没有现成文件就用这个</span>
      </button>
    </div>
    <p class="intake-fee-note">本机解析（Word / 文字层 PDF / MD / JSON）不花钱；整页 OCR 按页计费。<b>不点「开始识别」不会花钱。</b> 拍照、批量、粘贴文字都在「更多方式」里。</p>

    <div class="wb-head">
      <label>学科</label>
      <div class="seg" data-import-subject-cards>
        ${subjectOptions().map((x) => `<button class="seg-btn" data-import-subject-btn="${x.id}" aria-pressed="${x.id === initialSubject ? 'true' : 'false'}" title="${SUBJECT_DESC[x.id] ?? '按内容自动判定'}">${x.name}</button>`).join('')}
        <button class="seg-btn" data-import-subject-btn="auto" aria-pressed="${initialSubject === 'auto' ? 'true' : 'false'}" title="按整卷内容自动判定，判不准会标「未分类」">自动判定</button>
      </div>
      <input type="hidden" data-import-subject value="${initialSubject}">
      <span class="wb-hint" data-subject-current>${esc(subjectLabelOf(initialSubject))}</span>
      <span class="wb-judge" data-subject-judge hidden></span>
    </div>
    <div data-subject-hint hidden class="intake-warn"></div>

    <div class="wb-grid">
      <div class="card wb-cell" data-file-drop style="margin:0">
        <div class="row" style="margin-bottom:10px">
          <h2 style="margin:0">拖试卷进来</h2>
          <span class="badge" data-count>0 题</span>
          <span class="spacer"></span>
        </div>

      <div class="dropzone" data-dropzone role="button" tabindex="0" aria-label="把试卷文件拖到这里，或点「选择文件」">
        <b>把整卷拖到这里</b>
        <span class="hint" style="margin:0">Word / PDF / MD / 图片 · 也可以直接拖到页面任何位置</span>
        <div class="row" style="justify-content:center;gap:8px;margin-top:10px">
          <button class="btn btn-primary" data-pick-file>选择文件</button>
        </div>
      </div>
      <input type="file" accept=".docx,.doc,.pdf,.md,.markdown,.png,.jpg,.jpeg,.webp,.bmp" data-file class="sr-only">
      <input type="file" accept="image/*" capture="environment" data-camera class="sr-only">
      <input type="checkbox" data-pdf-as-image hidden>
      <div data-drop-overlay class="drop-overlay" hidden>
        <div class="drop-overlay-box">
          <b>松手即可导入</b>
          <span>Word / PDF / MD / 图片（也可以只拖到页面任意位置）</span>
        </div>
      </div>

      <details class="intake-help">
        <summary>第一次用？看这几条</summary>
        <ul>
          <li><b>一份卷子给一份就够</b>，不用同一套再补一份 Word/PDF。哪个顺手给哪个，系统自己挑读法。</li>
          <li><b>数学卷优先给 Word（.docx）</b>：公式是 Word/MathType 对象，能还原成可编辑公式（这种卷子 386 个公式 100% 能渲染）。</li>
          <li><b>图多、或只找得到 PDF 时给 PDF</b>：图更全、关系符号更准、位置精确到每个字；代价是根号、分式、上下标拿不回公式，得手工补。</li>
          <li><b>别给「扫描版 PDF」还指望文字</b>：没有文字层的会自动提示转成图片识别（每页 10~40 秒）；拍照也走同一条路，一次一张。</li>
          <li>老格式 <code>.doc</code> 请用 Word 另存为 <code>.docx</code>，否则公式和图片取不出。</li>
          <li>导入完先看结果页那张六格卡片：题数、缺号、公式、图文绑定不对，就说明这份文件本身不好读，换一份比硬校对省事。</li>
        </ul>
      </details>

      <div data-file-out style="margin-top:12px"></div>
      <div data-storage-info class="hint" style="margin-top:8px"></div>
    </div>

    <!-- 方式二：直接粘贴文字（从折叠区提到首屏，进来即可操作） -->
    <section class="card wb-cell" data-paste-card style="margin:0">
      <div class="row" style="margin-bottom:8px">
        <h2 style="margin:0">直接粘贴文字</h2>
        <span class="hint" style="margin:0">从网页 / PDF / 微信复制一段题目，贴进来就能切题</span>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-dl-template title="照这个格式写，导入 100% 准">下载模板</button>
        <button class="btn btn-xs" data-sample>填一段示例</button>
        <button class="btn btn-primary" data-split>切题并生成草稿</button>
      </div>
      ${importAiHtml()}
      <textarea data-text rows="10" class="wb-paste" style="padding:11px 13px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
        placeholder="一、选择题&#10;1. 已知……&#10;A. ……&#10;B. ……&#10;答案：B"></textarea>
      <p data-paste-info style="color:var(--brand-ink);font-size:var(--f-sm);margin:8px 0 0;font-weight:600"></p>
      <details class="intake-help">
        <summary>切题规则</summary>
        <p style="margin:6px 0 0">行首「1.」「1、」「1)」算新题；「A.」开头算选项；「答案：」「解析：」会被单独抽出来。<b>Ctrl+Enter</b> 直接切题。</p>
      </details>
      <div class="row" style="margin-top:12px"><h3 style="margin:0">切题预览</h3></div>
      <div data-preview style="margin-top:8px"><p class="hint" style="margin:0">上面粘内容，点「切题并生成草稿」。</p></div>
    </section>
    </div><!-- /wb-grid -->

    <!-- 方式三：手机拍照（降为横条，仍在首屏） -->
    <div class="camera-strip">
      <span style="font-size:18px">◎</span>
      <span class="cs-t">手机拍照</span>
      <span class="cs-d">拍一道题或一页，秒出单题卡，可确认或重拍</span>
      <span class="spacer"></span>
      <button class="btn" data-camera-btn>拍照录入</button>
    </div>

    <details class="card intake-more" data-more>
      <summary>
        <b>更多 · 低频功能</b>
        <span class="hint" style="margin:0">批量导入 · 表格 / 备份文件 · JSON / OCR 结果 · 使用统计</span>
      </summary>

      <div class="intake-chips">
        <button class="btn btn-xs" data-intake="batch">批量导入</button>
        <button class="btn btn-xs" data-intake="table">表格 / 备份文件</button>
        <button class="btn btn-xs" data-intake="json">JSON / OCR 结果</button>
        <button class="btn btn-xs" data-entry-stats title="看各入口用了多少次（只存本机，不联网）">使用统计</button>
      </div>
      <div data-entry-stats-out></div>

      <section class="intake-section" data-batch>
        <div class="row" style="margin-bottom:8px">
          <h3>批量导入</h3>
          <span class="badge">多选 · 队列</span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-batch-more aria-expanded="false">设置</button>
          <button class="btn" data-batch-pick>选择文件</button>
          <button class="btn btn-primary" data-batch-start disabled>开始队列</button>
          <input type="file" multiple accept=".docx,.doc,.pdf,.md,.markdown,.json,.png,.jpg,.jpeg,.webp,.bmp" data-batch-files class="sr-only">
        </div>
        <div class="intake-extra" data-batch-extra hidden>
          <label class="hint" style="margin:0;display:inline-flex;align-items:center;gap:6px">本批最多
            <input data-batch-budget type="number" min="1" placeholder="不限" style="width:76px;padding:5px 8px;border:1px solid var(--line);border-radius:8px;font:inherit">
            个文件</label>
          <button class="btn btn-xs" data-batch-pause disabled>暂停</button>
          <button class="btn btn-xs" data-batch-cancel disabled>取消</button>
          <button class="btn btn-xs" data-batch-retry disabled>重试失败</button>
          <button class="btn btn-xs" data-batch-clear disabled>清空记录</button>
        </div>
        <div data-batch-summary class="hint" style="margin:0 0 8px"></div>
        <div data-batch-list></div>
      </section>

      <section class="intake-section" data-table-card>
        <div class="row" style="margin-bottom:8px">
          <h3>表格 / 题卡</h3>
          <div class="seg">
            <button class="seg-btn" data-table-tab="excel" aria-pressed="true">Excel / CSV</button>
            <button class="seg-btn" data-table-tab="card" aria-pressed="false">备份文件</button>
            <button class="seg-btn" data-table-tab="answer" aria-pressed="false">只补答案</button>
          </div>
        </div>
        <div data-table-panel="excel">
          <p class="hint" style="margin:0 0 8px">学校已有题库：能手动指列、选编码、选工作表；导入后进校对。</p>
          <button class="btn btn-primary" data-open-excel>打开 Excel / CSV 导入</button>
        </div>
        <div data-table-panel="card" hidden>
          <p class="hint" style="margin:0 0 8px">把 Word / PDF 转成题卡；也可导出 JSON 备份文件，换电脑搬题库用（旧的「题卡 JSON」就是它）。</p>
          <button class="btn btn-primary" data-open-card>打开备份文件工具</button>
        </div>
        <div data-table-panel="answer" hidden>
          <p class="hint" style="margin:0 0 8px;color:var(--brand-ink);font-weight:600">只补答案的唯一入口：文件 / 拍照 / 粘贴都在这里，只回填答案、不动题干。</p>
          <div class="row" style="margin-bottom:6px">
            <b>只补答案（答案单独一张表）</b>
            <span class="badge">Excel / CSV / TXT · PDF · 拍照 · 粘贴</span>
            <span class="spacer"></span>
            <button class="btn" data-answer-pick>选择答案文件</button>
            <input type="file" accept=".xlsx,.xls,.csv,.txt,.docx,.pdf,.png,.jpg,.jpeg,.webp,.bmp" data-answer-file class="sr-only">
          </div>
          <p class="hint" style="margin:6px 0 0">
            表里只要有「题号」「答案」两列就行；也认「1.B 2.A 3.C」和「题号一行、答案一行」；答案 PDF 和扫描/拍照答案页也能直接选。
            <b>只补答案，不动题干和选项</b>；对不上的题号会列出来，不会瞎猜。
          </p>
          <label class="hint" style="margin:8px 0 0;display:inline-flex;align-items:center;gap:6px;cursor:pointer" title="只更新最近一次确认入库的那一批，避免改到别的卷子">
            <input type="checkbox" data-answer-approved> 已入库的也更新（只更新最近一次导入的那批）
          </label>
          <div style="margin-top:10px;border-top:1px dashed var(--line);padding-top:10px">
            <div class="row" style="margin-bottom:6px"><b style="font-size:var(--f-sm)">或直接粘贴答案</b><span class="hint" style="margin:0">如「1.B 2.A 3.D」，一行一个也行</span></div>
            <textarea data-answer-paste rows="3" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:9px;font:inherit;resize:vertical" placeholder="1.B&#10;2.A&#10;3.D"></textarea>
            <button class="btn btn-xs" data-answer-paste-go style="margin-top:6px">解析并匹配待校对</button>
          </div>
          <div data-answer-out style="margin-top:10px"></div>
        </div>
      </section>

      <section class="intake-section" data-json-card>
        <div class="row" style="margin-bottom:8px">
          <h3>JSON 题卡 / PaddleOCR 结果</h3>
          <span class="badge">结构化题目 · 本机建草稿 · 不计费</span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-dl-json-template>下载 JSON 示例</button>
          <button class="btn" data-json-pick>选择 JSON 文件</button>
          <input type="file" accept=".json,application/json" data-json-file class="sr-only">
          <button class="btn btn-xs" data-json-image-pick title="Paddle 结果只带图片文件名，选原图可按坐标补图">选原图补图</button>
          <input type="file" accept=".png,.jpg,.jpeg,.webp,.bmp" data-json-image-file multiple class="sr-only">
          <span class="badge" data-json-image-state></span>
        </div>
        <p class="hint" style="margin:0 0 8px">
          两种 JSON 都能导：① 整理好的题卡——<code>questions</code> 数组，每题给 <code>stem</code>、<code>options</code>、<code>answer</code>、<code>solution</code>，题图写 <code>data:image/...</code> 或 <code>http(s)</code> 链接；② PaddleOCR-VL 原始结果——带 <code>prunedResult.parsing_res_list</code> 的那种，本机拼回整页再切题，不用先转题卡。
          Paddle 服务导出的结果若带 <code>markdown.images</code>，题图会直接进草稿就能显示；后端在线时还会自动固化为本地图（防止临时链接过期）。本地版结果往往只有图片文件名和坐标，这时点「选原图补图」选同一张原页图（多页按页顺序多选），会按坐标裁回。全程不调云端 AI、不计费，主入口只收 Word / PDF / MD / 图片。
        </p>
        <div data-json-out></div>
      </section>

      <section class="intake-section" data-new-card>
        <div class="row" style="margin-bottom:8px">
          <h3>手动新建题目</h3>
          <span class="badge">直接进题库</span>
          <span class="spacer"></span>
          <button class="btn btn-primary btn-xs" data-new-start>＋ 新建一道题</button>
        </div>
        <p class="hint" style="margin:0 0 10px">
          从题库页「＋ 新建题目」<b>原样搬过来的</b>：实时预览、修复格式、
          知识点勾选、章节、查重、入库。填完点「入库」直接进题库，不走校对草稿。
        </p>
        <div class="card" data-editor hidden></div>
      </section>
    </details>`;

  mountBatchImport({ el, importer });

  const ta = el.querySelector('[data-text]');
  const preview = el.querySelector('[data-preview]');

  // 折叠区里的入口：先展开「其他导入方式」，再滚过去
  const moreBox = el.querySelector('[data-more]');
  // 步骤条已按首屏直操作方案删除；保留 setStep 空壳，对空集合 forEach 是安全 no-op，
  // 这样文件导入流程里的 setStep(2)/(3) 调用不用逐个删，避免动到识别逻辑。
  const setStep = (n) => {
    el.querySelectorAll('[data-import-step]').forEach((x) => x.classList.toggle('on', Number(x.dataset.importStep) <= n));
  };
  const failedPagesHtml = (failed = []) => {
    if (!Array.isArray(failed) || !failed.length) return '';
    const retryable = failed.filter((x) => typeof x.image === 'string' && x.image.startsWith('data:image/'));
    return `<div class="import-failed">
      <div class="row" style="gap:8px"><b>失败页 ${failed.length} 页</b><span class="hint" style="margin:0">这些页没有生成草稿</span><span class="spacer"></span>${retryable.length ? `<button class="btn btn-primary btn-xs" data-retry-failed="${retryable.length}">只重导失败页（${retryable.length}）</button>` : ''}</div>
      <table style="margin-top:8px"><thead><tr><th>页码</th><th>原因</th></tr></thead>
        <tbody>${failed.map((x) => `<tr><td>第 ${Number(x.page) || '—'} 页</td><td>${esc(x.reason || '识别失败')}</td></tr>`).join('')}</tbody></table>
      <p class="hint" style="margin:8px 0 0">可以只重导这几页，不用整卷重来；也可以拍照后在「其他导入方式 → 手动新建题目」补录。</p>
    </div>`;
  };
  const wireFailedRetry = (out, failed = [], fileName = '') => {
    const btn = out.querySelector('[data-retry-failed]');
    if (!btn) return;
    btn.addEventListener('click', async () => {
      const pages = failed.filter((x) => typeof x.image === 'string' && x.image.startsWith('data:image/'));
      if (!pages.length) return;
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '重导中…';
      try {
        const r = await importer.importPageImages(pages, {
          source: `失败页重导 · ${fileName}`,
          subject: el.querySelector('[data-import-subject]')?.value || 'auto',
          onProgress: (msg) => { if (btn.isConnected) btn.textContent = msg; },
        });
        const left = Array.isArray(r.failedPages) ? r.failedPages.length : 0;
        toast(`失败页重导完成：生成 ${r.created} 条草稿${left ? `，仍有 ${left} 页失败` : ''}`, 6000);
        await goScreen('proof');
      } catch (e) {
        toastError(e);
        btn.disabled = false;
        btn.textContent = old;
      }
    });
  };
  const cameraInput = el.querySelector('[data-camera]');
  const mainFile = el.querySelector('[data-file]');
  const openMore = () => { if (moreBox) moreBox.open = true; };

  // 「手动新建题目」：原题库页「＋ 新建题目」整块搬过来的，共用同一份编辑器代码。
  // 这里不跳页、就地展开；入库后刷新待校对统计（新建题直接进题库，不进草稿）。
  const editorState = { editing: null, chapters: [] };
  const editorHost = el.querySelector('[data-editor]');
  const editor = createQuestionEditor({
    host: editorHost,
    state: editorState,
    refresh: () => refreshStats(),
  });
  async function openNewQuestion() {
    openMore();
    editorState.chapters = await loadChapters().catch(() => []);
    // 学科沿用录题页当前选择；「自动判定」不能写成一道题的学科，落数学
    const cur = readSubject();
    editorState.editing = newQuestion(cur === 'auto' ? 'math' : cur);
    editor.paint();
    el.querySelector('[data-new-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  el.querySelector('[data-new-start]')?.addEventListener('click', openNewQuestion);

  // P1-2 四入口：滚到对应区域并聚焦；「只补答案」打开表格区，「手动新建」直接开编辑器。
  el.querySelectorAll('[data-entry]').forEach((b) => b.addEventListener('click', async () => {
    const kind = b.dataset.entry;
    if (kind === 'upload') {
      countEntry('file');
      el.querySelector('[data-dropzone]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (kind === 'card') {
      countEntry('json');
      if (moreBox) moreBox.open = true;
      el.querySelector('[data-json-card]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (kind === 'answer') {
      countEntry('answer');
      if (moreBox) moreBox.open = true;
      el.querySelector('[data-file-out]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      toast('在「表格 / 备份文件」里选答案文件，或直接把答案贴到校对台', 5000);
    } else if (kind === 'new') {
      countEntry('new');
      openNewQuestion();
    }
  }));

  el.querySelectorAll('[data-intake]').forEach((b) => b.addEventListener('click', async () => {
    const mode = b.dataset.intake;
    countEntry(mode === 'table' ? 'table' : mode);   // 本地埋点：记录入口点击
    if (mode === 'paste' || mode === 'batch' || mode === 'table' || mode === 'json' || mode === 'answer' || mode === 'new' || mode === 'manual') openMore();
    if (mode === 'paste') {
      ta?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      ta?.focus();
    } else if (mode === 'file') {
      el.querySelector('[data-file-drop]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (mode === 'batch') {
      el.querySelector('[data-batch]')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else if (mode === 'table') {
      el.querySelector('[data-table-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (mode === 'json') {
      el.querySelector('[data-json-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (mode === 'answer') {
      showTableTab('answer');
      el.querySelector('[data-table-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else if (mode === 'new' || mode === 'manual') {
      // 原来要跳回题库页打开新建，现在就地打开（原样搬迁）
      await openNewQuestion();
    } else if (mode === 'excel') {
      const { openExcelImport } = await import('./bank/excel.js');
      openExcelImport({ onDone: () => refreshStats() });
    } else if (mode === 'card') {
      const { openCardTool } = await import('./bank/card-tool.js');
      openCardTool({ onDone: () => refreshStats() });
    }
  }));
  el.querySelector('[data-entry-stats]')?.addEventListener('click', () => {
    const d = readEntryCount();
    const NAME = { file: '试卷文件', paste: '粘贴文字', camera: '拍照', batch: '批量导入', table: '表格/备份文件', answer: '只补答案', new: '手动新建', ai: 'AI 辅助整理', json: '已有题卡（JSON / OCR）' };
    const rows = ENTRY_IDS.map((k) => `<tr><td>${NAME[k]}</td><td class="mono" style="text-align:right">${d[k]}</td></tr>`).join('');
    const first = d._first ? new Date(d._first).toLocaleDateString('zh-CN') : '—';
    const last = d._last ? new Date(d._last).toLocaleDateString('zh-CN') : '—';
    const out = el.querySelector('[data-entry-stats-out]');
    if (!out) return;
    out.innerHTML = `<div class="card" style="margin:8px 0;padding:10px 12px">
      <b style="font-size:var(--f-sm)">各入口使用次数（只存这台设备，不联网）</b>
      <p class="hint" style="margin:4px 0 8px">从 ${first} 到 ${last} · 用来判断哪些入口没人用、以后能不能收起</p>
      <table style="max-width:320px"><thead><tr><th>入口</th><th style="text-align:right">次数</th></tr></thead><tbody>${rows}</tbody></table>
    </div>`;
  });

  el.querySelector('[data-camera-btn]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    countEntry('camera');
    cameraInput?.click();
  });

  // 所有文件选择都走按钮 → 隐藏的 input，页面上不再露原生控件
  const dropzone = el.querySelector('[data-dropzone]');
  const pickMain = () => { mainFile?.click(); };
  el.querySelector('[data-pick-file]')?.addEventListener('click', (e) => { e.stopPropagation(); pickMain(); });

  dropzone?.addEventListener('click', (e) => { if (e.target.closest('button, label, input')) return; pickMain(); });
  dropzone?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickMain(); }
  });
  el.querySelector('[data-batch-pick]')?.addEventListener('click', () => el.querySelector('[data-batch-files]')?.click());
  el.querySelector('[data-answer-pick]')?.addEventListener('click', () => el.querySelector('[data-answer-file]')?.click());
  el.querySelector('[data-batch-more]')?.addEventListener('click', (e) => {
    const box = el.querySelector('[data-batch-extra]');
    if (!box) return;
    box.hidden = !box.hidden;
    e.currentTarget.setAttribute('aria-expanded', String(!box.hidden));
  });

  function showTableTab(name) {
    el.querySelectorAll('[data-table-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tableTab === name)));
    el.querySelectorAll('[data-table-panel]').forEach((p) => { p.hidden = p.dataset.tablePanel !== name; });
  }
  el.querySelectorAll('[data-table-tab]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tableTab === 'answer' || b.dataset.tableTab === 'card') {
      countEntry(b.dataset.tableTab === 'answer' ? 'answer' : 'table');
    }
    showTableTab(b.dataset.tableTab);
  }));
  el.querySelector('[data-open-excel]')?.addEventListener('click', async () => {
    const { openExcelImport } = await import('./bank/excel.js');
    openExcelImport({ onDone: () => refreshStats() });
  });
  el.querySelector('[data-open-card]')?.addEventListener('click', async () => {
    const { openCardTool } = await import('./bank/card-tool.js');
    openCardTool({ onDone: () => refreshStats() });
  });

  cameraInput?.addEventListener('change', () => {
    const f = cameraInput.files?.[0];
    if (!f || !mainFile) return;
    try {
      const dt = new window.DataTransfer();
      dt.items.add(f);
      mainFile.files = dt.files;
      mainFile.dispatchEvent(new Event('change', { bubbles: true }));
      toast('照片已送去识别：一道题秒出单题卡，识别后进「校对」逐题确认；不满意点「拍照录入」重拍即可', 5000);
    } catch { toast('这个浏览器不支持拍照上传，请直接点“选择文件”'); }
  });

  // P0：材料里混了多科关键词时立刻提醒，别让整卷带一个错标签进校对队列。
  // 2026-11-20：同时显示自动判定的依据与置信度，判不准（混合卷）直接提示手动选学科。
  function showSubjectHint(text) {
    const host = el.querySelector('[data-subject-hint]');
    const judge = el.querySelector('[data-subject-judge]');
    const isAuto = (el.querySelector('[data-import-subject]')?.value || 'auto') === 'auto';
    if (judge) {
      if (!isAuto || !String(text || '').trim()) { judge.hidden = true; judge.textContent = ''; }
      else {
        const d = importer.detectSubjectDetailed?.(text);
        if (d) {
          judge.hidden = false;
          judge.classList.toggle('low', !d.confident);
          judge.textContent = d.confident
            ? `自动判定：${subjectName(d.id)}（${d.reason}，点上面学科可改）`
            : `自动判定：判不准（${d.reason}）——请手动选学科`;
        }
      }
    }
    if (!host) return;
    const hits = importer.detectSubjectHits?.(text) ?? [];
    if (hits.length < 2) { host.hidden = true; host.innerHTML = ''; return; }
    host.hidden = false;
    host.innerHTML = `注意：这份材料同时含 <b>${hits.map((h) => esc(subjectName(h))).join('、')}</b> 关键词。整篇只会按一种学科切题，建议先在上面选好学科；导入后也能到「校对」用「整批改本批学科」修正。`;
  }

  // 粘贴/输入后，立刻告诉他"会切出几题、有没有答案"
  let pasteTimer = null;
  function showPasteInfo() {
    const box = el.querySelector('[data-paste-info]');
    const ta = el.querySelector('[data-text]');
    if (!box || !ta) return;
    const text = ta.value;
    showSubjectHint(text);
    if (!text.trim()) { box.textContent = ''; return; }
    try {
      const sp = importer.splitPaper(text, {
        subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        dedupeByNo: !importer.shouldKeepDuplicateNos(text),
      });
      const ans = sp.questions.filter((q) => q.answer).length;
      box.textContent = '已读到 ' + sp.questions.length + ' 道题'
        + (ans ? '（其中 ' + ans + ' 道有答案）' : '（都没读到答案，导入后可批量填）');
    } catch { box.textContent = ''; }
  }
  el.querySelector('[data-text]')?.addEventListener('input', () => {
    clearTimeout(pasteTimer);
    pasteTimer = setTimeout(showPasteInfo, 300);
  });
  el.querySelector('[data-text]')?.addEventListener('paste', () => setTimeout(showPasteInfo, 60));
  el.querySelector('[data-text]')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      el.querySelector('[data-split]')?.click();
    }
  });

  // 粘贴区：下载 Word 模板
  el.querySelector('[data-dl-template]')?.addEventListener('click', async () => {
    try {
      const { buildTemplateDocx } = await import('../modules/importer/template.js');
      const bytes = await buildTemplateDocx();
      const blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '提库-题目录入模板.docx';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('模板已下载：照它的格式写，导入最稳');
    } catch (err) { toastError(err); }
  });

  // JSON 题卡：只在「更多 · 低频功能」里提供，主入口不收 JSON。
  el.querySelector('[data-dl-json-template]')?.addEventListener('click', async () => {
    try {
      const { jsonTemplate } = await import('../modules/importer/json.js');
      const blob = new Blob([jsonTemplate()], { type: 'application/json;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '题目录入示例.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      toast('JSON 示例已下载：照着字段改，从「JSON 题卡 → 选择 JSON 文件」导入');
    } catch (err) { toastError(err); }
  });

  const jsonOut = el.querySelector('[data-json-out]');
  const jsonFile = el.querySelector('[data-json-file]');
  let jsonPageImages = [];
  const jsonImageFile = el.querySelector('[data-json-image-file]');
  const jsonImageState = el.querySelector('[data-json-image-state]');
  const fileToDataUrl = (file) => new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('原页图读取失败'));
    fr.readAsDataURL(file);
  });
  el.querySelector('[data-json-image-pick]')?.addEventListener('click', () => jsonImageFile?.click());
  jsonImageFile?.addEventListener('change', async (e) => {
    const files = [...(e.target.files ?? [])];
    e.target.value = '';
    if (!files.length) return;
    try {
      jsonPageImages = await Promise.all(files.map(fileToDataUrl));
      if (jsonImageState) jsonImageState.textContent = `已选 ${files.length} 张原页图`;
      toast(`已选 ${files.length} 张原页图；导 Paddle JSON 时会按坐标把题图裁回草稿`);
    } catch (err) { toastError(err); }
  });
  el.querySelector('[data-json-pick]')?.addEventListener('click', () => {
    countEntry('json');
    jsonFile?.click();
  });
  jsonFile?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file || !jsonOut) return;
    e.target.value = '';
    jsonOut.innerHTML = '<span class="badge">正在读取 JSON 题卡…</span>';
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const r = await importer.importFile(file.name, bytes, {
        subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        pageImages: jsonPageImages.length ? jsonPageImages : undefined,
      });
      const warnings = Array.isArray(r.warnings) ? r.warnings : [];
      jsonOut.innerHTML = `
        <div class="badge ok"><span class="dot ok"></span>已建草稿：切出 ${r.parsed} 题 · 新增 ${r.created}${r.skipped ? ` · 跳过重复 ${r.skipped}` : ''} · 队列 ${r.pending ?? 0} 题</div>
        <div class="row" style="margin-top:8px"><button class="btn btn-primary" data-json-proof>去校对</button></div>
        ${warnings.length ? `<div class="hint" style="margin-top:8px">${warnings.map((w) => esc(w)).join('<br>')}</div>` : ''}`;
      jsonOut.querySelector('[data-json-proof]')?.addEventListener('click', () => goScreen('proof'));
      await refreshStats();
      toast(`JSON 题卡：${r.created} 条草稿已进校对队列`);
    } catch (err) {
      jsonOut.innerHTML = `<div class="badge bad"><span class="dot bad"></span>${esc(humanError(err, '导入失败'))}</div>`;
      toastError(err);
    }
  });

  el.querySelector('[data-sample]').addEventListener('click', () => { ta.value = SAMPLE; });

  /* ---------- 只导入答案（答案单独一张 Excel/CSV/TXT） ---------- */
  let answerPairs = null;
  const ANSWER_FORMAT = { table: '表格', 'two-row': '两行表', 'two-col': '两列', text: '文本', scan: '扫描', none: '没认出', pdf: 'PDF', docx: 'Word', image: '扫描/拍照答案页' };

  el.querySelector('[data-answer-file]')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const out = el.querySelector('[data-answer-out]');
    out.innerHTML = '<span class="badge">读取答案中…</span>';
    try {
      let r;
      let answerImages = [];
      if (/\.pdf$/i.test(file.name)) {
        const data = await answerDataFromPdf(new Uint8Array(await file.arrayBuffer()));
        answerImages = data.images ?? [];
        r = { pairs: data.pairs, format: data.mode === 'scan' ? 'scan' : 'pdf', warnings: data.pairs.length ? [] : ['PDF 答案里没读到「题号 + 答案」'] };
      } else if (/\.(csv|txt)$/i.test(file.name)) {
        const text = await file.text();
        if (/\.txt$/i.test(file.name)) {
          r = parseAnswerText(text);
        } else {
          r = pairsFromRows(parseCsv(text));
          if (!r.pairs.length) r = parseAnswerText(text);
        }
      } else if (/\.docx$/i.test(file.name)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { parseDocx } = await import('../modules/parser/index.js');
        const parsed = await parseDocx(bytes);
        const key = importer.splitAnswerKey(parsed.text);
        const pairs = Object.entries(key.answers ?? {})
          .filter(([, value]) => String(value?.answer ?? '').trim())
          .map(([no, value]) => ({ no, answer: value.answer }));
        const answerQuestions = importer.splitPaper(key.body, { subject: 'math' }).questions ?? [];
        const answerNoCounts = new Map();
        for (const q of answerQuestions) {
          const no = String(q.no ?? '').trim();
          if (no && String(q.answer ?? '').trim()) answerNoCounts.set(no, (answerNoCounts.get(no) ?? 0) + 1);
        }
        const duplicateAnswerNos = [...answerNoCounts].filter(([, count]) => count > 1).map(([no]) => no);
        const questionPairs = answerQuestions
          .filter((q) => String(q.answer ?? '').trim() && String(q.no ?? '').trim() && answerNoCounts.get(String(q.no)) === 1)
          .map((q) => ({ no: String(q.no), answer: String(q.answer).trim() }));
        const duplicateWarning = duplicateAnswerNos.length ? [`DOCX 中重复题号 ${duplicateAnswerNos.join('、')} 未自动匹配，请人工确认。`] : [];
        r = pairs.length
          ? { pairs, format: 'docx', warnings: duplicateWarning }
          : questionPairs.length
            ? { pairs: questionPairs, format: 'docx', warnings: duplicateWarning }
            : parseAnswerText(parsed.text);
        if (!r.pairs.length) r.warnings = [...(r.warnings ?? []), 'DOCX 里没有读到带题号的答案；扫描版请改用 PDF 或图片识别。'];
      } else if (/\.(png|jpg|jpeg|webp|bmp)$/i.test(file.name)) {
        const dataUrl = await new Promise((resolve, reject) => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result);
          fr.onerror = () => reject(new Error('读图失败'));
          fr.readAsDataURL(file);
        });
        out.innerHTML = '<span class="badge">扫描答案页识别中…</span>';
        const data = await answerDataFromImage(String(dataUrl));
        answerImages = data.images ?? [];
        r = { pairs: data.pairs, format: 'image', warnings: data.pairs.length ? [] : ['扫描答案页没读到「题号 + 答案」'] };
      } else {
        const bytes = new Uint8Array(await file.arrayBuffer());
      // 导入前留一份本机快照，失败不拦导入
      await import('../modules/migrate/auto.js').then((m) => m.snapshotBeforeImport()).catch(() => {});
        const { rows } = await parseXlsx(bytes);
        r = pairsFromRows(rows);
      }
      if (!r.pairs.length) throw new Error(r.warnings?.[0] || '没读到「题号 + 答案」');

      answerPairs = r.pairs;
      const pending = await proof.list();
      const batchMap = new Map();
      for (const d of pending) {
        const key = d.batchId == null ? '' : String(d.batchId);
        if (!batchMap.has(key)) batchMap.set(key, []);
        batchMap.get(key).push(d);
      }
      const groups = [...batchMap].map(([batchId, drafts]) => ({
        batchId: batchId || null,
        key: batchId || '__unbatched__',
        drafts,
        label: String(drafts[0]?.paper?.title || drafts[0]?.source || (batchId ? `导入批次 ${batchId}` : '未标记批次')),
      }));
      let selected = groups.length === 1 ? groups[0] : null;
      let m = matchAnswers(r.pairs, selected?.drafts ?? []);
      const preview = r.pairs.slice(0, 8).map((p, i) => `<tr data-ans-row="${i}" data-page="${p.page ?? 1}" data-top="${p.box?.top ?? ''}" data-height="${p.box?.height ?? ''}" style="cursor:${p.box ? 'pointer' : 'default'}"><td class="mono">${esc(p.no)}</td><td>${esc(p.answer).slice(0, 40)}</td><td><span class="badge ${(p.confidence ?? 100) < 70 ? 'warn' : 'ok'}">${p.confidence ?? '—'}</span></td></tr>`).join('');

      out.innerHTML = `
        <div class="badge ok">读到 ${r.pairs.length} 条答案（${ANSWER_FORMAT[r.format] ?? r.format}）</div>
        <p style="color:var(--ink-2);font-size:var(--f-sm);margin:8px 0 0">
          当前来源卷能唯一对上 <b data-answer-match-count>${m.matched.length}</b> 道
          ${m.unmatched.length ? `；<span style="color:#8a6100">${m.unmatched.length} 个题号没对上</span>` : ''}
          ${m.ambiguous.length ? `；<span style="color:#8a6100">${m.ambiguous.length} 个题号重号</span>` : ''}
        </p>
        <label class="hint" style="display:block;margin-top:10px">答案来源卷
          <select data-answer-source style="display:block;width:100%;margin-top:4px;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">
            <option value="">${groups.length ? '选择答案对应的待校对来源卷' : '当前没有待校对来源卷'}</option>
            ${groups.map((g) => `<option value="${esc(g.key)}" ${selected?.key === g.key ? 'selected' : ''}>${esc(g.label)} · ${g.drafts.length} 题</option>`).join('')}
          </select>
        </label>
        <p class="hint" data-answer-source-preview style="margin:6px 0 0">${selected ? `本批次唯一匹配 ${m.matched.length} 题；重号 ${m.ambiguous.length} 题会留给人工确认；未匹配 ${m.unmatched.length} 题。` : '先选择答案对应的来源卷，再按题号核对。'}</p>
        ${answerImages.length ? `<div class="card" style="margin:10px 0 0;padding:0;overflow:hidden">
          <div class="row" style="padding:7px 10px;background:var(--line-soft);font-size:var(--f-xs);color:var(--ink-2)"><b>答案页原图</b><span class="hint">共 ${answerImages.length} 页 · 点答案行可高亮原图</span><span class="spacer"></span><button class="btn btn-xs" data-answer-zoom>放大</button></div>
          <div style="position:relative;background:#fff"><img data-answer-img src="${esc(answerImages[0])}" alt="答案页原图" style="display:block;max-width:100%;max-height:260px;margin:0 auto;object-fit:contain"><div data-answer-hl hidden style="position:absolute;left:0;right:0;background:rgba(37,99,235,.22);border-top:2px solid #2563eb;border-bottom:2px solid #2563eb;pointer-events:none"></div></div>
        </div>` : ''}
        <table style="margin-top:10px;max-width:480px">
          <thead><tr><th style="width:70px">题号</th><th>答案</th><th style="width:70px">可信度</th></tr></thead>
          <tbody>${preview}</tbody>
        </table>
        ${r.pairs.length > 8 ? `<p class="hint" style="margin:4px 0 0">只显示前 8 条，共 ${r.pairs.length} 条。</p>` : ''}
        ${(r.warnings ?? []).length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">${esc(r.warnings.slice(0, 4).join('；'))}</p>` : ''}
        <button class="btn btn-primary" data-answer-apply style="margin-top:10px" ${selected && m.matched.length ? '' : 'disabled'}>
          确认并填入这 ${m.matched.length} 道
        </button>
        ${(m.unmatched.length || m.ambiguous.length) ? `<button class="btn" data-answer-fix style="margin:10px 0 0 8px">手动修正没对上/重号</button>` : ''}`;

      out.querySelector('[data-answer-fix]')?.addEventListener('click', () => openAnswerFix({
        pairs: answerPairs,
        pending: selected?.drafts ?? [],
        result: m,
        onApply: async (rows) => {
          for (const row of rows) await proof.update(row.draftId, { answer: row.answer });
          toast(`已手动补 ${rows.length} 条答案，去「校对」检查`, 5000);
          await refreshStats();
        },
      }));

      out.querySelector('[data-answer-source]')?.addEventListener('change', (event) => {
        selected = groups.find((g) => g.key === event.target.value) ?? null;
        m = matchAnswers(r.pairs, selected?.drafts ?? []);
        const count = out.querySelector('[data-answer-match-count]');
        const status = out.querySelector('[data-answer-source-preview]');
        const apply = out.querySelector('[data-answer-apply]');
        if (count) count.textContent = String(m.matched.length);
        if (status) status.textContent = selected
          ? `本批次唯一匹配 ${m.matched.length} 题；重号 ${m.ambiguous.length} 题会留给人工确认；未匹配 ${m.unmatched.length} 题。`
          : '先选择答案对应的来源卷，再按题号核对。';
        if (apply) {
          apply.disabled = !selected || !m.matched.length;
          apply.textContent = `确认并填入这 ${m.matched.length} 道`;
        }
      });

      out.querySelectorAll('[data-ans-row]').forEach((row) => row.addEventListener('click', () => {
        const page = Math.max(1, Number(row.dataset.page) || 1);
        const top = Number(row.dataset.top);
        const height = Number(row.dataset.height);
        if (!Number.isFinite(top) || !Number.isFinite(height)) return;
        const img = out.querySelector('[data-answer-img]');
        if (img && answerImages[page - 1]) img.src = answerImages[page - 1];
        const hl = out.querySelector('[data-answer-hl]');
        if (!hl) return;
        hl.hidden = false;
        hl.style.top = `${top * 100}%`;
        hl.style.height = `${Math.max(1, height * 100)}%`;
      }));

      out.querySelector('[data-answer-zoom]')?.addEventListener('click', () => {
        const back = document.createElement('div');
        back.className = 'modal-back';
        back.innerHTML = `<div class="modal" style="width:min(1100px,96vw);max-height:94vh;overflow:auto"><div class="row"><b>答案页原图</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>${answerImages.map((src, i) => `<div class="hint" style="margin:8px 0 2px">第 ${i + 1} 页</div><img src="${esc(src)}" style="display:block;max-width:100%;margin:0 auto 12px">`).join('')}</div>`;
        back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
        back.querySelector('[data-x]').addEventListener('click', () => back.remove());
        document.body.appendChild(back);
      });

      out.querySelector('[data-answer-apply]')?.addEventListener('click', async (ev) => {
        if (!selected) return;
        const btn = ev.currentTarget;
        btn.disabled = true;
        btn.textContent = '写入中…';
        try {
          const answerKey = Object.fromEntries(answerPairs.map((pair) => [String(pair.no), { answer: pair.answer }]));
          const res = await proof.applyAnswerKey(answerKey, { batchId: selected.batchId });
          const failed = Array.isArray(res.failed) ? res.failed : [];
          out.innerHTML = `
            <div class="badge ${failed.length ? 'warn' : 'ok'}">已填入所选来源卷 ${res.filled} 道待校对题${failed.length ? `，失败 ${failed.length} 道` : ''}</div>
            ${res.approvedMatched ? `<div class="badge ok" style="margin-left:6px">已更新 ${res.approvedMatched} 道已入库的题</div>` : ''}
            ${res.approvedSkipped ? `<p class="hint" style="margin:6px 0 0">${res.approvedSkipped} 道已入库的题没有可写的小问，已跳过。</p>` : ''}
            ${failed.length ? `<p class="hint" style="margin:6px 0 0;color:#b42318">以下题目没有写入成功，可稍后重试：${esc(failed.slice(0, 10).map((f) => `第 ${f.no || f.id} 题（${f.reason}）`).join('；'))}${failed.length > 10 ? '…' : ''}</p>` : ''}
            ${res.unmatched.length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">这 ${res.unmatched.length} 个题号没对上：${esc(res.unmatched.slice(0, 20).join('、'))}${res.unmatched.length > 20 ? '…' : ''}</p>` : ''}
            ${res.ambiguous.length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">这 ${res.ambiguous.length} 个题号有重复，留给人工确认：${esc(res.ambiguous.slice(0, 12).join('、'))}</p>` : ''}
            <div class="row" style="margin-top:10px"><button class="btn btn-primary" data-go-proof-3>去校对看看</button></div>`;
          out.querySelector('[data-go-proof-3]')?.addEventListener('click', () => goScreen('proof'));
          await refreshStats();
          toast(`答案写入：成功 ${res.filled} 道${failed.length ? `，失败 ${failed.length} 道` : ''}`, 5000);
        } catch (err) {
          out.innerHTML = `<span class="badge bad">${esc(humanError(err))}</span>`;
        }
      });
    } catch (err) {
      out.innerHTML = `<span class="badge bad">${esc(humanError(err))}</span>`;
    }
  });

  // 只补答案 · 粘贴来源（并入统一入口，复用文件来源同一套 parseAnswerText / matchAnswers / applyAnswers）
  el.querySelector('[data-answer-paste-go]')?.addEventListener('click', async () => {
    const box = el.querySelector('[data-answer-paste]');
    const out = el.querySelector('[data-answer-out]');
    const raw = String(box?.value ?? '').trim();
    if (!raw) { toast('先把答案粘进来，如「1.B 2.A」'); return; }
    try {
      const r = parseAnswerText(raw);
      if (!r.pairs?.length) throw new Error('没读到「题号 + 答案」，检查格式如「1.B 2.A」');
      const pending = await proof.list();
      const m = matchAnswers(r.pairs, pending);
      answerPairs = r.pairs;
      out.innerHTML = `
        <div class="badge ok">粘贴答案：读到 ${r.pairs.length} 条</div>
        <p style="color:var(--ink-2);font-size:var(--f-sm);margin:8px 0 0">待校对能对上 <b>${m.matched.length}</b> 道${m.unmatched.length ? `，${m.unmatched.length} 个题号没对上` : ''}${m.ambiguous.length ? `，${m.ambiguous.length} 个重号` : ''}。</p>
        <button class="btn btn-primary" data-answer-paste-apply style="margin-top:10px" ${m.matched.length ? '' : 'disabled'}>把这 ${m.matched.length} 条填进待校对</button>`;
      out.querySelector('[data-answer-paste-apply]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        btn.disabled = true; btn.textContent = '写入中…';
        try {
          const res = await proof.applyAnswers(answerPairs, { updateApproved: !!el.querySelector('[data-answer-approved]')?.checked });
          const failed = Array.isArray(res.failed) ? res.failed : [];
          out.innerHTML = `<div class="badge ${failed.length ? 'warn' : 'ok'}">已填 ${res.pendingMatched} 道待校对${failed.length ? `，失败 ${failed.length} 道` : ''}</div>
            ${failed.length ? `<p class="hint" style="margin:6px 0 0;color:#b42318">以下题目没有写入成功，可稍后重试：${esc(failed.slice(0, 10).map((f) => `第 ${f.no || f.id} 题（${f.reason}）`).join('；'))}${failed.length > 10 ? '…' : ''}</p>` : ''}
            ${res.unmatched?.length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">${res.unmatched.length} 个题号没对上</p>` : ''}`;
          await refreshStats();
          toast(`答案写入：待校对 ${res.pendingMatched} 道${failed.length ? `，失败 ${failed.length} 道` : ''}`, 5000);
        } catch (err) {
          out.innerHTML = `<span class="badge bad">${esc(humanError(err))}</span>`;
        }
      });
    } catch (err) {
      out.innerHTML = `<span class="badge bad">${esc(humanError(err))}</span>`;
    }
  });

  import('../modules/migrate/auto.js').then(async (m) => {
    const info = await m.storageInfo();
    const box = el.querySelector('[data-storage-info]');
    if (!box || !info) return;
    const mb = (n) => (n / 1024 / 1024).toFixed(1);
    box.textContent = `本机存储：已用 ${mb(info.usage)} MB / 可用 ${mb(info.quota)} MB`;
    if (info.ratio > 0.8) { box.textContent += '（快满了，建议先备份并清理旧草稿）'; box.style.color = '#b42318'; }
  }).catch(() => {});

  // 「转图片识别」重试：文件选择器读完就被清空（value=''），旧代码只发一个空 change，
  // handler 里 files[0] 是 undefined，直接 return —— 按钮看着在、点了没反应。
  // 修法：把原文件用 DataTransfer 塞回选择器，并打一个标志让预检默认选「全页识图」。
  // 不跳过预检确认：全页识图按页计费，仍由老师点「开始识别」才跑。
  let forceImageOnRetry = false;
  const retryAsImage = (original) => {
    const fi = el.querySelector('[data-file]');
    if (!fi || !original) return;
    if (typeof DataTransfer === 'undefined') {
      toast('这个浏览器不支持一键重试；请在预检里把「解析方式」选成「全页识图」', 6000);
      return;
    }
    forceImageOnRetry = true;
    try {
      const dt = new DataTransfer();
      dt.items.add(original);
      fi.files = dt.files;
      fi.dispatchEvent(new Event('change', { bubbles: true }));
    } catch {
      forceImageOnRetry = false;
      toast('一键重试没成功；请在预检里把「解析方式」选成「全页识图」', 6000);
    }
  };

  // 选 Word 文件 → 直接解析 + 切题 + 建草稿
  el.querySelector('[data-file]').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    // 先取标志再清掉：即使这一次中途失败，也不会把「下次走图片」的状态留下去。
    const asImageRetry = forceImageOnRetry;
    forceImageOnRetry = false;
    e.target.value = '';
    showSubjectHint(file.name);
    const out = el.querySelector('[data-file-out]');
    if (!out) return;
    const ext = String(file.name).toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';
    if (/\.(heic|heif)$/.test(ext)) {
      out.innerHTML = '<div class="badge warn"><span class="dot warn"></span>iPhone 的 HEIC 照片浏览器解不开</div><p class="hint" style="margin:8px 0 0">先在手机相册里导出/另存为 <b>JPG</b>，再选这个 JPG。</p>';
      return;
    }
    if (/\.json$/i.test(ext)) {
      out.innerHTML = '<div class="badge warn"><span class="dot warn"></span>JSON 题卡请走「更多方式」</div><p class="hint" style="margin:8px 0 0">主入口只收 Word / PDF / MD / 图片。展开下面的「更多 · 低频功能 → JSON 题卡」再选文件。</p>';
      return;
    }
    if (!/\.(docx|doc|pdf|md|markdown|png|jpg|jpeg|webp|bmp)$/.test(ext)) {
      out.innerHTML = '<div class="badge bad"><span class="dot bad"></span>这个文件类型还不支持</div><p class="hint" style="margin:8px 0 0">支持 .docx / .doc / .pdf / .md / png / jpg / jpeg / webp / bmp。PPT、RTF、WPS 请另存为 docx 或 PDF；JSON 题卡在「更多方式」里。</p>';
      return;
    }
    const isImage = /\.(png|jpg|jpeg|webp|bmp)$/i.test(file.name);
    const isPdf = /\.pdf$/i.test(file.name);
    const isSlow = isImage || isPdf;
    // 选文件后先读一次 bytes：PDF 要在本机看有没有文字层，才能替老师把「当图片识别」勾上。
    const bytes = new Uint8Array(await file.arrayBuffer());
    let pdfMode = null;
    if (isPdf) {
      out.innerHTML = '<div class="badge">正在判断这份 PDF 有没有文字层…</div>';
      pdfMode = await probePdfMode(file.name, bytes);
    }
    const pages = isImage ? 1 : Math.max(1, pdfMode?.pages || Math.round(file.size / 180000));
    const diagnosis = diagnoseInput({ fileName: file.name, size: file.size, pdfMode });
    const estimate = isPdf
        ? (pdfMode?.asImage
          ? `扫描件 · 约 ${pages} 页 · 约 ¥${(pages * 0.001).toFixed(3)}`
          : '文字版 · 直接抽文字 · 预计 ¥0')
        : isImage ? '预计约 1 页 · 约 ¥0.001'
          : /\.(md|markdown)$/i.test(file.name) ? 'Markdown 本机解析，不走整页识别，预计 ¥0'
            : 'Word 直接解析，不走整页识别，预计 ¥0';
    // 复选框收在页面里当内部状态，界面上不再让老师自己判断（判错要么白花钱要么题全空）。
    const hiddenAsImage = el.querySelector('[data-pdf-as-image]');
    if (hiddenAsImage) hiddenAsImage.checked = Boolean(pdfMode?.asImage);
    const readHint = isPdf
      ? `系统已自动判断：${esc(pdfMode?.reason ?? '')}，不用手动选。`
      : '确认学科后开始。整页识别会发到云端 AI，按页计费；Word 只在本机解析。';
    const currentSubject = el.querySelector('[data-import-subject]')?.value || 'auto';
    let pdfChoice = { strategy: 'smart', pages: 0 };
    setStep(2);
    const goOn = await new Promise((resolve) => {
      out.innerHTML = `<div class="import-preflight">
        <div class="row" style="gap:8px;flex-wrap:wrap"><b>${esc(file.name)}</b><span class="badge">${(file.size / 1024 / 1024).toFixed(1)} MB</span><span class="badge" data-pre-estimate>${estimate}</span></div>
        ${diagnosis.type === 'word' ? '<div class="banner" style="background:#fff7e7;color:#744400;border:1px solid #f1dfb5;border-radius:8px;padding:9px 10px;font-size:11px;margin-top:8px">要 100% 原样显示和导出，建议先在 Word 里「另存为 PDF」再上传；Word 原件仍会保存，但版面以 PDF 为准。</div>' : ''}
        ${diagnosis.type === 'md' ? '<div class="banner" style="background:#fff7e7;color:#744400;border:1px solid #f1dfb5;border-radius:8px;padding:9px 10px;font-size:11px;margin-top:8px">MD 是纯文字：<b>$...$ 公式会渲染成数学符号</b>；图片若是外链 / 本地路径则抓不到、会缺，导入后会列出要补的图。原件已存档可回指。要带图入库请改用 Word / PDF。</div>' : ''}
        <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:6px">
          <span class="badge">${esc(diagnosis.label)}</span>
          <span class="badge">${diagnosis.pages ? diagnosis.pages + ' 页' : '页数未知'}</span>
          <span class="badge">${esc(diagnosis.route)}</span>
          ${diagnosis.risks.map((x) => `<span class="hint" style="color:var(--amber,#9a5b00)">${esc(x)}</span>`).join('')}
        </div>
        <p class="hint" style="margin:8px 0 6px">${readHint}</p>
        <div class="row" style="gap:6px;flex-wrap:wrap;align-items:center">
          <span class="hint" style="margin:0">学科</span>
          <select data-pre-subject style="padding:7px 9px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            <option value="auto"${currentSubject === 'auto' ? ' selected' : ''}>自动判定</option>
            ${subjectOptions().map((x) => `<option value="${x.id}"${currentSubject === x.id ? ' selected' : ''}>${x.name}</option>`).join('')}
          </select>
          <span class="spacer"></span>
          <button class="btn" data-pre-cancel>取消</button>
          <button class="btn btn-primary" data-pre-start>开始识别</button>
        </div>
        ${isPdf ? `<div class="row" style="gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px">
          <span class="hint" style="margin:0">解析方式</span>
          <select data-pre-strategy style="padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            <option value="smart">智能（推荐）</option>
            <option value="text">文字优先</option>
            <option value="image">全页识图</option>
          </select>
          <span class="hint" style="margin:0">先试</span>
          <select data-pre-pages style="padding:6px 8px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">
            <option value="0">整卷</option>
            <option value="1">只试前 1 页（不完整）</option>
            <option value="2">只试前 2 页（不完整）</option>
            <option value="3">只试前 3 页（不完整）</option>
          </select>
          <span class="hint" style="margin:0">页（先试走图片识别；确认切题对了再整卷重导，已导入的会自动跳过）</span>
        </div>` : ''}
      </div>`;
      const sel = out.querySelector('[data-pre-subject]');
      sel?.addEventListener('change', () => {
        const hidden = el.querySelector('[data-import-subject]');
        if (hidden) hidden.value = sel.value;
        const label = el.querySelector('[data-subject-current]');
        if (label) label.textContent = sel.value === 'auto' ? '自动判定' : subjectName(sel.value);
      });
      const strategySel = out.querySelector('[data-pre-strategy]');
      const pagesSel = out.querySelector('[data-pre-pages]');
      const estEl = out.querySelector('[data-pre-estimate]');
      const updatePdfEstimate = () => {
        if (!estEl) return;
        const s = strategySel?.value || 'smart';
        const p = Number(pagesSel?.value) || 0;
        if (pagesSel) pagesSel.disabled = s === 'text';
        if (s === 'text') estEl.textContent = '文字优先 · 直接抽文字 · 预计 ¥0';
        else if (s === 'image' || p) {
          const n = Math.min(p || pages, pages);
          estEl.textContent = `全页识图 · 约 ${n} 页 · 约 ¥${(n * 0.001).toFixed(3)}`;
        } else estEl.textContent = estimate;
      };
      strategySel?.addEventListener('change', updatePdfEstimate);
      pagesSel?.addEventListener('change', updatePdfEstimate);
      // 从「转图片识别」重试进来：默认选全页识图、费用提示按图片算，
      // 但按钮仍是「开始识别」，老师点过才真正发请求（不静默花钱）。
      if (asImageRetry && strategySel) {
        strategySel.value = 'image';
        updatePdfEstimate();
      }
      out.querySelector('[data-pre-start]')?.addEventListener('click', () => {
        pdfChoice = { strategy: strategySel?.value || 'smart', pages: Number(pagesSel?.value) || 0 };
        resolve(true);
      });
      out.querySelector('[data-pre-cancel]')?.addEventListener('click', () => resolve(false));
    });
    if (!goOn) { out.innerHTML = ''; setStep(1); return; }
    // 三种策略：智能=沿用自动判断；文字优先=只抽原生文字；全页识图=逐页画成图识别。
    // 选了「先试前 N 页」就走图片识别（只有这条链路能限页），确认后再整卷重导。
    const { asImage: chosenAsImage, maxPages: tryPages } = resolvePdfStrategy({
      isPdf, strategy: pdfChoice.strategy, pages: pdfChoice.pages, autoAsImage: pdfMode?.asImage,
    });
    setStep(3);
    // 解析进度：消息里能抠出「第 i/N 页」就显示真实百分比，否则走不确定滑动条（不造假进度）。
    const setProgress = (msg) => {
      if (!out.isConnected) return;
      const text = esc(msg);
      const m = String(msg ?? '').match(/(\d+)\s*\/\s*(\d+)/);
      let bar;
      if (m) {
        const cur = Math.min(Number(m[1]), Number(m[2]));
        const total = Math.max(1, Number(m[2]));
        const pct = Math.max(3, Math.round((cur / total) * 100));
        bar = `<div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><i style="width:${pct}%"></i></div>`
          + `<div class="hint" style="margin:0;text-align:right">${cur} / ${total} · ${pct}%</div>`;
      } else {
        bar = '<div class="bar bar-indet" role="progressbar" aria-label="正在处理"><i></i></div>';
      }
      out.innerHTML = `<div style="display:grid;gap:8px"><span class="badge">${text}</span>${bar}</div>`;
    };
    setProgress(chosenAsImage ? '扫描件逐页识别中…（可能要几十秒）'
      : isSlow ? '解析中…（PDF 要抽文字，图片要先识别，可能要几十秒）' : '解析中…（大文件可能要几秒）');
    try {
      const asImage = chosenAsImage;
      if (asImage) {
        setProgress(tryPages > 0
          ? `先试前 ${tryPages} 页：逐页识别中…（每页 10~40 秒）`
          : 'PDF 当图片识别中…（每页 10~40 秒，一次最多 20 页；更多的请用「批量导入」分批做）');
      }
      // P0-3：统一走 runImport，结果带 run 账本（页数 / 成败页 / 耗时 / 花费）。
      const r = await importer.runImport(file.name, bytes, {
        asImage,
        pdfPages: tryPages > 0 ? tryPages : 0,
        source: 'PDF 图片识别 · ' + file.name,
        subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        enhance: true,
        layout: 'auto',
        onProgress: setProgress,
      });
      if (r.manual) {
        out.innerHTML = `<div class="badge warn"><span class="dot warn"></span>没有自动识别出文字，已保留原图</div>
          ${r.image ? `<img class="q-img" src="${esc(r.image)}" alt="待录入原图" style="margin-top:10px;border:1px solid var(--line);border-radius:8px">` : ''}
          <p class="hint" style="margin:8px 0 0">${(r.warnings ?? []).map((x) => esc(x)).join('<br>')}</p>
          <button class="btn btn-primary" data-manual-draft style="margin-top:10px">存为待录入草稿</button>`;
        out.querySelector('[data-manual-draft]')?.addEventListener('click', async () => {
          try {
            if (!r.sourceDocId) throw new Error('没有保存到原始文件凭证，不能创建无原件关联的草稿');
            await proof.addDrafts([{
              stem: '（图片题，待手动录入）',
              images: r.image ? [r.image] : [],
              source: `手动补录 · ${file.name}`,
              sourceFileName: r.sourceFileName || file.name,
              sourceDocId: r.sourceDocId,
              page: r.page ?? 1,
              sourcePage: r.sourcePage ?? r.page ?? 1,
              sourceText: '自动识别失败，保留原图原件凭证，等待老师手动录入。',
            }]);
            toast('已存为待录入草稿，去「校对」补题干；原件仍可回看', 6000);
            await goScreen('proof');
          } catch (err) { toastError(err); }
        });
        return;
      }
      if (r.kind === 'answer-key') {
        const pending = await proof.list();
        const batchMap = new Map();
        for (const d of pending) {
          const key = d.batchId == null ? '' : String(d.batchId);
          if (!batchMap.has(key)) batchMap.set(key, []);
          batchMap.get(key).push(d);
        }
        const groups = [...batchMap].map(([batchId, drafts]) => ({
          batchId: batchId || null,
          key: batchId || '__unbatched__',
          drafts,
          label: String(drafts[0]?.paper?.title || drafts[0]?.source || (batchId ? `导入批次 ${batchId}` : '未标记批次')),
        }));
        let selected = groups.length === 1 ? groups[0] : null;
        el.querySelector('[data-count]').textContent = `答案文件 · 识别 ${r.answers ?? 0} 个答案`;
        out.innerHTML = `
          <div class="badge warn"><span class="dot warn"></span>答案已解析，尚未写入草稿</div>
          <table style="margin-top:10px">
            <thead><tr><th>结果</th><th>数量</th></tr></thead>
            <tbody>
              <tr><td>识别答案</td><td>${r.answers ?? 0}</td></tr>
              <tr><td>待校对试卷批次</td><td>${groups.length}</td></tr>
            </tbody>
          </table>
          <p style="color:var(--ink-2);font-size:var(--f-sm);margin:10px 0 0">
            这是答案专用文档，没有生成新题目。相同题号会出现在不同年份的试卷里，所以必须先指定目标试卷；重复题号不会自动猜。
          </p>
          ${groups.length > 1 ? `<label class="hint" style="display:block;margin-top:10px">目标试卷
            <select data-answer-key-scope style="display:block;width:100%;margin-top:4px;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit">
              <option value="">请选择目标试卷</option>
              ${groups.map((g) => `<option value="${esc(g.key)}">${esc(g.label)} · ${g.drafts.length} 题</option>`).join('')}
            </select>
          </label>` : `<p class="hint" style="margin-top:8px">目标试卷：${esc(groups[0]?.label ?? '当前没有待校对试卷')}</p>`}
          <p data-answer-key-preview class="hint" style="margin:8px 0 0">${groups.length > 1 ? '请选择答案对应的试卷，系统会先核对题号。' : '正在核对题号…'}</p>
          <button class="btn btn-primary" data-answer-key-apply style="margin-top:10px" disabled>确认后填入待校对</button>
          <div data-answer-key-result style="margin-top:8px"></div>
          <button class="btn" data-go-proof-2 style="margin-top:10px">去校对</button>`;
        const scopeSelect = out.querySelector('[data-answer-key-scope]');
        const previewEl = out.querySelector('[data-answer-key-preview]');
        const applyKeyBtn = out.querySelector('[data-answer-key-apply]');
        const updateKeyPreview = () => {
          if (scopeSelect) selected = groups.find((g) => g.key === scopeSelect.value) ?? null;
          const rows = selected?.drafts ?? [];
          const byNo = new Map();
          for (const d of rows) {
            const no = String(d.no ?? '');
            if (no) byNo.set(no, (byNo.get(no) ?? 0) + 1);
          }
          const keys = Object.keys(r.answerKey ?? {});
          const matchable = keys.filter((no) => byNo.get(no) === 1 && r.answerKey[no]?.answer).length;
          const duplicated = keys.filter((no) => (byNo.get(no) ?? 0) > 1 && r.answerKey[no]?.answer).length;
          const unmatched = keys.filter((no) => !byNo.has(no) && r.answerKey[no]?.answer).length;
          previewEl.textContent = selected
            ? `可唯一匹配 ${matchable} 题 · 重复题号 ${duplicated} 个（将跳过） · 未匹配 ${unmatched} 个`
            : '请选择答案对应的试卷，系统会先核对题号。';
          applyKeyBtn.disabled = !selected || matchable === 0;
          if (selected && matchable) applyKeyBtn.textContent = `确认并填入 ${matchable} 题`;
          else applyKeyBtn.textContent = '确认后填入待校对';
        };
        scopeSelect?.addEventListener('change', updateKeyPreview);
        updateKeyPreview();
        applyKeyBtn.addEventListener('click', async () => {
          if (!selected) return;
          applyKeyBtn.disabled = true;
          applyKeyBtn.textContent = '写入中…';
          try {
            const res = await proof.applyAnswerKey(r.answerKey ?? {}, { batchId: selected.batchId });
            const failed = Array.isArray(res.failed) ? res.failed : [];
            const resultEl = out.querySelector('[data-answer-key-result]');
            resultEl.innerHTML = `<div class="badge ${res.ambiguous.length || res.unmatched.length || failed.length ? 'warn' : 'ok'}">已补 ${res.filled} 题${failed.length ? `，失败 ${failed.length} 题` : ''}</div>
              ${failed.length ? `<p class="hint" style="margin:6px 0 0;color:#b42318">写入失败：${esc(failed.slice(0, 10).map((f) => `第 ${f.no || f.id} 题（${f.reason}）`).join('；'))}${failed.length > 10 ? '…' : ''}</p>` : ''}
              ${res.ambiguous.length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">重复题号已跳过：${esc(res.ambiguous.join('、'))}</p>` : ''}
              ${res.unmatched.length ? `<p class="hint" style="margin:6px 0 0;color:#8a6100">试卷中没有这些题号：${esc(res.unmatched.join('、'))}</p>` : ''}`;
            applyKeyBtn.textContent = failed.length ? '部分失败，可重试剩余项' : '已写入所选试卷';
            await refreshStats();
            toast(`答案文件：成功 ${res.filled} 题${failed.length ? `，失败 ${failed.length} 题` : ''}`, 6000);
          } catch (err) {
            applyKeyBtn.disabled = false;
            applyKeyBtn.textContent = '重试写入';
            out.querySelector('[data-answer-key-result]').textContent = humanError(err);
          }
        });
        out.querySelector('[data-go-proof-2]').addEventListener('click', () => goScreen('proof'));
        return;
      }
      el.querySelector('[data-count]').textContent = `${r.parsed} 题${r.title ? ' · ' + r.title : ''}`;
      const failed = Array.isArray(r.failedPages) ? r.failedPages : [];
      const reportRows = r.qualityReport?.rows ?? [];
      const reportBad = reportRows.filter((x) => x.level === 'bad').length;
      const reportWarn = reportRows.filter((x) => x.level === 'warn').length;
      const reportChecked = reportRows.some((x) => x.level !== 'na');
      const warningCount = Array.isArray(r.warnings) ? r.warnings.length : 0;
      const reviewCount = Math.max(reportWarn, warningCount);
      const intakeState = reportBad
        ? { level: 'bad', text: `结构检查：${reportBad} 项未达标` }
        : reviewCount
          ? { level: 'warn', text: `${reviewCount} 条提醒需核对` }
          : reportChecked
            ? { level: 'ok', text: '结构检查完成，内容仍需对照原卷' }
            : { level: 'warn', text: '解析完成，质量尚未核验' };
      // 结果就地展开：先给一行关键数字，明细收进折叠，别用 11 行表格顶满屏
      const knobs = [
        `切出 <b>${r.parsed}</b> 题`,
        `新增草稿 <b>${r.created}</b>`,
        (r.skipped ?? 0) ? `<span style="color:var(--warn)">跳过重复 ${r.skipped}</span>` : '',
        (r.refreshed ?? 0) ? `已刷新旧图 <b>${r.refreshed}</b>` : '',
        (r.pending ?? null) != null ? `队列共 <b>${r.pending}</b> 题` : '',
        (r.answers ?? 0) ? `答案 ${r.answers}` : '',
        (r.formulasDecoded ?? 0) ? `公式 ${r.formulasDecoded}${(r.formulasFailed ?? 0) ? `（${r.formulasFailed} 个没读出）` : ''}` : '',
        (r.withImage ?? 0) ? `带图 ${r.withImage}` : '',
        r.quality ? qualityLabel(r.quality) : '',
        failed.length ? `<span style="color:var(--bad)">失败页 ${failed.length}</span>` : '',
      ].filter(Boolean).join(' · ');
      const run = r.run ?? null;
      const runCard = run ? `<div class="run-ledger" data-run-ledger>
        <div class="row" style="gap:8px;flex-wrap:wrap">
          <b>本次导入</b>
          <span class="badge">${esc(run.file || '文件')}</span>
          <span class="badge ${run.failedPages.length ? 'warn' : 'ok'}">${run.pages ? `成功 ${run.okPages} / 共 ${run.pages} 页` : `生成 ${run.created} 题`}</span>
          <span class="badge">${(run.durationMs / 1000).toFixed(1)} 秒</span>
          <span class="badge">${run.costCNY > 0 ? `约 ¥${run.costCNY.toFixed(3)}` : '本机解析 · ¥0'}</span>
        </div>
        ${run.failedPages.length ? `<div style="margin-top:8px;color:var(--bad);font-size:var(--f-sm)">
          失败页：${run.failedPages.map((f) => `第 ${f.page ?? '?'} 页（${esc(f.reason)}）`).join('、')}
          <div class="hint" style="margin-top:4px">失败页没有生成草稿，不会静默丢掉；可在下方只重导失败页。</div>
        </div>` : ''}
      </div>` : '';
      out.innerHTML = `
        <div class="intake-result">
          <div class="result-title">
            <span class="badge ${intakeState.level}"><span class="dot ${intakeState.level}"></span>${esc(intakeState.text)}</span>
            <span style="font-size:var(--f-sm)">${knobs}</span>
          </div>
          ${runCard}
          <div class="row" style="gap:8px;margin-top:8px">
            <button class="btn btn-primary" data-go-proof-2>去校对逐题确认</button>
            ${r.kind === 'pdf' && r.quality?.level === 'poor' ? '<button class="btn" data-pdf-retry>文字层质量差，转图片识别</button>' : ''}
            <span class="hint" style="margin:0">带图的题在校对里能看到图</span>
          </div>
          ${failedPagesHtml(failed)}
          ${qualityReportHtml(r.qualityReport)}
          <details>
            <summary>详细数据</summary>
            <table style="margin-top:8px">
              <thead><tr><th>结果</th><th>数量</th></tr></thead>
              <tbody>
                <tr><td>切出题目</td><td>${r.parsed}</td></tr>
                <tr><td>生成草稿</td><td>${r.created}</td></tr>
                ${(r.skipped ?? 0) ? `<tr><td>跳过重复</td><td>${r.skipped}（队列里已有同样的题号+题干）</td></tr>` : ''}
                ${(r.refreshed ?? 0) ? `<tr><td>刷新旧草稿的图</td><td>${r.refreshed}（用这次解析出的图替换，题干/答案没动）</td></tr>` : ''}
                ${(r.pending ?? null) != null ? `<tr><td>待校对队列</td><td>共 ${r.pending} 题${(r.pending ?? 0) > (r.created ?? 0) ? '（含更早导入的旧草稿）' : ''}</td></tr>` : ''}
                <tr><td>提到答案</td><td>${r.answers ?? 0}</td></tr>
                ${r.kind === 'pdf' ? `<tr><td>PDF 页数</td><td>${r.pages}</td></tr>` : ''}
                ${r.kind === 'pdf-image' ? `<tr><td>PDF 页数</td><td>已识别 ${r.pages} / 共 ${r.totalPages ?? r.pages}</td></tr>` : ''}
                ${r.kind === 'image' ? `<tr><td>识别字数</td><td>${r.chars}</td></tr>` : ''}
                ${r.images == null ? '' : `<tr><td>读到图片</td><td>${r.images}</td></tr>`}
                <tr><td>带图的题</td><td>${r.withImage}</td></tr>
                ${r.kind === 'pdf' ? `<tr><td>表格结构</td><td>${r.tables ?? 0}</td></tr>` : ''}
                <tr><td>公式总数</td><td>${r.formulas ?? 0}</td></tr>
                <tr><td>公式已转 LaTeX</td><td>${r.formulasDecoded ?? 0}</td></tr>
                <tr><td>公式仍读不出</td><td style="color:${(r.formulasFailed ?? 0) ? 'var(--warn)' : 'inherit'}">${r.formulasFailed ?? 0}</td></tr>
                ${r.mathNote ? `<tr><td>公式渲染回读</td><td>${esc(r.mathNote)}</td></tr>` : ''}
                ${r.splitStats ? `<tr><td>切题体检</td><td>切出 <b>${r.splitStats.count}</b> 题 · 原文约 ${r.splitStats.sourceNos} 个题号 · 缺号 ${r.splitStats.missing} · 公式/图形占位 ${r.splitStats.placeholders}</td></tr>` : ''}
                ${r.splitStats ? `<tr><td>整卷覆盖率</td><td>${r.splitStats.sourceNos
                  ? `${Math.round(Math.min(1, r.splitStats.count / r.splitStats.sourceNos) * 1000) / 10}%（切出 ${r.splitStats.count} / 原文 ${r.splitStats.sourceNos} 个题号）${r.splitStats.missing ? ' · 有缺号，去校对页逐题核对' : ''}`
                  : '原文没读到可靠题号，无法计算；请对照原卷人工点数'}</td></tr>` : ''}
                ${r.quality ? `<tr><td>文本提取质量（不代表录题准确率）</td><td>${qualityLabel(r.quality)} · ${r.quality.score} 分${(r.quality.reasons ?? []).length ? `<div style="color:var(--ink-3);font-size:var(--f-xs)">${r.quality.reasons.map((x) => esc(x)).join('；')}</div>` : ''}</td></tr>` : ''}
              </tbody>
            </table>
            ${(r.tableImages ?? []).length ? `<div style="margin-top:10px;font-size:var(--f-sm)">
              <b>表格候选 ${r.tableImages.length} 张</b>
              <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
                ${r.tableImages.slice(0, 8).map((src) => `<img src="${esc(src)}" alt="表格候选" style="max-height:90px;max-width:180px;object-fit:contain;border:1px solid var(--line);border-radius:6px;background:#fff">`).join('')}
              </div>
              <div style="color:var(--ink-3);margin-top:6px">已作为题图附到题目；去校对可删除或移到相邻题。</div>
            </div>` : ''}
          </details>
        </div>
        ${(r.warnings ?? []).length ? `<div data-warnings style="margin-top:10px;padding:10px 12px;background:#fff7ed;border-radius:10px;color:#9a3412;font-size:var(--f-sm)">
          <b>体检报告（建议先看这几条）</b>
          <ul style="margin:6px 0 0;padding-left:18px">
            ${r.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}
          </ul>
        </div>` : ''}`;
      wireFailedRetry(out, failed, file.name);
      out.querySelector('[data-go-proof-2]').addEventListener('click', () => goScreen('proof'));
      out.querySelector('[data-pdf-retry]')?.addEventListener('click', () => retryAsImage(file));
      await refreshStats();
      if (r.quality?.level === 'poor') {
        toast('文字层质量较差，建议点“转图片识别”再跑一遍', 8000);
      }
      if (r.legacy) {
        toast('老格式 .doc：只读到了文字，公式和图片取不出。建议用 Word 另存为 .docx 再导一次', 8000);
      } else if ((r.formulasFailed ?? 0) > 0) {
        toast(`有 ${r.formulasFailed} 个公式没读出来（题干里显示为〔公式〕），其余 ${r.formulasDecoded} 个已转成 LaTeX`, 7000);
      } else if ((r.formulasDecoded ?? 0) > 0) {
        toast(`已生成 ${r.created} 条草稿；${r.formulasDecoded} 个公式已转成 LaTeX，请在校对里核对`, 7000);
      } else if (r.images === 0) {
        toast('没读到图片：如果卷子里确实有图，可能是图片以"对象/画布"形式嵌的，告诉我，我再看', 6000);
      } else {
        toast(`已生成 ${r.created} 条草稿，带图 ${r.withImage} 题`);
      }
    } catch (err) {
      if (err.code === 'E_PDF_NO_TEXT') {
        out.innerHTML = `<div class="badge warn"><span class="dot warn"></span>这个 PDF 没有文字层（是扫描件）</div>
          <p class="hint" style="margin:8px 0">可以把它当图片识别：公式、分栏更准，但每页要 10~40 秒，一次最多 20 页；剩下的请用「批量导入」分批做。</p>
          <button class="btn btn-primary" data-pdf-retry>转成图片识别</button>`;
        out.querySelector('[data-pdf-retry]')?.addEventListener('click', () => retryAsImage(file));
        return;
      }
      // A6：加密 PDF 以前直接甩英文 "No password given"
      if (/No password given|password.*(?:required|needed)|加密|密码/i.test(String(err.message))) {
        out.innerHTML = `<div class="badge warn"><span class="dot warn"></span>这份 PDF 设了密码，暂时读不了</div>
          <p class="hint" style="margin:8px 0">请用 Word / 浏览器 / Adobe 打开后「另存为无密码 PDF」，或让出题方发无密码版，再重新导入。其他文件不受影响。</p>`;
        return;
      }
      const hint = /fetch|connect|网络|超时|ECONN|识别|OCR/i.test(String(err.message))
        ? '<p class="hint" style="margin:8px 0 0">识别服务没连上。检查网络和设置页的云端 AI 连接，再试一次；Word/PDF 有文字层的不用模型。</p>'
        : '';
      out.innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(err, '导入失败'))}</span>${hint}${failedPagesHtml(err.failedPages)}`;
      wireFailedRetry(out, err.failedPages ?? [], file.name);
    }
  });

  // 整页拖拽：拖到题目录入任意位置，松手就导入
  const fileInput = el.querySelector('[data-file]');
  const dropOverlay = el.querySelector('[data-drop-overlay]');
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  const showDrop = (on) => { if (dropOverlay) dropOverlay.hidden = !on; };
  el.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    showDrop(true);
  });
  el.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    showDrop(true);
  });
  el.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) showDrop(false);
  });
  el.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    showDrop(false);
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    const ext = String(f.name).toLowerCase().match(/\.[^.]+$/)?.[0] ?? '';
    if (/\.(xlsx|xls|csv|tsv)$/.test(ext)) {
      toast('Excel/CSV 请用下面「表格 / 题卡」里的 Excel 导入', 6000);
      el.querySelector('[data-table-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (/\.json$/i.test(ext)) {
      toast('JSON 题卡请走下面「更多 · 低频功能 → JSON 题卡」，主入口只收 Word / PDF / 图片', 6000);
      if (moreBox) moreBox.open = true;
      el.querySelector('[data-json-card]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (!/\.(docx|doc|pdf|md|markdown|png|jpg|jpeg|webp|bmp)$/.test(ext)) {
      toast('主入口支持 Word / PDF / MD / 图片；JSON 题卡在「更多方式」里', 6000);
      return;
    }
    try {
      const dt = new window.DataTransfer();
      dt.items.add(f);
      fileInput.files = dt.files;
      fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      el.querySelector('[data-file-drop]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {
      toast('这个浏览器不支持拖拽，请点“选择文件”');
    }
  });

  // 顶部状态条已移除：保留空实现，供导入完成回调与 bindImportAi 复用（避免改动调用点）。
  const refreshStats = async () => {};

  // 就地材料变题：从 AI 助理搬来，复用同一条切题 / 草稿管线，结果进「待校对」。
  bindImportAi(el, {
    getText: () => ta?.value ?? '',
    getSubject: () => el.querySelector('[data-import-subject]')?.value || 'auto',
    refreshStats,
    goProof: () => goScreen('proof'),
    toast,
  });
  el.querySelector('[data-iai-go]')?.addEventListener('click', () => countEntry('ai'));
  try {
    if (sessionStorage.getItem('tiku.import.pending') === '1') {
      sessionStorage.removeItem('tiku.import.pending');
      if (moreBox) moreBox.open = true;
      el.querySelector('[data-import-ai]')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      toast('已到录题页：粘贴一段题，点「材料直接变题」就地取用');
    }
  } catch { /* 无痕模式忽略 */ }

  el.querySelector('[data-split]').addEventListener('click', async () => {
    countEntry('paste');
    const text = ta.value.trim();
    if (!text) { toast('先粘点内容'); return; }
    try {
      const imp = await import('../modules/importer/index.js');
      // 后台协作切题：规则全量 + 独立评估 + 低分 AI 兜底，界面只看到结果，没有任何新开关。
      const { body: cutBody } = imp.splitAnswerKey(text);
      let health = null;
      try { health = importer.preflight?.(cutBody) ?? null; } catch { /* 体检失败不影响切题 */ }
      const split = await imp.splitPaperAssisted(cutBody, {
        subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        dedupeByNo: !imp.shouldKeepDuplicateNos(cutBody),
        expected: health?.estimate,
      });
      const { title, questions: parsed } = split;
      const countEl = el.querySelector('[data-count]');
      if (countEl) countEl.textContent = `${parsed.length} 题${title ? ' · ' + title : ''}`;
      if (!preview) return;

      // 体检报告已在切题前算好（纯本地、零操作），下面只展示结果。
      // 识别概览：题型分布 / 答案命中 / 可疑（缺答案、题号缺口、图片占位符），数字都来自本次切题结果
      const stats = collectSplitStats(parsed, text);
      const typeCount = parsed.reduce((m, q) => { const k = ({ choice: '选择', fill: '填空', solve: '解答', judge: '判断' })[q.type] ?? q.type ?? '其他'; m[k] = (m[k] || 0) + 1; return m; }, {});
      const withAnswer = parsed.filter((q) => String(q.answer ?? '').trim()).length;
      const noAnswer = parsed.length - withAnswer;
      const lowConf = parsed.filter((q) => (q.confidence ?? 100) < 70).length;
      const suspicious = [];
      if (noAnswer) suspicious.push(`${noAnswer} 道缺答案`);
      if (stats.missing) suspicious.push(`${stats.missing} 个题号缺口`);
      if (stats.placeholders) suspicious.push(`${stats.placeholders} 处图片占位符`);
      if (lowConf) suspicious.push(`${lowConf} 道可信度偏低`);

      const healthHtml = health ? `<div class="health-line" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:6px">
          <span class="badge ${health.level === 'good' ? 'ok' : health.level === 'medium' ? 'warn' : 'bad'}">体检 ${health.score} · ${esc(health.levelText)}</span>
          <span class="hint" style="margin:0" title="${esc(health.auto?.applied?.join('、') ?? '')}">⚙ 系统已自动选好切题规则${health.auto?.applied?.length ? '（' + health.auto.applied.length + ' 项）' : ''}，不用你设置</span>
        </div>` : '';
      const healthDetail = health ? `<div class="hint" style="margin:4px 0 0;font-size:var(--f-xs);color:var(--ink-3)">${esc(health.advice || '')}</div>` : '';

      const paperBoundaryHtml = Array.isArray(split.paperBoundaries) && split.paperBoundaries.length
        ? `<div class="intake-warn" role="alert" style="margin:0 0 10px;padding:10px 12px;border:1px solid var(--warn);border-radius:9px">
            <b>发现疑似多套试卷（${split.paperBoundaries.length} 处边界）</b>
            <div style="margin-top:4px">当前仍会保留全部题目，但它们暂时属于同一批草稿。请先确认每套试卷的范围，不要把不同年份的题当成同一套卷。</div>
            <ul style="margin:6px 0 0;padding-left:20px">${split.paperBoundaries.map((b) => `<li>${esc(b.title)}（上一题 ${esc(b.previousQuestionNo || '—')} 后开始；新卷首题行 ${Number(b.firstQuestionLine) + 1}）</li>`).join('')}</ul>
          </div>`
        : '';
      const overview = `<div class="split-overview" style="border:1px solid var(--line);border-radius:10px;padding:9px 11px;margin-bottom:10px;background:var(--line-soft)">
        ${healthHtml}
        ${paperBoundaryHtml}
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <span class="badge ok">共 ${parsed.length} 题</span>
          <span class="badge">答案命中 ${withAnswer}/${parsed.length}</span>
          ${Object.entries(typeCount).map(([k, v]) => `<span class="badge">${k} ${v}</span>`).join('')}
        </div>
        <div class="hint" style="margin:0">${suspicious.length
          ? `⚠ 已重点标记：${suspicious.join(' · ')}——下面逐题核对，缺答案的不会瞎填。`
          : '✓ 题号连续、答案齐全，仍建议逐题核对。'}</div>
        ${healthDetail}
      </div>`;

      // 逐题可信度：confidence 由切题出口统一注入；原因置信度详情现算（和注入同源）
      const confRows = parsed.map((q, i) => {
        const d = q.confidence != null
          ? { score: q.confidence, level: q.confidenceLevel ?? (q.confidence >= 70 ? 'high' : 'low'), why: q.confidenceWhy ?? [] }
          : { score: 100, level: 'high', why: [] };
        const low = d.score < 70;
        return `<tr data-cf-row="${i}">
          <td class="mono">${esc(String(q.no || i + 1))}</td>
          <td>${esc(q.stem).slice(0, 60)}${d.why.length ? `<div class="cf-why" style="color:#9a3412;font-size:var(--f-xs);margin-top:2px">⚠ ${esc(d.why.join(' · '))}</div>` : ''}</td>
          <td>${({ choice: '选择', fill: '填空', solve: '解答', judge: '判断' })[q.type] ?? q.type}</td>
          <td>${q.options.length || '—'}</td>
          <td>${q.score ?? '—'}</td>
          <td>${esc(q.answer).slice(0, 12) || '<span style="color:var(--bad)">空</span>'}</td>
          <td data-cf-cell="${i}"><span class="badge ${low ? 'warn' : 'ok'}" title="${esc(d.why.join(' · '))}">${d.score}</span></td>
        </tr>`;
      }).join('');

      preview.innerHTML = parsed.length ? overview + `
        <table>
          <thead><tr><th style="width:40px">#</th><th>题干</th><th style="width:60px">题型</th><th style="width:50px">选项</th><th style="width:50px">分值</th><th style="width:60px">答案</th><th style="width:60px" title="可信度低=更容易切错，校对时优先核对">可信度</th></tr></thead>
          <tbody>${confRows}</tbody>
        </table>
        <div data-dup-zone style="margin-top:8px"></div>` : '<p style="color:var(--bad);margin:0">没切出题。检查题号是不是在行首。</p>';

      // ---- 跨批次查重（P1-A）：与已入库题库比对，异步补标注，只提示不删改 ----
      // 用户零操作：命中就地标注"疑似重复"，给三选按钮；不点则草稿照常进校对，人工闸门不变。
      const dupZone = preview.querySelector('[data-dup-zone]');
      if (dupZone && importer.findDuplicates) {
        try {
          const bank = await data.list('question', { limit: 500 });
          const rows = (bank?.rows ?? []).map((q) => ({ id: q.id, no: q.no, stem: q.stem, tags: q.tags }));
          const hits = importer.findDuplicates(parsed, rows);
          if (!hits.length) {
            dupZone.innerHTML = '<div class="hint" style="margin:6px 0 0;font-size:var(--f-xs)">✓ 已和题库比对：没发现重复题（相似度低于阈值不提示，宁可漏报不误伤）。</div>';
          } else {
            dupZone.innerHTML = `<div class="dup-head" style="margin:8px 0 4px;color:#8a6100;font-size:var(--f-sm);font-weight:600">⚠ 发现 ${hits.length} 道与题库已有题相似——是否已存在、怎么处理由你定，系统不替你删改：</div>`
              + hits.map((h, idx) => `<div class="dup-card" data-dup="${idx}" style="border:1px solid #f0d9a8;background:#fffbf2;border-radius:8px;padding:7px 9px;margin-bottom:6px;font-size:var(--f-xs)">
                  <div>第 <b>${esc(String(h.no ?? '—'))}</b> 题 ↔ 题库 <b>${esc(String(h.bankNo ?? h.bankId ?? ''))}</b> <span class="badge warn">相似度 ${h.similarity.toFixed(2)}</span></div>
                  <div class="hint" style="margin:3px 0;color:var(--ink-3)">已有：${esc(String(h.bankStem ?? '').slice(0, 46))}${h.tags?.length ? ' · ' + esc(Array.isArray(h.tags) ? h.tags.join('、') : h.tags) : ''}</div>
                  <div class="row" style="gap:6px;flex-wrap:wrap">
                    <button class="btn btn-xs" data-dup-act="skip" data-dup-i="${idx}">跳过本题</button>
                    <button class="btn btn-xs" data-dup-act="keep" data-dup-i="${idx}">仍然导入</button>
                    <button class="btn btn-xs" data-dup-act="tag" data-dup-i="${idx}">只并标签</button>
                    <span data-dup-out="${idx}" class="hint" style="margin:0"></span>
                  </div>
                </div>`).join('');
            // 三选处理：都是"模拟动作 + 明确告知真实语义"，不自动删改已有题
            dupZone.querySelectorAll('[data-dup-act]').forEach((b) => b.addEventListener('click', () => {
              const act = b.dataset.dupAct;
              const out = dupZone.querySelector(`[data-dup-out="${b.dataset.dupI}"]`);
              const h = hits[Number(b.dataset.dupI)];
              const msgs = {
                skip: `跳过：这道题不会进草稿；已有题 ${esc(String(h.bankNo ?? h.bankId ?? ''))} 不变。`,
                keep: `照常导入：草稿仍进「待校对」，与已有题并存，最后你来定。`,
                tag: `只并标签：不建草稿；标签「${esc(Array.isArray(h.tags) ? h.tags.join('、') : (h.tags || '') || '（无）')}」可加到已有题 ${esc(String(h.bankNo ?? h.bankId ?? ''))}（如需请到题库手动合并）。`,
              };
              if (out) out.textContent = msgs[act] ?? '';
            }));
          }
        } catch { /* 题库读不到（未登录/异常）就跳过查重，不影响导入 */ }
      }

      const res = await importer.createDrafts(text, {
        source: '粘贴导入', subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        splitResult: split,
      });
      await refreshStats();
      const subjectWarn = (res.warnings ?? []).filter((w) => /学科|未分类/.test(w));
      toast(`已生成 ${res.created} 条草稿 → 去「校对」逐题确认${split.paperBoundaries?.length ? '。注意：检测到多套试卷，当前仍在同一批次，请先分卷核对' : ''}${subjectWarn.length ? '。' + subjectWarn.join('；') : ''}`, 9000);
    } catch (err) { toastError(err); }
  });

  el.querySelectorAll('[data-import-subject-btn]').forEach((btn) => btn.addEventListener('click', () => {
    const v = btn.dataset.importSubjectBtn;
    const input = el.querySelector('[data-import-subject]');
    if (input) input.value = v;
    saveSubject(v);                       // 切页 / 重绘 / 刷新都不丢
    el.querySelectorAll('[data-import-subject-btn]').forEach((x) => {
      x.setAttribute('aria-pressed', x === btn ? 'true' : 'false');
    });
    const label = el.querySelector('[data-subject-current]');
    if (label) label.textContent = subjectLabelOf(v);
    try { showSubjectHint(ta?.value ?? ''); } catch { /* 重算判定提示失败不影响选择 */ }
    try { toast(`本次导入学科：${subjectLabelOf(v)}`, 2500); } catch { /* 提示失败不影响选择本身 */ }
  }));

  await refreshStats();
  // 题库页旧链接 / 引导里带着「要新建题目」的标记过来时，就地展开编辑器
  try {
    if (sessionStorage.getItem('tiku.import.openEditor') === '1') {
      sessionStorage.removeItem('tiku.import.openEditor');
      await openNewQuestion();
    }
  } catch { /* 无痕模式忽略 */ }
}
