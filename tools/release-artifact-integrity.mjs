// 安全发布制品完整性基础层。只接受显式文件清单；拒绝路径穿越和符号链接。
// 本模块不负责安装/覆盖用户数据，也不生成安装器。
import { createHash, sign, verify } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.includes(String.fromCharCode(0)) || value.includes(String.fromCharCode(92))) {
    throw new Error('发布清单含无效路径');
  }
  const normalized = value;
  if (normalized.startsWith('/') || /^[a-z]:/i.test(normalized) ||
      normalized.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new Error(`发布清单路径不安全：${value}`);
  }
  return normalized;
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

export async function createReleaseManifest({ root, allowlist, version }) {
  if (!Array.isArray(allowlist) || allowlist.length === 0) throw new Error('必须提供非空发布白名单');
  if (typeof version !== 'string' || !version.trim()) throw new Error('缺少发布版本号');
  const rootReal = await realpath(resolve(root));
  const paths = allowlist.map(safeRelativePath);
  if (new Set(paths).size !== paths.length) throw new Error('发布白名单存在重复路径');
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
  if (!privateKeyPem) throw new Error('缺少发布签名私钥');
  const payload = Buffer.from(JSON.stringify(manifest), 'utf8');
  return sign(null, payload, privateKeyPem).toString('base64');
}

export function verifyReleaseManifestSignature(manifest, signatureBase64, publicKeyPem) {
  if (!signatureBase64 || !publicKeyPem) return false;
  try {
    return verify(null, Buffer.from(JSON.stringify(manifest), 'utf8'), publicKeyPem, Buffer.from(signatureBase64, 'base64'));
  } catch {
    return false;
  }
}

export async function verifyReleaseFiles({ root, manifest }) {
  if (!manifest || manifest.schema !== 'tiku-release-manifest/v1' ||
      manifest.algorithm !== 'sha256' || !Array.isArray(manifest.files)) return false;
  try {
    const rootReal = await realpath(resolve(root));
    const seen = new Set();
    for (const entry of manifest.files) {
      const path = safeRelativePath(entry.path);
      if (seen.has(path)) return false;
      seen.add(path);
      const fullPath = await resolveRegularFile(rootReal, path);
      const bytes = await readFile(fullPath);
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (bytes.length !== entry.size || digest !== entry.sha256) return false;
    }
    return true;
  } catch {
    return false;
  }
}
