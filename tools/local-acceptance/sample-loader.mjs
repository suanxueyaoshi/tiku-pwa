import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';

const pick = (obj, keys) => keys.map((key) => obj?.[key]).find((value) => typeof value === 'string' && value.trim());
const firstObject = (...values) => values.find((value) => value && typeof value === 'object' && !Array.isArray(value));

function entriesFrom(manifest) {
  for (const key of ['samples', 'items', 'files', 'records', 'entries']) {
    if (Array.isArray(manifest?.[key])) return manifest[key];
  }
  throw new Error('manifest schema unsupported: expected samples/items/files/records/entries array');
}

function samplePath(item) {
  const file = firstObject(item.file, item.source, item.asset);
  return pick(item, [
    'path', 'relative_path', 'relativePath', 'relative_file', 'relativeFile',
    'file_path', 'filePath', 'filename', 'file_name', 'file',
  ]) || pick(file, ['path', 'relative_path', 'relativePath', 'filename', 'name']);
}

function sampleHash(item) {
  const checksum = firstObject(item.checksum, item.hashes);
  return pick(item, [
    'sha256', 'sha_256', 'sha256sum', 'sha256_hash', 'content_sha256',
    'hash_sha256', 'hash',
  ]) || pick(checksum, ['sha256', 'sha_256']);
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

/** Read metadata and hash files without parsing or printing their contents. */
export async function loadSampleManifest({ root, manifestPath }) {
  const absoluteRoot = await realpath(path.resolve(root));
  const absoluteManifest = path.resolve(manifestPath || path.join(absoluteRoot, 'manifest.json'));
  if (!inside(absoluteRoot, absoluteManifest)) throw new Error('manifest must be inside sample root');
  const manifestReal = await realpath(absoluteManifest);
  if (!inside(absoluteRoot, manifestReal)) throw new Error('manifest symlink escapes sample root');

  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(manifestReal, 'utf8'));
  const entries = entriesFrom(manifest);
  const results = [];
  const seenIds = new Set();

  for (let index = 0; index < entries.length; index += 1) {
    const item = entries[index] ?? {};
    const id = pick(item, ['id', 'sample_id', 'sampleId', 'sampleId', 'key']) || `entry-${index + 1}`;
    if (seenIds.has(id)) {
      results.push({ id, status: 'invalid', reason: 'duplicate_sample_id' });
      continue;
    }
    seenIds.add(id);
    const relative = samplePath(item);
    const expected = sampleHash(item)?.replace(/^sha256:/i, '').toLowerCase() || null;
    if (!relative || path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
      results.push({ id, status: 'invalid', reason: 'unsafe_or_missing_path' });
      continue;
    }
    const target = path.resolve(absoluteRoot, relative);
    if (!inside(absoluteRoot, target)) {
      results.push({ id, status: 'invalid', reason: 'path_outside_root' });
      continue;
    }
    try {
      const real = await realpath(target);
      if (!inside(absoluteRoot, real)) {
        results.push({ id, status: 'invalid', reason: 'symlink_outside_root' });
        continue;
      }
      const stat = await lstat(real);
      if (!stat.isFile()) {
        results.push({ id, status: 'invalid', reason: 'not_a_regular_file' });
        continue;
      }
      if (!expected) {
        results.push({ id, status: 'unverified', reason: 'sha256_missing' });
        continue;
      }
      if (!/^[a-f0-9]{64}$/.test(expected)) {
        results.push({ id, status: 'invalid', reason: 'sha256_invalid' });
        continue;
      }
      const actual = await sha256(real);
      results.push({ id, status: actual === expected ? 'ready' : 'mismatch', reason: actual === expected ? null : 'sha256_mismatch' });
    } catch (error) {
      results.push({ id, status: 'missing', reason: error?.code === 'ENOENT' ? 'file_missing' : 'file_unreadable' });
    }
  }

  return {
    schemaVersion: manifest.version ?? null,
    total: results.length,
    results,
    counts: results.reduce((acc, item) => {
      acc[item.status] = (acc[item.status] || 0) + 1;
      return acc;
    }, {}),
  };
}
