import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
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

  for (const path of ['../notes.txt', '..\\\\notes.txt']) {
    await assert.rejects(
      createReleaseManifest({ root, allowlist: [path], version: 'test-1' }),
      /路径不安全|无效路径/,
      `unsafe path is rejected: ${path}`,
    );
  }
  for (const path of ['CON.txt', 'folder/NUL', 'folder/trailing.', 'folder/trailing ', 'folder/a:b']) {
    await assert.rejects(
      createReleaseManifest({ root, allowlist: [path], version: 'test-1' }),
      /路径不安全/,
      `Windows-invalid path is rejected: ${path}`,
    );
  }

  await writeFile(join(root, 'app', 'MAIN.js'), 'case collision');
  await assert.rejects(
    createReleaseManifest({ root, allowlist: ['app/main.js', 'app/MAIN.js'], version: 'test-1' }),
    /大小写冲突/,
    'case-insensitive path collision is rejected',
  );

  await mkdir(join(root, 'linked'), { recursive: true });
  await symlink(join(root, 'app', 'main.js'), join(root, 'linked', 'payload.js'));
  await assert.rejects(
    createReleaseManifest({ root, allowlist: ['linked/payload.js'], version: 'test-1' }),
    /符号链接/,
    'symlinks are rejected',
  );

  const tampered = { ...manifest, files: manifest.files.map((f) => ({ ...f, sha256: '0'.repeat(64) })) };
  assert.equal(await verifyReleaseFiles({ root, manifest: tampered }), false, 'hash mismatch fails verification');
  assert.equal(await verifyReleaseFiles({ root, manifest: { ...manifest, files: [] } }), false, 'empty manifest is rejected');
  assert.equal(await verifyReleaseFiles({ root, manifest: { ...manifest, files: [{ ...manifest.files[0], size: -1 }] } }), false, 'negative file size is rejected');

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const signature = signReleaseManifest(manifest, privateKey);
  assert.equal(verifyReleaseManifestSignature(manifest, signature, publicKey), true, 'valid Ed25519 signature verifies');
  assert.equal(verifyReleaseManifestSignature(tampered, signature, publicKey), false, 'tampered manifest signature fails');
  assert.equal(verifyReleaseManifestSignature(manifest, signature, generateKeyPairSync('ed25519').publicKey), false, 'wrong public key fails');

  await writeFile(join(root, 'app', 'main.js'), 'modified payload');
  assert.equal(await verifyReleaseFiles({ root, manifest }), false, 'modified file fails SHA-256 verification');
  console.log('release artifact integrity: 15 checks passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
