import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectSampleManifest, loadSampleManifest, loadSampleFiles } from './local-acceptance/sample-loader.mjs';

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
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'escape.txt'));
    await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
      items: [{ id: 'SYN-SYMLINK', path: 'escape.txt', sha256: digest }],
    }));
    const linked = await loadSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
    assert.equal(linked.results[0].status, 'invalid');
    assert.equal(linked.results[0].reason, 'symlink_outside_root');
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    entries: [
      { sample_id: 'SYN-NESTED', file: { relative_path: 'docs/fixture.txt' }, checksum: { sha256: digest }, synthetic: true, format: 'other', currently_supported: true, functionally_verified: true, structure_verified: false, functional_test_status: 'passed', verification_result: 'pass' },
      { sample_id: 'SYN-NESTED', file: { relative_path: 'docs/fixture.txt' }, checksum: { sha256: digest }, synthetic: true, currently_supported: false, functionally_verified: false, structure_verified: true, functional_test_status: 'pending', verification_result: 'manual' },
    ],
  }));
  const aliased = await loadSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(aliased.results[0].status, 'ready');
  assert.equal(aliased.results[1].reason, 'duplicate_sample_id');
  const localFiles = await loadSampleFiles({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(localFiles.length, 2);
  assert.equal(localFiles[0].sampleNumber, 1);
  assert.equal(localFiles[0].preflightStatus, 'ready');
  assert.equal(localFiles[0].format, 'txt');
  assert.equal(localFiles[0].currentlySupported, true);
  assert.equal(localFiles[1].absolutePath, null, 'invalid duplicate sample must not expose a file path');

  const shape = await inspectSampleManifest({ root, manifestPath: path.join(root, 'manifest.json') });
  assert.equal(shape.collectionField, 'entries');
  assert.equal(shape.sampleCount, 2);
  assert.ok(shape.sampleFields.includes('sample_id'));
  assert.deepEqual(shape.nestedFields.file, ['relative_path']);
  assert.deepEqual(shape.nestedFields.checksum, ['sha256']);
  assert.equal(shape.pathPresentCount, 2);
  assert.equal(shape.sha256PresentCount, 2);
  assert.equal(shape.synthetic.true, 2);
  assert.deepEqual(shape.currentlySupported, { true: 1, false: 1, unknown: 0 });
  assert.deepEqual(shape.functionallyVerified, { true: 1, false: 1, unknown: 0 });
  assert.deepEqual(shape.structureVerified, { true: 1, false: 1, unknown: 0 });
  assert.deepEqual(shape.functionalTestStatus, { passed: 1, pending: 1 });
  assert.deepEqual(shape.verificationResult, { pass: 1, manual: 1 });
  assert.equal(JSON.stringify(shape).includes('docs/fixture.txt'), false, 'schema fingerprint must not expose sample paths');
  assert.equal(JSON.stringify(shape).includes('SYN-NESTED'), false, 'schema fingerprint must not expose sample IDs');
  console.log('local acceptance preflight + redacted schema inspection: 18 assertions passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
