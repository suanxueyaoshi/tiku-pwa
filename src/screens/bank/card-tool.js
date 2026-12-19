// 整卷转题卡：拖进 Word / PDF / JSON，在页面里直接转成题卡，可以导出也可以直接入库。
// 全部在浏览器里跑，不用 AI、不用装东西、不花钱。
import * as importer from '../../modules/importer/index.js';
import { toastError } from '../../ui/action.js';
import * as proof from '../../modules/proof/index.js';
import { toCard, validateCard, fromCard, fromCardFull, mergeCards, cardSummary, CARD_VERSION, attachImages } from '../../modules/importer/card.js';
import { toast } from '../../modules/shell/index.js';
import { esc, downloadText } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';

const TSV_HINT = '支持 .docx / .doc / .pdf（有文字层）/ .json';

/** 把文件读成 { card } 或 { text } */
async function readFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.json')) {
    const text = await file.text();
    let card;
    try { card = JSON.parse(text); } catch { throw new Error('这个 JSON 格式不对（不是合法 JSON）'); }
    return { kind: 'card', card };
  }
  if (name.endsWith('.docx')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const r = await importer.importDocxPreview?.(bytes);
    if (r) return { kind: 'text', text: r.text, title: r.title, images: r.images ?? [] };
    throw new Error('Word 解析失败');
  }
  if (name.endsWith('.pdf')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { parsePdf } = await import('../../modules/parser/pdf.js');
    const r = await parsePdf(bytes);
    if (!r.hasText) throw new Error('这个 PDF 没有文字层（是扫描件），页面内转不了；需要走识别');
    return { kind: 'text', text: r.text, title: file.name.replace(/\.pdf$/i, '') };
  }
  if (name.endsWith('.doc')) {
    throw new Error('.doc 请先用 Word 另存为 .docx');
  }
  throw new Error('只支持 .docx / .pdf / .json');
}

/**
 * 打开"整卷转题卡"工具。
 * @param {{ onDone?: () => void }} opts
 */
