import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { constants as FS } from 'node:fs';
import { lstatSync, realpathSync, readdirSync } from 'node:fs';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { relative, resolve, sep } from 'node:path';

const scryptAsync = promisify(scrypt);
const AUTH_KDF = Object.freeze({ name: 'scrypt', N: 32768, r: 8, p: 1, keyLength: 32 });
const MAX_STATE_BYTES = 128 * 1024 * 1024;

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}
function unsignedManifest(manifest) {
  const { authentication, ...unsigned } = manifest;
  return unsigned;
}
async function deriveBackupAuthKey(password, salt) {
  if (typeof password !== 'string' || password.length < 12 || Buffer.byteLength(password, 'utf8') > 1024) {
    throw new Error('backup_password_must_be_12_to_1024_bytes');
  }
  return Buffer.from(await scryptAsync(password, salt, AUTH_KDF.keyLength, {
    N: AUTH_KDF.N, r: AUTH_KDF.r, p: AUTH_KDF.p, maxmem: 64 * 1024 * 1024,
  }));
}
async function makeBackupAuthentication(manifest, password) {
  const salt = randomBytes(16);
  const key = await deriveBackupAuthKey(password, salt);
  try {
    const tag = createHmac('sha256', key)
      .update(Buffer.from('tiku-backup-auth-v1\\n' + canonicalJson(unsignedManifest(manifest)), 'utf8')).digest('hex');
    return { algorithm: 'hmac-sha256', kdf: { ...AUTH_KDF }, salt: salt.toString('hex'), tag };
  } finally {
    key.fill(0);
  }
}
async function verifyBackupAuthentication(manifest, password) {
  const auth = manifest.authentication;
  if (auth.algorithm !== 'hmac-sha256' || auth.kdf?.name !== 'scrypt' ||
      auth.kdf.N !== AUTH_KDF.N || auth.kdf.r !== AUTH_KDF.r ||
      auth.kdf.p !== AUTH_KDF.p || auth.kdf.keyLength !== AUTH_KDF.keyLength ||
      !/^[a-f0-9]{32}$/i.test(String(auth.salt || '')) ||
      !/^[a-f0-9]{64}$/i.test(String(auth.tag || ''))) throw new Error('backup_authentication_metadata_invalid');
  const key = await deriveBackupAuthKey(password, Buffer.from(auth.salt, 'hex'));
  try {
    const expected = createHmac('sha256', key)
      .update(Buffer.from('tiku-backup-auth-v1\\n' + canonicalJson(unsignedManifest(manifest)), 'utf8')).digest();
    const supplied = Buffer.from(auth.tag, 'hex');
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error('backup_password_or_authentication_invalid');
    return true;
  } finally {
    key.fill(0);
  }
}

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

async function hashOpenFile(handle, expectedSize, errorCode) {
  const hash = createHash('sha256');
  let total = 0;
  let position = 0;
  const chunkSize = 64 * 1024;
  while (true) {
    const remaining = expectedSize - total;
    const buffer = Buffer.allocUnsafe(Math.min(chunkSize, remaining + 1));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > expectedSize) throw new Error(errorCode);
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
  }
  if (total !== expectedSize) throw new Error(errorCode);
  return hash.digest('hex');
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

    // 打开一次后始终从同一文件句柄读取，避免 lstat 与 createReadStream(path)
    // 之间被替换为符号链接而读取 DATA_DIR/files 之外的内容。
    let handle;
    try {
      handle = await open(expected, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== expectedSize ||
          opened.dev !== info.dev || opened.ino !== info.ino) {
        throw new Error('attachment_changed_during_inventory');
      }
      if (!samePath(realpathSync(expected), expected)) throw new Error('attachment_realpath_mismatch');
      const digest = await hashOpenFile(handle, expectedSize, 'attachment_size_changed_during_inventory');
      result.push({ id, path: expected, size: expectedSize, sha256: digest });
    } finally {
      await handle?.close().catch(() => {});
    }
  }
  return result;
}


/**
 * 在一个全新目录中生成可校验的备份包目录：
 * manifest.json + state.json + files/<id>。
 * 不含 AI 配置/KEK；调用方应将该能力作为独立可选加密组件处理。
 * destination 必须是调用方创建的隔离 staging 路径的最终子目录，且不能已存在。
 */
export async function createBackupBundle({ state, dataDir, destination, createdAt = new Date().toISOString(), appVersion = 'unknown', password }) {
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
    if (stateBytes.length > MAX_STATE_BYTES) throw new Error('backup_state_too_large');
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
    if (password !== undefined) manifest.authentication = await makeBackupAuthentication(manifest, password);
    const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    await writeFile(resolve(destination, 'manifest.json'), manifestBytes, { flag: 'wx', mode: 0o600 });
    return manifest;
  } catch (error) {
    if (created) await rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}


