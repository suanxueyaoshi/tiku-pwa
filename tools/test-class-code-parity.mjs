// 班级码双端同构回归：前端与服务端规则必须逐项一致，且真实 HTTP 入口能接受带横杠的码。
// 这一组是行为测试：真的起一个临时后端发请求，不是检查源码里有没有写过某个字符串。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fe from '../src/modules/class/code.js';
import * as be from '../server/src/code.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const testAsync = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
console.log('\n班级码双端同构 / 进班入口测试\n');

const SAMPLES = [
  'AB12CD34', 'ab12-cd34', 'AB12 CD34', ' ab12cd34 ', 'AB12-CD34-EXTRA',
  'ABCDEF', 'AB12CD345', 'AB12CD3G', '', null, undefined, 12345678,
  'ＡＢ１２ＣＤ３４', 'AB12_CD34', 'ZZZZZZZZ',
];

test('前后端常量与归一化结果逐项一致', () => {
  assert.equal(fe.CODE_LEN, be.CODE_LEN);
  assert.equal(fe.CODE_ALPHABET, be.CODE_ALPHABET);
  for (const raw of SAMPLES) assert.equal(be.normalizeCode(raw), fe.normalizeCode(raw), `normalizeCode(${String(raw)})`);
});

test('前后端合法性判定逐项一致，且不静默截断', () => {
  for (const raw of SAMPLES) assert.equal(be.isCodeValid(raw), fe.isCodeValid(raw), `isCodeValid(${String(raw)})`);
  assert.equal(be.isCodeValid('ab12-cd34'), true);
  assert.equal(be.isCodeValid('ABCDEF'), false, '6 位历史码必须判无效');
  assert.equal(be.isCodeValid('AB12CD345'), false, '9 位不能截断成 8 位');
  assert.equal(fe.normalizeCode('AB12CD345'), 'AB12CD345');
});

test('前后端展示格式一致，双方生成的码都是 8 位大写十六进制', () => {
  for (const raw of SAMPLES) assert.equal(be.formatCode(raw), fe.formatCode(raw), `formatCode(${String(raw)})`);
  for (const gen of [fe.newCode, be.newCode]) {
    const c = gen();
    assert.match(c, /^[0-9A-F]{8}$/, `生成的码不合规: ${c}`);
    assert.equal(be.isCodeValid(c), true);
  }
});

test('服务端进班入口只接受归一化后的合法码', () => {
  assert.equal(be.resolveJoinCode('ab12-cd34'), 'AB12CD34');
  assert.equal(be.resolveJoinCode('AB12 CD34'), 'AB12CD34');
  for (const bad of ['ABCDEF', 'AB12CD345', 'AB12CD3G', '', null, undefined]) {
    assert.equal(be.resolveJoinCode(bad), null, `${String(bad)} 不应被接受`);
  }
});

/* ---------- 真实 HTTP：绕过前端直接调 /api/student/join ---------- */
const port = 8900 + (process.pid % 90);
const base = `http://127.0.0.1:${port}`;
const dir = mkdtempSync(join(tmpdir(), 'tiku-code-'));
const child = spawn(process.execPath, [join(root, 'server', 'src', 'app.js')], {
  cwd: root,
  env: {
    ...process.env, NODE_ENV: 'test',
    PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
    DB_FILE: join(dir, 'state.db'),
  },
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
    try { if ((await fetch(base + '/health')).ok) { up = true; break; } } catch { /* 等待启动 */ }
    await sleep(100);
  }
  if (!up) throw new Error('临时后端没起来：' + stderr.slice(0, 300));

  const sfx = Date.now().toString(36);
  const reg = await call('/api/teacher/register', {
    method: 'POST', body: { name: '双端规则老师', username: 'code_' + sfx, password: 'pass12345' },
  });
  assert.ok(reg.data.ok && reg.data.token, '注册老师失败：' + JSON.stringify(reg.data));
  const cls = await call('/api/classes', { method: 'POST', token: reg.data.token, body: { name: '规则验收班' } });
  assert.equal(cls.status, 201, '建班失败：' + JSON.stringify(cls.data));
  const code = cls.data.class.code;
  assert.match(code, /^[0-9A-F]{8}$/, '服务端生成的班级码应为 8 位大写十六进制');

  const dashed = `${code.slice(0, 4).toLowerCase()}-${code.slice(4).toLowerCase()}`;
  const spaced = `${code.slice(0, 4)} ${code.slice(4)}`;
  const join = (raw, name) => call('/api/student/join', {
    method: 'POST', body: { code: raw, name, studentNo: '01' },
  });

  await testAsync('真实 HTTP：带横杠 / 小写 / 空格的班级码都能进班', async () => {
    const r1 = await join(dashed, '横杠同学');
    const r2 = await join(spaced, '空格同学');
    const r3 = await join(code.toLowerCase(), '小写同学');
    assert.equal(r1.status, 200, JSON.stringify(r1.data));
    assert.equal(r2.status, 200, JSON.stringify(r2.data));
    assert.equal(r3.status, 200, JSON.stringify(r3.data));
    assert.equal(r1.data.class.id, cls.data.class.id);
  });

  // 服务端对进班有「每 IP 每分钟 5 次」限流，上面 3 次 + 这里 2 次刚好用满额度；
  // 非十六进制 / 空码等其余非法输入由 resolveJoinCode 纯函数层覆盖。
  await testAsync('真实 HTTP：6 位旧码 / 多一位一律 bad_class_code', async () => {
    for (const bad of ['ABCDEF', code + '5']) {
      const r = await join(bad, '不该进班');
      assert.equal(r.status, 404, `${bad} → ${JSON.stringify(r.data)}`);
      assert.equal(r.data.error, 'bad_class_code');
    }
  });
} catch (e) {
  console.error('  ✗ 真实 HTTP 班级码验收\n    ' + (e.stack || e.message));
  process.exitCode = 1;
} finally {
  child.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(`\n通过 ${passed} 项\n`);
