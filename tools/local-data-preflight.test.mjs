import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCipheriv } from 'node:crypto';
import { validateExternalDataConfig } from './local-data-preflight.mjs';

const root = mkdtempSync(join(tmpdir(), 'tiku-data-preflight-'));
const appRoot = join(root, 'app');
const dataDir = join(root, 'user-data');
mkdirSync(appRoot);
mkdirSync(dataDir);
const stateFile = join(dataDir, 'state.json');
const dbFile = join(dataDir, 'state.db');
const initialState = { users: [], questions: [] };
writeFileSync(stateFile, JSON.stringify(initialState));
const db = new DatabaseSync(dbFile);
db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
db.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(JSON.stringify(initialState));
db.close();
const wrongSchemaDb = join(dataDir, 'wrong-schema.db');
const wrongDb = new DatabaseSync(wrongSchemaDb);
wrongDb.exec('CREATE TABLE unrelated (value TEXT)');
wrongDb.close();
const malformedStateDb = join(dataDir, 'malformed-state.db');
const malformedDb = new DatabaseSync(malformedStateDb);
malformedDb.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
malformedDb.prepare('INSERT INTO state(id,json) VALUES(1,?)').run('{broken');
malformedDb.close();
const env = { DATA_DIR: dataDir, STATE_FILE: stateFile, DB_FILE: dbFile };
writeFileSync(join(dataDir, '.ai-kek'), Buffer.alloc(32, 7).toString('base64'));

try {
  const valid = validateExternalDataConfig({ appRoot, env });
  assert.equal(valid.dataDir, dataDir);
  assert.equal(valid.aiConfigured, false);

  // 主 SQLite 状态与 JSON 快照必须一致；不一致时不能静默挑选其中一个。
  writeFileSync(stateFile, JSON.stringify({ users: [], questions: [], stale: true }));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'STATE_SNAPSHOT_MISMATCH',
  );
  writeFileSync(stateFile, JSON.stringify(initialState));

  // 非 SQLite 文件必须在服务端导入前被拒绝，不能让 store.js 尝试创建/覆盖结构。
  const invalidDb = join(dataDir, 'not-sqlite.db');
  writeFileSync(invalidDb, 'not a sqlite database');
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, DB_FILE: invalidDb } }),
    (e) => e.code === 'SQLITE_DATABASE_INVALID',
  );
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, DB_FILE: wrongSchemaDb } }),
    (e) => e.code === 'SQLITE_SCHEMA_INVALID',
  );
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, DB_FILE: malformedStateDb } }),
    (e) => e.code === 'SQLITE_STATE_INVALID',
  );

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
  // 只有在密钥文件确实缺失时，才应判定配置与密钥不成对。
  rmSync(join(dataDir, '.ai-kek'));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_PAIR_INCOMPLETE',
  );
  writeFileSync(join(dataDir, '.ai-kek'), 'synthetic-key-placeholder');
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_FILE_INVALID',
  );
  writeFileSync(join(dataDir, '.ai-kek'), Buffer.alloc(32, 7).toString('base64'));
  assert.equal(validateExternalDataConfig({ appRoot, env }).aiConfigured, true);

  // 明文 Key 会触发 routes/shared.js 在导入时自动迁移；安全启动器必须在启动前拒绝。
  const plaintextSetup = JSON.stringify({ syntheticUser: { apiKey: 'synthetic-plaintext-key' } });
  writeFileSync(join(dataDir, 'ai-setup.json'), plaintextSetup);
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_SETUP_MIGRATION_REQUIRED',
  );
  assert.equal(readFileSync(join(dataDir, 'ai-setup.json'), 'utf8'), plaintextSetup);
  writeFileSync(join(dataDir, 'ai-setup.json'), '{}');
  assert.equal(validateExternalDataConfig({ appRoot, env }).aiConfigured, true);

  // 使用纯合成密钥/密文验证：不能只看 KEK 长度，必须实际通过 AES-GCM 标签校验。
  const syntheticKek = Buffer.alloc(32, 7);
  const iv = Buffer.alloc(12, 3);
  const cipher = createCipheriv('aes-256-gcm', syntheticKek, iv);
  cipher.setAAD(Buffer.from('syntheticUser:apiKey:v1', 'utf8'));
  const ciphertext = Buffer.concat([cipher.update('synthetic-api-key', 'utf8'), cipher.final()]);
  const encryptedValue = 'enc:v1:' + [
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.');
  writeFileSync(join(dataDir, 'ai-setup.json'), JSON.stringify({
    syntheticUser: { apiKey: encryptedValue },
  }));
  assert.equal(validateExternalDataConfig({ appRoot, env }).aiConfigured, true);
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, AI_SETUP_KEK: Buffer.alloc(32, 8).toString('base64') } }),
    (e) => e.code === 'AI_KEY_SOURCE_CONFLICT',
  );
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, AI_SETUP_KEK: 'not-a-valid-32-byte-key' } }),
    (e) => e.code === 'AI_ENV_KEY_INVALID',
  );
  rmSync(join(dataDir, '.ai-kek'));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env: { ...env, AI_SETUP_KEK: Buffer.alloc(32, 8).toString('base64') } }),
    (e) => e.code === 'AI_KEY_DECRYPT_FAILED',
  );
  writeFileSync(join(dataDir, '.ai-kek'), syntheticKek.toString('base64'));
  writeFileSync(join(dataDir, 'ai-setup.json'), JSON.stringify({
    syntheticUser: { apiKey: 'enc:v1:malformed-envelope' },
  }));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_DECRYPT_FAILED',
  );
  writeFileSync(join(dataDir, 'ai-setup.json'), '{}');

  // 安全启动器不得依赖 shared.js 首次启动时自动生成 KEK。
  // 即使没有 AI 配置，也必须预先存在密钥文件或显式提供外部密钥。
  rmSync(join(dataDir, 'ai-setup.json'));
  rmSync(join(dataDir, '.ai-kek'));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_MISSING',
  );
  assert.equal(
    validateExternalDataConfig({ appRoot, env: { ...env, AI_SETUP_KEK: Buffer.alloc(32, 7).toString('base64') } }).aiConfigured,
    false,
  );
  writeFileSync(join(dataDir, '.ai-kek'), Buffer.alloc(32, 7).toString('base64'));
  assert.equal(validateExternalDataConfig({ appRoot, env }).aiConfigured, false);

  // 若有加密配置却没有文件 KEK，必须拒绝；显式外部 KEK 则由运行时提供。
  writeFileSync(join(dataDir, 'ai-setup.json'), '{}');
  rmSync(join(dataDir, '.ai-kek'));
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_PAIR_INCOMPLETE',
  );
  assert.equal(validateExternalDataConfig({ appRoot, env: { ...env, AI_SETUP_KEK: Buffer.alloc(32, 7).toString('base64') } }).aiConfigured, true);
  writeFileSync(join(dataDir, '.ai-kek'), Buffer.alloc(32, 7).toString('base64'));
  writeFileSync(join(dataDir, '.ai-kek'), 'corrupt-key-material');
  assert.throws(
    () => validateExternalDataConfig({ appRoot, env }),
    (e) => e.code === 'AI_KEY_FILE_INVALID',
  );
  writeFileSync(join(dataDir, '.ai-kek'), Buffer.alloc(32, 7).toString('base64'));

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
    (e) => e.code === 'PGLITE_MODE_UNSUPPORTED',
  );

  console.log('✓ 本机数据目录与 SQLite 只读完整性预检：合成测试全部通过（无真实数据）');
} finally {
  rmSync(root, { recursive: true, force: true });
}
