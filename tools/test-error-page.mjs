// 锁住「出错时给人话、不把英文堆栈糊给老师、诊断还能留下来」
// 用法：node tools/test-error-page.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../src/ui/boot-fallback.js', import.meta.url), 'utf8');

console.log('\n生产错误页\n');

test('兜底脚本还在，且语法能编译', () => {
  assert.ok(script.length > 200, '没找到外部兜底脚本');
  assert.match(html, /boot-fallback\.js/);
  assert.doesNotThrow(() => new vm.Script(script));
});

test('界面是中文人话 + 重试入口，堆栈默认折叠', () => {
  assert.match(script, /刚才这步没成功/);
  assert.match(script, /刷新重试/);
  assert.match(script, /复制诊断信息/);
  assert.match(script, /<details/);
  assert.match(script, /给开发者看的细节/);
  assert.ok(!script.includes('页面出错了'), '旧版红底标题还在');
});

test('服务没起来时不能永远转圈：资源加载失败 + 超时都有兜底', () => {
  // 启动脚本 404 / 本机服务没开时，页面只会停在「正在启动…」；
  // 这两条兜底就是为了把它变成一句能照做的提示。
  assert.match(script, /启动文件没加载出来/);
  assert.match(script, /启动提库\.vbs/);
  assert.match(script, /页面没启动起来/);
  assert.match(script, /12 秒|12000/);
  assert.match(script, /正在启动/);
});

test('完整诊断写进 localStorage，不是只显示在页面上', () => {
  assert.match(script, /tiku:last-error/);
  assert.match(script, /localStorage\.setItem/);
});

test('真的抛一个错：可见区域没有堆栈，本地留了诊断', () => {
  const listeners = {};
  const store = {};
  const fake = { textContent: '', addEventListener() {} };
  const app = { innerHTML: '', querySelector: () => fake };
  const sandbox = {
    document: { getElementById: () => app },
    window: { addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); } },
    localStorage: { setItem: (k, v) => { store[k] = v; }, getItem: (k) => store[k] ?? null },
    navigator: { userAgent: 'test-agent' },
    location: { href: 'https://example.test/', reload() {} },
    setTimeout() {},
  };
  vm.runInNewContext(script, sandbox);
  const fire = (t, e) => (listeners[t] || []).forEach((fn) => fn(e));
  assert.ok(listeners.unhandledrejection?.length, '没挂 unhandledrejection');
  assert.ok(listeners.error?.length, '没挂 error');

  fire('unhandledrejection', { reason: { stack: 'Error: boom\n    at /secret/internal/path.js:1:1' } });

  assert.match(app.innerHTML, /未捕获的异步错误/, '没显示中文提示');
  assert.ok(!app.innerHTML.includes('/secret/internal/path.js'), '内部路径泄漏到可见 HTML 了');
  assert.match(app.innerHTML, /<details/, '堆栈没有折叠区');
  assert.equal(fake.textContent.includes('/secret/internal/path.js'), true, '细节区该能查到堆栈');
  assert.match(store['tiku:last-error'] ?? '', /secret\/internal\/path\.js/, '诊断没存进本机');
  assert.match(store['tiku:last-error'] ?? '', /example\.test/, '诊断该带当前网址');
});

test('只提示一次，后续错误不覆盖界面', () => {
  const listeners = {};
  const fake = { textContent: '', addEventListener() {} };
  const app = { innerHTML: '', querySelector: () => fake };
  const sandbox = {
    document: { getElementById: () => app },
    window: { addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); } },
    localStorage: { setItem() {}, getItem: () => null },
    navigator: { userAgent: 'test' },
    location: { href: 'https://example.test/', reload() {} },
    setTimeout() {},
  };
  vm.runInNewContext(script, sandbox);
  const fire = (t, e) => (listeners[t] || []).forEach((fn) => fn(e));
  fire('error', { message: 'first' });
  const first = app.innerHTML;
  assert.ok(first.length > 0, '第一个错误没渲染出来');
  fire('error', { message: 'second' });
  assert.equal(app.innerHTML, first);
});

test('启动脚本 404 时给的是「服务没起来」而不是一堆英文', () => {
  const listeners = {};
  const fake = { textContent: '', addEventListener() {} };
  const app = { innerHTML: '', querySelector: () => fake };
  const sandbox = {
    document: { getElementById: () => app },
    window: { addEventListener: (t, fn, opts) => { (listeners[t] = listeners[t] || []).push({ fn, capture: Boolean(opts) }); } },
    localStorage: { setItem() {}, getItem: () => null },
    navigator: { userAgent: 'test' },
    location: { href: 'https://example.test/', reload() {} },
    setTimeout() {},
  };
  vm.runInNewContext(script, sandbox);
  // 真实浏览器里资源错误不冒泡，只有捕获阶段的监听能收到；
  // 这里按 capture 优先的顺序触发，贴合真实时序。
  (listeners.error || [])
    .sort((a, b) => Number(b.capture) - Number(a.capture))
    .forEach(({ fn }) => fn({
      target: { tagName: 'SCRIPT', src: 'http://127.0.0.1:5177/src/main.js?v=1' },
    }));
  assert.match(app.innerHTML, /启动文件没加载出来/, '没提示启动文件加载失败');
  assert.match(fake.textContent, /本机服务没有在跑/);
  assert.match(fake.textContent, /启动提库\.vbs/);
});

console.log(`\n通过 ${passed} 项\n`);
