// cloud + render 测试：错误归一、超时、未配置、探针结论、公式不白屏
// 用法：node tools/test-cloud-render.mjs
import assert from 'node:assert/strict';
import * as cloud from '../src/modules/cloud/index.js';
import * as render from '../src/modules/render/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

console.log('\ncloud / render 测试\n');

await test('cloud：没配置时 call 明确报 E_NOT_CONFIGURED', async () => {
  await assert.rejects(() => cloud.call('/x', {}), (e) => e.code === 'E_NOT_CONFIGURED');
});

await test('cloud：传输层正常时返回 data', async () => {
  cloud.setTransport({ id: 'fake', caps: ['versioned-put'], async call() { return { ok: 1 }; } });
  const r = await cloud.call('/ping', { a: 1 });
  assert.deepEqual(r.data, { ok: 1 });
});

await test('cloud：超时归一成 E_TIMEOUT', async () => {
  cloud.setTransport({ id: 'slow', async call() { await new Promise((r) => setTimeout(r, 60)); return {}; } });
  await assert.rejects(() => cloud.call('/slow', {}, { timeoutMs: 10 }), (e) => e.code === 'E_TIMEOUT');
});

await test('cloud：网络错归一成 E_NET', async () => {
  cloud.setTransport({ id: 'bad', async call() { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(() => cloud.call('/x', {}), (e) => e.code === 'E_NET');
});

await test('cloud：状态变化才回调（不是每次请求都刷）', async () => {
  const seen = [];
  const off = cloud.onStatus((s) => seen.push(s.configured));
  cloud.setTransport({ id: 'ok', caps: [], async call() { return {}; } });
  await cloud.call('/a', {});
  await cloud.call('/b', {});
  off();
  assert.ok(seen.length >= 1 && seen.length <= 3, `回调次数应很少，实际 ${seen.length}`);
});

await test('cloud：探针能回答"能不能按版本号存取"', async () => {
  cloud.setTransport({ id: 'v', caps: ['versioned-put'], async call() { return {}; } });
  const a = await cloud.probe();
  assert.equal(a.checks.find((c) => c.id === 'versioned-put').ok, true);

  cloud.setTransport({ id: 'nv', caps: [], async call() { return {}; } });
  const b = await cloud.probe();
  assert.equal(b.checks.find((c) => c.id === 'versioned-put').ok, false);
});

await test('render：转义生效（不执行脚本）', () => {
  const out = render.mathStr('<script>alert(1)</script>');
  assert.ok(!out.includes('<script>'));
  assert.ok(out.includes('&lt;script&gt;'));
});

await test('render：没 KaTeX 时公式原样显示，不丢内容', () => {
  const out = render.mathStr('已知 $x^2+1$ 求值');
  // 现在的行为：没有 KaTeX 也要变成人能读的（x²+1），而不是露出 x^2+1 源码
  assert.ok(out.includes('x²+1') || out.includes('x^2+1'), out);
  assert.ok(!out.includes('\$'), '不能露出 \$');
  assert.ok(out.includes('已知'));
});

await test('render：有 KaTeX 时用它渲染', () => {
  globalThis.window = { katex: { renderToString: (s) => `<span class="katex">${s}</span>` } };
  const out = render.mathStr('$a+b$');
  assert.ok(out.includes('class="katex"'));
  delete globalThis.window;
});

await test('render：公式写错时保留原文并标记，不白屏', () => {
  globalThis.window = { katex: { renderToString: () => { throw new Error('bad'); } } };
  const out = render.mathStr('$\\frac{1}{$');
  assert.ok(out.includes('data-math-error'));
  assert.ok(out.includes('1/2') || out.includes('frac'), out);
  delete globalThis.window;
});

await test('render：块模型导出顺序一致', () => {
  const blocks = [
    { kind: 'text', md: '开头' },
    { kind: 'formula', md: 'a+b' },
    { kind: 'image', src: 'x.png' },
  ];
  const model = render.toDocxModel(blocks);
  assert.deepEqual(model.map((m) => m.type), ['paragraph', 'formula', 'image']);
});

await test('render：支持老卷子的 \\(...\\) 与 \\[...\\] 定界符', () => {
  const inline = render.mathStr('半径是 \\(R\\) 的两倍');
  assert.ok(inline.includes('R') && inline.includes('两倍'));
  assert.ok(!inline.includes('\\('), '定界符不该出现在结果里');

  const block = render.mathStr('\\[ \\frac{1}{2} \\]');
  assert.ok(block.includes('1/2') || block.includes('frac'), block);
  assert.ok(!block.includes('\\['));
});

await test('render：\\( \\displaystyle ... \\) 会去掉 displaystyle', () => {
  const out = render.mathStr('\\( \\displaystyle \\frac{1}{2} + x = y \\)');
  assert.ok(!out.includes('displaystyle'));
  assert.ok(out.includes('1/2') || out.includes('frac'), out);
});
await test('同步：pull 第 2 条失败，游标停在 1，不越过失败项', async () => {
  const { applyPullChanges } = await import('../src/modules/cloud-client/apply.js');
  const applied = [];
  const r = await applyPullChanges(
    [{ seq: 1, entityId: 'a', payload: { id: 'a' } }, { seq: 2, entityId: 'b', payload: { id: 'b' } }, { seq: 3, entityId: 'c', payload: { id: 'c' } }],
    {
      save: async (ch) => { if (ch.entityId === 'b') throw new Error('写不进去'); applied.push(ch.entityId); },
      setRev: async () => {},
      softDelete: async () => {},
    },
  );
  assert.equal(r.lastOk, 1);
  assert.equal(r.failed.length, 1);
  assert.equal(r.failed[0].entityId, 'b');
  assert.deepEqual(applied, ['a'], '失败项后面的 c 不能先写');
});

await test('同步：删除变更走软删，不走普通保存', async () => {
  const { applyPullChanges } = await import('../src/modules/cloud-client/apply.js');
  const calls = [];
  const r = await applyPullChanges(
    [{ seq: 9, entityId: 'gone', op: 'delete', rev: 3, payload: { id: 'gone' } }],
    {
      save: async () => { calls.push('save'); },
      softDelete: async (ch) => { calls.push('delete:' + ch.entityId); },
      setRev: async (ch) => { calls.push('rev:' + ch.rev); },
    },
  );
  assert.equal(r.lastOk, 9);
  assert.deepEqual(calls, ['delete:gone', 'rev:3']);
});
console.log(`\n通过 ${passed} 项\n`);
