// 设置：把数据、题库盘点、安装、诊断收在一页，左侧只留一个入口
import * as auth from '../modules/auth/index.js';
import * as ai from '../modules/ai/index.js';
import { IS_LITE } from '../edition.js';
import { modelOptions, purposeModelOptions, modelById, AI_PURPOSES, PURPOSE_RECOMMEND, DEFAULT_OCR_MODEL, DEFAULT_CHAT_MODEL, VENDOR_LABEL } from '../modules/ai/catalog.js';
import { goScreen, toast, sidebarPrefs, setAutoSide, setAutoFocus } from '../modules/shell/index.js';
import { pageHeader } from '../ui/kit.js';
import { renderInventoryInto } from './bank-inventory.js';
import * as search from '../modules/search/index.js';
import { openChapterManager } from './bank/chapter-ui.js';
import { loadChapters } from './bank/chapter-wire.js';
import { createProgress } from '../ui/progress.js';
import { humanError } from '../ui/errors.js';
import { openDiagramStudio } from './settings/diagram-studio.js';

export const meta = { id: 'settings', title: '设置', group: '设置', badge: '数据/安装' };

function card(title, desc, items, tone = '') {
  return `<div class="card">
    <div class="row" style="margin-bottom:4px">
      <h2 style="margin:0">${title}</h2>
      ${tone ? `<span class="badge ${tone}">${tone === 'warn' ? '谨慎' : ''}</span>` : ''}
    </div>
    <p class="hint" style="margin:0 0 10px">${desc}</p>
    <div class="row" style="gap:6px;flex-wrap:wrap">
      ${items.map(([label, screen, note]) => `<button class="btn" data-go="${screen}" title="${note}">${label}</button>`).join('')}
    </div>
  </div>`;
}

/** 折叠区里「自定义模型名」：只选厂商 + 填名字，Base URL 由服务端白名单决定 */
function customBlock(kind) {
  const opts = Object.entries(VENDOR_LABEL)
    .map(([v, l]) => `<option value="${v}">${l}</option>`).join('');
  return `<div data-ai-${kind}-custom style="display:none;margin-top:6px">
    <select data-ai-${kind}-vendor style="width:100%">${opts}</select>
    <input data-ai-${kind}-name placeholder="填该厂商的模型名，例如 glm-4.5" style="width:100%;margin-top:6px">
  </div>`;
}

