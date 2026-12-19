// 公式区域裁剪：自动框出有内容的区域，老师也可以拖动框选。
// 纯浏览器；返回裁剪后的 PNG dataURL，取消返回 null。

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = src;
  });
}

/** 在九宫格缩略图上找非白内容的外接框（自然像素坐标） */
function contentBox(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, 1200 / Math.max(w, h));
  const cw = Math.max(1, Math.round(w * scale));
  const ch = Math.max(1, Math.round(h * scale));
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, 0, 0, cw, ch);
  const data = ctx.getImageData(0, 0, cw, ch).data;
  let left = cw, top = ch, right = -1, bottom = -1;
  for (let y = 0; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      const i = (y * cw + x) * 4;
      if (data[i] > 238 && data[i + 1] > 238 && data[i + 2] > 238) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return { x: 0, y: 0, w, h };
  const pad = 8 / scale;
  return {
    x: Math.max(0, left / scale - pad),
    y: Math.max(0, top / scale - pad),
    w: Math.min(w, (right - left + 1) / scale + pad * 2),
    h: Math.min(h, (bottom - top + 1) / scale + pad * 2),
  };
}

export async function openCropImage(dataUrl, { title = '框选公式', hint = '已自动框出内容；可拖动框选公式区域', initialBox = null, returnBox = false } = {}) {
  const img = await loadImage(dataUrl);
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  const auto = contentBox(img);
  // 重框时沿用原来的框。initialBox 支持 [x1,y1,x2,y2] 或 {x,y,w,h}，均为自然像素。
  const init = (() => {
    if (!initialBox) return auto;
    if (Array.isArray(initialBox)) {
      const [x1, y1, x2, y2] = initialBox.map(Number);
      if (![x1, y1, x2, y2].every(Number.isFinite) || x2 <= x1 || y2 <= y1) return auto;
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }
    return {
      x: Number(initialBox.x) || 0,
      y: Number(initialBox.y) || 0,
      w: Number(initialBox.w) || auto.w,
      h: Number(initialBox.h) || auto.h,
    };
  })();

  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(1500px,98vw)">
    <div class="modal-head"><b>${title}</b><span class="spacer"></span>
      <button class="btn btn-xs" data-zoom-out title="缩小">−</button>
      <button class="btn btn-xs" data-zoom-fit title="回到适应窗口">适应</button>
      <button class="btn btn-xs" data-zoom-1 title="按原图像素 1:1 显示">1:1</button>
      <button class="btn btn-xs" data-zoom-in title="放大">＋</button>
      <button class="btn" data-cancel>取消</button>
    </div>
    <div class="modal-body" data-scroll style="overflow:auto">
      <p class="hint" style="margin:0 0 10px">${hint} 可放大后框选；放大后用滚动条移动查看。</p>
      <div data-stage style="position:relative;display:inline-block;line-height:0;touch-action:none">
        <img data-img alt="待裁剪" style="display:block;user-select:none;-webkit-user-drag:none">
        <div data-box style="position:absolute;border:2px solid var(--brand);background:rgba(37,99,235,.10);box-shadow:0 0 0 9999px rgba(15,23,42,.28);cursor:crosshair"></div>
      </div>
    </div>
    <div class="modal-foot"><span class="hint" data-zoom-info>只识别框内区域</span><span class="spacer"></span><button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-ok>使用选区</button></div>
  </div>`;
  document.body.appendChild(back);

  const imageEl = back.querySelector('[data-img]');
  const stage = back.querySelector('[data-stage]');
  const box = back.querySelector('[data-box]');
  const scroll = back.querySelector('[data-scroll]');
  const zoomInfo = back.querySelector('[data-zoom-info]');
  const imgReady = new Promise((resolve) => { imageEl.onload = resolve; });
  imageEl.src = dataUrl;
  await imgReady;

  // 不再让 62vh 把整页卷子压成小字：弹窗放宽到 1500px、高度放到 76vh。
  // zoom 是相对「适应窗口」的倍数；1:1 时倍率 = 1 / fitScale()。
  const fitScale = () => {
    const availW = Math.max(240, (scroll.clientWidth || 1400) - 32);
    const availH = Math.max(240, window.innerHeight * 0.76);
    return Math.min(availW / nw, availH / nh);
  };
  let zoom = 1;
  const fit = fitScale();
  imageEl.style.width = `${Math.max(1, Math.round(nw * fit))}px`;
  imageEl.style.height = 'auto';

  let dispW = imageEl.clientWidth || 1;
  let dispH = imageEl.clientHeight || 1;
  let kx = nw / dispW;
  let ky = nh / dispH;
  let sel = { x: init.x / kx, y: init.y / ky, w: init.w / kx, h: init.h / ky };
  const clamp = () => {
    sel.x = Math.max(0, Math.min(dispW - 4, sel.x));
    sel.y = Math.max(0, Math.min(dispH - 4, sel.y));
    sel.w = Math.max(8, Math.min(dispW - sel.x, sel.w));
    sel.h = Math.max(8, Math.min(dispH - sel.y, sel.h));
  };
  const paint = () => {
    clamp();
    box.style.left = `${sel.x}px`;
    box.style.top = `${sel.y}px`;
    box.style.width = `${sel.w}px`;
    box.style.height = `${sel.h}px`;
  };
  paint();

  // 缩放时选区按同一比例跟着走：放大的还是刚才那块，不用重框。
  const applyZoom = (nextZoom) => {
    const prevW = dispW || 1;
    const prevH = dispH || 1;
    zoom = Math.max(0.25, Math.min(12, nextZoom));
    const s = fitScale() * zoom;
    imageEl.style.width = `${Math.max(1, Math.round(nw * s))}px`;
    imageEl.style.height = 'auto';
    dispW = imageEl.clientWidth || prevW;
    dispH = imageEl.clientHeight || prevH;
    kx = nw / dispW;
    ky = nh / dispH;
    const rx = dispW / prevW;
    const ry = dispH / prevH;
    sel = { x: sel.x * rx, y: sel.y * ry, w: sel.w * rx, h: sel.h * ry };
    paint();
    // 放大后把选区滚到视野中央，否则框可能跑到可视区外
    scroll.scrollLeft = Math.max(0, sel.x + sel.w / 2 - scroll.clientWidth / 2);
    scroll.scrollTop = Math.max(0, sel.y + sel.h / 2 - scroll.clientHeight / 2);
    zoomInfo.textContent = `只识别框内区域 · 当前 ${Math.round(s * 100)}%（可继续放大看细节）`;
  };
  zoomInfo.textContent = `只识别框内区域 · 当前 ${Math.round(fit * 100)}%（可放大看细节）`;
  back.querySelector('[data-zoom-in]').addEventListener('click', () => applyZoom(zoom * 1.5));
  back.querySelector('[data-zoom-out]').addEventListener('click', () => applyZoom(zoom / 1.5));
  back.querySelector('[data-zoom-fit]').addEventListener('click', () => applyZoom(1));
  back.querySelector('[data-zoom-1]').addEventListener('click', () => applyZoom(1 / fitScale()));

  let drag = null;
  const point = (e) => {
    const r = stage.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(dispW, (e.clientX - r.left))),
      y: Math.max(0, Math.min(dispH, (e.clientY - r.top))),
    };
  };
  stage.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    stage.setPointerCapture?.(e.pointerId);
    const p = point(e);
    drag = { x0: p.x, y0: p.y };
    sel = { x: p.x, y: p.y, w: 1, h: 1 };
    paint();
  });
  stage.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = point(e);
    sel = {
      x: Math.min(drag.x0, p.x),
      y: Math.min(drag.y0, p.y),
      w: Math.abs(p.x - drag.x0),
      h: Math.abs(p.y - drag.y0),
    };
    paint();
  });
  const endDrag = () => { drag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);

  return new Promise((resolve) => {
    const close = (val) => {
      document.removeEventListener('keydown', onKey);
      back.remove();
      resolve(val);
    };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close(null); });
    back.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => close(null)));
    back.querySelector('[data-ok]').addEventListener('click', () => {
      const sx = Math.max(0, Math.round(sel.x * kx));
      const sy = Math.max(0, Math.round(sel.y * ky));
      const sw = Math.max(1, Math.min(nw - sx, Math.round(sel.w * kx)));
      const sh = Math.max(1, Math.min(nh - sy, Math.round(sel.h * ky)));
      if (sw < 8 || sh < 8) { close(null); return; }
      const c = document.createElement('canvas');
      c.width = sw;
      c.height = sh;
      c.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      const out = c.toDataURL('image/png');
      // 默认仍返回字符串（bank/proof 等旧调用不受影响）；预览重框要坐标就传 returnBox
      close(returnBox ? { dataUrl: out, box: [sx, sy, sx + sw, sy + sh] } : out);
    });
  });
}
