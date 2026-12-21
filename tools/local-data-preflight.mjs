// 本机稳定启动器的数据目录预检。必须在动态导入 server/src/app.js 之前调用。
// 只读：不创建目录、不创建数据库、不生成 AI KEK、不迁移文件。
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

function requiredAbsolute(env, key) {
  const value = String(env[key] || '').trim();
  if (!value) fail('DATA_CONFIG_MISSING', `缺少 ${key}，拒绝启动正式数据模式`);
  if (!isAbsolute(value)) fail('DATA_CONFIG_NOT_ABSOLUTE', `${key} 必须是绝对路径`);
  return resolve(value);
}

function regularFile(file, key) {
  if (!existsSync(file)) fail('DATA_FILE_MISSING', `${key} 指向的文件不存在`);
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) fail('DATA_FILE_UNSAFE', `${key} 必须是普通文件，不能是符号链接`);
  return realpathSync(file);
}

function directory(dir, key) {
  if (!existsSync(dir)) fail('DATA_DIR_MISSING', `${key} 指向的目录不存在；预检不会自动创建`);
  const stat = lstatSync(dir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) fail('DATA_DIR_UNSAFE', `${key} 必须是普通目录，不能是符号链接`);
  return realpathSync(dir);
}

/**
 * 验证正式运行版的数据路径。此函数不执行任何写入。
 * appRoot 是当前版本的程序根目录；所有持久数据必须位于 appRoot 之外。
 */
