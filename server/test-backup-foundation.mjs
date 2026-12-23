import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportStateSnapshot, validateStateSnapshot, inventoryAttachments } from './src/backup-foundation.js';

const state = {
  users: [], classes: [], members: [], questions: [], assignments: [], submissions: [],
  attempts: [], changes: [], files: [], backups: [], settings: [], sessions: [{ token: 'x' }],
  presence: [{ userId: 'u' }], seq: 0,
};
const snapshot = exportStateSnapshot(state);
assert.equal('sessions' in snapshot, false);
assert.equal('presence' in snapshot, false);
assert.equal(Object.isFrozen(snapshot), true);
assert.equal(Object.isFrozen(snapshot.users), true);
assert.equal(state.sessions.length, 1, '导出不得修改原状态');
assert.equal(validateStateSnapshot(snapshot), true);
assert.equal(validateStateSnapshot({ ...snapshot, seq: -1 }), false);
assert.equal(validateStateSnapshot({ ...snapshot, users: {} }), false);
assert.equal(validateStateSnapshot({ ...snapshot, sessions: {} }), false);
assert.equal(validateStateSnapshot({ ...snapshot, presence: null }), false);
assert.equal(validateStateSnapshot({ ...snapshot, seq: 1.5 }), false);

const root = mkdtempSync(join(tmpdir(), 'tiku-backup-foundation-'));
try {
  assert.deepEqual(await inventoryAttachments({ files: [], dataDir: join(root, 'not-created') }), [], '无附件时无需预先创建目录');
  const filesDir = join(root, 'files');
  mkdirSync(filesDir);
  const data = Buffer.from('synthetic attachment only');
  const id = 'sample-1';
  const filePath = join(filesDir, id);
  writeFileSync(filePath, data);
  const inventory = await inventoryAttachments({
    dataDir: root,
    files: [{ id, status: 'ready', storageKey: filePath, size: data.length }],
  });
  assert.equal(inventory.length, 1);
  assert.equal(inventory[0].size, data.length);
  assert.equal(inventory[0].sha256, 'cb1f109ebeb24783a6b072462d728d0668303a617a661b06b328f62190d02d58');

  await assert.rejects(() => inventoryAttachments({
    dataDir: root,
    files: [{ id, status: 'ready', storageKey: join(filesDir, '..', 'outside'), size: data.length }],
  }), /storage_key_mismatch/);
  await assert.rejects(() => inventoryAttachments({
    dataDir: root,
    files: [{ id, status: 'ready', storageKey: filePath, size: data.length + 1 }],
  }), /size_mismatch/);
  await assert.rejects(() => inventoryAttachments({
    dataDir: root,
    files: [
      { id, status: 'ready', storageKey: filePath, size: data.length },
      { id, status: 'ready', storageKey: filePath, size: data.length },
    ],
  }), /duplicate_attachment_target/);

  const linkId = 'linked';
  symlinkSync(filePath, join(filesDir, linkId));
  await assert.rejects(() => inventoryAttachments({
    dataDir: root,
    files: [{ id: linkId, status: 'ready', storageKey: join(filesDir, linkId), size: data.length }],
  }), /plain_file/);
  console.log(JSON.stringify({ ok: true, checks: 19 }, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
