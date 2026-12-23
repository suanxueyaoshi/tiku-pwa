import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { createReleaseManifest, signReleaseManifest, verifyReleaseManifestSignature, verifyReleaseFiles } from './release-artifact-integrity.mjs';

const root = await mkdtemp(join(tmpdir(), 'tiku-release-integrity-'));
try {
  await mkdir(join(root, 'app'), { recursive: true });
  await writeFile(join(root, 'app', 'main.js'), 'synthetic app payload');
  await writeFile(join(root, 'notes.txt'), 'not in allowlist');
  const manifest = await createReleaseManifest({ root, allowlist: ['app/main.js'], version: 'test-1' });
  assert.equal(manifest.files.length, 1, 'only explicitly allowlisted files are included');
  assert.equal(await verifyReleaseFiles({ root, manifest }), true, 'SHA-256 manifest verifies');

  await assert.rejects(
    createReleaseManifest({ root, allowlist: ['../notes.txt'], version: 'test-1' }),
    /路径不安全/,
    'path traversal is rejected',
  );

  await assert.rejects(\n    createReleaseManifest({ root, allowlist: ['..\\\\notes.txt'], version: 'test-1' }),\n    /无效路径|路径不安全/,\n    'Windows-style path separators are rejected',\n  );\n\n  await mkdir(join(root, 'linked'), { recursive: true });
  await symlink(join(root, 'app', 'main.js'), join(root, 'linked', 'payload.js'));
  await assert.rejects(
    createReleaseManifest({ root, allowlist: ['linked/payload.js'], version: 'test-1' }),
    /符号链接/,
    'symlinks are rejected',
  );

  const tampered = { ...manifest, files: manifest.files.map((f) => ({ ...f, sha256: '0'.repeat(64) })) };
  assert.equal(await verifyReleaseFiles({ root, manifest: tampered }), false, 'hash mismatch fails verification');

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signature = signReleaseManifest(manifest, privateKey);
  assert.equal(verifyReleaseManifestSignature(manifest, signature, publicKey), true, 'valid Ed25519 signature verifies');
  assert.equal(verifyReleaseManifestSignature(tampered, signature, publicKey), false, 'tampered manifest signature fails');
  assert.equal(verifyReleaseManifestSignature(manifest, signature, generateKeyPairSync('ed25519').publicKey), false, 'wrong public key fails');

  await writeFile(join(root, 'app', 'main.js'), 'modified payload');
  assert.equal(await verifyReleaseFiles({ root, manifest }), false, 'modified file fails SHA-256 verification');
  console.log('release artifact integrity: 7 checks passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
