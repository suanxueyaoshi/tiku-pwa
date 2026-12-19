// PWA 检查：manifest 合法、图标存在、sw 指向的文件都在
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as pwa from '../src/modules/pwa/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\nPWA 测试\n');

await test('manifest 是合法 JSON，关键字段齐全', () => {
  const m = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
  assert.equal(m.short_name, '提库');
  assert.equal(m.display, 'standalone');
  assert.ok(m.start_url);
  assert.ok(Array.isArray(m.icons) && m.icons.length >= 2);
  assert.ok(m.theme_color);
});

await test('图标文件都在，且是真 PNG', () => {
  for (const p of ['icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png']) {
    assert.ok(existsSync(p), `缺 ${p}`);
    const b = readFileSync(p);
    assert.equal(b[0], 0x89, `${p} 不是 PNG`);
    assert.equal(b.subarray(1, 4).toString(), 'PNG');
  }
});

await test('manifest 里引用的图标都真实存在', () => {
  const m = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
  for (const i of m.icons) {
    const p = i.src.replace(/^\.\//, '');
    assert.ok(existsSync(p), `manifest 引用了不存在的 ${p}`);
  }
});

await test('sw.js 存在，且预缓存的每个文件都存在', () => {
  assert.ok(existsSync('sw.js'));
  const src = readFileSync('sw.js', 'utf8');
  const list = [...src.matchAll(/'\.\/([^']*)'/g)].map((x) => x[1]).filter((x) => x && !x.endsWith('sw.js'));
  for (const rel of list) {
    assert.ok(existsSync(rel.split('?')[0]), `预缓存了不存在的文件：${rel}`);
  }
});

await test('index.html 接好了 manifest 和主题色', () => {
  const html = readFileSync('index.html', 'utf8');
  assert.ok(html.includes('manifest.webmanifest'));
  assert.ok(html.includes('theme-color'));
  assert.ok(html.includes('apple-touch-icon'));
});

await test('模块：未注册时状态可读、能力判断不崩', () => {
  const s = pwa.state();
  assert.equal(typeof s.supported, 'boolean');
  assert.equal(typeof s.installed, 'boolean');
  assert.equal(typeof s.canInstall, 'boolean');
});
console.log(`\n通过 ${passed} 项\n`);
