// 本地运行环境诊断测试：默认配置、环境变量覆盖、SQLite、PGlite、严格存储预检、JSON 回退、安全边界 + CLI。
// 全程只用临时目录与随机空闲端口，不读写真实用户数据，不影响正在跑的服务。
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createHttpServer, request } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = join(import.meta.dirname, '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const assert = (c, m) => { if (!c) throw new Error(m); };
const ALLOWED = ['ok', 'pid', 'role', 'projectRoot', 'dataDir', 'storageType', 'dbFile', 'stateFile', 'aiConfigExists', 'port'].sort();
// 两端都要拒绝的恶意/畸形 IPv6 Host（严格只认 [::1] 或 [::1]:1-65535）
const BAD_IPV6_HOSTS = ['[::1]evil.example', '[::1]:not-a-port', '[::1]@//evil.example/', '[::1', '[::1]:', '[::1]:0', '[::1]:70000'];
// 常见代理/转发标记：x-forwarded-* 任意变体（含 port/server）与 via / x-client-ip / x-cluster-client-ip 等
const BAD_PROXY_HEADERS = [
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-forwarded-server',
  'x-forwarded-anything', 'forwarded', 'via', 'x-real-ip', 'x-client-ip', 'x-cluster-client-ip', 'true-client-ip', 'cf-connecting-ip',
];
const assertNoAccessControlHeaders = (headers, msg) => {
  const bad = Object.keys(headers).filter((k) => k.toLowerCase().startsWith('access-control-'));
  if (bad.length) throw new Error(`${msg}：出现 CORS 响应头 ${bad.join(', ')}`);
};
const tempDirs = [];
const children = new Set();
const httpServers = [];

function temp(prefix) { const d = mkdtempSync(join(tmpdir(), prefix)); tempDirs.push(d); return d; }
function baseEnv() {
  // 清掉外部可能继承的变量，测试自己控制输入
  const e = { ...process.env };
  for (const k of ['PORT', 'HOST', 'STORE', 'STATE_FILE', 'DB_FILE', 'PGLITE_DIR', 'DATA_DIR', 'NODE_ENV', 'CORS_ORIGIN', 'AI_SETUP_KEK', 'AI_LOCAL_OPEN', 'IDLE_MIN', 'AI_BACKEND', 'APP_ROOT', 'STRICT_STORAGE_PREFLIGHT', 'TIKU_LOCAL_CONFIG', 'DEEPSEEK_API_KEY', 'ZHIPUAI_API_KEY', 'PADDLE_API_KEY']) delete e[k];
  return e;
}
function writeSqliteState(dbPath, stateObj) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
  db.prepare('INSERT INTO state(id,json) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(JSON.stringify(stateObj));
  db.close();
}
function freePort() {
  return new Promise((res, rej) => {
    const s = createServer();
    s.once('error', rej);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); });
  });
}
async function waitHttp(url, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.status) return; } catch (e) { lastErr = String(e?.message || e); }
    await sleep(120);
  }
  throw new Error(`服务未就绪：${url}（${lastErr}）`);
}
function start(script, { cwd = root, env = {} } = {}) {
  const child = spawn(process.execPath, [script], { cwd, env: { ...baseEnv(), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let log = '';
  child.stdout.on('data', (c) => { log += c; });
  child.stderr.on('data', (c) => { log += c; });
  child.diagLog = () => log;
  child.on('exit', () => children.delete(child));
  return child;
}
async function startSync({ cwd, env = {}, healthTimeout = 8000 } = {}) {
  const port = await freePort();
  const child = start(join(root, 'server', 'src', 'app.js'), { cwd, env: { ...env, PORT: String(port), HOST: '127.0.0.1' } });
  const base = `http://127.0.0.1:${port}`;
  try { await waitHttp(base + '/health', healthTimeout); } catch (e) { throw new Error(e.message + '\n' + child.diagLog().slice(0, 800)); }
  return { port, base, child };
}
function rawRequest(port, path, { headers = {}, method = 'GET' } = {}) {
  return new Promise((res, rej) => {
    const req = request({ host: '127.0.0.1', port, path, method, headers: { accept: 'application/json', ...headers } }, (r) => {
      let body = ''; r.setEncoding('utf8');
      r.on('data', (c) => { body += c; });
      r.on('end', () => res({ status: r.statusCode, body, headers: r.headers }));
    });
    req.on('error', rej);
    req.end();
  });
}
function runNode(args) {
  return new Promise((res) => {
    const c = spawn(process.execPath, args, { cwd: root, env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    c.stdout.on('data', (d) => { stdout += d; });
    c.stderr.on('data', (d) => { stderr += d; });
    c.on('close', (code) => res({ code, stdout, stderr }));
  });
}
async function stop(child) {
  if (!child || child.exitCode != null) return;
  child.kill();
  await new Promise((r) => { const t = setTimeout(r, 1500); child.once('exit', () => { clearTimeout(t); r(); }); });
}

try {
  // ① 默认配置：非严格模式下 SQLite 可用即 sqlite，状态文件/DB 由 cwd 推出、AI 配置不存在
  const t1 = temp('tiku-diag-default-');
  mkdirSync(join(t1, 'server', 'data'), { recursive: true });
  const data1 = join(t1, 'data'); mkdirSync(data1, { recursive: true });
  const s1 = await startSync({ cwd: t1, env: { DATA_DIR: data1 } });
  const r1 = await fetch(s1.base + '/__diag/runtime');
  const raw1 = await r1.text();
  const j1 = JSON.parse(raw1);
  assert(r1.status === 200, `默认配置诊断应 200，实际 ${r1.status}`);
  assert(JSON.stringify(Object.keys(j1).sort()) === JSON.stringify(ALLOWED), '诊断字段必须与白名单完全一致：' + Object.keys(j1).join(','));
  assert(j1.ok === true && j1.role === 'sync-backend', '角色应为 sync-backend');
  assert(j1.pid === s1.child.pid, 'PID 应为服务进程真实 PID');
  assert(j1.projectRoot === resolve(root), '项目根应为仓库根');
  assert(j1.dataDir === resolve(data1), '数据目录应为临时 DATA_DIR');
  assert(j1.storageType === 'sqlite', '默认应为 sqlite');
  assert(j1.stateFile === resolve(t1, 'server', 'data', 'state.json'), '默认状态文件应由 cwd 推出：' + j1.stateFile);
  assert(j1.dbFile === resolve(t1, 'server', 'data', 'state.db'), '默认 SQLite DB 应为同目录 state.db：' + j1.dbFile);
  assert(j1.aiConfigExists === false, '临时数据目录没有 ai-setup.json 应为 false');
  assert(j1.port === s1.port, '端口应为实际监听端口');
  assert(!raw1.includes('apiKey') && !raw1.includes('AI_SETUP_KEK'), '响应不得含密钥字段');
  assert(String(r1.headers.get('cache-control') || '').includes('no-store'), '诊断响应应带 no-store');
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: 'evil.example' } })).status === 404, '非本地 Host 必须 404');
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: `localhost:${s1.port}` } })).status === 200, 'Host=localhost 应放行');
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: `[::1]:${s1.port}` } })).status === 200, 'Host=[::1] 应放行');
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: '[::1]' } })).status === 200, 'Host=[::1]（无端口）应放行');
  for (const Host of BAD_IPV6_HOSTS) {
    assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host } })).status === 404, `同步后端恶意 IPv6 Host 必须 404：${Host}`);
  }
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: '127.0.0.1.evil.com' } })).status === 404, '前缀伪装 Host 必须 404');
  assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { Host: `localhost.:${s1.port}` } })).status === 404, '带尾点 Host 必须 404');
  for (const h of BAD_PROXY_HEADERS) {
    assert((await rawRequest(s1.port, '/__diag/runtime', { headers: { [h]: 'for=1.2.3.4' } })).status === 404, `同步后端带 ${h} 代理/转发头必须 404`);
  }
  const cors1 = await rawRequest(s1.port, '/__diag/runtime', { headers: { Origin: 'http://127.0.0.1:5177' } });
  assert(cors1.status === 200, '带 Origin 的诊断成功响应应 200');
  assertNoAccessControlHeaders(cors1.headers, '同步成功响应不得带任何 access-control-* 头');
  const post1 = await rawRequest(s1.port, '/__diag/runtime', { method: 'POST' });
  assert(post1.status === 405, 'POST 诊断必须 405');
  assertNoAccessControlHeaders(post1.headers, '同步 405(POST) 不得带任何 access-control-* 头');
  const opt1 = await rawRequest(s1.port, '/__diag/runtime', { method: 'OPTIONS' });
  assert(opt1.status === 405, 'OPTIONS 诊断必须 405（不能被全局 OPTIONS 吞成 204）');
  assertNoAccessControlHeaders(opt1.headers, '同步 405(OPTIONS) 不得带任何 access-control-* 头');
  assert((await rawRequest(s1.port, '/health', { method: 'OPTIONS' })).status === 204, '非诊断路径的全局 OPTIONS 204 必须保留');

  // ② 环境变量覆盖（SQLite 有效）+ AI 配置存在 + 密钥/业务数据零泄露
  const t2 = temp('tiku-diag-override-');
  const data2 = join(t2, 'mydata'); mkdirSync(data2, { recursive: true });
  writeFileSync(join(data2, 'ai-setup.json'), JSON.stringify({ apiKey: 'FAKE-SECRET-IN-AI-CONFIG-123', secondaryApiKey: 'FAKE-SECRET-2' }), 'utf8');
  const state2 = join(t2, 'custom', 'state.json');
  const db2 = join(t2, 'custom', 'custom.db');
  writeSqliteState(db2, { seq: 0, users: [{ id: 'u1', username: 'private-student-user' }], secretMarker: 'USER-DATA-MARKER-555' });
  const secrets = { DEEPSEEK_API_KEY: 'sk-test-secret-abc-999', ZHIPUAI_API_KEY: 'zhipu-secret-xyz', PADDLE_API_KEY: 'paddle-secret-777', AI_SETUP_KEK: 'a'.repeat(64) };
  const s2 = await startSync({ cwd: t2, env: { DATA_DIR: data2, STATE_FILE: state2, DB_FILE: db2, ...secrets } });
  const r2 = await fetch(s2.base + '/__diag/runtime');
  const raw2 = await r2.text();
  const j2 = JSON.parse(raw2);
  assert(j2.dataDir === resolve(data2) && j2.stateFile === resolve(state2) && j2.dbFile === resolve(db2), '环境变量覆盖路径应生效');
  assert(j2.storageType === 'sqlite', 'SQLite 读成功应报 sqlite：' + j2.storageType);
  assert(j2.aiConfigExists === true, 'ai-setup.json 存在时应为 true');
  for (const v of [...Object.values(secrets), 'FAKE-SECRET-IN-AI-CONFIG-123', 'FAKE-SECRET-2']) assert(!raw2.includes(v), '响应泄露密钥：' + v);
  for (const v of ['USER-DATA-MARKER-555', 'private-student-user']) assert(!raw2.includes(v), '响应不得包含数据库/状态文件业务内容：' + v);
  assert(!raw2.includes('ai-setup.json') && !raw2.includes('.ai-kek'), '响应不得回 AI 配置文件名/路径');
  assert(!/"[^"]*(key|secret|token|kek|password)[^"]*"\s*:/i.test(raw2), '响应不得出现敏感字段名');

  // ②-b SQLite 对象存在但读取失败回退 JSON：storageType 必须如实报 json，而不是 sqlite
  const t2b = temp('tiku-diag-json-fallback-');
  const data2b = join(t2b, 'data'); mkdirSync(data2b, { recursive: true });
  const state2b = join(t2b, 'state.json');
  writeFileSync(state2b, JSON.stringify({ seq: 0, users: [{ id: 'u1', username: 'private-student-user' }], secretMarker: 'JSON-FALLBACK-MARKER' }), 'utf8');
  const s2b = await startSync({ cwd: t2b, env: { DATA_DIR: data2b, STATE_FILE: state2b, DB_FILE: join(t2b, 'empty.db') } });
  const j2b = await (await fetch(s2b.base + '/__diag/runtime')).json();
  assert(j2b.storageType === 'json', 'SQLite 读取失败回退 JSON 时必须报 json：' + j2b.storageType);
  assert(j2b.dbFile === null, '回退 JSON 时没有在用的数据库文件，dbFile 应为 null：' + j2b.dbFile);
  assert(j2b.stateFile === resolve(state2b), '回退 JSON 时 stateFile 应为实际状态文件');
  assert(!JSON.stringify(j2b).includes('JSON-FALLBACK-MARKER'), '回退 JSON 也不得泄露业务内容');

  // ②-b2 SQLite 无法打开且 JSON 快照也不存在：空状态仍按 JSON 运行，不得误报 sqlite
  const t2be = temp('tiku-diag-json-empty-');
  const data2be = join(t2be, 'data'); mkdirSync(data2be, { recursive: true });
  const state2be = join(t2be, 'missing-state.json');
  const dbDir2be = join(t2be, 'db-is-directory'); mkdirSync(dbDir2be, { recursive: true });
  const s2be = await startSync({ cwd: t2be, env: { DATA_DIR: data2be, STATE_FILE: state2be, DB_FILE: dbDir2be } });
  const j2be = await (await fetch(s2be.base + '/__diag/runtime')).json();
  assert(j2be.storageType === 'json', 'SQLite 无法打开且 JSON 快照不存在时必须报 json：' + j2be.storageType);
  assert(j2be.dbFile === null, '空 JSON 回退时 dbFile 必须为 null：' + j2be.dbFile);
  assert(j2be.stateFile === resolve(state2be), '空 JSON 回退时 stateFile 应为配置路径');

  // ②-c 严格存储预检成功：SQLite 具备表与记录时正常启动并报 sqlite
  const t2c = temp('tiku-diag-strict-ok-');
  const data2c = join(t2c, 'data'); mkdirSync(data2c, { recursive: true });
  const state2c = join(t2c, 'state.json');
  const db2c = join(t2c, 'strict.db');
  writeSqliteState(db2c, { seq: 0, secretMarker: 'STRICT-MARKER-777' });
  const s2c = await startSync({ cwd: t2c, env: { DATA_DIR: data2c, STATE_FILE: state2c, DB_FILE: db2c, STRICT_STORAGE_PREFLIGHT: '1' } });
  const raw2c = await (await fetch(s2c.base + '/__diag/runtime')).text();
  const j2c = JSON.parse(raw2c);
  assert(j2c.storageType === 'sqlite' && j2c.dbFile === resolve(db2c), '严格预检下应为 sqlite 且 dbFile 为实际 DB');
  assert(!raw2c.includes('STRICT-MARKER-777'), '严格预检也不得泄露业务内容');

  // ②-d 严格存储预检失败：缺表/缺库必须拒绝启动（不能被诊断或回退绕过）
  const t2d = temp('tiku-diag-strict-fail-');
  const data2d = join(t2d, 'data'); mkdirSync(data2d, { recursive: true });
  const failPort = await freePort();
  const badChild = start(join(root, 'server', 'src', 'app.js'), {
    cwd: t2d,
    env: { DATA_DIR: data2d, STATE_FILE: join(t2d, 'state.json'), DB_FILE: join(t2d, 'empty.db'), STRICT_STORAGE_PREFLIGHT: '1', PORT: String(failPort), HOST: '127.0.0.1' },
  });
  const badExit = await new Promise((res) => {
    const timer = setTimeout(() => res('timeout'), 6000);
    badChild.once('exit', (code) => { clearTimeout(timer); res(code); });
  });
  assert(badExit !== 0 && badExit !== 'timeout', '严格存储预检缺失表时必须启动失败，实际：' + badExit);
  assert(/严格存储预检/.test(badChild.diagLog()), '严格预检失败应给出明确错误：' + badChild.diagLog().slice(0, 200));

  // ③ PGlite（首次初始化 WASM 较慢，给足超时）
  const t3 = temp('tiku-diag-pglite-');
  const data3 = join(t3, 'data'); mkdirSync(data3, { recursive: true });
  const pg3 = join(t3, 'pg-custom');
  const state3 = join(t3, 'state.json');
  const s3 = await startSync({ cwd: t3, env: { DATA_DIR: data3, STATE_FILE: state3, STORE: 'pglite', PGLITE_DIR: pg3 }, healthTimeout: 30000 });
  const j3 = await (await fetch(s3.base + '/__diag/runtime')).json();
  assert(j3.storageType === 'pglite', 'STORE=pglite 应报 pglite：' + j3.storageType);
  assert(j3.dbFile === resolve(pg3), 'PGlite 数据库路径应为 PGLITE_DIR：' + j3.dbFile);
  assert(j3.stateFile === resolve(state3), 'stateFile 应为 STATE_FILE：' + j3.stateFile);

  // ④ production 环境必须隐藏诊断端点
  const t4 = temp('tiku-diag-prod-');
  const data4 = join(t4, 'data'); mkdirSync(data4, { recursive: true });
  const s4 = await startSync({
    cwd: t4,
    env: { DATA_DIR: data4, STATE_FILE: join(t4, 'state.json'), NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177', AI_SETUP_KEK: 'b'.repeat(64) },
  });
  assert((await rawRequest(s4.port, '/__diag/runtime')).status === 404, 'production 必须隐藏诊断端点（404）');

  // ⑤ 网页服务（dev-server）：只报自身 PID/角色/项目根/端口，数据相关字段为 null；AI_BACKEND 指向临时后端避免碰到真实 8787
  const webPort = await freePort();
  const web = start(join(root, 'tools', 'dev-server.mjs'), { env: { PORT: String(webPort), HOST: '127.0.0.1', IDLE_MIN: '0', AI_BACKEND: s2.base } });
  const webBase = `http://127.0.0.1:${webPort}`;
  await waitHttp(webBase + '/__diag/runtime', 8000);
  const rw = await fetch(webBase + '/__diag/runtime');
  const jw = await rw.json();
  assert(rw.status === 200 && jw.ok === true && jw.role === 'web', '网页服务诊断应 200 且 role=web');
  assert(JSON.stringify(Object.keys(jw).sort()) === JSON.stringify(ALLOWED), '网页诊断字段也必须在白名单内');
  assert(jw.pid === web.pid, '网页服务 PID 应为实际进程');
  assert(jw.projectRoot === resolve(root), '网页服务项目根应为仓库根');
  for (const k of ['dataDir', 'storageType', 'dbFile', 'stateFile', 'aiConfigExists']) assert(jw[k] === null, `网页服务 ${k} 应为 null`);
  assert(jw.port === webPort, '网页服务端口应为实际端口');
  const webPost = await rawRequest(webPort, '/__diag/runtime', { method: 'POST' });
  assert(webPost.status === 405, '网页诊断 POST 应 405');
  assertNoAccessControlHeaders(webPost.headers, '网页 405(POST) 不得带任何 access-control-* 头');
  const webOpt = await rawRequest(webPort, '/__diag/runtime', { method: 'OPTIONS' });
  assert(webOpt.status === 405, '网页诊断 OPTIONS 应 405');
  assertNoAccessControlHeaders(webOpt.headers, '网页 405(OPTIONS) 不得带任何 access-control-* 头');
  assert((await rawRequest(webPort, '/__diag/runtime', { headers: { Host: 'evil.example' } })).status === 404, '网页诊断非本地 Host 应 404');
  assert((await rawRequest(webPort, '/__diag/runtime', { headers: { Host: `[::1]:${webPort}` } })).status === 200, '网页诊断 Host=[::1] 应放行');
  assert((await rawRequest(webPort, '/__diag/runtime', { headers: { Host: '[::1]' } })).status === 200, '网页诊断 Host=[::1]（无端口）应放行');
  for (const Host of BAD_IPV6_HOSTS) {
    assert((await rawRequest(webPort, '/__diag/runtime', { headers: { Host } })).status === 404, `网页诊断恶意 IPv6 Host 必须 404：${Host}`);
  }
  assert((await rawRequest(webPort, '/__diag/runtime', { headers: { Host: '127.0.0.1.evil.com' } })).status === 404, '网页诊断前缀伪装 Host 应 404');
  for (const h of BAD_PROXY_HEADERS) {
    assert((await rawRequest(webPort, '/__diag/runtime', { headers: { [h]: 'for=1.2.3.4' } })).status === 404, `网页诊断带 ${h} 代理/转发头应 404`);
  }
  const webCors = await rawRequest(webPort, '/__diag/runtime', { headers: { Origin: 'http://evil.example' } });
  assert(webCors.status === 200, '网页诊断带 Origin 应 200');
  assertNoAccessControlHeaders(webCors.headers, '网页成功响应不得带任何 access-control-* 头');
  // /api 代理路径穿越：不能借代理打到后端 /__diag/runtime
  for (const p of ['/api/../__diag/runtime', '/api/%2e%2e/__diag/runtime', '/api/%2E%2E/__diag/runtime', '/api//../__diag/runtime']) {
    const tr = await rawRequest(webPort, p, { headers: { Host: `127.0.0.1:${webPort}` } });
    assert(tr.status === 404, `代理路径穿越必须 404：${p}，实际 ${tr.status}`);
    assert(!tr.body.includes('projectRoot') && !tr.body.includes('dataDir'), `代理路径穿越不得泄露诊断内容：${p}`);
  }
  // 正常 /api 转发不受影响（未登录访问 /api/me 应得到临时后端 401）
  const apiMe = await rawRequest(webPort, '/api/me', { headers: { Host: `127.0.0.1:${webPort}` } });
  assert(apiMe.status === 401, '正常 /api 转发不能被破坏，实际 ' + apiMe.status);
  // 原有静态资源公开白名单与 CSP 必须保留
  const home = await fetch(webBase + '/');
  assert(home.status === 200 && (home.headers.get('content-security-policy') || '').includes("frame-ancestors 'none'"), '静态 CSP 必须保留');
  assert((await fetch(webBase + '/package.json')).status === 403, '非公开静态文件（package.json）必须继续 403');

  // ⑤-b APP_ROOT 覆盖仍生效（诊断 projectRoot 应报实际 root，静态页也来自 APP_ROOT）
  const appRoot = temp('tiku-diag-approot-');
  writeFileSync(join(appRoot, 'index.html'), '<!DOCTYPE html><html><body>APP_ROOT-FIXTURE</body></html>', 'utf8');
  const appRootPort = await freePort();
  start(join(root, 'tools', 'dev-server.mjs'), { env: { APP_ROOT: appRoot, PORT: String(appRootPort), HOST: '127.0.0.1', IDLE_MIN: '0', AI_BACKEND: s2.base } });
  const appRootBase = `http://127.0.0.1:${appRootPort}`;
  await waitHttp(appRootBase + '/__diag/runtime', 8000);
  const jar = await (await fetch(appRootBase + '/__diag/runtime')).json();
  assert(jar.role === 'web' && jar.projectRoot === resolve(appRoot), 'APP_ROOT 应被诊断如实上报：' + jar.projectRoot);
  assert((await (await fetch(appRootBase + '/')).text()).includes('APP_ROOT-FIXTURE'), 'APP_ROOT 静态页服务应保留');

  // ⑤-c 网页服务 production 同样隐藏诊断端点
  const webProdPort = await freePort();
  start(join(root, 'tools', 'dev-server.mjs'), { env: { PORT: String(webProdPort), HOST: '127.0.0.1', NODE_ENV: 'production', IDLE_MIN: '0', AI_BACKEND: s2.base } });
  await waitHttp(`http://127.0.0.1:${webProdPort}/version.json`, 8000);
  assert((await rawRequest(webProdPort, '/__diag/runtime')).status === 404, '网页服务 production 必须隐藏诊断端点（404）');

  // ⑥ 独立诊断 CLI：能读两端、白名单输出、不泄露密钥；未运行/旧进程给出明确状态
  const cli = await runNode(['tools/diag-runtime.mjs', '--json', `--web-url=${webBase}/__diag/runtime`, `--sync-url=${s2.base}/__diag/runtime`]);
  assert(cli.code === 0, 'CLI 应退出 0：' + cli.stderr.slice(0, 300));
  const out = JSON.parse(cli.stdout);
  assert(out.web.state === 'ok' && out.web.role === 'web', 'CLI 应读到网页服务');
  assert(out.sync.state === 'ok' && out.sync.storageType === 'sqlite' && out.sync.aiConfigExists === true, 'CLI 应读到同步后端');
  for (const v of Object.values(secrets)) assert(!cli.stdout.includes(v), 'CLI 输出不得含密钥：' + v);
  const closedPort = await freePort();
  const cliDown = await runNode(['tools/diag-runtime.mjs', '--json', `--web-url=http://127.0.0.1:${closedPort}/__diag/runtime`, `--sync-url=${s1.base}/__diag/runtime`]);
  const downOut = JSON.parse(cliDown.stdout);
  assert(downOut.web.state === 'down', '未运行端口应报 down');
  assert(downOut.sync.state === 'ok', '同步服务应报 ok');
  // 模拟「服务在跑但还没有诊断端点」：只回 404 的临时桩服务（随机端口）
  const stubPort = await freePort();
  const stub = createHttpServer((req, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"ok":false,"error":"not_found"}'); });
  httpServers.push(stub);
  await new Promise((r) => stub.listen(stubPort, '127.0.0.1', r));
  const cliOld = await runNode(['tools/diag-runtime.mjs', '--json', `--web-url=${webBase}/__diag/runtime`, `--sync-url=http://127.0.0.1:${stubPort}/__diag/runtime`]);
  assert(JSON.parse(cliOld.stdout).sync.state === 'no-endpoint', '没有诊断端点应报 no-endpoint');
  // CLI 只能打本机回环固定路径，拒绝被当成任意 URL 探测器
  for (const badUrl of ['http://example.com/__diag/runtime', `http://127.0.0.1:${s1.port}/health`, `https://127.0.0.1:${s1.port}/__diag/runtime`]) {
    const bad = await runNode(['tools/diag-runtime.mjs', '--json', `--web-url=${badUrl}`, `--sync-url=${s1.base}/__diag/runtime`]);
    assert(bad.code === 2 && bad.stdout === '', `CLI 应拒绝非法地址 ${badUrl}（退出码 ${bad.code}）`);
  }
  const cliHuman = await runNode(['tools/diag-runtime.mjs', `--web-url=${webBase}/__diag/runtime`, `--sync-url=${s2.base}/__diag/runtime`]);
  assert(cliHuman.code === 0 && cliHuman.stdout.includes('诊断可用') && cliHuman.stdout.includes('storage') === false, '人读输出应正常');
  for (const v of Object.values(secrets)) assert(!cliHuman.stdout.includes(v), '人读输出不得含密钥');
  console.log(JSON.stringify({ ok: true, cases: ['default-sqlite', 'env-override+no-secret-leak', 'json-fallback-detected', 'strict-preflight-ok', 'strict-preflight-fail-closed', 'pglite', 'production-hidden', 'web-service+static-security+app-root', 'host-forward-proxy-ipv6-guards', 'cli'] }, null, 2));
} finally {
  for (const s of httpServers) { try { await new Promise((r) => s.close(r)); } catch { /* ignore */ } }
  for (const c of [...children]) await stop(c);
  await sleep(200);
  for (const d of tempDirs) { try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 句柄可能稍后释放 */ } }
}
