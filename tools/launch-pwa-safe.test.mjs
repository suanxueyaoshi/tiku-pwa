import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { startSafePwa } from './launch-pwa-safe.mjs';

// 缺少外置数据路径时必须在启动任何子进程前失败。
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


// 使用完全虚构的临时数据验证：即使数据预检成功，只要端口被占用，
// 启动器也必须停止，不能启动服务或接管占用该端口的未知程序。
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
