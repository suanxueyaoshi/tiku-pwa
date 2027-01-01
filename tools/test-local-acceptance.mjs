import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectSampleManifest, loadSampleManifest } from './local-acceptance/sample-loader.mjs';

const root = await mkdtemp(path.join(tmpdir(), 'tiku-local-acceptance-test-'));
try {
  await mkdir(path.join(root, 'docs'));
  const payload = Buffer.from('synthetic fixture only');
  await writeFile(path.join(root, 'docs', 'fixture.txt'), payload);
  const digest = createHash('sha256').update(payload).digest('hex');
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    version: 1,
    samples: [
      { id: 'SYN-OK', path: 'docs/fixture.txt', sha256: digest },
      { id: 'SYN-BAD-HASH', path: 'docs/fixture.txt', sha256: '0'.repeat(64) },
      { id: 'SYN-TRAVERSAL', path: '../outside.txt', sha256: digest },
      { id: 'SYN-MISSING', path: 'docs/missing.txt', sha256: digest },
      { id: 'SYN-UNVERIFIED', path: 'docs/fixture.txt' },
    ],
  }));
  const result = await loadSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(result.total, 5);
  assert.deepEqual(result.counts, { ready: 1, mismatch: 1, invalid: 1, missing: 1, unverified: 1 });
  assert.equal(result.results.find((x) => x.id === 'SYN-OK').status, 'ready');
  assert.equal(result.results.find((x) => x.id === 'SYN-TRAVERSAL').reason, 'unsafe_or_missing_path');

  const outside = await mkdtemp(path.join(tmpdir(), 'tiku-outside-'));
  try {
    await writeFile(path.join(outside, 'secret.txt'), 'not a sample');
    let linkCreated = false;
    try {
      // Windows 使用目录联接（junction），普通账户通常无需开发者模式或提升权限；
      // 其他平台使用目录符号链接。两者都应被 realpath 边界检查识别为 root 外路径。
      await symlink(outside, path.join(root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
      linkCreated = true;
    } catch (error) {
      // 仅明确的权限/平台不支持错误允许 SKIP；其他错误仍失败。
      if (!['EPERM', 'EACCES', 'ENOTSUP', 'EOPNOTSUPP'].includes(error?.code)) throw error;
      console.log(`  symlink containment: SKIP (当前环境不允许创建目录链接：${error.code})`);
    }
    if (linkCreated) {
      await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
        items: [{ id: 'SYN-SYMLINK', path: 'escape/secret.txt', sha256: digest }],
      }));
      const linked = await loadSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
      assert.equal(linked.results[0].status, 'invalid');
      assert.equal(linked.results[0].reason, 'symlink_outside_root');
    }
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    entries: [
      { sample_id: 'SYN-NESTED', file: { relative_path: 'docs/fixture.txt' }, checksum: { sha256: digest }, synthetic: true },
      { sample_id: 'SYN-NESTED', file: { relative_path: 'docs/fixture.txt' }, checksum: { sha256: digest }, synthetic: true },
    ],
  }));
  const aliased = await loadSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(aliased.results[0].status, 'ready');
  assert.equal(aliased.results[1].reason, 'duplicate_sample_id');
  const shape = await inspectSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(shape.collectionField, 'entries');
  assert.equal(shape.sampleCount, 2);
  assert.ok(shape.sampleFields.includes('sample_id'));
  assert.deepEqual(shape.nestedFields.file, ['relative_path']);
  assert.deepEqual(shape.nestedFields.checksum, ['sha256']);
  assert.equal(shape.pathPresentCount, 2);
  assert.equal(shape.sha256PresentCount, 2);
  assert.equal(shape.synthetic.true, 2);
  assert.equal(JSON.stringify(shape).includes('docs/fixture.txt'), false, 'schema fingerprint must not expose sample paths');
  assert.equal(JSON.stringify(shape).includes('SYN-NESTED'), false, 'schema fingerprint must not expose sample IDs');
  console.log('local acceptance preflight + redacted schema inspection: 18 assertions passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
