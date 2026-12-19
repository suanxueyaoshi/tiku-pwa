// 连续切题工作台：一页只打开/解码一次，框完一题点「加入」接着框下一题。
// 以前每切一题都要重新打开整页、重新算默认框、再弹两次确认，十道题点二十次。
// 这里把默认框放在上一题下沿，框可拖动、可拉右下角、可缩放查看。
// 返回 { crops:[{image,box}], nextPage }，取消返回 null。box 是自然像素 [x1,y1,x2,y2]。

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

/** 缩略图上找整页内容区，只用来给第一道题一个合理的左右边界，不当默认框用 */
function contentBounds(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, 1000 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  try {
    const c = document.createElement('canvas');
    c.width = cw; c.height = ch;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);
    const data = ctx.getImageData(0, 0, cw, ch).data;
    let left = cw, top = ch, right = -1;
    for (let y = 0; y < ch; y += 1) {
      for (let x = 0; x < cw; x += 1) {
        const i = (y * cw + x) * 4;
        if (data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
      }
    }
    if (right < left) return { x: 0, right: w, top: 0 };
    return {
      x: Math.max(0, left / scale - 6),
      right: Math.min(w, (right + 1) / scale + 6),
      top: Math.max(0, top / scale),
    };
  } catch {
    return { x: 0, right: w, top: 0 };
  }
}

function cropCanvas(img, sel) {
  const x = Math.max(0, Math.round(sel.x));
  const y = Math.max(0, Math.round(sel.y));
  const w = Math.max(1, Math.min((img.naturalWidth || img.width) - x, Math.round(sel.w)));
  const h = Math.max(1, Math.min((img.naturalHeight || img.height) - y, Math.round(sel.h)));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, x, y, w, h, 0, 0, w, h);
  return c.toDataURL('image/png');
}

/** 给下一题一个默认框：接着上一题下沿，宽度沿用整页内容区，高度约 1/6 页 */
export function nextDefaultBox({ content, lastBottom, width, height }) {
  const x = content.x;
  const right = content.right;
  const y = lastBottom ? Math.min(height - 40, lastBottom + 6) : Math.max(0, content.top);
  const h = Math.min(height - y, Math.max(120, Math.round(height * 0.16)));
  return { x, y, w: Math.max(8, right - x), h: Math.max(8, h) };
}

