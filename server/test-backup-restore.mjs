// 服务端备份恢复结构回归：会话与在线状态必须从备份中剔除，并在恢复时重置。
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const dir = mkdtempSync(join(tmpdir(), 'tiku-backup-restore-'));
process.env.STATE_FILE = join(dir, 'state.json');
process.env.DB_FILE = join(dir, 'state.db');

let db;
try {
  const store = await import('./src/store.js');
  const backup = {
    users: [{ id: 'u1' }], classes: [], members: [], questions: [],
    assignments: [], submissions: [], attempts: [], changes: [],
    files: [], backups: [], settings: [], seq: 3,
  };

  assert.equal(store.validSnapshot(backup), true, '不包含 sessions/presence 的备份应有效');
  store.restoreState({
    ...backup,
    sessions: [{ token: 'must-not-return', userId: 'u1' }],
    presence: [{ userId: 'u1', deviceId: 'old-device' }],
  });
  assert.deepEqual(store.snapshot().sessions, [], '恢复后不得复活旧登录会话');
  assert.deepEqual(store.snapshot().presence, [], '恢复后不得恢复旧在线状态');
  assert.deepEqual(store.snapshot().users, backup.users, '业务数据应正常恢复');

  // 等待存储层真正完成写入，再从磁盘快照重新读取验证；不使用固定 sleep。
  await store.flushStore();
  const persisted = JSON.parse(readFileSync(process.env.STATE_FILE, 'utf8'));
  assert.deepEqual(persisted.users, backup.users, '业务数据必须持久化到磁盘');
  assert.deepEqual(persisted.sessions, [], '持久化文件不得包含旧会话');
  assert.deepEqual(persisted.presence, [], '持久化文件不得包含旧在线状态');

  // 同时直接读取 SQLite 主存储，防止仅 JSON 兼容快照写入成功就误判。
  db = new DatabaseSync(process.env.DB_FILE);
  const sqliteRow = db.prepare('SELECT json FROM state WHERE id=1').get();
  assert.ok(sqliteRow?.json, 'SQLite 主存储必须存在状态记录');
  const sqliteState = JSON.parse(String(sqliteRow.json));
  assert.deepEqual(sqliteState.users, backup.users, 'SQLite 主存储必须持久化业务数据');
  assert.deepEqual(sqliteState.sessions, [], 'SQLite 主存储不得恢复旧会话');
  assert.deepEqual(sqliteState.presence, [], 'SQLite 主存储不得恢复旧在线状态');

  assert.equal(store.validSnapshot({ ...backup, questions: {} }), false, '业务表结构错误必须拒绝');
  assert.equal(store.validSnapshot({ ...backup, sessions: {} }), false, '会话字段若存在必须为数组');
  assert.equal(store.validSnapshot({ ...backup, presence: null }), false, '在线状态字段若存在不能为 null');
  assert.equal(store.validSnapshot({ ...backup, seq: -1 }), false, '序号不得为负数');

  console.log(JSON.stringify({ ok: true, checks: 15 }, null, 2));
} finally {
  db?.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