export function validateExternalDataConfig({ appRoot, env = process.env } = {}) {
  // 当前安全启动器尚未实现 PGlite 的只读结构/状态预检；明确拒绝而不是误检 SQLite 后放行。
  if (String(env.STORE || '') === 'pglite') {
    fail('PGLITE_MODE_UNSUPPORTED', '安全启动器暂不支持 STORE=pglite；请先使用已验证的 SQLite 模式，不能绕过存储预检');
  }
  if (!appRoot || !isAbsolute(appRoot)) fail('APP_ROOT_INVALID', 'appRoot 必须是绝对路径');
  const app = realpathSync(resolve(appRoot));
  const data = requiredAbsolute(env, 'DATA_DIR');
  const state = requiredAbsolute(env, 'STATE_FILE');
  const db = requiredAbsolute(env, 'DB_FILE');

  const dataReal = directory(data, 'DATA_DIR');
  if (inside(app, dataReal) || inside(dataReal, app)) fail('DATA_DIR_OVERLAPS_APP', 'DATA_DIR 必须与程序目录完全分离，不能位于程序目录内，也不能包含程序目录');

  const stateReal = regularFile(state, 'STATE_FILE');
  const dbReal = regularFile(db, 'DB_FILE');
  if (!inside(dataReal, stateReal) || !inside(dataReal, dbReal)) {
    fail('DATA_FILE_OUTSIDE_ROOT', 'STATE_FILE 和 DB_FILE 必须位于 DATA_DIR 内');
  }

  // 以 SQLite 只读模式执行 quick_check；绝不创建表、修复或改写数据库。
  // DB_FILE 是现有 store.js 使用的 SQLite 文件，即使 STORE=pglite 也不会跳过它。
  let sqlite;
  try {
    sqlite = new DatabaseSync(dbReal, { readOnly: true });
    const check = sqlite.prepare('PRAGMA quick_check').all();
    if (check.length !== 1 || String(check[0]?.quick_check || '').toLowerCase() !== 'ok') {
      fail('SQLITE_INTEGRITY_FAILED', 'SQLite 数据库完整性检查未通过；为保护原数据，拒绝启动');
    }
    // quick_check 只证明文件结构可读，不证明它是提库自己的状态库。
    // store.js 依赖 state(id,json)；缺表/错列会触发静默降级，故启动前核实。
    const columns = sqlite.prepare('PRAGMA table_info(state)').all();
    const names = new Set(columns.map((column) => String(column.name)));
    if (!names.has('id') || !names.has('json')) {
      fail('SQLITE_SCHEMA_INVALID', 'SQLite 缺少提库状态表或必要字段；拒绝启动，避免误用其他数据库');
    }
    const row = sqlite.prepare('SELECT json FROM state WHERE id=1').get();
    if (!row) fail('SQLITE_STATE_MISSING', 'SQLite 状态记录缺失；拒绝回退到可能过期的 JSON 快照');
    let dbState;
    try { dbState = JSON.parse(String(row.json)); } catch {
      fail('SQLITE_STATE_INVALID', 'SQLite 状态记录不是有效 JSON；为保护原数据，拒绝启动');
    }
    if (!dbState || typeof dbState !== 'object' || Array.isArray(dbState)) {
      fail('SQLITE_STATE_INVALID', 'SQLite 状态记录结构无效；为保护原数据，拒绝启动');
    }
    let snapshot;
    try { snapshot = JSON.parse(readFileSync(stateReal, 'utf8')); } catch {
      fail('STATE_JSON_INVALID', 'STATE_FILE 不是有效 JSON；为保护原数据，拒绝启动');
    }
    const canonical = (value) => {
      if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
      if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
      }
      return JSON.stringify(value);
    };
    if (canonical(snapshot) !== canonical(dbState)) {
      fail('STATE_SNAPSHOT_MISMATCH', 'SQLite 主状态与 JSON 快照不一致；为避免选择错误数据源，拒绝启动');
    }
  } catch (error) {
    if (['SQLITE_INTEGRITY_FAILED', 'SQLITE_SCHEMA_INVALID', 'SQLITE_STATE_INVALID', 'SQLITE_STATE_MISSING', 'STATE_SNAPSHOT_MISMATCH', 'STATE_JSON_INVALID'].includes(error?.code)) throw error;
    fail('SQLITE_DATABASE_INVALID', 'DB_FILE 不是可读取的 SQLite 数据库，或数据库文件已损坏；拒绝启动');
  } finally {
    try { sqlite?.close(); } catch { /* 只读连接清理 */ }
  }

  let stateValue;
  try {
    stateValue = JSON.parse(readFileSync(stateReal, 'utf8'));
  } catch {
    fail('STATE_JSON_INVALID', 'STATE_FILE 不是有效 JSON；为保护原数据，拒绝启动');
  }
  if (!stateValue || typeof stateValue !== 'object' || Array.isArray(stateValue)) {
    fail('STATE_JSON_INVALID', 'STATE_FILE 顶层结构无效；为保护原数据，拒绝启动');
  }

  const aiSetup = resolve(data, 'ai-setup.json');
  const aiKek = resolve(data, '.ai-kek');
  const hasSetup = existsSync(aiSetup);
  const hasKek = existsSync(aiKek);
  // shared.js 首次启动会自动生成 .ai-kek，即使老师尚未保存 ai-setup.json。
  // 因此「仅 KEK」是合法的未配置状态；反过来只有加密配置却没有 KEK 才无法解密，必须拒绝。
  const externalKek = String(env.AI_SETUP_KEK || '').trim();
  let externalKekBytes = null;
  if (externalKek) {
    const bytes = /^[0-9a-f]{64}$/i.test(externalKek)
      ? Buffer.from(externalKek, 'hex')
      : Buffer.from(externalKek, 'base64');
    if (bytes.length !== 32) {
      fail('AI_ENV_KEY_INVALID', 'AI_SETUP_KEK 格式无效；拒绝启动，避免运行时选择另一把密钥');
    }
    externalKekBytes = bytes;
  }
  let fileKekBytes = null;
  if (hasKek) {
    regularFile(aiKek, 'AI_SETUP_KEK_FILE');
    // shared.js 会把无效 .ai-kek 当作缺失并生成新密钥；若 ai-setup.json
    // 已含旧密文，这会覆盖旧密钥并使配置永久无法解密。必须在导入服务端前拒绝。
    try {
      const rawKek = readFileSync(aiKek, 'utf8').trim();
      const bytes = Buffer.from(rawKek, 'base64');
      if (bytes.length === 32) fileKekBytes = bytes;
    } catch { /* 统一按无效密钥处理，不输出文件内容 */ }
    if (!fileKekBytes) {
      fail('AI_KEY_FILE_INVALID', 'AI 密钥文件格式无效；为防止服务端生成新密钥覆盖旧密钥，拒绝启动');
    }
  }
  if (externalKekBytes && fileKekBytes && !externalKekBytes.equals(fileKekBytes)) {
    fail('AI_KEY_SOURCE_CONFLICT', '环境变量 AI_SETUP_KEK 与数据目录密钥文件不一致；拒绝启动，避免密钥来源歧义');
  }
  const effectiveKek = externalKekBytes || fileKekBytes;
  if (hasSetup && !hasKek && !Boolean(externalKekBytes)) {
    fail('AI_KEY_PAIR_INCOMPLETE', '存在 AI 配置但缺少有效解密密钥；拒绝启动以避免密钥无法解密');
  }
  // shared.js 导入时会在缺少密钥文件时自动生成 .ai-kek。
  // 实验性安全启动器不得在预检通过后悄悄创建任何持久数据，因此无论是否已有 AI 配置，
  // 都要求已有有效密钥文件或显式提供外部 32 字节密钥。
  if (!hasKek && !Boolean(externalKekBytes)) {
    fail('AI_KEY_MISSING', '缺少现有 AI 密钥文件或有效 AI_SETUP_KEK；为避免启动时自动生成密钥，拒绝启动');
  }

  // routes/shared.js 导入时会把旧版明文 Key 自动加密并重写 ai-setup.json。
  // 安全启动器只做预检，不允许在启动过程中隐式迁移，因此必须在导入 app.js 前识别并拒绝。
  if (hasSetup) {
    regularFile(aiSetup, 'AI_SETUP_FILE');
    let setupValue;
    try {
      setupValue = JSON.parse(readFileSync(aiSetup, 'utf8'));
    } catch {
      fail('AI_SETUP_INVALID', 'AI 配置文件不是有效 JSON；拒绝启动');
    }
    if (!setupValue || typeof setupValue !== 'object' || Array.isArray(setupValue)) {
      fail('AI_SETUP_INVALID', 'AI 配置文件顶层结构无效；拒绝启动');
    }
    const keyFields = ['apiKey', 'secondaryApiKey', 'paddleApiKey'];
    const needsMigration = Object.values(setupValue).some((record) =>
      record && typeof record === 'object' && !Array.isArray(record) &&
      keyFields.some((field) => record[field] && !String(record[field]).startsWith('enc:v1:')),
    );
    if (needsMigration) {
      fail('AI_SETUP_MIGRATION_REQUIRED', 'AI 配置含旧版明文密钥；服务端启动时会自动加密并改写文件。为避免未经确认的写入，安全启动器拒绝启动');
    }

    // 仅校验密文，不保留、不输出解密结果。长度正确的错误 KEK 也必须在启动前被发现。
    for (const [userId, record] of Object.entries(setupValue)) {
      for (const field of ['apiKey', 'secondaryApiKey', 'paddleApiKey']) {
        const value = record?.[field];
        if (!value) continue;
        if (typeof value !== 'string' || !value.startsWith('enc:v1:')) {
          fail('AI_SETUP_MIGRATION_REQUIRED', 'AI 配置含未加密密钥；为避免启动时自动迁移写入，安全启动器拒绝启动');
        }
        if (!effectiveKek) {
          fail('AI_KEY_PAIR_INCOMPLETE', '存在加密 AI 配置但没有可用解密密钥；拒绝启动');
        }
        try {
          const parts = value.slice('enc:v1:'.length).split('.');
          if (parts.length !== 3) throw new Error('invalid cipher envelope');
          const [iv, tag, ciphertext] = parts.map((part) => Buffer.from(part, 'base64url'));
          if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
            throw new Error('invalid cipher envelope');
          }
          const decipher = createDecipheriv('aes-256-gcm', effectiveKek, iv);
          decipher.setAAD(Buffer.from(`${userId}:${field}:v1`, 'utf8'));
          decipher.setAuthTag(tag);
          // final() 验证 GCM authentication tag；明文只存在于此局部表达式中。
          Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        } catch {
          fail('AI_KEY_DECRYPT_FAILED', 'AI 配置密文无法通过只读完整性校验；密钥可能不匹配或配置已损坏，拒绝启动');
        }
      }
    }
  }

  let pglite = null;
  if (String(env.STORE || '') === 'pglite') {
    const configured = String(env.PGLITE_DIR || '').trim();
    if (!configured || !isAbsolute(configured)) fail('PGLITE_PATH_INVALID', 'STORE=pglite 时必须提供绝对路径 PGLITE_DIR');
    pglite = directory(configured, 'PGLITE_DIR');
    if (!inside(dataReal, pglite)) fail('PGLITE_OUTSIDE_ROOT', 'PGLITE_DIR 必须位于 DATA_DIR 内');
  }

  return Object.freeze({
    appRoot: app,
    dataDir: dataReal,
    stateFile: stateReal,
    dbFile: dbReal,
    pgliteDir: pglite,
    aiConfigured: hasSetup,
  });
}
