// 改法记忆面板：看攒了哪些改法、停用/启用、从错例包重建。只在本地，不上传。
// ---------------------------------------------------------------------------
// 重建铁律：不整库覆盖。老师停用过的规则即使本次没被算出，也要留着（enabled:false），
// 否则下次重建又把停用的规则放出来，等于老师白点了一次。
// ---------------------------------------------------------------------------
import { askText } from '../../ui/ask.js';
import { confirmAction } from '../../ui/action.js';
import { toast } from '../../modules/shell/index.js';
import { esc } from '../../ui/util.js';
import { buildMemory, memoryLine, mergeKeepDisabled } from '../../modules/proof/correction-map.js';
import { humanize } from '../../modules/proof/wysiwyg.js';
import { loadMemory, saveMemory } from '../../modules/proof/correction-map-store.js';
import * as proof from '../../modules/proof/index.js';

/** 扫全部草稿的 change_log 重建记忆库（进入校对页 / 入库后调用） */
export async function rebuildMemory() {
  const current = await loadMemory();
  const drafts = await proof.list({ status: 'all' }).catch(() => []);
  const memory = mergeKeepDisabled(current, buildMemory(drafts));
  const saved = await saveMemory(memory);
  return saved.ok ? memory : null;
}

/**
 * 打开面板。onChanged(newMemory) 让校对页立刻刷新候选，不用等下次切题。
 */
export async function openMemoryPanel(onChanged) {
  let memory = await loadMemory();
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = '<div class="modal" data-mem-box role="dialog" aria-modal="true" aria-label="改法记忆" style="width:min(680px,96vw);max-height:92vh;overflow:auto"></div>';
  const box = back.querySelector('[data-mem-box]');

  const paint = () => {
    const rules = Array.isArray(memory?.rules) ? memory.rules : [];
    box.innerHTML = `
      <div class="row"><b>改法记忆</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
      <p class="hint" style="margin:8px 0 12px;white-space:pre-wrap">
${esc(memoryLine(memory))}
只给候选：老师点「采用」才写草稿，入库仍要逐题确认。公式 / 图片 / 选项字母不进规则。</p>
      <div data-mem-list style="display:grid;gap:6px;max-height:46vh;overflow:auto">
        ${rules.length ? rules.map((r, i) => `<div class="row" style="gap:6px;padding:6px 8px;border:1px solid var(--line);border-radius:9px;font-size:var(--f-sm);${r.enabled === false ? 'opacity:.55' : ''}">
          <span class="badge">${esc(String(r.field ?? ''))}</span>
          <span style="overflow-wrap:anywhere">${esc(humanize(r.from))} → ${esc(humanize(r.to))} <span class="hint">（${Number(r.hits) || 0} 次）</span></span>
          <span class="spacer"></span>
          <button class="btn btn-xs" data-toggle="${i}">${r.enabled === false ? '启用' : '停用'}</button>
        </div>`).join('') : '<p class="hint">还没有攒够改法。同一处改够 2 次才会记；改完题记得确认入库。</p>'}
      </div>
      <div class="row" style="justify-content:flex-end;gap:8px;margin-top:14px;flex-wrap:wrap">
        <button class="btn btn-xs" data-scan>重新扫描草稿</button>
        <button class="btn btn-xs" data-import>从错例包重建</button>
        <button class="btn btn-xs btn-primary" data-done>完成</button>
      </div>`;
    const done = () => { back.remove(); onChanged?.(memory); };
    back.onclick = (e) => { if (e.target === back) done(); };
    box.querySelector('[data-x]').addEventListener('click', done);
    box.querySelector('[data-done]').addEventListener('click', done);
    box.querySelectorAll('[data-toggle]').forEach((b) => b.addEventListener('click', async () => {
      const r = rules[Number(b.dataset.toggle)];
      if (!r) return;
      const next = { ...memory, rules: memory.rules.map((x) => x === r ? { ...x, enabled: x.enabled === false } : x) };
      const res = await saveMemory(next);
      if (!res.ok) { toast('这台设备存不下改法记忆（隐私模式？）'); return; }
      memory = next;
      paint();
    }));
    box.querySelector('[data-scan]').addEventListener('click', async () => {
      const m = await rebuildMemory().catch(() => null);
      if (!m) { toast('扫描失败：改法记忆存不下来'); return; }
      memory = m;
      paint();
      toast(`已扫描全部草稿：${memoryLine(memory)}`);
    });
    box.querySelector('[data-import]').addEventListener('click', async () => {
      const text = await askText({
        title: '粘贴错例包 JSON',
        hint: '把校对页「导出错例包」生成的 JSON 全文贴进来。只读文件文字，不上传、不改题库。',
        multiline: true,
        okText: '重建',
      });
      if (!text) return;
      let pack;
      try { pack = JSON.parse(text); } catch { toast('这不是合法 JSON，没改动'); return; }
      if (!/^tiku-feedback-v/.test(String(pack?.format ?? ''))) { toast('不是本校对的错例包，没改动'); return; }
      const ok = await confirmAction('会用错例包里的改动重建规则；你停用过的规则仍会保持停用。继续？', { title: '从错例包重建', okText: '重建' });
      if (!ok) return;
      const fresh = buildMemory(Array.isArray(pack.cases) ? pack.cases : []);
      const merged = mergeKeepDisabled(memory, fresh);
      const res = await saveMemory(merged);
      if (!res.ok) { toast('这台设备存不下改法记忆（隐私模式？）'); return; }
      memory = merged;
      paint();
      toast(`已重建：${memoryLine(memory)}`);
    });
  };

  paint();
  document.body.appendChild(back);
}
