// 刷题页面：至少保证"接线"是对的（DOM 行为靠人点）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; } };
console.log('\n刷题页面接线测试\n');

const src = readFileSync('src/screens/drill.js', 'utf8');
const main = readFileSync('src/main.js', 'utf8');

test('页面注册进了 main.js', () => {
  assert.ok(main.includes("screens/drill.js"), '没 import');
  assert.ok(main.includes('drillScreen'), '没进注册数组');
});

test('用的是真的 drill 模块（不是自己乱算）', () => {
  assert.ok(src.includes("from '../modules/drill/index.js'"));
  for (const fn of ['drill.start', 'drill.answer', 'drill.finish', 'drill.progress']) {
    assert.ok(src.includes(fn), `没用到 ${fn}`);
  }
});

test('三种模式都能选（随机/知识点/错题）', () => {
  for (const m of ['value="random"', 'value="concept"', 'value="wrong"']) assert.ok(src.includes(m), m);
});

test('题图用统一 class（不会又出现巨大图）', () => {
  assert.ok(src.includes('class="q-img"'));
  assert.ok(!/max-height:\s*\d{3,}px/.test(src), '不许自己写大尺寸');
});

test('作答后给反馈：对/错 + 正确答案 + 解析', () => {
  for (const k of ['答对了', '答错了', '正确答案', '解析']) assert.ok(src.includes(k), k);
});

test('结束页有"再刷一轮 / 只练错题"', () => {
  assert.ok(src.includes('再刷一轮'));
  assert.ok(src.includes('只练错题'));
});

test('分组在「作业与学情」', () => {
  assert.ok(/group: '作业与学情'/.test(src));
});

console.log(`\n通过 ${passed} 项\n`);
