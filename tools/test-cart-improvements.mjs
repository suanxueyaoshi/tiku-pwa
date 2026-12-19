// 试题篮改进专项测试（2026-11-19）：
//   ① 前端：cartSetIds 排序去重、失效题占位、软提醒常量、fromCart 按 ids 过滤、compose pending 读写
//   ② 服务端：/api/cart 按用户隔离、rev 乐观锁、未登录 401
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, openFresh } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = (p) => readFileSync(join(root, 'src', ...p.split('/')), 'utf8');

let passed = 0;
const t = async (name, fn) => { await test(name, fn); passed++; };

console.log('\n试题篮改进专项测试\n');

await openFresh();
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

await t('软提醒阈值常量 = 60（设提醒不硬限）', () => {
  assert.equal(bank.CART_SOFT_LIMIT, 60);
  assert.ok(bank.CART_EVENT);
});

let qa, qb, qc;
await t('准备：建三道题并加入试题篮', async () => {
  const mk = (stem, type = 'choice') => data.put('question', {
    stem, type, difficulty: 'easy', subject: 'math', parts: [{ answer: 'A' }], stage: 'active',
  }).then((r) => r.id);
  qa = await mk('篮A题：函数定义域');
  qb = await mk('篮B题：二次函数在区间上的最值', 'solve');
  qc = await mk('篮C题：数列求和');
  await bank.cartClear();
  await bank.cartAdd(qa); await bank.cartAdd(qb); await bank.cartAdd(qc);
  assert.deepEqual(await bank.cart(), [qa, qb, qc]);
});

await t('cartSetIds：重排顺序生效，且去掉重复/非字符串', async () => {
  await bank.cartSetIds([qb, qa, qa, 123, qc]);
  assert.deepEqual(await bank.cart(), [qb, qa, qc]);
});

await t('失效题占位：删掉一道后 cartQuestions(includeInvalid) 仍给占位，普通调用跳过', async () => {
  await bank.remove(qa); // 软删，移到回收站
  const withInvalid = await bank.cartQuestions({ includeInvalid: true });
  assert.equal(withInvalid.length, 3);
  assert.ok(withInvalid.some((q) => q.id === qa && q.__invalid === 'deleted'));
  const normal = await bank.cartQuestions();
  assert.equal(normal.length, 2);
  assert.ok(!normal.some((q) => q.id === qa));
});

await t('组卷前静默校验：fromCart 自动跳过失效题', async () => {
  const r = await compose.fromCart({ title: '失效题过滤卷' });
  const p = await compose.get(r.id);
  const ids = p.items.map((x) => x.questionId);
  assert.ok(!ids.includes(qa), '已删除的题不能进卷子');
  assert.ok(ids.includes(qb) && ids.includes(qc));
});

await t('fromCart(ids)：只带勾选的题', async () => {
  const r = await compose.fromCart({ title: '勾选带入卷', ids: [qc] });
  const p = await compose.get(r.id);
  assert.deepEqual(p.items.map((x) => x.questionId), [qc]);
});

