// 校对页独立弹窗构建（从 proof.js 拆出）
import { esc } from '../../ui/util.js';
import { toast } from '../../modules/shell/index.js';
import { normalizeAudio } from '../../modules/importer/audio.js';

/** 听力音频：给本题挂一个音频链接（URL 白名单在 audio.js 里把关） */
export function openAudioDialog({ audio = null, onSave } = {}) {
  const mask = document.createElement('div');
  mask.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9998;display:flex;align-items:center;justify-content:center;padding:20px';
  mask.innerHTML = '<div style="background:#fff;border-radius:14px;width:min(560px,94vw);padding:20px">'
    + '<div class="row" style="margin-bottom:10px"><b>听力音频</b><span class="spacer"></span><button class="btn" data-close>关闭</button></div>'
    + '<p class="hint" style="margin:0 0 10px">支持 http(s) 外链、项目内 audio/ 目录相对路径、data:audio 内联。大文件请先放到资源目录，别直接贴进题库。</p>'
    + `<label style="display:block;font-size:var(--f-sm);margin-bottom:8px">音频链接<input data-url value="${esc(String(audio?.url ?? ''))}" placeholder="https://… 或 audio/unit1.mp3" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>`
    + `<label style="display:block;font-size:var(--f-sm);margin-bottom:12px">显示名称<input data-name value="${esc(String(audio?.name ?? ''))}" placeholder="Unit 1 听力" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit"></label>`
    + '<div class="row" style="gap:8px"><button class="btn btn-primary" data-save>保存</button><button class="btn" data-clear>移除音频</button><span data-err style="font-size:var(--f-sm);color:var(--bad)"></span></div>'
    + '</div>';
  document.body.appendChild(mask);
  const close = () => mask.remove();
  mask.querySelector('[data-close]').addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  mask.querySelector('[data-save]').addEventListener('click', () => {
    const url = mask.querySelector('[data-url]').value;
    const name = mask.querySelector('[data-name]').value;
    const a = normalizeAudio({ url, name, source: 'teacher' });
    if (!a) {
      mask.querySelector('[data-err]').textContent = '链接不合法：只收 http(s) / audio/ 相对路径 / data:audio';
      return;
    }
    close();
    if (onSave) onSave(a);
    else toast('音频已保存');
  });
  mask.querySelector('[data-clear]').addEventListener('click', () => {
    close();
    if (onSave) onSave(null);
  });
}

/**
 * 切图对照（第3批 · 第二只眼）：左边从原页切出来的题图，右边文字草稿。
 * 铁律：只并排展示，**绝不自动用图覆盖文字**——图是凭证，不是文字真值。
 * 老师看完自己回去改字段；分歧由人点，不由系统判。
 */
export function openCropCompare({ title = '切图对照', images = [], stem = '', no = '', onEdit } = {}) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  const shots = (Array.isArray(images) ? images : [])
    .map((im) => `<img class="crop-compare-img" src="${esc(im.image ?? '')}" alt="原页切图">`).join('');
  back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-label="切图对照" style="width:min(1080px,96vw)">
    <div class="modal-head"><b>${esc(title)}</b><span class="spacer"></span><button class="btn" data-x>关闭</button></div>
    <div class="modal-body">
      <p class="lede" style="margin:0 0 10px;font-size:var(--f-sm)">左边是原页切出来的第 ${esc(no)} 题，右边是切出来的文字。<b>只做对照，不会用图覆盖文字</b>——看出哪里不一样，回去点字段自己改。</p>
      <div class="crop-compare-grid">
        <div><div class="cc-cap">原页切图</div><div class="cc-imgs">${shots || '<div class="cc-empty">没切到这一题的图</div>'}</div></div>
        <div><div class="cc-cap">文字草稿</div><div class="cc-stem">${esc(stem) || '（空题干）'}</div></div>
      </div>
    </div>
    <div class="modal-foot"><span class="spacer"></span>${onEdit ? '<button class="btn btn-primary" data-edit>回去改这道题</button>' : ''}</div>
  </div>`;
  const close = () => back.remove();
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.querySelector('[data-x]').addEventListener('click', close);
  back.querySelector('[data-edit]')?.addEventListener('click', () => { close(); onEdit?.(); });
  document.body.appendChild(back);
}

/**
 * 通用图片放大弹窗（OCR 原图 / 区域图）。
 * zoomable=true 时多出「放大 / 缩小 / 复位」和拖动平移——看原页核公式时要能凑近看笔画。
 * 默认关，别的地方（题图、区域图）保持老样子，免得平白多一排按钮。
 */
export function openImageZoom({ title, src, width = '1100px', zoomable = false }) {
  const back = document.createElement('div');
  back.className = 'modal-back';
  const controls = zoomable
    ? `<span class="spacer"></span><button class="btn btn-xs" data-z="-">缩小</button><button class="btn btn-xs" data-z="+">放大</button><button class="btn btn-xs" data-z="0">复位</button><span class="hint">可拖动</span>`
    : '<span class="spacer"></span>';
  back.innerHTML = `<div class="modal" style="width:min(${width},96vw);max-height:94vh;overflow:auto">
    <div class="row"><b>${esc(title)}</b>${controls}<button class="btn" data-x>关闭</button></div>
    <div class="zoom-stage"><img data-zoom-img src="${esc(src)}" style="display:block;${zoomable ? 'transform-origin:0 0;cursor:grab' : 'max-width:100%;margin:10px auto'}"></div>
  </div>`;
  back.addEventListener('click', (e) => { if (e.target === back) back.remove(); });
  back.querySelector('[data-x]').addEventListener('click', () => back.remove());

  if (zoomable) {
    const img = back.querySelector('[data-zoom-img]');
    let scale = 1;
    let tx = 0;
    let ty = 0;
    const apply = () => { img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`; };
    img.style.maxWidth = '100%';
    back.querySelectorAll('[data-z]').forEach((b) => b.addEventListener('click', () => {
      const op = b.dataset.z;
      if (op === '0') { scale = 1; tx = 0; ty = 0; }
      else {
        const next = Math.max(1, Math.min(5, scale + (op === '+' ? 0.5 : -0.5)));
        // 以视口中心为缩放中心，放大时不会把要看的地方甩出屏幕
        tx = (tx - back.clientWidth / 2) * (next / scale) + back.clientWidth / 2;
        ty = (ty - back.clientHeight / 3) * (next / scale) + back.clientHeight / 3;
        scale = next;
      }
      apply();
    }));
    let drag = null;
    img.addEventListener('mousedown', (e) => {
      drag = { x: e.clientX - tx, y: e.clientY - ty };
      img.style.cursor = 'grabbing';
      e.preventDefault();
    });
    // 监听挂在弹窗上，关掉弹窗就一起回收，不给 window 留常驻监听
    back.addEventListener('mouseup', () => { drag = null; img.style.cursor = 'grab'; });
    back.addEventListener('mousemove', (e) => {
      if (!drag) return;
      tx = e.clientX - drag.x;
      ty = e.clientY - drag.y;
      apply();
    });
    img.addEventListener('wheel', (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      scale = Math.max(1, Math.min(5, scale + (e.deltaY < 0 ? 0.25 : -0.25)));
      apply();
    }, { passive: false });
  }
  document.body.appendChild(back);
}
