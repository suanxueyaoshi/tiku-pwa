import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateExternalDataConfig } from './local-data-preflight.mjs';

const root = mkdtempSync(join(tmpdir(), 'tiku-data-preflight-'));
const appRoot = join(root, 'app');
const dataDir = join(root, 'user-data');
mkdirSync(appRoot);
mkdirSync(dataDir);
const stateFile = join(dataDir, 'state.json');
const dbFile = join(dataDir, 'state.db');
writeFileSync(stateFile, JSON.stringify({ users: [], questions: [] }));
writeFileSync(dbFile, 'synthetic-db-placeholder');
const env = { DATA_DIR: dataDir, STATE_FILE: stateFile, DB_FILE: dbFile };

try {
  const valid = validateExternalDataConfig({ appRoot, env });
  assert.equal(valid.dataDir, dataDir);
  assert.equal(valid.aiConfigured, false);

  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, DATA_DIR: '' } }),
    (e) => e.code === 'DATA_CONFIG_MISSING',
  );
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, DATA_DIR: appRoot } }),
    (e) => e.code === 'DATA_DIR_OVERLAPS_APP',
  );
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, STATE_FILE: join(root, 'outside.json') } }),
    (e) => e.code === 'DATA_FILE_MISSING',
  );

  writeFileSync(join(dataDir, 'ai-setup.json'), '{}');
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_PAIR_INCOMPLETE',
  );
  writeFileSync(join(dataDir, '.ai-kek'), 'synthetic-key-placeholder');
  assert.equal(validateExternalDataConfig({ appRoot, env }).aiConfigured, true);

  writeFileSync(stateFile, '{broken');
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'STATE_JSON_INVALID',
  );

  writeFileSync(stateFile, JSON.stringify({ users: [] }));
  assert.throws(
    () => validateExternalDataConfig({
      appRoot,
      env: { ...env, STORE: 'pglite', PGLITE_DIR: join(root, 'missing-pglite') },
    }),
    (e) => e.code === 'DATA_DIR_MISSING',
  );

  console.log('✓ 本机数据目录预检：合成测试全部通过（只读验证逻辑，无真实数据）');
} finally {
  rmSync(root, { recursive: true, force: true });
}