async function readRegularFile(filePath, maxBytes = Number.MAX_SAFE_INTEGER) {
  const entry = lstatSync(filePath);
  if (entry.isSymbolicLink() || !entry.isFile()) throw new Error('backup_component_not_regular_file');
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw new Error('backup_component_size_limit_invalid');
  let handle;
  try {
    handle = await open(filePath, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
    const info = await handle.stat();
    if (!info.isFile()) throw new Error('backup_component_not_regular_file');
    if (info.size > maxBytes) throw new Error('backup_component_too_large');

    // 不直接调用 readFile()：文件在 stat 后若被并发追加，readFile 会无界增长。
    // 分块读取并对实际读到的字节数再次限额，确保上限不是只检查初始文件大小。
    const chunks = [];
    const chunkSize = 64 * 1024;
    let total = 0;
    let position = 0;
    while (true) {
      const remaining = maxBytes - total;
      const buffer = Buffer.allocUnsafe(Math.min(chunkSize, remaining + 1));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > maxBytes) throw new Error('backup_component_too_large');
      chunks.push(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle?.close().catch(() => {});
  }
}

async function hashRegularFile(filePath, expectedSize) {
  let handle;
  try {
    handle = await open(filePath, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0));
    const info = await handle.stat();
    if (!info.isFile() || info.size !== expectedSize) throw new Error('backup_attachment_size_mismatch');
    // 即使文件在 stat 后被追加，也只读取 expectedSize + 1 字节就会拒绝，
    // 避免先检查长度、后无界读取的竞态。
    return await hashOpenFile(handle, expectedSize, 'backup_attachment_size_mismatch');
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** 对已生成或导入的备份目录做读回校验；不修改目录中的任何内容。 */
export async function verifyBackupBundle({ directory, password }) {
  if (typeof directory !== 'string' || !directory) throw new TypeError('directory_required');
  const root = resolve(directory);
  const rootInfo = lstatSync(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('backup_root_not_plain_directory');
  if (!samePath(realpathSync(root), root)) throw new Error('backup_root_path_mismatch');

  // 先验证整个包的顶层结构，尤其 files 必须是普通目录。
  // 不能先跟随 files 符号链接读取附件，再在函数末尾才发现它是链接。
  const rootEntries = readdirSync(root).sort();
  if (rootEntries.length !== 3 || rootEntries[0] !== 'files' || rootEntries[1] !== 'manifest.json' || rootEntries[2] !== 'state.json') {
    throw new Error('backup_root_contents_invalid');
  }
  const filesDir = resolve(root, 'files');
  const dirInfo = lstatSync(filesDir);
  if (!dirInfo.isDirectory() || dirInfo.isSymbolicLink()) throw new Error('backup_files_directory_invalid');
  if (!samePath(realpathSync(filesDir), filesDir)) throw new Error('backup_files_directory_path_mismatch');

  const manifestBytes = await readRegularFile(resolve(root, 'manifest.json'), 16 * 1024 * 1024);
  const manifest = JSON.parse(manifestBytes.toString('utf8'));
  if (manifest?.format !== 'tiku-backup' || manifest.version !== 2) throw new Error('backup_manifest_version_unsupported');
  // 认证先于 state/附件读取：错误口令或被篡改的认证清单应尽早拒绝，
  // 不应先为未通过认证的包消耗大量磁盘 I/O。
  let authenticated = false;
  if (manifest.authentication) {
    if (password === undefined) throw new Error('backup_password_required');
    authenticated = await verifyBackupAuthentication(manifest, password);
  } else if (password !== undefined) throw new Error('backup_not_password_authenticated');
  if (manifest.components?.state !== true || manifest.components?.attachments !== true || manifest.components?.aiSetup !== false) {
    throw new Error('backup_manifest_components_unsupported');
  }
  if (manifest.state?.path !== 'state.json' || !Number.isSafeInteger(manifest.state.size) || manifest.state.size < 0) {
    throw new Error('backup_manifest_state_invalid');
  }
  if (!/^[a-f0-9]{64}$/i.test(String(manifest.state.sha256 || ''))) throw new Error('backup_manifest_state_hash_invalid');

  const stateBytes = await readRegularFile(resolve(root, 'state.json'), MAX_STATE_BYTES);
  if (stateBytes.length !== manifest.state.size || createHash('sha256').update(stateBytes).digest('hex') !== manifest.state.sha256) {
    throw new Error('backup_state_hash_mismatch');
  }
  const state = JSON.parse(stateBytes.toString('utf8'));
  if (!validateStateSnapshot(state) || Object.hasOwn(state, 'sessions') || Object.hasOwn(state, 'presence')) {
    throw new Error('backup_state_schema_invalid');
  }

  if (!Array.isArray(manifest.attachments)) throw new Error('backup_manifest_attachments_invalid');
  const expectedIds = new Set();
  for (const item of manifest.attachments) {
    const id = String(item?.id ?? '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || expectedIds.has(id) || item.path !== `files/${id}`) {
      throw new Error('backup_manifest_attachment_path_invalid');
    }
    if (!Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || ''))) {
      throw new Error('backup_manifest_attachment_metadata_invalid');
    }
    expectedIds.add(id);
    const filePath = resolve(root, 'files', id);
    const info = lstatSync(filePath);
    if (info.isSymbolicLink() || !info.isFile()) throw new Error('backup_attachment_not_plain_file');
    const digest = await hashRegularFile(filePath, item.size);
    if (digest !== item.sha256) throw new Error('backup_attachment_hash_mismatch');
  }

  const stateIds = new Set();
  for (const item of state.files) {
    const id = String(item?.id ?? '');
    if (item.status !== 'ready' || item.storageKey !== `files/${id}` || !expectedIds.has(id) || stateIds.has(id)) {
      throw new Error('backup_state_attachment_reference_invalid');
    }
    stateIds.add(id);
  }
  if (stateIds.size !== expectedIds.size) throw new Error('backup_attachment_reference_count_mismatch');

  const actualIds = readdirSync(filesDir).sort();
  const listedIds = [...expectedIds].sort();
  if (actualIds.length !== listedIds.length || actualIds.some((id, index) => id !== listedIds[index])) {
    throw new Error('backup_files_directory_contents_mismatch');
  }
  if (manifest.counts?.users !== state.users.length || manifest.counts?.questions !== state.questions.length ||
      manifest.counts?.attachments !== expectedIds.size) {
    throw new Error('backup_manifest_counts_mismatch');
  }
  return { ok: true, manifest, state, authenticated };
}