export async function render(el) {
  const s = await auth.session().catch(() => null);
  if (!s) { await goScreen('login'); return; }
  if (s.role === 'student') { await goScreen('student-home'); return; }
  const lite = IS_LITE;

  el.innerHTML = pageHeader({
    title: '设置',
    lede: lite ? '单机版：本地题库/录题/组卷可直接用；云同步、云端账号、教师社区、AI 需要联网或配置后才能用。' : '数据、题库盘点、安装和 AI 设置都在这里；日常教学不用进这一页。',
  }) + `

    ${card('数据安全', '题库和草稿都在本机；换电脑前先导出一份。', [
      ['备份与恢复', 'backup', '导出/导入题库和设置'],
      ['多设备同步', 'sync', '需要联网；用文件包在电脑间搬题库'],
      ['存储清理', 'storage', '只清理文件，不动题目'],
      ['回收站', 'trash', '已删除的题还能恢复'],
    ])}

    ${card('备课工具', '补答案、看诊断、把卷子发给同事。', [
      ['补答案', 'answer-fill', '缺答案 / 缺解析队列'],
      ['AI 助理', 'assistant', '需要联网和 AI 配置'],
      ['分享试卷', 'share', '导出 JSON 给同事'],
      ['AI 用量与花费', 'usage', '真实 token / 金额 / 预算'],
    ])}

    <div class="card">
      <div class="row" style="margin-bottom:4px"><h2 style="margin:0">动态演示</h2><span class="badge">实验功能</span></div>
      <p class="hint" style="margin:0 0 10px">给题目生成可播放的函数 / 几何教具，确认后随题保存，讲评和黑板都能用。已从看题弹窗挪到这里，后续会继续优化。</p>
      <button class="btn btn-primary" data-diagram-studio>选题并生成教具…</button>
    </div>

    <div class="card">
      <div class="row" style="margin-bottom:4px"><h2 style="margin:0">界面</h2><span class="spacer"></span><span class="badge">默认图标窄栏</span></div>
      <p class="hint" style="margin:0 0 10px">侧栏默认收成 64px 图标栏；<span class="kbd">Ctrl+B</span> 或点顶栏 ☰ 展开/收起。</p>
      <label class="row" style="gap:7px;font-size:var(--f-sm);margin:7px 0">
        <input type="checkbox" data-ui-auto-side> 自动隐藏侧栏（鼠标移到最左边缘才滑出，移开自动收回）
      </label>
      <label class="row" style="gap:7px;font-size:var(--f-sm);margin:7px 0">
        <input type="checkbox" data-ui-auto-focus> 校对 / 电子黑板自动进入专注模式（Esc 或右上角退出）
      </label>
    </div>

    <div class="card">
      <div class="row" style="margin-bottom:4px"><h2 style="margin:0">教材章节</h2></div>
      <p class="hint" style="margin:0 0 10px">按教学进度铺章节树；题库里「按进度找」用的就是这套目录。这里也能增删改。</p>
      <button class="btn" data-chapter-manage>管理教材章节</button>
    </div>

    <details class="card" data-inventory>
      <summary style="cursor:pointer;font-weight:700">题库盘点（点开查看）</summary>
      <p class="hint" style="margin:8px 0 10px">只读统计本机题库的科目 / 题型 / 知识点分布；展开时才计算，不会改动任何题目。</p>
      <div data-inventory-body></div>
    </details>

    ${lite ? `<div class="card">
      <div class="row"><h2 style="margin:0">AI 接入</h2><span class="spacer"></span><span class="badge" data-ai-state></span></div>
      <p class="hint" style="margin:6px 0 10px">单机版不代付 AI 费用：本地题库、录题、组卷可直接用；云端识别需要联网并在线上版里配置一把 API Key。已识别好的题目 / 讲义数据包导入即可用，不需要联网。</p>
      <div class="row" style="gap:8px;flex-wrap:wrap"><button class="btn btn-primary" data-go="backup">导入题目 / 讲义数据包</button></div>
    </div>` : `<div class="card">
      <div class="row"><h2 style="margin:0">AI 识别与解析</h2><span class="spacer"></span><span class="badge" data-ai-state></span></div>
      <p class="hint" style="margin:6px 0 10px">整页试卷识别、公式 OCR、补答案、讲评建议、出卷润色都在这里。<b>默认 BYOK：把你的 API Key 整段贴进来，点「自动识别并配置」</b> —— 哪家厂商、地址、模型、协议，系统自己认、自己配、当场验证。费用走你自己的账号，平台不代付、只记账（用了多少 token、折合多少钱，可在用量里查）。Key 只存服务器，浏览器不留明文。</p>
      <div class="row" style="gap:8px;flex-wrap:wrap;align-items:flex-start">
        <textarea data-ai-key rows="2" placeholder="在这里粘贴 API Key…（智谱两段式、sk- 开头都行，不用管是哪家）" style="flex:1;min-width:240px;padding:9px 11px;border:2px solid var(--brand,#3370ff);border-radius:10px;font:13px/1.6 ui-monospace,Menlo,Consolas,monospace;background:var(--surface,#fff);color:var(--ink,#1f2329);resize:vertical"></textarea>
        <button class="btn btn-primary" data-ai-identify style="min-height:52px;padding:0 20px;white-space:nowrap">自动识别并配置</button>
      </div>
      <div data-ai-identify-result class="hint" style="margin-top:10px;line-height:1.8"></div>
      <div data-ai-ready-hint class="hint" style="margin-top:8px"></div>
      <div class="row" style="gap:8px;flex-wrap:wrap;margin-top:10px">
        <button class="btn btn-xs" data-ai-test>检查识别 / 推理 / 第二把 Key</button>
        <button class="btn btn-xs" data-ai-clear>清除自带 Key</button>
      </div>
      <div data-ai-test-result class="hint" style="margin-top:10px;line-height:1.7"></div>
      <details style="margin-top:12px;border-top:1px solid var(--line,#e4e7ec);padding-top:10px">
        <summary style="cursor:pointer;display:inline-block;padding:7px 14px;border:1px solid #bfd4ff;border-radius:8px;background:#f2f7ff;color:#1d4ed8;font-size:13px;font-weight:700">⚙ 换模型 / 按用途配（13 个可选，含自定义）</summary>
        <div style="margin-top:10px">
          <label class="hint" style="display:block">识别模型（整页 / 公式）<br><select data-ai-ocr-model style="width:100%">${modelOptions('ocr', DEFAULT_OCR_MODEL)}</select></label>
          ${customBlock('ocr')}
          <label class="hint" style="display:block;margin-top:10px">全局推理模型（兜底：没单配用途的调用都走它）<br><select data-ai-chat-model style="width:100%">${modelOptions('chat', DEFAULT_CHAT_MODEL)}</select></label>
          ${customBlock('chat')}
          <div style="margin-top:14px;border-top:1px dashed var(--line,#e4e7ec);padding-top:10px">
            <b style="font-size:13px">按用途配模型（可选）</b>
            <p class="hint" style="margin:4px 0 8px">不配就走上面的全局兜底。<b>配了，这类任务就固定用它</b>：被限流时如实报错，不会偷偷换成别的模型。</p>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:10px">
              ${AI_PURPOSES.map((p) => {
                const rec = modelById(PURPOSE_RECOMMEND[p.id]);
                const recTxt = rec ? ` · 推荐 ${VENDOR_LABEL[rec.vendor]} ${rec.label}` : '';
                return `<label class="hint" style="display:block">${p.label}<br><select data-ai-purpose="${p.id}" style="width:100%">${purposeModelOptions('')}</select><span style="display:block;margin-top:2px">${p.note}${recTxt}</span></label>`;
              }).join('')}
            </div>
          </div>
          <label class="hint" style="display:block;margin-top:10px">第二把 Key（高级，一般不用填）<br><input data-ai-key2 type="password" placeholder="只有同时用两家、上面的自动识别不够时才需要" style="width:100%"></label>
          <label class="hint" style="display:block;margin-top:10px">百度千帆 Key（要用 PaddleOCR-VL 才填）<br><input data-ai-key-paddle type="password" placeholder="bce-v3/ALTAK-… 只存服务器，留空 = 保持不变" style="width:100%"></label>
          <label class="hint" style="display:block;margin-top:10px">百度 appid（报「invalid_appId」才填，一般留空）<br><input data-ai-paddle-appid placeholder="app-xxxxxx，留空 = 不设置" style="width:100%"></label>
          <p class="hint" style="margin-top:8px">上面用「自动识别并配置」贴的 Key 会自动放到对的槽位——智谱放主位、别家放第二位。<b>百度 Key 单独一格</b>：想用 PaddleOCR-VL 识别（全科、公式表格手写最强），把百度千帆的 API Key 贴进上面那格，再把「识别模型」选成 PaddleOCR-VL 1.6；它不会被 DeepSeek 那把 Key 挤掉。默认组合仍是智谱 GLM-OCR + GLM-4-Flash。</p>
          <button class="btn btn-primary" data-ai-save style="margin-top:8px">保存上面的高级设置</button>
        </div>
      </details>
    </div>`}
    ${card('安装', '装到桌面后，断网也能打开。', [
      ['装桌面', 'pwa', '安装/检查更新/离线状态'],
    ])}

    <div class="card">
      <div class="row"><b>题库检索索引</b><span class="spacer"></span><span class="hint" data-index-state></span></div>
      <div data-index-progress></div>
      <p class="hint" style="margin:8px 0 0">搜索用的本地目录，只在自己电脑上。导入大量题目后若发现搜不到，点一下重建；不会改题目，也不会上传。</p>
      <div class="row" style="gap:8px;margin-top:10px">
        <button class="btn btn-xs" data-rebuild-index>重建检索索引</button>
      </div>
    </div>

`;

  el.querySelectorAll('[data-go]').forEach((b) => {
    b.addEventListener('click', () => goScreen(b.dataset.go));
  });

  // 动态演示独立入口：选题 → 挂已有教具能力（从题库看题弹窗挪出）
  el.querySelector('[data-diagram-studio]')?.addEventListener('click', () => {
    openDiagramStudio().catch((err) => toast(humanError(err, '打开动态演示失败'), 5000));
  });

  const ui = sidebarPrefs();
  const autoSide = el.querySelector('[data-ui-auto-side]');
  const autoFocus = el.querySelector('[data-ui-auto-focus]');
  if (autoSide) { autoSide.checked = Boolean(ui.autoSide); autoSide.addEventListener('change', () => setAutoSide(autoSide.checked)); }
  if (autoFocus) { autoFocus.checked = Boolean(ui.autoFocus); autoFocus.addEventListener('change', () => setAutoFocus(autoFocus.checked)); }

  // 教材章节管理：原来藏在题库「题库维护 → 更多」里，那个入口按要求删掉后，
  // 功能挪到设置页（不能丢）。打开弹窗后重新读一次章节，保证题库下拉也是最新的。
  el.querySelector('[data-chapter-manage]')?.addEventListener('click', async () => {
    await openChapterManager();
    await loadChapters().catch(() => []);
  });

  // 题库盘点收进设置：展开时才统计，避免每次进设置都全表读一遍。
  const inv = el.querySelector('[data-inventory]');
  let invLoaded = false;
  inv?.addEventListener('toggle', () => {
    if (!inv.open || invLoaded) return;
    invLoaded = true;
    renderInventoryInto(inv.querySelector('[data-inventory-body]'), { compact: true }).catch(() => {});
  });

  el.querySelector('[data-rebuild-index]')?.addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    const st = el.querySelector('[data-index-state]');
    if (btn.disabled) return;
    btn.disabled = true;
    if (st) st.textContent = '正在重建…';
    const idxP = createProgress(el.querySelector('[data-index-progress]'));
    idxP.busy('正在重建检索索引…');
    try {
      const r = await search.rebuildIndex({ onProgress: ({ done }) => {
        if (st) st.textContent = `已处理 ${done} 题…`;
        idxP.busy(`已处理 ${done} 题…`);
      } });
      if (st) st.textContent = `完成，共 ${r.total} 题`;
      idxP.done(`重建完成，共 ${r.total} 题`);
    } catch (e) {
      if (st) st.textContent = `重建失败：${humanError(e)}`;
      idxP.fail('重建失败：' + humanError(e));
    } finally {
      btn.disabled = false;
    }
  });

  let aiStatus = null;   // 服务端返回的脱敏配置（不含 Key）
  const q = (sel) => el.querySelector(sel);
  const paintAi = () => {
    const state = q('[data-ai-state]');
    if (!state) return;
    if (lite) { state.textContent = '本机识别'; return; }
    const t = ai.lastTest();
    const detail = aiStatus ? ` · ${aiStatus.ocrLabel} / ${aiStatus.chatLabel}` : '';
    if (aiStatus?.locked) {
      state.textContent = 'Key 已锁定 · 需要本人重新粘贴一次 Key 才能继续用';
      state.style.color = '#b54708';
      return;
    }
    state.style.color = '';
    // 选了 PaddleOCR-VL 却没填百度 Key，是最容易踩的坑：早说清楚，别等识别失败才猜。
    if (aiStatus?.ocrModelId === 'paddleocr-vl' && !aiStatus.hasPaddleKey) {
      state.textContent = '⚠ 识别模型是 PaddleOCR-VL，但还没填百度千帆 Key（在下面高级设置里）';
      state.style.color = '#b54708';
      return;
    }
    if (t?.ok) state.textContent = '已接通' + detail;
    else state.textContent = (aiStatus
      ? (aiStatus.hasKey ? '自带 Key · 已就绪（未验证）' : '未配置 Key · 需自带')
      : '正在连接服务端…') + detail;
  };
  paintAi();

  // 「测试连接」：真实打识别 + 推理 + 第二把 Key 三条链路，把结果翻译成人话。
  // 用 textContent 逐行渲染，绝不把接口返回的文字拼进 innerHTML。
  const testBtn = el.querySelector('[data-ai-test]');
  testBtn?.addEventListener('click', async () => {
    const box = el.querySelector('[data-ai-test-result]');
    const line = (txt, tone) => {
      const d = document.createElement('div');
      d.textContent = txt;
      if (tone === 'ok') d.style.color = '#1a7f37';
      if (tone === 'bad') d.style.color = '#c0392b';
      if (tone === 'tip') { d.style.color = '#8a6d1f'; d.style.marginLeft = '14px'; }
      box.appendChild(d);
    };
    box.textContent = '';
    testBtn.disabled = true;
    line('正在真实调用识别、推理、第二把 Key 三条链路…（最多 15 秒）');
    try {
      const r = await ai.testConnection();
      box.textContent = '';
      const rows = [['识别', r.ocr], ['推理', r.chat]];
      // 第二把 Key 是可选的：没配就显示一行灰字说明，不算失败
      if (r.secondary && r.secondary.configured !== false) rows.push(['第二把 Key', r.secondary]);
      else if (r.secondary) line('· 第二把 Key 未配置（可选，只有同时用两家厂商才需要）', 'tip');
      for (const [label, one] of rows) {
        line(`${one.ok ? '✓' : '✗'} ${label} · ${one.model || '未填模型'} · ${one.ms}ms${one.ok ? '' : ' — ' + one.error}`, one.ok ? 'ok' : 'bad');
        if (!one.ok && one.tip) line('→ ' + one.tip, 'tip');
      }
      line(r.ok ? 'AI 已接通，可以导入试卷了。' : 'AI 还没接通。按上面的提示处理后再测一次。', r.ok ? 'ok' : 'bad');
    } catch (e) {
      box.textContent = '测试过程出错：' + humanError(e);
    } finally {
      testBtn.disabled = false;
      paintAi();
    }
  });
  // 载入服务端当前配置（脱敏），回填模型下拉
  const readyHint = q('[data-ai-ready-hint]');
  const showReadyProblem = (err) => {
    if (!readyHint) return;
    const msg = String(err?.message || err || '');
    let txt;
    if (msg.includes('404') || msg.includes('not_found')) {
      txt = '云端服务还没更新到最新版（由平台维护，不用你操作）；本地调试时请重新双击 start-app.cmd。';
    } else if (msg.includes('登录') || err?.code === 'E_NO_CLOUD') {
      txt = '用自己的账号登录后，回来粘贴 Key 即可；这一步不需要填别的。';
    } else {
      txt = '暂时连不上云端服务（由平台维护）；本地调试时双击 start-app.cmd 即可。';
    }
    readyHint.textContent = '⚠ ' + txt;
    readyHint.style.color = '#8a6d1f';
  };
  if (!lite) ai.setupState().then((st) => {
    aiStatus = st;
    if (readyHint) readyHint.textContent = '';
    if (q('[data-ai-ocr-model]')) q('[data-ai-ocr-model]').value = st.ocrModelId;
    if (q('[data-ai-paddle-appid]')) q('[data-ai-paddle-appid]').value = st.paddleAppId || '';
    if (q('[data-ai-chat-model]')) q('[data-ai-chat-model]').value = st.chatModelId;
    for (const p of AI_PURPOSES) {
      const sel = q(`[data-ai-purpose="${p.id}"]`);
      if (sel) sel.value = (st.purposeModels && st.purposeModels[p.id]) || '';
    }
    for (const k of ['ocr', 'chat']) {
      const sel = q(`[data-ai-${k}-model]`), box = q(`[data-ai-${k}-custom]`);
      if (sel && box) box.style.display = sel.value === 'custom' ? 'block' : 'none';
    }
    paintAi();
  }).catch(showReadyProblem);

  const resultBox = q('[data-ai-test-result]');
  const line = (box, txt, tone) => {
    const d = document.createElement('div');
    d.textContent = txt;
    if (tone === 'ok') d.style.color = '#1a7f37';
    if (tone === 'bad') d.style.color = '#c0392b';
    if (tone === 'tip') { d.style.color = '#8a6d1f'; d.style.marginLeft = '14px'; }
    box.appendChild(d);
  };
  for (const k of ['ocr', 'chat']) {
    const sel = q(`[data-ai-${k}-model]`);
    sel?.addEventListener('change', () => {
      const box = q(`[data-ai-${k}-custom]`);
      if (box) box.style.display = sel.value === 'custom' ? 'block' : 'none';
    });
  }

  // 一步通：贴一把 Key → 服务端挨家试 → 认出厂商+配好模型+当场验证。
  // 识别成功后直接走 saveSetup 落库（复用既有保存逻辑），不让老师再点第二次。
  const identifyBtn = q('[data-ai-identify]');
  identifyBtn?.addEventListener('click', async () => {
    const box = q('[data-ai-identify-result]');
    const key = q('[data-ai-key]')?.value.trim();
    if (!box) return;
    box.textContent = '';
    if (!key) { line(box, '先把 Key 贴进上面的框，再点这个按钮。', 'bad'); return; }
    identifyBtn.disabled = true;
    line(box, '正在挨家试这把 Key（智谱 → DeepSeek → 通义 → 豆包，每家最多 8 秒）…');
    const identifyP = createProgress(box);
    identifyP.busy('正在挨家识别这把 Key…（最多 32 秒）');
    try {
      const r = await ai.identifyKey(key);
      if (!r.ok) {
        box.textContent = '';
        identifyP.fail('没认出来，看下面的建议');
        line(box, '这把 Key 没认出来，先别急。', 'bad');
        line(box, '→ 可能：复制时少了字符 / Key 已作废 / 是暂未支持的厂商', 'tip');
        line(box, '→ 可以：重新完整复制一次；或展开下面「换模型」手动填。不配也能用平台自带模型。', 'tip');
        return;
      }
      // 认出来了：自动落到对的槽位 + 设好这个厂商的推理模型，然后保存
      line(box, `✓ 认出是 ${r.label} 的 Key，接通了，正在配好…`, 'ok');
      const patch = {
        ocrModelId: aiStatus?.ocrModelId || DEFAULT_OCR_MODEL,
        chatModelId: r.chatModelId,
        purposeModels: {}, // 走这个厂商的推理默认，用途不再锁在智谱上
      };
      patch[r.field] = key; // 智谱→apiKey，别家→secondaryApiKey，服务端已判定
      const st = await ai.saveSetup(patch);
      aiStatus = st;
      ai.setTestResult(null);
      if (q('[data-ai-key]')) q('[data-ai-key]').value = '';
      if (q('[data-ai-chat-model]')) q('[data-ai-chat-model]').value = r.chatModelId;
      box.textContent = '';
      identifyP.done(`配好了，现在就能用（${r.label}）`);
      line(box, `✅ 配好了，现在就能用。Key 已识别为 ${r.label}，推理默认 ${r.chatModelId}。`, 'ok');
      line(box, '→ 以后在补答案、助理对话里随时换模型，系统会自动用对的那把 Key。', 'tip');
      paintAi();
    } catch (e) {
      box.textContent = '';
      identifyP.fail('识别没成功：' + humanError(e));
      line(box, '识别没成功：' + humanError(e), 'bad');
      line(box, '→ 服务端可能还没更新，或网络不通；展开下面「换模型」也能手动配。', 'tip');
    } finally { identifyBtn.disabled = false; }
  });

  // 只填一把 Key：保存到服务端，本地不留明文；模型组合一并提交
  const saveBtn = q('[data-ai-save]');
  saveBtn?.addEventListener('click', async () => {
    if (!resultBox) return;
    resultBox.textContent = '';
    line(resultBox, '正在保存…');
    saveBtn.disabled = true;
    try {
      const patch = {
        ocrModelId: q('[data-ai-ocr-model]')?.value || DEFAULT_OCR_MODEL,
        chatModelId: q('[data-ai-chat-model]')?.value || DEFAULT_CHAT_MODEL,
      };
      // 按用途配：空串 = 跟全局默认（服务端会删掉该键，不留脏值）
      patch.purposeModels = {};
      for (const p of AI_PURPOSES) {
        patch.purposeModels[p.id] = q(`[data-ai-purpose="${p.id}"]`)?.value || '';
      }
      const k1 = q('[data-ai-key]')?.value.trim();
      if (k1) patch.apiKey = k1;                 // 留空 = 保持原 Key 不变，不误清
      const k2 = q('[data-ai-key2]')?.value.trim();
      if (k2) patch.secondaryApiKey = k2;       // 跨厂商组合时才需要
      const kp = q('[data-ai-key-paddle]')?.value.trim();
      if (kp) patch.paddleApiKey = kp;          // 百度千帆专用，留空 = 保持原 Key
      patch.paddleAppId = q('[data-ai-paddle-appid]')?.value.trim() || ''; // 空串 = 清掉 appid
      for (const k of ['ocr', 'chat']) {
        if (patch[k + 'ModelId'] === 'custom') {
          patch[k + 'Custom'] = {
            vendor: q(`[data-ai-${k}-vendor]`)?.value || 'zhipu',
            name: q(`[data-ai-${k}-name]`)?.value.trim() || '',
          };
        }
      }
      const st = await ai.saveSetup(patch);
      aiStatus = st;
      ai.setTestResult(null);
      if (q('[data-ai-key]')) q('[data-ai-key]').value = '';
      if (q('[data-ai-key2]')) q('[data-ai-key2]').value = '';
      if (q('[data-ai-key-paddle]')) q('[data-ai-key-paddle]').value = '';
      // appid 是配置不是密钥，保存后回填（回显当前值，不是清空）
      if (q('[data-ai-paddle-appid]') && st.paddleAppId) q('[data-ai-paddle-appid]').value = st.paddleAppId;
      resultBox.textContent = '';
      const purposeCount = Object.values(patch.purposeModels).filter(Boolean).length;
      line(resultBox, '✓ 已保存：' + st.ocrLabel + ' / ' + st.chatLabel
        + (purposeCount ? `；已单独配 ${purposeCount} 个用途` : '；用途都跟全局默认')
        + '（Key 只存服务器，浏览器不留）', 'ok');
      line(resultBox, '点「检查识别是否可用」验证一下。', 'tip');
      paintAi();
    } catch (e) {
      resultBox.textContent = '';
      line(resultBox, '✗ ' + humanError(e), 'bad');
    } finally { saveBtn.disabled = false; }
  });

  q('[data-ai-clear]')?.addEventListener('click', async () => {
    if (!resultBox) return;
    try {
      const st = await ai.clearSetup();
      aiStatus = st;
      ai.setTestResult(null);
      paintAi();
      resultBox.textContent = '';
      line(resultBox, '✓ 已清除自带 Key。下次用 AI 前需重新贴一把（平台不代付）', 'ok');
    } catch (e) {
      resultBox.textContent = '';
      line(resultBox, '✗ ' + humanError(e), 'bad');
    }
  });

}
