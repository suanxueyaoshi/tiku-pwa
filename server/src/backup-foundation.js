import { createHash } from 'node:crypto';
import { constants as FS } from 'node:fs';
import { createReadStream, lstatSync, realpathSync } from 'node:fs';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { relative, resolve, sep } from 'node:path';

const REQUIRED_ARRAYS = [
  'users', 'classes', 'members', 'questions', 'assignments',
  'submissions', 'attempts', 'changes', 'files', 'backups', 'settings', 'audit',
];

function deepFreeze(value, seen = new WeakSet()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  for (const child of Object.values(value)) deepFreeze(child, seen);
  return Object.freeze(value);
}

/** 返回与运行时状态脱离的备份快照；不修改传入对象。 */
export function exportStateSnapshot(state) {
  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    throw new TypeError('state_must_be_object');
  }
  const copy = structuredClone(state);
  delete copy.sessions;
  delete copy.presence;
  return deepFreeze(copy);
}

/** 严格检查业务状态结构；运行时会话字段可缺省，但不能是错误类型。 */
export function validateStateSnapshot(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (!REQUIRED_ARRAYS.every((key) => Array.isArray(value[key]))) return false;
  if (Object.hasOwn(value, 'sessions') && !Array.isArray(value.sessions)) return false;
  if (Object.hasOwn(value, 'presence') && !Array.isArray(value.presence)) return false;
  return Number.isSafeInteger(value.seq) && value.seq >= 0;
}

function samePath(a, b) {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function assertInside(parent, target) {
  const rel = relative(parent, target);
  if (!rel || rel === '.' || rel.startsWith('..' + sep) || rel === '..' || resolve(parent, rel) !== target) {
    throw new Error('attachment_path_outside_files_directory');
  }
}

/**
 * 只读盘点 ready 附件。拒绝符号链接、路径穿越、非普通文件、重复目标、
 * storageKey 与 DATA_DIR/files/<id> 不一致，以及大小不匹配。
 */
export async function inventoryAttachments({ files, dataDir }) {
  if (!Array.isArray(files)) throw new TypeError('files_must_be_array');
  if (typeof dataDir !== 'string' || !dataDir) throw new TypeError('data_dir_required');
  const readyFiles = files.filter((item) => item && item.status === 'ready');
  if (readyFiles.length === 0) return [];
  const filesDir = resolve(dataDir, 'files');
  const dirInfo = lstatSync(filesDir);
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error('attachments_directory_not_plain_directory');
  const realFilesDir = realpathSync(filesDir);
  if (!samePath(resolve(realFilesDir), filesDir)) throw new Error('attachments_directory_path_mismatch');

  const seen = new Set();
  const result = [];
  for (const item of readyFiles) {
    const id = String(item.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error('invalid_attachment_id');
    const expected = resolve(filesDir, id);
    const supplied = resolve(String(item.storageKey ?? ''));
    assertInside(filesDir, expected);
    if (supplied !== expected) throw new Error('attachment_storage_key_mismatch');
    if (seen.has(expected)) throw new Error('duplicate_attachment_target');
    seen.add(expected);

    const info = lstatSync(expected);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('attachment_not_plain_file');
    const realFile = realpathSync(expected);
    if (!samePath(realFile, expected)) throw new Error('attachment_realpath_mismatch');
    const expectedSize = Number(item.size);
    if (!Number.isSafeInteger(expectedSize) || expectedSize < 0 || info.size !== expectedSize) {
      throw new Error('attachment_size_mismatch');
    }

    const hash = createHash('sha256');
    await new Promise((resolvePromise, reject) => {
      const stream = createReadStream(expected);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('error', reject);
      stream.on('end', resolvePromise);
    });
    result.push({ id, path: expected, size: info.size, sha256: hash.digest('hex') });
  }
  return result;
}


/**
 * 在一个全新目录中生成可校验的备份包目录：
 * manifest.json + state.json + files/<id>。
 * 不含 AI 配置/KEK；调用方应将该能力作为独立可选加密组件处理。
 * destination 必须是调用方创建的隔离 staging 路径的最终子目录，且不能已存在。
 */
export async function createBackupBundle({ state, dataDir, destination, createdAt = new Date().toISOString(), appVersion = 'unknown' }) {
  if (typeof destination !== 'string' || !destination) throw new TypeError('destination_required');
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw new TypeError('invalid_created_at');
  if (typeof appVersion !== 'string' || appVersion.length > 100) throw new TypeError('invalid_app_version');

  const sourceFiles = Array.isArray(state?.files) ? state.files : [];
  const portableSource = exportStateSnapshot(state);
  if (!validateStateSnapshot(portableSource)) throw new Error('backup_state_schema_invalid');
  const attachmentInventory = await inventoryAttachments({ files: sourceFiles, dataDir });
  const portableState = structuredClone(portableSource);
  const readyIds = new Set(attachmentInventory.map((x) => x.id));
  portableState.files = portableState.files
    .filter((item) => item && item.status === 'ready' && readyIds.has(String(item.id)))
    .map((item) => ({ ...item, storageKey: `files/${item.id}` }));

  let created = false;
  try {
    await mkdir(destination, { recursive: false, mode: 0o700 });
    created = true;
    await mkdir(resolve(destination, 'files'), { recursive: false, mode: 0o700 });

    const stateBytes = Buffer.from(JSON.stringify(portableState), 'utf8');
    const statePath = resolve(destination, 'state.json');
    await writeFile(statePath, stateBytes, { flag: 'wx', mode: 0o600 });

    const attachments = [];
    for (const item of attachmentInventory) {
      const sourcePath = item.path;
      const targetPath = resolve(destination, 'files', item.id);
      let sourceHandle, targetHandle;
      const hash = createHash('sha256');
      let copied = 0;
      try {
        sourceHandle = await open(sourcePath, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
        const sourceStat = await sourceHandle.stat();
        if (!sourceStat.isFile() || sourceStat.size !== item.size) throw new Error('attachment_changed_during_backup');
        targetHandle = await open(targetPath, 'wx', 0o600);
        const hasher = new Transform({
          transform(chunk, encoding, callback) {
            copied += chunk.length;
            hash.update(chunk);
            callback(null, chunk);
          },
        });
        await pipeline(sourceHandle.createReadStream({ autoClose: false }), hasher, targetHandle.createWriteStream({ autoClose: false }));
        await targetHandle.sync();
        if (copied !== item.size || hash.digest('hex') !== item.sha256) throw new Error('attachment_hash_changed_during_backup');
        attachments.push({ id: item.id, path: `files/${item.id}`, size: copied, sha256: item.sha256 });
      } finally {
        await targetHandle?.close().catch(() => {});
        await sourceHandle?.close().catch(() => {});
      }
    }

    const manifest = {
      format: 'tiku-backup',
      version: 2,
      createdAt,
      appVersion,
      components: { state: true, attachments: true, aiSetup: false },
      state: { path: 'state.json', size: stateBytes.length, sha256: createHash('sha256').update(stateBytes).digest('hex') },
      attachments,
      counts: {
        users: portableState.users.length,
        questions: portableState.questions.length,
        attachments: attachments.length,
      },
    };
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    await writeFile(resolve(destination, 'manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
    return manifest;
  } catch (error) {
    if (created) await rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
