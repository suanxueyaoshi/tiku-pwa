// 本地改法记忆回归：只测纯逻辑，不碰 IndexedDB / DOM / 网络。
import assert from 'node:assert/strict';
import {
  diffFragment, buildMemory, suggestEdits, memoryLine, mergeKeepDisabled, MIN_HITS,
} from '../src/modules/proof/correction-map.js';

let passed = 0;
const ok = (name, fn) => { fn(); passed += 1; console.log('ok - ' + name); };

ok('差异扩到标识符边界，不把 log_a8 缩成 a8', () => {
  assert.deepEqual(diffFragment('已知 log_a8 的值', '已知 log_8a 的值'), { from: 'log_a8', to: 'log_8a' });
});

ok('公式与图片占位一概不收；选项字母不收', () => {
  assert.equal(diffFragment('$log_a8$', '$log_8a$'), null);
  assert.equal(diffFragment('\\frac{a}{b}', '\\frac{b}{a}'), null);
  assert.equal(diffFragment('密码是 A 的值', '密码是 4 的值'), null);
  assert.equal(diffFragment('图 [[IMG:3]] 甲', '图 [[IMG:3]] 乙'), null);
});

ok('整段重写不收；O→0 这类 OCR 混淆可记但要人工采用', () => {
  assert.equal(diffFragment('甲乙丙丁', '一世界'), null);
  assert.deepEqual(diffFragment('密码是 O 的值', '密码是 0 的值'), { from: 'O', to: '0' });
});

ok('同一改动出现两次才成规则，来源题留痕', () => {
  const drafts = [
    { id: 'd1', no: '7', sourceFile: 'a.pdf', change_log: [{ field: 'stem', from: '已知 log_a8 的值', to: '已知 log_8a 的值', at: 100, source: 'teacher' }] },
    { id: 'd2', no: '9', sourceFile: 'a.pdf', change_log: [{ field: 'stem', from: '求 log_a8 的值', to: '求 log_8a 的值', at: 200, source: 'teacher' }] },
    { id: 'd3', no: '11', change_log: [{ field: 'stem', from: '一次手误', to: '一次手改', at: 300, source: 'teacher' }] },
  ];
  const mem = buildMemory(drafts, { now: 1000 });
  assert.equal(mem.rules.length, 1);
  assert.equal(mem.rules[0].hits, 2);
  assert.equal(mem.rules[0].from, 'log_a8');
  assert.equal(mem.rules[0].to, 'log_8a');
  assert.equal(mem.rules[0].sources.length, 2);
  assert.equal(mem.minHits, MIN_HITS);
});

ok('错例包 changeLog 的 before/after 口径也能攒规则', () => {
  const packs = [1, 2].map((i) => ({ no: String(i), changeLog: [{ field: 'stem', before: '函数 f(x) 在R上', after: '函数 f(x) 在 R 上', at: i }] }));
  const mem = buildMemory(packs, { now: 1000 });
  assert.equal(mem.rules.length, 1);
  const c = suggestEdits({ stem: '函数 f(x) 在R上' }, mem);
  assert.equal(c.length, 1);
  assert.equal(c[0].to, '函数 f(x) 在 R 上');
});

ok('只给候选，不改原草稿；停用规则不再出候选', () => {
  const mem = buildMemory([1, 2].map((i) => ({
    no: String(i), change_log: [{ field: 'stem', from: `第${i}题 log_a8 的值`, to: `第${i}题 log_8a 的值`, at: i }],
  })), { now: 1000 });
  const draft = { stem: '第3题 log_a8 的值是多少', options: [] };
  const snapshot = JSON.stringify(draft);
  const c = suggestEdits(draft, mem);
  assert.equal(c.length, 1);
  assert.equal(c[0].field, 'stem');
  assert.equal(c[0].to, '第3题 log_8a 的值是多少');
  assert.match(c[0].why, /2 次/);
  assert.equal(JSON.stringify(draft), snapshot);
  mem.rules[0].enabled = false;
  assert.equal(suggestEdits(draft, mem).length, 0);
});

ok('选项数组按项给候选，整体返回不逐项自动写', () => {
  const mem = buildMemory([1, 2].map((i) => ({
    no: String(i), change_log: [{ field: 'options', from: `第${i}题 log_a8`, to: `第${i}题 log_8a`, at: i }],
  })), { now: 1000 });
  const draft = { stem: '题', options: ['第1题 log_a8', '第2题 正常'] };
  const c = suggestEdits(draft, mem);
  assert.equal(c.length, 1);
  assert.equal(c[0].field, 'options');
  assert.deepEqual(c[0].to, ['第1题 log_8a', '第2题 正常']);
});

ok('看板文案不含「越用越聪明」这类做不到的承诺', () => {
  assert.match(memoryLine({ rules: [] }), /还没有攒够改法/);
  assert.match(memoryLine({ rules: [{}, {}] }), /只给候选，点采用才生效/);
});

ok('重建记忆不覆盖用户停用过的规则（含这次没算出的旧规则）', () => {
  const current = { rules: [
    { id: 'stem\0a\0b', enabled: false, hits: 9 },
    { id: 'stem\0gone\0back', enabled: false, hits: 2 },
    { id: 'stem\0on\0off', enabled: true, hits: 3 },
  ] };
  const fresh = { minHits: 2, updatedAt: 500, rules: [
    { id: 'stem\0a\0b', enabled: true, hits: 10, updatedAt: 500 },
    { id: 'stem\0on\0off', enabled: true, hits: 4, updatedAt: 500 },
  ] };
  const merged = mergeKeepDisabled(current, fresh);
  assert.equal(merged.rules.find((r) => r.id === 'stem\0a\0b').enabled, false, '停用状态必须保住');
  assert.equal(merged.rules.find((r) => r.id === 'stem\0on\0off').enabled, true, '启用的不能被误停用');
  assert.equal(merged.rules.some((r) => r.id === 'stem\0gone\0back'), true, '这次没算出的停用规则也要留着');
  assert.equal(merged.total, 3);
  const dm = { rules: merged.rules, minHits: 2 };
  assert.equal(suggestEdits({ stem: 'xx a yy' }, dm).length, 0, '停用规则不再出候选');
});

console.log(`\n${passed}/${passed} passed`);