export function openCardTool({ onDone } = {}) {
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(900px,96vw);max-height:90vh;overflow:auto;padding:20px">
    <div class="row" style="margin-bottom:6px">
      <b style="font-size:var(--f-lg)">整卷转题卡</b>
      <span class="badge">页面内 · 不用 AI</span>
      <span class="spacer"></span>
      <button class="btn" data-close>关闭</button>
    </div>
    <p class="hint" style="margin:0 0 12px">
      拖进一份 <b>Word / PDF（有文字层）/ 题卡 JSON</b>，就地切成题目，导出成题卡或直接入库。<br>
      ${esc(TSV_HINT)}　·　扫描件和照片要识别，不在这个工具里。
    </p>

    <div data-drop style="border:2px dashed var(--line);border-radius:12px;padding:24px;text-align:center;color:var(--ink-3);cursor:pointer">
      把文件拖到这里，或 <b>点一下选文件</b>
      <input type="file" accept=".docx,.doc,.pdf,.json" data-file hidden>
    </div>

    <div data-out style="margin-top:14px"></div>
  </div>`;
  document.body.appendChild(mask);

  const out = mask.querySelector('[data-out]');
  const drop = mask.querySelector('[data-drop]');
  const input = mask.querySelector('[data-file]');

  mask.querySelector('[data-close]').addEventListener('click', () => mask.remove());
  mask.addEventListener('click', (e) => { if (e.target === mask) mask.remove(); });
  drop.addEventListener('click', () => input.click());
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--brand)'; });
  drop.addEventListener('dragleave', () => { drop.style.borderColor = 'var(--line)'; });
  drop.addEventListener('drop', (e) => {
    e.preventDefault();
    drop.style.borderColor = 'var(--line)';
    const f = e.dataTransfer?.files?.[0];
    if (f) handle(f);
  });
  input.addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) handle(f); });

  let current = null;   // 上一次的题卡

  async function handle(file) {
    out.innerHTML = '<span class="badge">解析中…</span>';
    try {
      const r = await readFile(file);
      let card;
      if (r.kind === 'card') card = r.card;
      else {
        const sp = importer.splitPaper(r.text);
        card = toCard({
          title: r.title || sp.title || file.name.replace(/\.[^.]+$/, ''),
          source: `整卷转题卡 · ${file.name}`,
          subject: sp.questions?.[0]?.subject || '',
          questions: attachImages(sp.questions.map((q) => ({
            no: q.no, type: q.type, stem: q.stem, options: q.options,
            answer: q.answer, solution: q.solution, score: q.score,
            subject: q.subject, group: q.group, part: q.part,
            materialId: q.materialId, materialRole: q.materialRole, blankNo: q.blankNo,
          })), r.images ?? []),
          // v2：语文材料组跟着题卡走（标准 C）
          materialGroups: (sp.materialGroups ?? []).map((g) => ({
            id: g.id, type: g.type, title: g.title, author: g.author, source: g.source,
            lead: g.lead, translation: g.translation, text: g.text, questionNos: g.questionNos,
          })),
        });
        card.warnings = sp.warnings ?? [];
      }
      show(card, file.name);
    } catch (err) {
      out.innerHTML = `<span class="badge bad"><span class="dot bad"></span>${esc(humanError(err))}</span>`;
    }
  }

  function show(card, fileName) {
    current = card;
    const v = validateCard(card);
    const sum = cardSummary(card);

    out.innerHTML = `
      <div class="row" style="gap:8px;margin-bottom:8px">
        <span class="badge ${v.ok ? 'ok' : 'bad'}"><span class="dot ${v.ok ? 'ok' : 'bad'}"></span>${v.ok ? '校验通过' : `${v.errors.length} 处必须改`}</span>
        <span class="badge">${sum.count} 题</span>
        <span class="badge">有答案 ${sum.withAnswer}</span>
        <span class="badge">带图 ${sum.withImage}</span>
        <span class="badge">${esc(sum.byType || '—')}</span>
      </div>

      ${v.errors.length ? `<div style="padding:10px 12px;background:#fef2f2;border-radius:10px;color:#b42318;font-size:var(--f-sm);margin-bottom:10px">
        <b>必须改（${v.errors.length}）</b><ul style="margin:6px 0 0;padding-left:18px">${v.errors.slice(0, 8).map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}

      ${v.warnings.length ? `<div style="padding:10px 12px;background:#fff7ed;border-radius:10px;color:#9a3412;font-size:var(--f-sm);margin-bottom:10px" data-warn>
        <b>建议看看（${v.warnings.length}）</b><ul style="margin:6px 0 0;padding-left:18px">${v.warnings.slice(0, 8).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        ${v.warnings.length > 8 ? `<p class="hint" style="margin:6px 0 0">还有 ${v.warnings.length - 8} 条…</p>` : ''}</div>` : ''}

      <table>
        <thead><tr><th style="width:56px">题号</th><th>题干</th><th style="width:80px">选项</th><th style="width:70px">答案</th></tr></thead>
        <tbody>
        ${card.questions.slice(0, 8).map((q) => `<tr>
          <td class="mono">${esc(String(q.no ?? ''))}</td>
          <td style="white-space:normal">${esc(String(q.stem).slice(0, 60))}</td>
          <td>${(q.options ?? []).length}</td>
          <td class="mono">${esc(String(q.answer || '—').slice(0, 8))}</td>
        </tr>`).join('')}
        </tbody>
      </table>

      <div class="row" style="gap:8px;margin-top:12px;flex-wrap:wrap">
        <button class="btn" data-export>导出题卡 JSON（${sum.count} 题）</button>
        <button class="btn btn-primary" data-save ${v.ok ? '' : 'disabled'}>直接导入题库（草稿）</button>
        <button class="btn" data-rules title="看看题卡格式要求">格式说明</button>
      </div>
      <p class="hint" style="margin:8px 0 0">文件名：${esc(fileName)}　·　题卡版本 v${CARD_VERSION}　·　导出的 JSON 可以给别的工具用，也可以再拖回来</p>`;

    out.querySelector('[data-export]')?.addEventListener('click', () => {
      downloadText(JSON.stringify(card, null, 2), `${(card.title || '题卡').replace(/[\\/:*?"<>|]/g, '_')}.json`);
      toast('题卡已导出（纯 JSON，可以存档/换设备/给别的工具）');
    });

    out.querySelector('[data-save]')?.addEventListener('click', async () => {
      try {
        const { questions, materialGroups } = fromCardFull(card);
        // 语文题卡：材料组先落库（组 id → 真实 materialId），草稿才挂得上
        if (materialGroups.length) {
          await importer.attachMaterialGroups(questions, materialGroups, {}).catch(() => {});
        }
        const r = await proof.addDrafts(questions);
        toast(`已导入 ${r.created} 条草稿 → 去「校对」确认${materialGroups.length ? `（含 ${materialGroups.length} 个材料组）` : ''}`, 6000);
        mask.remove();
        onDone?.();
      } catch (err) { toastError(err, 6000); }
    });

    out.querySelector('[data-rules]')?.addEventListener('click', () => {
      const sample = toCard({
        title: '示例卷',
        questions: [{ no: '1', type: 'choice', stem: '已知 $x^{2}=1$，则 $x=$', options: ['A. 1', 'B. -1', 'C. ±1', 'D. 0'], answer: 'C', solution: '两边开方' }],
      });
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.5);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
      box.innerHTML = `<div style="background:#fff;border-radius:14px;width:min(760px,94vw);max-height:86vh;overflow:auto;padding:20px">
        <div class="row"><b>题卡格式说明</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
        <p class="hint">最小能用的题卡就长这样（自己改都行）：</p>
        <pre style="white-space:pre-wrap;background:var(--line-soft);padding:12px;border-radius:10px;font-size:var(--f-xs)">${esc(JSON.stringify(sample, null, 2))}</pre>
        <p class="hint">必填：<code>format</code>、<code>version</code>、<code>questions[].stem</code>；选择题要 ≥2 个 <code>options</code>。<br>
        图片放在 <code>questions[].images</code>，用 data URL 或 http 地址都行。</p>
      </div>`;
      document.body.appendChild(box);
      box.querySelector('[data-x]').addEventListener('click', () => box.remove());
      box.addEventListener('click', (e) => { if (e.target === box) box.remove(); });
    });
  }
}
