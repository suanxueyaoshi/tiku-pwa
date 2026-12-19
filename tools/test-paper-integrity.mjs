// P1-3 完整性检查 2.0：卷级（漏题 / 重号 / 断图 / 跨页碎片 / 覆盖率）
import assert from 'node:assert/strict';
import { paperIntegrity } from '../src/modules/proof/integrity.js';

console.log('\n卷级完整性检查\n');
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

test('干净卷子：无问题，覆盖率 100%', () => {
  const drafts = [1, 2, 3].map((n) => ({ id: `q${n}`, no: String(n), stem: `第${n}题的题干够长`, page: 1 }));
  const r = paperIntegrity(drafts, { expectedNos: [1, 2, 3] });
  assert.equal(r.issues.length, 0, JSON.stringify(r.issues));
  assert.equal(r.coverage, 100);
});

test('漏题：真值有 5 题只切出 3 题，报 MISSED 且覆盖率 60%', () => {
  const drafts = [1, 2, 3].map((n) => ({ id: `q${n}`, no: String(n), stem: `第${n}题` }));
  const r = paperIntegrity(drafts, { expectedNos: [1, 2, 3, 4, 5] });
  assert.ok(r.issues.some((x) => x.code === 'MISSED' && x.msg.includes('4、5')));
  assert.equal(r.coverage, 60);
});

test('同题号重复：每条都标到具体题', () => {
  const drafts = [
    { id: 'a', no: '3', stem: '第三题A' },
    { id: 'b', no: '3', stem: '第三题B' },
    { id: 'c', no: '4', stem: '第四题' },
    { id: 'd', no: '5', stem: '第五题' },
  ];
  const r = paperIntegrity(drafts);
  assert.ok(r.issues.some((x) => x.code === 'DUP_NO'));
  assert.ok(r.byId.has('a') && r.byId.has('b'), '两条重复题都要标到');
});

test('题号不连续：密集卷缺号要报，稀疏选考不误报', () => {
  const dense = [1, 2, 4, 5, 6].map((n) => ({ id: `q${n}`, no: String(n), stem: '题' }));
  assert.ok(paperIntegrity(dense).issues.some((x) => x.code === 'NO_GAP'));
  const sparse = [1, 5, 21].map((n) => ({ id: `q${n}`, no: String(n), stem: '题' }));
  assert.ok(!paperIntegrity(sparse).issues.some((x) => x.code === 'NO_GAP'), '选考跳号不该误报');
});

test('跨页碎片未合并：跨页但没 mergedFrom 要报', () => {
  const r = paperIntegrity([{ id: 'x', no: '7', stem: '跨页题', page: 2, pageEnd: 3 }]);
  assert.ok(r.issues.some((x) => x.code === 'CROSS_SPLIT'));
  const merged = paperIntegrity([{ id: 'x', no: '7', stem: '跨页题', page: 2, pageEnd: 3, mergedFrom: ['a', 'b'] }]);
  assert.ok(!merged.issues.some((x) => x.code === 'CROSS_SPLIT'));
});

test('图片未挂到题：有占位没图要报', () => {
  const r = paperIntegrity([{ id: 'x', no: '8', stem: '如图 [[IMG:0]] 求面积' }]);
  assert.ok(r.issues.some((x) => x.code === 'IMG_UNBOUND'));
  const ok = paperIntegrity([{ id: 'x', no: '8', stem: '如图 [[IMG:0]] 求面积', images: ['data:image/png;base64,AA'] }]);
  assert.ok(!ok.issues.some((x) => x.code === 'IMG_UNBOUND'));
});

test('覆盖率未知时如实说无法计算，不编造', () => {
  const r = paperIntegrity([{ id: 'x', no: '1', stem: '一道题' }]);
  assert.equal(r.coverage, null);
  assert.ok(r.issues.some((x) => x.code === 'COVERAGE_NA'));
});

console.log(`\n通过 ${passed} 项\n`);
