// col-resize 的单元测试：用假的 DOM 跑一遍，专门防"运行时才炸"的错。
// 之前出过一次 `Assignment to constant variable`（apply 里给 const widths 赋值），
// 语法检查看不出来，只有真打开页面才炸。这个测试就是补那一刀。
import assert from 'node:assert/strict';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

/* ---------- 极简 DOM 替身 ---------- */
function makeEl(tag = 'div') {
  const el = {
    tagName: tag.toUpperCase(),
    children: [],
    style: {},
    dataset: {},
    _w: 100,
    _h: 30,
    get styleWidth() { return this.style.width; },
    appendChild(c) { c.parentElement = this; this.children.push(c); return c; },
    remove() { const p = this.parentElement; if (p) p.children = p.children.filter((x) => x !== this); },
    querySelectorAll(sel) {
      if (sel === 'thead th') return this.__ths ?? [];
      if (sel === 'th') return this.__ths ?? [];
      const out = [];
      const walk = (n) => { for (const c of n.children) { if (sel === '.col-resizer' && c.className === 'col-resizer') out.push(c); else if (sel.startsWith('.') && c.className === sel.slice(1)) out.push(c); walk(c); } };
      walk(this);
      return out;
    },
    getBoundingClientRect() { return { width: this._w, height: this._h, left: 0, top: 0, right: this._w, bottom: this._h }; },
    addEventListener(type, fn) { (this.__on ??= {})[type] = fn; },
    setPointerCapture() {},
    parentElement: null,
    className: '',
    title: '',
  };
  return el;
}

function makeTable(colWidths) {
  const table = makeEl('table');
  const thead = makeEl('thead');
  const tr = makeEl('tr');
  colWidths.forEach((w) => {
    const th = makeEl('th');
    th._w = w;
    tr.appendChild(th);
  });
  thead.appendChild(tr);
  table.appendChild(thead);
  table.__ths = tr.children;
  const host = makeEl('div');
  host._w = colWidths.reduce((a, b) => a + b, 0) + 40;   // 容器比列总宽稍宽
  Object.defineProperty(host, 'clientWidth', { get: () => host._w });
  host.appendChild(table);
  table.parentElement = host;
  return table;
}

/* ---------- 全局替身 ---------- */
const LS = new Map();
globalThis.localStorage = {
  getItem: (k) => (LS.has(k) ? LS.get(k) : null),
  setItem: (k, v) => LS.set(k, String(v)),
};
globalThis.document = {
  createElement: (t) => makeEl(t),
  body: { style: {}, classList: { add() {}, remove() {} } },
  addEventListener() {},
};
globalThis.window = { innerWidth: 1200, innerHeight: 800 };
globalThis.CustomEvent = function () {};

const { makeResizable } = await import('../src/ui/col-resize.js');

console.log('\n列宽拖动测试（假 DOM）\n');

test('第一次调用不抛错（就是这里炸过）', () => {
  const table = makeTable([420, 90, 70, 160, 132]);
  const api = makeResizable(table, 't1', { storage: false });
  assert.ok(api, '应该返回 api');
  assert.ok(table.style.width, '应该设置总宽');
});

test('总宽 = 各列之和', () => {
  const table = makeTable([300, 100, 80, 140, 130]);
  makeResizable(table, 't2', { storage: false });
  const sum = table.__ths.map((th) => parseInt(th.style.width, 10)).reduce((a, b) => a + b, 0);
  assert.equal(parseInt(table.style.width, 10), sum, `${table.style.width} vs ${sum}`);
});

test('往右拖 = 这一列变宽（方向不能反）', () => {
  const table = makeTable([200, 100, 80, 140, 130]);
  makeResizable(table, 't3', { storage: false });
  const th = table.__ths[0];
  const handle = th.children.find((c) => c.className === 'col-resizer');
  assert.ok(handle, '没挂抓手');
  const before = parseInt(th.style.width, 10);
  handle.__on.pointerdown({ preventDefault() {}, stopPropagation() {}, clientX: 100, pointerId: 1 });
  handle.__on.pointermove({ clientX: 160 });
  assert.equal(parseInt(th.style.width, 10), before + 60, `应该 +60，实际 ${th.style.width}`);
  handle.__on.pointerup({});
});

test('往左拖 = 变窄，但不会小于最小宽度', () => {
  const table = makeTable([200, 100, 80, 140, 130]);
  makeResizable(table, 't4', { storage: false, min: 60 });
  const th = table.__ths[0];
  const handle = th.children.find((c) => c.className === 'col-resizer');
  const before = parseInt(th.style.width, 10);
  handle.__on.pointerdown({ preventDefault() {}, stopPropagation() {}, clientX: 500, pointerId: 1 });
  handle.__on.pointermove({ clientX: 480 });
  assert.equal(parseInt(th.style.width, 10), Math.max(60, before - 20));
  handle.__on.pointermove({ clientX: -9999 });
  assert.equal(parseInt(th.style.width, 10), 60, '应该卡在最小宽度');
  handle.__on.pointerup({});
});

test('重复调用不会叠两层抓手', () => {
  const table = makeTable([200, 100, 80, 140, 130]);
  makeResizable(table, 't5', { storage: false });
  makeResizable(table, 't5', { storage: false });
  const handles = table.querySelectorAll('.col-resizer');
  assert.equal(handles.length, 4, `应该有 4 个（5 列减去操作列），实际 ${handles.length}`);
});

test('宽度会存下来，下次读回来', () => {
  const table = makeTable([200, 100, 80, 140, 130]);
  const api = makeResizable(table, 't6');
  const handle = table.__ths[0].children.find((c) => c.className === 'col-resizer');
  handle.__on.pointerdown({ preventDefault() {}, stopPropagation() {}, clientX: 0, pointerId: 1 });
  handle.__on.pointermove({ clientX: 50 });
  handle.__on.pointerup({});
  const stored = JSON.parse(LS.get('tiku.colw.t6'));
  assert.equal(stored[0], api.widths[0], '存的宽度不对');
});

console.log(`\n通过 ${passed} 项\n`);
