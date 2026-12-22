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

/**
 * Return a schema fingerprint only: field names and aggregate counts, never IDs,
 * file paths, hashes, sample values, or document contents.
 */
export async function inspectSampleManifest({ root, manifestPath }) {
  const absoluteRoot = await realpath(path.resolve(root));
  const absoluteManifest = path.resolve(manifestPath || path.join(absoluteRoot, 'manifest.json'));
  if (!inside(absoluteRoot, absoluteManifest)) throw new Error('manifest must be inside sample root');
  const manifestReal = await realpath(absoluteManifest);
  if (!inside(absoluteRoot, manifestReal)) throw new Error('manifest symlink escapes sample root');

  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(manifestReal, 'utf8'));
  const collectionField = ['samples', 'items', 'files', 'records', 'entries'].find((key) => Array.isArray(manifest?.[key]));
  if (!collectionField) throw new Error('manifest schema unsupported: expected samples/items/files/records/entries array');
  const entries = manifest[collectionField];
  const sampleFields = new Set();
  const nestedFields = {};
  const semanticFields = new Set();
  const formatCounts = {};
  const supportedCounts = { true: 0, false: 0, unknown: 0 };
  const functionalStatusCounts = {};
  const functionallyVerifiedCounts = { true: 0, false: 0, unknown: 0 };
  const structureVerifiedCounts = { true: 0, false: 0, unknown: 0 };
  const verificationResultCounts = {};
  let pathPresent = 0;
  let sha256Present = 0;
  let syntheticTrue = 0;
  let syntheticFalse = 0;
  let syntheticUnknown = 0;
  let expectedFailurePresent = 0;
  let expectedFailureTrue = 0;

  for (const raw of entries) {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    for (const key of Object.keys(item)) {
      sampleFields.add(key);
      if (/scenario|expected|expect|failure|coverage|case|format|type|synthetic|priority|source/i.test(key)) semanticFields.add(key);
      const value = item[key];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        nestedFields[key] ??= new Set();
        for (const nested of Object.keys(value)) nestedFields[key].add(nested);
      }
    }
    const rel = samplePath(item);
    if (rel) pathPresent += 1;
    if (sampleHash(item)) sha256Present += 1;
    if (item.synthetic === true) syntheticTrue += 1;
    else if (item.synthetic === false) syntheticFalse += 1;
    else syntheticUnknown += 1;
    const failureKey = ['expected_failure', 'expectedFailure', 'expect_failure', 'expectFailure'].find((key) => Object.hasOwn(item, key));
    if (failureKey) {
      expectedFailurePresent += 1;
      if (item[failureKey] === true) expectedFailureTrue += 1;
    }
    const declaredFormat = pick(item, ['format', 'type', 'file_type', 'fileType', 'extension']);
    const pathFormat = path.extname(rel || '').slice(1);
    const rawFormat = declaredFormat && !['other', 'unknown', 'binary', 'file'].includes(declaredFormat.toLowerCase())
      ? declaredFormat : (pathFormat || declaredFormat);
    const ext = String(rawFormat || 'unknown').toLowerCase().replace(/^\./, '');
    const safeFormat = /^[a-z0-9][a-z0-9+_-]{0,15}$/.test(ext) ? ext : 'other';
    formatCounts[safeFormat] = (formatCounts[safeFormat] || 0) + 1;

    const countFlag = (target, value) => {
      if (value === true) target.true += 1;
      else if (value === false) target.false += 1;
      else target.unknown += 1;
    };
    countFlag(supportedCounts, item.currently_supported);
    countFlag(functionallyVerifiedCounts, item.functionally_verified);
    countFlag(structureVerifiedCounts, item.structure_verified);
    const status = String(item.functional_test_status ?? '').trim().toLowerCase();
    const safeStatus = /^(pass|passed|success|successful|verified|supported|ready|fail|failed|error|pending|todo|not.?tested|not.?supported|unsupported|manual|unknown|skip|skipped)$/i.test(status)
      ? status.replace(/[^a-z]/g, '')
      : (status ? 'other' : 'unknown');
    functionalStatusCounts[safeStatus] = (functionalStatusCounts[safeStatus] || 0) + 1;
    const result = String(item.verification_result ?? '').trim().toLowerCase();
    const safeResult = /^(pass|passed|success|verified|fail|failed|error|pending|manual|unknown|skip|skipped)$/i.test(result)
      ? result.replace(/[^a-z]/g, '')
      : (result ? 'other' : 'unknown');
    verificationResultCounts[safeResult] = (verificationResultCounts[safeResult] || 0) + 1;
  }

  return {
    mode: 'manifest-schema-only',
    collectionField,
    sampleCount: entries.length,
    topLevelFields: Object.keys(manifest).sort(),
    sampleFields: [...sampleFields].sort(),
    nestedFields: Object.fromEntries(Object.entries(nestedFields).map(([key, values]) => [key, [...values].sort()])),
    semanticFields: [...semanticFields].sort(),
    pathPresentCount: pathPresent,
    sha256PresentCount: sha256Present,
    synthetic: { true: syntheticTrue, false: syntheticFalse, unknown: syntheticUnknown },
    expectedFailure: { fieldPresent: expectedFailurePresent, true: expectedFailureTrue },
    formatCounts,
    currentlySupported: supportedCounts,
    functionalTestStatus: functionalStatusCounts,
    functionallyVerified: functionallyVerifiedCounts,
    structureVerified: structureVerifiedCounts,
    verificationResult: verificationResultCounts,
  };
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

