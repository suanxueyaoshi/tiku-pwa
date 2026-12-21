import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import net from 'node:net';
import { startSafePwa } from './launch-pwa-safe.mjs';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function waitClosed(port) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    try {
      await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(250) });
    } catch { return; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`port ${port} remained open after child cleanup`);
}

const root = await mkdtemp(join(tmpdir(), 'tiku-safe-e2e-'));
const dataDir = join(root, 'data');
await mkdir(dataDir);
const stateFile = join(dataDir, 'state.json');
const dbFile = join(dataDir, 'state.db');
await writeFile(stateFile, JSON.stringify({
  users: [], classes: [], members: [], questions: [], assignments: [], submissions: [],
  attempts: [], changes: [], presence: [], files: [], backups: [], settings: [], audit: [],
  seq: 0, sessions: [],
}), 'utf8');
await writeFile(join(dataDir, '.ai-kek'), Buffer.alloc(32, 17).toString('base64'), 'utf8');
const db = new DatabaseSync(dbFile);
db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
db.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(await (await import('node:fs/promises')).readFile(stateFile, 'utf8'));
db.close();

const apiPort = await freePort();
let webPort = await freePort();
while (webPort === apiPort) webPort = await freePort();

// 旧版明文 AI 配置必须阻止安全启动，且不能被自动加密/改写。
const legacyAiSetup = join(dataDir, 'ai-setup.json');
const legacyAiBytes = JSON.stringify({ 'synthetic-user': { apiKey: 'synthetic-only-key-123456', ocrModelId: 'glm-ocr' } }, null, 2);
await writeFile(legacyAiSetup, legacyAiBytes, 'utf8');
const migrationApiPort = await freePort();
let migrationWebPort = await freePort();
while (migrationWebPort === migrationApiPort) migrationWebPort = await freePort();
await assert.rejects(
  startSafePwa({
    env: {
      DATA_DIR: dataDir,
      STATE_FILE: stateFile,
      DB_FILE: dbFile,
      API_PORT: String(migrationApiPort),
      WEB_PORT: String(migrationWebPort),
      IDLE_MIN: '0',
      AI_LOCAL_OPEN: '1',
    },
  }),
  (error) => error?.code === 'AI_SETUP_MIGRATION_REQUIRED',
);
assert.equal(await (await import('node:fs/promises')).readFile(legacyAiSetup, 'utf8'), legacyAiBytes);
await assert.rejects((await import('node:fs/promises')).access(join(dataDir, '.key-history.jsonl')));
await assert.rejects((await import('node:fs/promises')).access(legacyAiSetup + '.tmp'));
console.log('safe launcher legacy AI config no-write guard: PASS');
await rm(legacyAiSetup, { force: true });

let started;
try {
  started = await startSafePwa({
    env: {
      DATA_DIR: dataDir,
      STATE_FILE: stateFile,
      DB_FILE: dbFile,
      API_PORT: String(apiPort),
      WEB_PORT: String(webPort),
      IDLE_MIN: '0',
      AI_LOCAL_OPEN: '1',
    },
  });
  assert.equal(started.dataDir, dataDir);
  const api = await fetch(`http://127.0.0.1:${apiPort}/health`);
  assert.equal(api.status, 200);
  assert.deepEqual(
    (({ ok, service }) => ({ ok, service }))(await api.json()),
    { ok: true, service: 'tiku-sync' },
  );
  const page = await fetch(started.url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-type') || '', /text\/html/);
  assert.match(await page.text(), /<html[\s>]/i);
  console.log('safe launcher synthetic end-to-end service startup: PASS');

  // 故障注入：页面子进程立即异常退出，必须回收刚启动的后端子进程。
  const failingWeb = join(root, 'fail-web.mjs');
  await writeFile(failingWeb, 'process.exit(23);\\n', 'utf8');
  const failedApiPort = await freePort();
  let failedWebPort = await freePort();
  while (failedWebPort === failedApiPort) failedWebPort = await freePort();
  await assert.rejects(
    startSafePwa({
      env: {
        DATA_DIR: dataDir,
        STATE_FILE: stateFile,
        DB_FILE: dbFile,
        API_PORT: String(failedApiPort),
        WEB_PORT: String(failedWebPort),
        IDLE_MIN: '0',
        AI_LOCAL_OPEN: '1',
      },
      scripts: { web: failingWeb },
    }),
    /PWA 页面服务 启动失败/,
  );
  await waitClosed(failedApiPort);
  console.log('safe launcher startup failure rollback: PASS');
} finally {
  if (started?.webPid) { try { process.kill(started.webPid); } catch {} }
  if (started?.apiPid) { try { process.kill(started.apiPid); } catch {} }
  if (started) {
    await Promise.all([waitClosed(apiPort), waitClosed(webPort)]);
  }
  await rm(root, { recursive: true, force: true });
}
