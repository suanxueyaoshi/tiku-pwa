import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync, statSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { exportStateSnapshot, validateStateSnapshot, inventoryAttachments, createBackupBundle, verifyBackupBundle } from './src/backup-foundation.js';

const state = {
  users: [], classes: [], members: [], questions: [], assignments: [], submissions: [],
  attempts: [], changes: [], files: [], backups: [], settings: [], audit: [], sessions: [{ token: 'x' }],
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

  const bundlePath = join(root, 'bundle');
  const sourceState = {
    ...state,
    users: [{ id: 'teacher-1' }],
    questions: [{ id: 'question-1' }],
    files: [
      { id, ownerId: 'teacher-1', name: 'sample.pdf', size: data.length, status: 'ready', storageKey: filePath },
      { id: 'partial', ownerId: 'teacher-1', name: 'unfinished.pdf', size: 999, status: 'uploading', storageKey: join(filesDir, 'partial') },
    ],
  };
  const manifest = await createBackupBundle({
    state: sourceState,
    dataDir: root,
    destination: bundlePath,
    createdAt: '2026-12-23T12:00:00.000Z',
    appVersion: 'test',
  });
  const savedStateBytes = readFileSync(join(bundlePath, 'state.json'));
  const savedState = JSON.parse(savedStateBytes.toString('utf8'));
  assert.equal(manifest.format, 'tiku-backup');
  assert.equal(manifest.version, 2);
  assert.equal(manifest.components.aiSetup, false, 'manifest 必须明确说明 AI 配置未包含');
  assert.equal(manifest.state.sha256, createHash('sha256').update(savedStateBytes).digest('hex'));
  assert.equal(savedState.files.length, 1, '未完成上传不得进入备份');
  assert.equal(savedState.files[0].storageKey, 'files/sample-1', '备份内不得保存本机绝对路径');
  assert.equal('sessions' in savedState, false);
  assert.equal('presence' in savedState, false);
  assert.deepEqual(readFileSync(join(bundlePath, 'files', id)), data);
  assert.equal(manifest.attachments[0].sha256, inventory[0].sha256);
  assert.equal(statSync(join(bundlePath, 'manifest.json')).isFile(), true);
  assert.deepEqual(JSON.parse(readFileSync(join(bundlePath, 'manifest.json'), 'utf8')), manifest, 'manifest 必须是可解析 JSON');
  const verified = await verifyBackupBundle({ directory: bundlePath });
  assert.equal(verified.ok, true);
  assert.equal(verified.state.questions[0].id, 'question-1');
  assert.equal(verified.authenticated, false);

  // 口令认证仅提供完整性校验，不加密业务数据；口令不落盘。
  const protectedBundlePath = join(root, 'protected-bundle');
  const testPassphrase = 'synthetic-test-backup-passphrase';
  const protectedManifest = await createBackupBundle({
    state: sourceState, dataDir: root, destination: protectedBundlePath,
    createdAt: '2026-12-23T12:00:00.000Z', appVersion: 'test', password: testPassphrase,
  });
  assert.equal(protectedManifest.authentication.algorithm, 'hmac-sha256');
  assert.equal(protectedManifest.authentication.kdf.name, 'scrypt');
  assert.equal(JSON.stringify(protectedManifest).includes(testPassphrase), false);
  await assert.rejects(() => verifyBackupBundle({ directory: protectedBundlePath }), /backup_password_required/);
  await assert.rejects(() => verifyBackupBundle({ directory: protectedBundlePath, password: 'wrong-test-passphrase' }), /password_or_authentication_invalid/);
  // 错误口令必须在解析 state/读取附件之前拒绝；损坏的 state 不应掩盖认证失败。
  const protectedStatePath = join(protectedBundlePath, 'state.json');
  const originalProtectedState = readFileSync(protectedStatePath);
  writeFileSync(protectedStatePath, 'not-json');
  await assert.rejects(() => verifyBackupBundle({ directory: protectedBundlePath, password: 'wrong-test-passphrase' }), /password_or_authentication_invalid/);
  writeFileSync(protectedStatePath, originalProtectedState);
  const protectedVerified = await verifyBackupBundle({ directory: protectedBundlePath, password: testPassphrase });
  assert.equal(protectedVerified.authenticated, true);
  const protectedManifestPath = join(protectedBundlePath, 'manifest.json');
  const tamperedManifest = JSON.parse(readFileSync(protectedManifestPath, 'utf8'));
  tamperedManifest.appVersion = 'attacker-modified';
  writeFileSync(protectedManifestPath, JSON.stringify(tamperedManifest, null, 2) + '\n');
  await assert.rejects(() => verifyBackupBundle({ directory: protectedBundlePath, password: testPassphrase }), /password_or_authentication_invalid/);
  await assert.rejects(() => createBackupBundle({
    state: sourceState, dataDir: root, destination: join(root, 'weak-password-bundle'),
    password: 'too-short',
  }), /12_to_1024_bytes/);

  // 验证器必须在读取附件前拒绝 files 目录符号链接，不能先跟随链接读取外部目录。
  const movedFilesDir = join(bundlePath, 'files-original');
  const externalFilesDir = join(root, 'external-files');
  mkdirSync(externalFilesDir);
  writeFileSync(join(externalFilesDir, id), data);
  renameSync(join(bundlePath, 'files'), movedFilesDir);
  symlinkSync(externalFilesDir, join(bundlePath, 'files'), 'dir');
  await assert.rejects(() => verifyBackupBundle({ directory: bundlePath }), /backup_files_directory_invalid/);
  rmSync(join(bundlePath, 'files'), { force: true });
  renameSync(movedFilesDir, join(bundlePath, 'files'));

  // 顶层不允许夹带 manifest/state/files 之外的文件。
  writeFileSync(join(bundlePath, 'unexpected.txt'), 'extra');
  await assert.rejects(() => verifyBackupBundle({ directory: bundlePath }), /backup_root_contents_invalid/);
  rmSync(join(bundlePath, 'unexpected.txt'));

  writeFileSync(join(bundlePath, 'files', id), Buffer.from('tampered content'));
  await assert.rejects(() => verifyBackupBundle({ directory: bundlePath }), /hash_mismatch/);
  console.log(JSON.stringify({ ok: true, checks: 45 }, null, 2));
} finally {
  rmSync(root, { recursive: true, force: true });
}
