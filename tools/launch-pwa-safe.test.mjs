import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { loadSafeLauncherEnv, startSafePwa } from './launch-pwa-safe.mjs';

const configRoot = await mkdtemp(join(tmpdir(), 'tiku-safe-config-'));
try {
  const configPath = join(configRoot, 'local.json');
  const dataDir = join(configRoot, 'user-data');
  await writeFile(configPath, JSON.stringify({
    DATA_DIR: dataDir,
    STATE_FILE: join(dataDir, 'state.json'),
    DB_FILE: join(dataDir, 'state.db'),
    API_PORT: '8787',
  }));
  const configured = loadSafeLauncherEnv({ appRoot: configRoot, env: { TIKU_LOCAL_CONFIG: configPath, WEB_PORT: '5178' } });
  assert.equal(configured.DATA_DIR, dataDir);
  assert.equal(configured.API_PORT, '8787');
  assert.equal(configured.WEB_PORT, '5178', 'explicit environment values override config');
  await writeFile(configPath, JSON.stringify({ DATA_DIR: dataDir, API_KEY: 'must-not-be-accepted' }));
  assert.throws(() => loadSafeLauncherEnv({ appRoot: configRoot, env: { TIKU_LOCAL_CONFIG: configPath } }), /不允许的字段/);
  await writeFile(configPath, '{broken');
  assert.throws(() => loadSafeLauncherEnv({ appRoot: configRoot, env: { TIKU_LOCAL_CONFIG: configPath } }), /不是有效 JSON/);
  assert.throws(() => loadSafeLauncherEnv({ appRoot: configRoot, env: { TIKU_LOCAL_CONFIG: join(configRoot, 'missing.json') } }), /不存在/);
  console.log('safe launcher local config: PASS');
} finally {
  await rm(configRoot, { recursive: true, force: true });
}

await assert.rejects(
  () => startSafePwa({ env: {} }),
  (error) => error?.code === 'DATA_CONFIG_MISSING',
);
console.log('safe launcher preflight guard: PASS');

await assert.rejects(
  () => startSafePwa({ env: { API_PORT: 'not-a-port', DATA_DIR: '/missing', STATE_FILE: '/missing/state.json', DB_FILE: '/missing/state.db' } }),
  /API 端口无效/,
);
await assert.rejects(
  () => startSafePwa({ env: { API_PORT: '8787', WEB_PORT: '8787', DATA_DIR: '/missing', STATE_FILE: '/missing/state.json', DB_FILE: '/missing/state.db' } }),
  /不能使用同一个端口/,
);
console.log('safe launcher invalid port guards: PASS');

const fixtureRoot = await mkdtemp(join(tmpdir(), 'tiku-safe-launcher-'));
const dataDir = join(fixtureRoot, 'data');
await mkdir(dataDir);
const stateFile = join(dataDir, 'state.json');
const dbFile = join(dataDir, 'state.db');
await writeFile(stateFile, JSON.stringify({ users: [], questions: [] }), 'utf8');
await writeFile(join(dataDir, '.ai-kek'), Buffer.alloc(32, 9).toString('base64'), 'utf8');
const fixtureDb = new DatabaseSync(dbFile);
fixtureDb.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
fixtureDb.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(JSON.stringify({ users: [], questions: [] }));
fixtureDb.close();

const occupied = net.createServer();
await new Promise((resolvePromise, reject) => {
  occupied.once('error', reject);
  occupied.listen(0, '127.0.0.1', resolvePromise);
});
const occupiedPort = occupied.address().port;
try {
  await assert.rejects(
    () => startSafePwa({
      env: {
        DATA_DIR: dataDir,
        STATE_FILE: stateFile,
        DB_FILE: dbFile,
        API_PORT: String(occupiedPort),
        WEB_PORT: String(occupiedPort === 5177 ? 5178 : 5177),
      },
    }),
    /端口 .* 已被占用/,
  );
  console.log('safe launcher valid synthetic data + occupied port guard: PASS');
} finally {
  await new Promise((resolvePromise) => occupied.close(resolvePromise));
  await rm(fixtureRoot, { recursive: true, force: true });
}
