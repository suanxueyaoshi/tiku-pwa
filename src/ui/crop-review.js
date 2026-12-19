// 切图预览：生成讲评卷之前让老师看一眼切得对不对。
// 以前自动/手动切完直接建卷，切歪一道只能删卷重传；这里能删、能调顺序、能重框。
// 纯函数 applyCropAction 可单测；openCropReview 返回整理后的 crops 或 null（取消）。

/** 分值只允许 0~100 的数字，空/非法值回退；不把 «5 分写死» 扩散到 UI 之外 */
export function normalizeScore(value, fallback = 5) {
  // 输入框清空时 Number('') 会变成 0，这里必须当成「没填」，别把分值悄悄改成 0 分。
  if (value === null || value === undefined || String(value).trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(100, Math.round(n * 2) / 2);   // 允许 0.5 分
}

/** 对切图列表做一次操作，返回新数组（不改原数组） */
export function applyCropAction(list, action) {
  const out = list.slice();
  const i = Number(action?.index);
  // 补一框：允许在空列表里补第一题（index 传 -1），也允许插到任意一题之后
  if (action?.type === 'insert') {
    if (!action.item) return out;
    const at = Number.isFinite(i) ? Math.max(-1, Math.min(out.length - 1, i)) : out.length - 1;
    out.splice(at + 1, 0, { ...action.item });
    return out;
  }
  if (!Number.isFinite(i) || i < 0 || i >= out.length) return out;
  switch (action?.type) {
    case 'remove':
      out.splice(i, 1);
      break;
    case 'up':
      if (i > 0) [out[i - 1], out[i]] = [out[i], out[i - 1]];
      break;
    case 'down':
      if (i < out.length - 1) [out[i + 1], out[i]] = [out[i], out[i + 1]];
      break;
    case 'replace':
      if (action.item) out[i] = { ...out[i], ...action.item };
      break;
    default:
      break;
  }
  return out;
}


/** 切图质量只做提示：缺号 / 重号 / 框太小；绝不据此自动通过。 */
export function cropQuality(list = []) {
  const nums = list.map((c) => Number(c?.no)).filter(Number.isFinite);
  const uniq = new Set(nums);
  const duplicates = [...uniq].filter((n) => nums.filter((x) => x === n).length > 1);
  const max = nums.length ? Math.max(...nums) : 0;
  const missing = [];
  for (let n = 1; n <= max; n += 1) if (!uniq.has(n)) missing.push(n);
  const badBox = list.filter((c) => {
    const b = c?.box;
    return Array.isArray(b) && b.length === 4 && (Number(b[2]) - Number(b[0]) < 20 || Number(b[3]) - Number(b[1]) < 20);
  }).length;
  return {
    count: list.length,
    missing,
    duplicates,
    badBox,
    warnings: [
      ...(missing.length ? [`缺题号 ${missing.join('、')}`] : []),
      ...(duplicates.length ? [`重题号 ${duplicates.join('、')}`] : []),
      ...(badBox ? [`${badBox} 个框过小`] : []),
    ],
  };
}

/** 点缩略图看大图：预览格只有 130px 高，讲评时看不清题干；大图可缩放，Esc / 点空白关闭。 */
export function openCropPreview(src, label = '', { onClose = null } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(1200px,96vw);max-height:94vh">
    <div class="modal-head"><b data-label></b><span class="spacer"></span>
      <button class="btn btn-xs" data-zoom-out title="缩小">−</button>
      <button class="btn btn-xs" data-zoom-fit title="适应窗口">适应窗口</button>
      <button class="btn btn-xs" data-zoom-in title="放大">＋</button>
      <button class="btn" data-close>关闭</button>
    </div>
    <div class="modal-body" data-stage style="overflow:auto;background:#0f172a;display:flex;min-height:50vh">
      <img data-img alt="" style="display:block;max-width:none;flex:0 0 auto;margin:auto;user-select:none;-webkit-user-drag:none">
    </div>
    <div class="modal-foot"><span class="hint">点上方的 ＋ / − 缩放；点图片外的空白处或按 Esc 关闭</span></div>
  </div>`;
  back.querySelector('[data-label]').textContent = label || '题目大图';
  document.body.appendChild(back);

  const img = back.querySelector('[data-img]');
  const stage = back.querySelector('[data-stage]');
  img.alt = label || '题目大图';
  let zoom = 1;
  let fitMode = true;
  let closed = false;
  const fitScale = () => {
    const nw = img.naturalWidth || 1;
    const nh = img.naturalHeight || 1;
    return Math.min(1, Math.max(0.05, (stage.clientWidth - 32) / nw), Math.max(0.05, (stage.clientHeight - 32) / nh));
  };
  const apply = () => {
    const nw = img.naturalWidth || 1200;
    const s = fitMode ? fitScale() : zoom;
    img.style.width = `${Math.max(1, Math.round(nw * s))}px`;
    img.style.height = 'auto';
  };
  img.addEventListener('load', apply, { once: true });
  img.src = src;
  if (img.complete && img.naturalWidth) apply();

  const close = () => {
    if (closed) return;
    closed = true;
    back.remove();
    onClose?.();
  };
  back.querySelector('[data-close]').addEventListener('click', close);
  back.addEventListener('click', (e) => { if (e.target === back || e.target === stage) close(); });
  back.querySelector('[data-zoom-in]').addEventListener('click', () => {
    zoom = Math.min(5, (fitMode ? fitScale() : zoom) * 1.5);
    fitMode = false;
    apply();
  });
  back.querySelector('[data-zoom-out]').addEventListener('click', () => {
    zoom = Math.max(0.25, (fitMode ? fitScale() : zoom) / 1.5);
    fitMode = false;
    apply();
  });
  back.querySelector('[data-zoom-fit]').addEventListener('click', () => { fitMode = true; apply(); });
  return { close };
}

export async function openCropReview(crops, { title = '切图预览', onRecrop = null, onInsert = null, defaultScore = 5, showScore = true, okText = '生成讲评卷', unit = '题' } = {}) {
  const score0 = normalizeScore(defaultScore);
  let list = crops.map((c) => ({ ...c, score: normalizeScore(c?.score, score0) }));
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(960px,96vw);max-height:90vh">
    <div class="modal-head"><b>${title}</b><span class="badge" data-count></span><span class="spacer"></span><button class="btn" data-cancel>取消</button></div>
    <div class="modal-body" style="overflow:auto"><div data-grid style="display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:10px"></div></div>
    <div class="modal-foot">
      <span class="hint">点题图看大图 · ${showScore ? '顺序即讲评顺序；确认后才会生成讲评卷' : '顺序即配对顺序；确认后才会写入这张卷子'}</span>
      <span class="hint" data-qa style="color:var(--amber,#9a5b00)"></span>
      ${showScore ? `<label class="hint" style="display:flex;align-items:center;gap:6px">整卷分值
        <input data-default-score type="number" min="0" max="100" step="0.5" value="${score0}" style="width:64px;padding:4px 6px">
        <button class="btn btn-xs" data-apply-score>应用到全部</button>
      </label>` : ''}
      <span class="spacer"></span>
      ${onInsert ? '<button class="btn" data-insert-end>补一框（放最后）</button>' : ''}
      <button class="btn" data-cancel>取消</button>
      <button class="btn btn-primary" data-ok>${okText}</button>
    </div>
  </div>`;
  document.body.appendChild(back);
  const grid = back.querySelector('[data-grid]');
  const countEl = back.querySelector('[data-count]');
  let preview = null;   // 大图预览：Esc 先关它，不能连管理弹窗一起关掉

  const render = () => {
    countEl.textContent = `共 ${list.length} ${unit}`;
    const qa = cropQuality(list);
    const qaEl = back.querySelector('[data-qa]');
    if (qaEl) qaEl.textContent = qa.warnings.length ? `需复核：${qa.warnings.join(' · ')}` : '每题均需人工确认';
    grid.innerHTML = list.map((c, i) => `<div style="border:1px solid var(--line);border-radius:10px;padding:8px;background:#fff">
      <div class="row" style="gap:6px;margin-bottom:6px"><span class="badge">第 ${i + 1} ${unit}</span><span class="spacer"></span>
        <button class="btn btn-xs" data-act="up" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="上移">上</button>
        <button class="btn btn-xs" data-act="down" data-i="${i}" ${i === list.length - 1 ? 'disabled' : ''} title="下移">下</button>
        <button class="btn btn-xs danger" data-act="remove" data-i="${i}" title="删掉这道题">删</button>
      </div>
      <img src="${c.image}" data-preview="${i}" title="点击查看大图" alt="第 ${i + 1} 题切图" style="display:block;width:100%;height:130px;object-fit:contain;background:#f8fafc;border:1px solid var(--line-soft);border-radius:6px;cursor:zoom-in">
      <div class="row" style="gap:6px;margin-top:6px;flex-wrap:wrap">
        ${onRecrop ? `<button class="btn btn-xs" data-act="recrop" data-i="${i}">重新框这一题</button>` : ''}
        ${onInsert ? `<button class="btn btn-xs" data-act="insert" data-i="${i}">在这题后面补一框</button>` : ''}
      </div>
      ${showScore ? `<label class="hint" style="display:flex;align-items:center;gap:6px;margin-top:6px">分值
        <input data-score="${i}" type="number" min="0" max="100" step="0.5" value="${c.score}" style="width:64px;padding:4px 6px">
        <span>分</span>
      </label>` : ''}
    </div>`).join('');

    grid.querySelectorAll('[data-score]').forEach((inp) => inp.addEventListener('change', () => {
      const i = Number(inp.dataset.score);
      if (!list[i]) return;
      list[i] = { ...list[i], score: normalizeScore(inp.value, score0) };
      inp.value = list[i].score;
    }));

    grid.querySelectorAll('[data-preview]').forEach((box) => box.addEventListener('click', () => {
      const i = Number(box.dataset.preview);
      if (!list[i]?.image) return;
      preview = openCropPreview(list[i].image, `第 ${i + 1} ${unit}`, { onClose: () => { preview = null; } });
    }));

    grid.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
      const i = Number(btn.dataset.i);
      const act = btn.dataset.act;
      if (act === 'recrop' || act === 'insert') {
        const fn = act === 'recrop' ? onRecrop : onInsert;
        if (!fn) return;
        btn.disabled = true;
        try {
          const next = act === 'recrop'
            ? await fn(list[i]?.page ?? 0, list[i]?.box ?? null)
            : await fn(i, list);
          if (next?.image) {
            // 重框只是换图，分值沿用；补一框是新题，用整卷默认分值
            const score = act === 'recrop' ? normalizeScore(list[i]?.score, score0) : score0;
            list = applyCropAction(list, {
              type: act === 'recrop' ? 'replace' : 'insert',
              index: i,
              item: { ...next, score },
            });
          }
        } finally {
          btn.disabled = false;
        }
      } else {
        list = applyCropAction(list, { type: act, index: i });
      }
      render();
    }));
    back.querySelector('[data-ok]').disabled = list.length === 0;
  };
  render();

  back.querySelector('[data-insert-end]')?.addEventListener('click', async () => {
    const next = await onInsert?.(list.length ? list.length - 1 : -1, list);
    if (next?.image) list = applyCropAction(list, { type: 'insert', index: list.length - 1, item: { ...next, score: score0 } });
    render();
  });

  const defaultScoreInput = back.querySelector('[data-default-score]');
  back.querySelector('[data-apply-score]')?.addEventListener('click', () => {
    const v = normalizeScore(defaultScoreInput.value, score0);
    defaultScoreInput.value = v;
    list = list.map((c) => ({ ...c, score: v }));
    render();
  });

  return new Promise((resolve) => {
    const close = (val) => {
      document.removeEventListener('keydown', onKey);
      preview?.close();
      back.remove();
      resolve(val);
    };
    const onKey = (e) => {
      if (preview) { if (e.key === 'Escape') { e.stopImmediatePropagation(); preview.close(); } return; }
      if (e.key === 'Escape') close(null);
    };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close(null); });
    back.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => close(null)));
    back.querySelector('[data-ok]').addEventListener('click', () => close(list.length ? list : null));
  });
}
