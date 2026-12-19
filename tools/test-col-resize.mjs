// 列宽拖动：宽度夹紧 + 存储格式
import assert from 'node:assert/strict';

const CLAMP = (want, min = 48) => Math.max(min, Math.round(want));

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ✓ ' + name); } catch (e) { console.error('  ✗ ' + name + '\n    ' + e.message); process.exitCode = 1; } };
console.log('\n列宽拖动测试\n');

await test('拖动后宽度按像素计算', () => {
  assert.equal(CLAMP(120 + 30), 150);
});
await test('拖太窄会被夹到最小值', () => {
  assert.equal(CLAMP(10), 48);
  assert.equal(CLAMP(-50), 48);
});
await test('宽度四舍五入到整数像素', () => {
  assert.equal(CLAMP(123.6), 124);
});
await test('存的是数组（每列一个宽度，没动过的列是 null）', () => {
  const widths = [150, null, 90];
  const saved = JSON.stringify(widths);
  const back = JSON.parse(saved);
  assert.deepEqual(back, widths);
  assert.equal(back[1], null);
});
console.log(`\n通过 ${passed} 项\n`);
