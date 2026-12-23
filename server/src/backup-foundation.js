import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, realpathSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';

const REQUIRED_ARRAYS = [
  'users', 'classes', 'members', 'questions', 'assignments',
  'submissions', 'attempts', 'changes', 'files', 'backups', 'settings',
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
  if (resolve(realFilesDir) !== filesDir) throw new Error('attachments_directory_path_mismatch');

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
    if (realFile !== expected) throw new Error('attachment_realpath_mismatch');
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
