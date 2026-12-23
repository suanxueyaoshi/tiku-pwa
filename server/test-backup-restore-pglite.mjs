// PGlite 持久化屏障回归：在独立进程中写入并 flush，再由新进程重新打开验证。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tiku-backup-pglite-'));
const serverDir = import.meta.dirname;
const commonEnv = {
  ...process.env,
  STORE: 'pglite',
  PGLITE_DIR: join(dir, 'pglite'),
  STATE_FILE: join(dir, 'state.json'),
  DB_FILE: join(dir, 'state.db'),
};
const run = (source) => spawnSync(process.execPath, ['--input-type=module', '-e', source], {
  cwd: serverDir,
  env: commonEnv,
  encoding: 'utf8',
  timeout: 30000,
});
try {
  const write = run(`
    import assert from 'node:assert/strict';
    const store = await import('./src/store.js');
    const backup = {
      users: [{ id: 'pglite-teacher' }], classes: [], members: [], questions: [],
      assignments: [], submissions: [], attempts: [], changes: [],
      files: [], backups: [], settings: [], audit: [], seq: 7,
      sessions: [{ token: 'must-not-persist' }], presence: [{ userId: 'old-user' }],
    };
    store.restoreState(backup);
    await store.flushStore();
    assert.deepEqual(store.snapshot().sessions, []);
    assert.deepEqual(store.snapshot().presence, []);
    console.log('PGLITE_FLUSH_OK');
    process.exitCode = 0;
  `);
  assert.equal(write.status, 0, `PGlite 写入进程失败：${write.stderr || write.stdout}`);
  assert.match(write.stdout, /PGLITE_FLUSH_OK/);

  const read = run(`
    import assert from 'node:assert/strict';
    const store = await import('./src/store.js');
    const state = store.snapshot();
    assert.deepEqual(state.users, [{ id: 'pglite-teacher' }]);
    assert.equal(state.seq, 7);
    assert.deepEqual(state.sessions, []);
    assert.deepEqual(state.presence, []);
    console.log('PGLITE_REOPEN_OK');
    process.exitCode = 0;
  `);
  assert.equal(read.status, 0, `PGlite 重开验证失败：${read.stderr || read.stdout}`);
  assert.match(read.stdout, /PGLITE_REOPEN_OK/);
  console.log(JSON.stringify({ ok: true, checks: 6, mode: 'pglite-reopen-after-flush' }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
