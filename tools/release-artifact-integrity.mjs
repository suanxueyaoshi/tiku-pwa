// 安全发布制品完整性基础层。只接受显式文件清单；拒绝路径穿越和符号链接。
import { createHash, sign, verify } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes(String.fromCharCode(0)) || value.includes(String.fromCharCode(92))) {
    throw new Error('发布清单含无效路径');
  }
  const normalized = value;
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized) ||
      normalized.split('/').some((part) => !part || part === '.' || part === '..' ||
        /[<>:"|?*]/.test(part) || /[. ]$/.test(part) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) {
    throw new Error(`发布清单路径不安全：${value}`);
  }
  return normalized;
}

function collisionKey(path) {
  // Windows 文件系统通常不区分大小写；NFC 统一组合字符，避免跨平台包内重名。
  return path.normalize('NFC').toLowerCase();
}

async function resolveRegularFile(rootReal, relativePath) {
  const parts = relativePath.split('/');
  let current = rootReal;
  for (let i = 0; i < parts.length; i += 1) {
    current = resolve(current, parts[i]);
    const info = await lstat(current);
    if (info.isSymbolicLink()) throw new Error(`发布文件不能是符号链接：${relativePath}`);
    if (i < parts.length - 1 && !info.isDirectory()) {
      throw new Error(`发布路径中间部分不是目录：${relativePath}`);
    }
    if (i === parts.length - 1 && !info.isFile()) {
      throw new Error(`发布清单只允许普通文件：${relativePath}`);
    }
  }
  const actual = await realpath(current);
  const rel = relative(rootReal, actual);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) {
    throw new Error(`发布文件越界：${relativePath}`);
  }
  return current;
}

function validManifestShape(manifest) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) ||
      manifest.schema !== 'tiku-release-manifest/v1' ||
      typeof manifest.version !== 'string' || !manifest.version.trim() ||
      manifest.algorithm !== 'sha256' ||
      !Array.isArray(manifest.files) || manifest.files.length === 0) return false;
  const seen = new Set();
  for (const entry of manifest.files) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
        !Number.isSafeInteger(entry.size) || entry.size < 0 ||
        typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) return false;
    let path;
    try { path = safeRelativePath(entry.path); } catch { return false; }
    const key = collisionKey(path);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

export async function createReleaseManifest({ root, allowlist, version }) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) throw new Error('必须提供非空发布白名单');
  if (typeof version !== 'string' || !version.trim()) throw new Error('缺少发布版本号');
  const rootReal = await realpath(resolve(root));
  const paths = allowlist.map(safeRelativePath);
  const keys = paths.map(collisionKey);
  if (new Set(keys).size !== paths.length) throw new Error('发布白名单存在重复或 Windows 大小写冲突路径');
  const files = [];
  for (const path of paths.sort()) {
    const fullPath = await resolveRegularFile(rootReal, path);
    const bytes = await readFile(fullPath);
    files.push({ path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return Object.freeze({
    schema: 'tiku-release-manifest/v1',
    version,
    algorithm: 'sha256',
    files,
  });
}

export function signReleaseManifest(manifest, privateKeyPem) {
  if (!validManifestShape(manifest)) throw new Error('发布清单结构无效，拒绝签名');
  if (!privateKeyPem) throw new Error('缺少发布签名私钥');
  const payload = Buffer.from(JSON.stringify(manifest), 'utf8');
  return sign(null, payload, privateKeyPem).toString('base64');
}

export function verifyReleaseManifestSignature(manifest, signatureBase64, publicKeyPem) {
  if (!validManifestShape(manifest) || !signatureBase64 || !publicKeyPem) return false;
  try {
    return verify(null, Buffer.from(JSON.stringify(manifest), 'utf8'), publicKeyPem, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export async function verifyReleaseFiles({ root, manifest }) {
  if (!validManifestShape(manifest)) return false;
  try {
    const rootReal = await realpath(resolve(root));
    for (const entry of manifest.files) {
      const fullPath = await resolveRegularFile(rootReal, entry.path);
      const bytes = await readFile(fullPath);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== entry.size || digest !== entry.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}
