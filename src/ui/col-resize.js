// 表格列宽可拖动（像 Excel 那样拉）
// 用法：makeResizable(tableEl, 'bank-list')
//   · 每列表头右侧有一条"抓手"，按住左右拖
//   · 双击抓手 = 这一列恢复默认宽度
//   · 宽度记在本机（localStorage），下次进来还是你调好的样子
//
// 2026-10-24 修：以前拖起来"方向是反的"。原因是只改了被拖那一列的宽度，
// 而表格是 auto 宽 + min-width:100%，浏览器会把多出来的宽度重新分给别的列，
// 于是被拖的列看起来没变、邻列反而更宽。
// 现在的做法：第一次拖动时把**所有列**都量成固定像素，并把表格宽度设成它们的总和。
// 以后拖哪列就只加那列，别的列一个像素都不动，边界跟着鼠标走。
const KEY_PREFIX = 'tiku.colw.';

function load(key) {
  try { return JSON.parse(localStorage.getItem(KEY_PREFIX + key) ?? 'null'); } catch { return null; }
}
function save(key, widths) {
  try { localStorage.setItem(KEY_PREFIX + key, JSON.stringify(widths)); } catch { /* 忽略 */ }
}

/**
 * @param {HTMLTableElement} table
 * @param {string} key  存宽度用的键（同一张表用同一个键）
 */
export function makeResizable(table, key, { min = 56, storage = true } = {}) {
  if (!table) return null;
  const ths = [...table.querySelectorAll('thead th')];
  if (!ths.length) return null;

  // 同一张表重复调用时，先把旧抓手清掉（否则会叠两层，拖起来打架）
  table.querySelectorAll('.col-resizer').forEach((n) => n.remove());

  table.style.tableLayout = 'fixed';
  table.style.minWidth = '0';

  const saved = storage ? load(key) : null;
  let widths = Array.isArray(saved) && saved.length === ths.length ? saved.slice() : null;

  /** 把当前表头的实际宽度量下来（第一次用 / 双击复位时用） */
  function measure() {
    const w = ths.map((th) => Math.max(min, Math.round(th.getBoundingClientRect().width)));
    const host = table.parentElement;
    const hostW = host ? host.clientWidth : 0;
    const sum = w.reduce((a, b) => a + b, 0);
    // 表格比容器窄时，富余都给"题干"（第一列），别在右边留一条白
    if (hostW && sum < hostW - 2) w[0] += hostW - sum - 2;
    return w;
  }

  const apply = () => {
    if (!widths) widths = measure();
    ths.forEach((th, i) => { th.style.width = `${Math.max(min, Math.round(widths[i]))}px`; });
    table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;   // 总宽 = 各列之和
  };
  apply();

  ths.forEach((th, i) => {
    if (i === ths.length - 1) return;         // 最后一列（操作）不拖
    th.style.position = 'relative';

    const handle = document.createElement('span');
    handle.className = 'col-resizer';
    handle.title = '左右拖动调列宽；双击恢复默认';
    handle.style.cssText = [
      'position:absolute', 'top:0', 'right:-7px', 'width:14px', 'height:100%',
      'cursor:col-resize', 'user-select:none', 'z-index:5', 'touch-action:none',
      'display:flex', 'align-items:center', 'justify-content:center',
      'background:transparent',
    ].join(';');
    const line = document.createElement('span');
    line.style.cssText = 'display:block;width:3px;height:70%;border-radius:2px;background:#c7cede';
    handle.appendChild(line);
    handle.addEventListener('pointerenter', () => { line.style.background = '#2563eb'; });
    handle.addEventListener('pointerleave', () => { if (!handle.__dragging) line.style.background = '#c7cede'; });

    let startX = 0;
    let startW = 0;

    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handle.__dragging = true;
      handle.setPointerCapture?.(e.pointerId);
      startX = e.clientX;
      startW = Math.max(min, Math.round(widths[i]));
      document.body.style.cursor = 'col-resize';
      document.body.classList.add('resizing');
    });

    handle.addEventListener('pointermove', (e) => {
      if (!handle.__dragging) return;
      // 往右拖 = 变宽；只改这一列，表格总宽跟着变
      const next = Math.max(min, Math.round(startW + (e.clientX - startX)));
      widths[i] = next;
      th.style.width = `${next}px`;
      table.style.width = `${widths.reduce((a, b) => a + b, 0)}px`;
    });

    const end = () => {
      if (!handle.__dragging) return;
      handle.__dragging = false;
      line.style.background = '#c7cede';
      document.body.style.cursor = '';
      document.body.classList.remove('resizing');
      if (storage) save(key, widths);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);

    // 双击 = 这一列恢复默认（按当前内容重新量）
    handle.addEventListener('dblclick', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const fresh = measure();
      widths[i] = fresh[i];
      apply();
      if (storage) save(key, widths);
    });

    th.appendChild(handle);
  });

  return {
    reset() {
      ths.forEach((th) => { th.style.width = ''; });
      widths.length = 0;
      table.style.width = '';
      if (storage) save(key, []);
    },
    widths,
  };
}