export async function openCropSheet(dataUrl, { title = '连续切题', hint = '', pageNo = 1, totalPages = 1, alreadyCount = 0 } = {}) {
  const img = await loadImage(dataUrl);
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  const content = contentBounds(img);
  const picked = [];
  let lastBottom = 0;
  let sel = nextDefaultBox({ content, lastBottom, width: nw, height: nh });
  let zoom = 1;
  let k = 1;
  let dispW = 1;
  let dispH = 1;

  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(1000px,96vw)">
    <div class="modal-head"><b>${title}</b><span class="badge" data-count>已加入 0 题</span><span class="spacer"></span><button class="btn" data-cancel>取消</button></div>
    <div class="modal-body" style="overflow:auto">
      <p class="hint" style="margin:0 0 8px">${hint || '拖框选一道题；框内可拖动、右下角可拉大。点「加入本题」接着框下一题。'}</p>
      <div data-picked style="display:flex;gap:6px;align-items:center;overflow-x:auto;padding:4px 0 8px;margin-bottom:6px;border-bottom:1px solid var(--line)"></div>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px">
        <button class="btn btn-xs" data-zoom-out>缩小</button>
        <button class="btn btn-xs" data-zoom-in>放大</button>
        <span class="spacer"></span>
        <button class="btn btn-xs" data-undo>撤销上一题</button>
        <button class="btn btn-primary" data-add>加入本题</button>
      </div>
      <div data-stage style="position:relative;display:inline-block;max-width:100%;line-height:0;touch-action:none">
        <img data-img alt="整页试卷" style="display:block;max-width:none;user-select:none;-webkit-user-drag:none">
        <div data-box style="position:absolute;border:2px solid var(--brand);background:rgba(37,99,235,.10);box-shadow:0 0 0 9999px rgba(15,23,42,.28);cursor:move">
          <span data-handle style="position:absolute;right:-7px;bottom:-7px;width:14px;height:14px;background:var(--brand);border:2px solid #fff;border-radius:3px;cursor:nwse-resize"></span>
        </div>
      </div>
    </div>
    <div class="modal-foot">
      <span class="hint">第 ${pageNo}/${totalPages} 页 · 顺序即讲评顺序</span>
      <span class="spacer"></span>
      <button class="btn" data-cancel>取消</button>
      <button class="btn" data-done>完成本页</button>
      ${totalPages > 1 ? '<button class="btn btn-primary" data-next>完成并下一页</button>' : ''}
    </div>
    <div data-confirm hidden style="border-top:1px solid var(--line);padding:10px 14px;background:#fff7ed">
      <b>已经框了 <span data-confirm-n>0</span> 题，确定全部放弃吗？</b>
      <div class="row" style="gap:6px;margin-top:8px">
        <button class="btn btn-primary" data-keep>继续框</button>
        <button class="btn btn-danger" data-discard>放弃这些题</button>
      </div>
    </div>
  </div>`;
  document.body.appendChild(back);

  const imageEl = back.querySelector('[data-img]');
  const stage = back.querySelector('[data-stage]');
  const boxEl = back.querySelector('[data-box]');
  const handleEl = back.querySelector('[data-handle]');
  const countEl = back.querySelector('[data-count]');
  const baseW = Math.min(860, nw);

  imageEl.src = dataUrl;
  await new Promise((resolve) => { if (imageEl.complete) resolve(); else imageEl.onload = resolve; });

  const clampSel = () => {
    sel.x = Math.max(0, Math.min(nw - 8, sel.x));
    sel.y = Math.max(0, Math.min(nh - 8, sel.y));
    sel.w = Math.max(8, Math.min(nw - sel.x, sel.w));
    sel.h = Math.max(8, Math.min(nh - sel.y, sel.h));
  };
  const paint = () => {
    clampSel();
    boxEl.style.left = `${sel.x * k}px`;
    boxEl.style.top = `${sel.y * k}px`;
    boxEl.style.width = `${sel.w * k}px`;
    boxEl.style.height = `${sel.h * k}px`;
  };
  const applyZoom = () => {
    zoom = Math.max(0.4, Math.min(3, zoom));
    imageEl.style.width = `${Math.round(baseW * zoom)}px`;
    imageEl.style.height = 'auto';
    dispW = imageEl.clientWidth || 1;
    dispH = imageEl.clientHeight || 1;
    k = dispW / nw;
    stage.style.width = `${dispW}px`;
    stage.style.height = `${dispH}px`;
    paint();
  };
  applyZoom();

  const toNatural = (e) => {
    const r = stage.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(nw, (e.clientX - r.left) / k)),
      y: Math.max(0, Math.min(nh, (e.clientY - r.top) / k)),
    };
  };
  const inside = (p) => p.x >= sel.x && p.x <= sel.x + sel.w && p.y >= sel.y && p.y <= sel.y + sel.h;

  let drag = null;
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stage.setPointerCapture?.(e.pointerId);
    const p = toNatural(e);
    if (e.target === handleEl) drag = { mode: 'resize', x0: p.x, y0: p.y, orig: { ...sel } };
    else if (inside(p)) drag = { mode: 'move', x0: p.x, y0: p.y, orig: { ...sel } };
    else drag = { mode: 'new', x0: p.x, y0: p.y };
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = toNatural(e);
    if (drag.mode === 'move') {
      sel = { ...drag.orig, x: drag.orig.x + (p.x - drag.x0), y: drag.orig.y + (p.y - drag.y0) };
    } else if (drag.mode === 'resize') {
      sel = { ...drag.orig, w: Math.max(8, drag.orig.w + (p.x - drag.x0)), h: Math.max(8, drag.orig.h + (p.y - drag.y0)) };
    } else {
      sel = {
        x: Math.min(drag.x0, p.x), y: Math.min(drag.y0, p.y),
        w: Math.abs(p.x - drag.x0), h: Math.abs(p.y - drag.y0),
      };
    }
    paint();
  });
  const endDrag = () => { drag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  let closeFn = null;
  const pickedEl = back.querySelector('[data-picked]');
  const confirmEl = back.querySelector('[data-confirm]');
  const resetBox = () => {
    sel = nextDefaultBox({ content, lastBottom, width: nw, height: nh });
    paint();
  };
  const refreshPicked = () => {
    countEl.textContent = `本页 ${picked.length} 题 · 全卷累计 ${alreadyCount + picked.length} 题`;
    pickedEl.innerHTML = picked.length
      ? picked.map((c, i) => `<div style="position:relative;flex:0 0 auto">
          <img src="${c.image}" alt="已框第 ${i + 1} 题" style="width:78px;height:64px;object-fit:contain;background:#f8fafc;border:1px solid var(--line);border-radius:6px">
          <button class="btn btn-xs danger" data-drop="${i}" title="移除这一题" style="position:absolute;top:-4px;right:-4px;padding:0 5px">×</button>
          <span class="badge" style="position:absolute;bottom:2px;left:2px">${i + 1}</span>
        </div>`).join('')
      : '<span class="hint">还没框题；框好一道点「加入本题」，这里会出现缩略图</span>';
    pickedEl.querySelectorAll('[data-drop]').forEach((b) => b.addEventListener('click', () => {
      picked.splice(Number(b.dataset.drop), 1);
      lastBottom = picked.length ? (picked[picked.length - 1].box?.[3] ?? 0) : 0;
      resetBox();
      refreshPicked();
    }));
  };
  // 已框的题不能一点取消/Esc 就没了：先问一句，且全程有缩略图看得见
  const requestCancel = () => {
    if (!picked.length) { closeFn?.(null); return; }
    back.querySelector('[data-confirm-n]').textContent = String(picked.length);
    confirmEl.hidden = false;
  };
  back.querySelector('[data-keep]').addEventListener('click', () => { confirmEl.hidden = true; });
  back.querySelector('[data-discard]').addEventListener('click', () => closeFn?.(null));
  refreshPicked();
  back.querySelector('[data-zoom-in]').addEventListener('click', () => { zoom *= 1.25; applyZoom(); });
  back.querySelector('[data-zoom-out]').addEventListener('click', () => { zoom /= 1.25; applyZoom(); });
  back.querySelector('[data-undo]').addEventListener('click', () => {
    const last = picked.pop();
    if (!last) return;
    lastBottom = last.box?.[3] ?? 0;
    refreshPicked();
    resetBox();
  });
  back.querySelector('[data-add]').addEventListener('click', () => {
    if (sel.w < 8 || sel.h < 8) return;
    const box = [Math.round(sel.x), Math.round(sel.y), Math.round(sel.x + sel.w), Math.round(sel.y + sel.h)];
    picked.push({ image: cropCanvas(img, sel), box });
    lastBottom = box[3];
    refreshPicked();
    resetBox();
  });

  return new Promise((resolve) => {
    const close = (val) => {
      document.removeEventListener('keydown', onKey);
      back.remove();
      resolve(val);
    };
    closeFn = close;
    const onKey = (e) => { if (e.key === 'Escape') requestCancel(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) requestCancel(); });
    back.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', requestCancel));
    back.querySelector('[data-done]').addEventListener('click', () => {
      if (!picked.length) { close(null); return; }
      close({ crops: picked, nextPage: false });
    });
    back.querySelector('[data-next]')?.addEventListener('click', () => {
      if (!picked.length) { close(null); return; }
      close({ crops: picked, nextPage: true });
    });
  });
}