/**
 * Return validated local sample paths for the isolated browser runner.
 * Paths and semantic metadata stay in-process and must never be serialized to reports.
 */
export async function loadSampleFiles({ root, manifestPath }) {
  const preflight = await loadSampleManifest({ root, manifestPath });
  const absoluteRoot = await realpath(path.resolve(root));
  const absoluteManifest = path.resolve(manifestPath || path.join(absoluteRoot, 'manifest.json'));
  const manifestReal = await realpath(absoluteManifest);
  const { readFile } = await import('node:fs/promises');
  const manifest = JSON.parse(await readFile(manifestReal, 'utf8'));
  const entries = entriesFrom(manifest);
  return Promise.all(entries.map(async (raw, index) => {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const result = preflight.results[index] ?? { status: 'invalid', reason: 'missing_preflight_result' };
    const relative = samplePath(item);
    const file = firstObject(item.file, item.source, item.asset);
    const declaredFormat = pick(item, ['format', 'type', 'file_type', 'fileType', 'extension']);
    const pathFormat = path.extname(relative || '').slice(1);
    const rawFormat = declaredFormat && !['other', 'unknown', 'binary', 'file'].includes(declaredFormat.toLowerCase())
      ? declaredFormat : (pathFormat || declaredFormat);
    let absolutePath = null;
    if (result.status === 'ready' && relative) {
      const target = path.resolve(absoluteRoot, relative);
      if (!inside(absoluteRoot, target)) throw new Error('sample path escaped root after preflight');
      const resolved = await realpath(target);
      if (!inside(absoluteRoot, resolved)) throw new Error('sample symlink escaped root after preflight');
      absolutePath = resolved;
    }
    return {
      sampleNumber: index + 1,
      absolutePath,
      format: String(rawFormat || 'unknown').toLowerCase().replace(/^\./, ''),
      preflightStatus: result.status,
      preflightReason: result.reason || null,
      currentlySupported: typeof item.currently_supported === 'boolean' ? item.currently_supported : null,
      expectedBehavior: String(item.expected_behavior ?? ''),
      functionalTestStatus: String(item.functional_test_status ?? ''),
    };
  }));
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
    const id = pick(item, ['id', 'sample_id', 'sampleId', 'key']) || `entry-${index + 1}`;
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