await t('去组卷自动带入：pending 读写 + 用完即删', () => {
  // 只能在有 sessionStorage 的环境测读写；Node 下 takeComposePending 会安全返回 null
  const src = SRC('ui/question-cart.js');
  assert.match(src, /takeComposePending/);
  // 「去组卷中心」由面板按钮直接把勾选/全部有效题写进 pending（题库右下常驻卡片已移除）
  assert.match(src, /data-qcart-compose/);
  assert.match(src, /sessionStorage\.setItem\(COMPOSE_PENDING/);
  assert.match(src, /sessionStorage\.removeItem\(COMPOSE_PENDING\)/);
  const composeSrc = SRC('screens/compose.js');
  assert.match(composeSrc, /takeComposePending\(\)/);
  assert.match(composeSrc, /compose\.fromCart\(\{ title: '试题篮组卷', ids: cartPending\.ids \}\)/);
});

await t('UI 接入：卡片/弹窗加入按钮翻转撤回、撤销条、术语统一', () => {
  const cards = SRC('screens/bank/cards.js');
  assert.match(cards, /✓ 已在篮/);
  assert.match(cards, /\+ 加入篮/);
  const views = SRC('screens/bank/views.js');
  assert.match(views, /点此移出/);
  const preview = SRC('screens/bank/preview.js');
  assert.match(preview, /bank\.cartRemove\(q\.id\)/);
  const qcart = SRC('ui/question-cart.js');
  assert.match(qcart, /toastAction\(/); // 撤销条
  assert.match(qcart, /data-qcart-search/); // 篮内搜索
  assert.match(qcart, /data-qcart-group/); // 分组勾选
  assert.match(qcart, /data-qcart-swap/); // 换一题
  assert.ok(!qcart.includes('快速组卷'), '用户拍板：不加跳过排版的快速组卷出口');
  assert.match(qcart, /qcart-mobile-fab/); // 小屏入口
  const css = SRC('ui/app.css');
  assert.match(css, /\.qcart-mobile-fab \{[^}]*display:none/);
});

await t('云同步接线：cart-sync 监听变更、LWW、未登录跳过', () => {
  const cs = SRC('modules/cart-sync/index.js');
  assert.match(cs, /bank\.CART_EVENT/);
  assert.match(cs, /cartApplyCloud/);
  assert.match(cs, /not_logged_in/);
  const main = SRC('main.js');
  assert.match(main, /cartSync\.configure/);
  assert.match(main, /cartSync\.start\(\)/);
  const cloud = SRC('screens/cloud.js');
  assert.match(cloud, /data-cart-push/);
  assert.match(cloud, /data-cart-pull/);
});

/* ---------- 服务端 /api/cart 真实 HTTP ---------- */
const port = 8920 + (process.pid % 60);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-cart-'));
const child = spawn(process.execPath, [join(root, 'server', 'src', 'app.js')], {
  cwd: root,
  env: { ...process.env, NODE_ENV: 'test', PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir, DB_FILE: join(dir, 'state.db') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let stderr = '';
child.stderr.on('data', (c) => { stderr += String(c); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (path, { method = 'GET', body, token } = {}) => {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body == null ? undefined : JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
};

try {
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + '/health')).ok) { up = true; break; } } catch { /* wait */ }
    await sleep(100);
  }
  if (!up) throw new Error('临时后端没起来：' + stderr.slice(0, 300));

  const sfx = Date.now().toString(36);
  const regA = await call('/api/teacher/register', { method: 'POST', body: { name: 'A老师', username: 'cartA_' + sfx, password: 'pass12345' } });
  const regB = await call('/api/teacher/register', { method: 'POST', body: { name: 'B老师', username: 'cartB_' + sfx, password: 'pass12345' } });
  assert.ok(regA.data.token && regB.data.token);
  const ta = regA.data.token, tb = regB.data.token;

  await t('服务端：未登录读试题篮 401', async () => {
    const r = await call('/api/cart');
    assert.equal(r.status, 401);
    assert.equal(r.data.error, 'login_required');
  });

  await t('服务端：写入后按用户隔离读取', async () => {
    const p = await call('/api/cart', { method: 'POST', token: ta, body: { ids: ['q1', 'q2', 'q3'], baseRev: 0 } });
    assert.equal(p.status, 200, JSON.stringify(p.data));
    assert.equal(p.data.rev, 1);
    const ra = await call('/api/cart', { token: ta });
    assert.deepEqual(ra.data.ids, ['q1', 'q2', 'q3']);
    const rb = await call('/api/cart', { token: tb });
    assert.deepEqual(rb.data.ids, [], 'B 老师看不到 A 老师的试题篮');
  });

  await t('服务端：rev 乐观锁，过期 baseRev 返回冲突', async () => {
    const c = await call('/api/cart', { method: 'POST', token: ta, body: { ids: ['q9'], baseRev: 0 } });
    assert.equal(c.status, 409);
    assert.equal(c.data.error, 'cart_conflict');
    assert.deepEqual(c.data.ids, ['q1', 'q2', 'q3'], '冲突时回传云端版本');
    // 用正确 rev 覆盖成功
    const ok = await call('/api/cart', { method: 'POST', token: ta, body: { ids: ['q9'], baseRev: 1 } });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.rev, 2);
  });

  console.log(`\n试题篮改进专项：通过 ${passed} 项\n`);
} finally {
  child.kill();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}
