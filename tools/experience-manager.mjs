// 独立 PWA 体验环境管理器：代码版本与体验数据分离，绝不读取/复制正式数据。
import { spawn, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const RELEASE_BRANCH = 'integration/product-release-2026-12';
const APP_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const DEFAULT_API_PORT = 18765;
const DEFAULT_WEB_PORT = 15177;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(code, message) { const e = new Error(message); e.code = code; throw e; }
function lstatOrNull(path) {
  try { return lstatSync(path); }
  catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
}

const OPERATION_LOCK_NAME = '.experience-manager.lock';
const LOCK_POLL_MS = 200;
const LOCK_WAIT_MS = 120000;
let ownProcessStartToken = null;
function rememberOwnProcessStartToken(pid, token) {
  if (pid === process.pid && token) ownProcessStartToken = token;
  return token;
}

function processStartToken(pid) {
  if (!Number.isInteger(pid) || pid < 1) return null;
  // The current process cannot be replaced while this JS process is alive.
  // Cache only our own immutable start identity; never cache another PID.
  if (pid === process.pid && ownProcessStartToken) return ownProcessStartToken;
  if (process.platform === 'win32') {
    const probe = "$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_Process -Filter 'ProcessId = " + pid + "'; if ($null -ne $p) { ([DateTime]$p.CreationDate).ToFileTimeUtc().ToString() }";
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    const token = String(result.stdout || '').trim();
    return rememberOwnProcessStartToken(pid, result.status === 0 && /^\d+$/.test(token) ? token : null);
  }
  const statPath = '/proc/' + pid + '/stat';
  if (existsSync(statPath)) {
    try {
      const stat = readFileSync(statPath, 'utf8');
      const close = stat.lastIndexOf(')');
      const fields = stat.slice(close + 2).trim().split(/\s+/);
      return rememberOwnProcessStartToken(pid, fields[19] || null); // Linux /proc: field 22 (starttime).
    } catch { return null; }
  }
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], { encoding: 'utf8' });
  const token = String(result.stdout || '').trim();
  return rememberOwnProcessStartToken(pid, result.status === 0 && token ? token : null);
}
function processIsAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) {
    if (error?.code === 'ESRCH') return false;
    if (error?.code === 'EPERM') return true;
    return null;
  }
}
function readOperationLock(lockDir) {
  const dirStat = lstatOrNull(lockDir);
  if (!dirStat) return null;
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    fail('EXPERIENCE_LOCK_UNSAFE', '操作锁路径不是普通目录；拒绝继续');
  }
  const ownerPath = join(lockDir, 'owner.json');
  const ownerStat = lstatOrNull(ownerPath);
  if (!ownerStat) return { incomplete: true };
  if (ownerStat.isSymbolicLink() || !ownerStat.isFile()) {
    fail('EXPERIENCE_LOCK_UNSAFE', '操作锁所有者记录不是普通文件；拒绝继续');
  }
  let owner;
  try { owner = JSON.parse(readFileSync(ownerPath, 'utf8')); }
  catch { fail('EXPERIENCE_LOCK_INVALID', '操作锁所有者记录损坏；拒绝自动回收'); }
  if (!owner || !Number.isInteger(owner.pid) || owner.pid < 1 ||
      typeof owner.token !== 'string' || !/^[0-9a-f-]{36}$/i.test(owner.token) ||
      typeof owner.processStartToken !== 'string' || !owner.processStartToken) {
    fail('EXPERIENCE_LOCK_INVALID', '操作锁所有者记录字段无效；拒绝自动回收');
  }
  return { owner };
}
function removeQuarantinedLock(quarantine, expectedToken) {
  const record = readOperationLock(quarantine);
  if (!record?.owner || record.owner.token !== expectedToken) {
    fail('EXPERIENCE_LOCK_RECOVERY_UNSAFE', '待回收锁目录内容发生变化；保留现场并停止');
  }
  const entries = readdirSync(quarantine);
  if (entries.length !== 1 || entries[0] !== 'owner.json') {
    fail('EXPERIENCE_LOCK_RECOVERY_UNSAFE', '待回收锁目录包含未知内容；保留现场并停止');
  }
  unlinkSync(join(quarantine, 'owner.json'));
  rmdirSync(quarantine);
}
function reclaimStaleOperationLock(lockDir, owner, recoveryDir) {
  // Serialize stale-lock recovery. Without this gate, two contenders could both
  // observe one stale owner; the slower rename might move a newly-created live lock.
  try { mkdirSync(recoveryDir); }
  catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
  try {
    // Re-read the lock only after acquiring the recovery gate; never act on a
    // stale observation made before another contender completed recovery.
    const current = readOperationLock(lockDir);
    if (!current?.owner || current.owner.token !== owner.token) return false;
    const alive = processIsAlive(current.owner.pid);
    if (alive === null) fail('EXPERIENCE_LOCK_IDENTITY_UNAVAILABLE', '无法确认锁所有者进程状态；拒绝自动回收');
    if (alive) {
      const startToken = processStartToken(current.owner.pid);
      if (!startToken) fail('EXPERIENCE_LOCK_IDENTITY_UNAVAILABLE', '无法核对锁所有者的进程启动身份；拒绝自动回收');
      if (startToken === current.owner.processStartToken) return false;
    }
    const quarantine = lockDir + '.stale-' + randomUUID();
    try { renameSync(lockDir, quarantine); }
    catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'EEXIST') return false;
      throw error;
    }
    removeQuarantinedLock(quarantine, current.owner.token);
    return true;
  } finally {
    // The recovery gate is intentionally not auto-reclaimed if a process crashes
    // while holding it; an ambiguous gate must be inspected rather than guessed.
    try { rmdirSync(recoveryDir); } catch {}
  }
}
export async function acquireOperationLock(home, operation, { waitMs = LOCK_WAIT_MS, pollMs = LOCK_POLL_MS } = {}) {
  const root = resolve(home);
  const rootStat = lstatOrNull(root);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    fail('EXPERIENCE_LOCK_HOME_UNSAFE', '取得操作锁前，体验目录必须是已存在的普通目录');
  }
  const lockDir = join(root, OPERATION_LOCK_NAME);
  const recoveryDir = join(root, OPERATION_LOCK_NAME + '.recovery');
  const started = Date.now();
  const token = randomUUID();
  const owner = { pid: process.pid, processStartToken: processStartToken(process.pid), token, operation, acquiredAt: new Date().toISOString() };
  if (!owner.processStartToken) fail('EXPERIENCE_LOCK_IDENTITY_UNAVAILABLE', '无法可靠读取当前进程启动身份；拒绝执行并发操作');
  while (true) {
    const recoveryStat = lstatOrNull(recoveryDir);
    if (recoveryStat) {
      if (recoveryStat.isSymbolicLink() || !recoveryStat.isDirectory()) {
        fail('EXPERIENCE_LOCK_UNSAFE', '操作锁恢复门不是普通目录；拒绝继续');
      }
      if (Date.now() - started >= waitMs) {
        fail('EXPERIENCE_LOCK_BUSY', '另一个进程正在恢复操作锁；等待超时，未执行本次操作。');
      }
      await sleep(pollMs);
      continue;
    }
    try {
      mkdirSync(lockDir);
      try {
        writeFileSync(join(lockDir, 'owner.json'), JSON.stringify(owner, null, 2), { flag: 'wx' });
      } catch (error) {
        // 新建锁目录属于当前进程；仅在目录仍为空时撤销，绝不递归删除。
        try { rmdirSync(lockDir); } catch {}
        throw error;
      }
      let released = false;
      return {
        token,
        release() {
          if (released) return;
          const record = readOperationLock(lockDir);
          if (!record?.owner || record.owner.token !== token ||
              record.owner.pid !== process.pid || record.owner.processStartToken !== owner.processStartToken) {
            fail('EXPERIENCE_LOCK_OWNERSHIP_LOST', '操作锁所有权已变化；拒绝删除锁目录');
          }
          const entries = readdirSync(lockDir);
          if (entries.length !== 1 || entries[0] !== 'owner.json') {
            fail('EXPERIENCE_LOCK_RELEASE_UNSAFE', '操作锁目录包含未知内容；拒绝释放');
          }
          unlinkSync(join(lockDir, 'owner.json'));
          rmdirSync(lockDir);
          released = true;
        },
      };
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
    }
    const record = readOperationLock(lockDir);
    if (record?.owner) {
      const alive = processIsAlive(record.owner.pid);
      if (alive === null) fail('EXPERIENCE_LOCK_IDENTITY_UNAVAILABLE', '无法确认锁所有者进程状态；拒绝自动回收');
      let stale = alive === false;
      if (alive) {
        const currentStartToken = processStartToken(record.owner.pid);
        if (!currentStartToken) fail('EXPERIENCE_LOCK_IDENTITY_UNAVAILABLE', '无法核对锁所有者的进程启动身份；拒绝自动回收');
        stale = currentStartToken !== record.owner.processStartToken;
      }
      if (stale) {
        reclaimStaleOperationLock(lockDir, record.owner, recoveryDir);
        continue;
      }
    }
    if (Date.now() - started >= waitMs) {
      fail('EXPERIENCE_LOCK_BUSY', record?.incomplete
        ? '发现未写完所有者记录的遗留操作锁。为避免误删仍在初始化的锁，已停止；需人工核查后处理。'
        : '另一个体验环境操作仍在进行；等待超时，未执行本次操作。');
    }
    await sleep(pollMs);
  }
}
async function withOperationLock(home, operation, action) {
  const lock = await acquireOperationLock(home, operation);
  try { return await action(); }
  finally { lock.release(); }
}

function canonical(p) {
  const s = resolve(p).replaceAll('\\', '/');
  return process.platform === 'win32' ? s.toLowerCase() : s;
}
export function isInside(parent, child) {
  const rel = relative(canonical(parent), canonical(child));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}
function defaultHome(env = process.env) {
  const base = env.LOCALAPPDATA || env.USERPROFILE || homedir();
  return resolve(env.TIKU_EXPERIENCE_HOME || join(base, 'TikuPwaExperience'));
}
export function validateExperienceHome(home, appRoot = APP_ROOT) {
  const target = resolve(home), app = realpathSync(resolve(appRoot));
  if (target === resolve(target, '..') || isInside(app, target) || isInside(target, app)) {
    fail('EXPERIENCE_HOME_OVERLAP', '体验目录必须与当前代码目录完全分离；拒绝在项目目录内创建体验环境');
  }
  let cursor = target;
  while (true) {
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) fail('EXPERIENCE_HOME_LINK', '体验目录路径经过符号链接或目录联接；拒绝继续');
    const parent = dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  let existing = target;
  while (!existsSync(existing)) existing = dirname(existing);
  const resolvedTarget = resolve(realpathSync(existing), relative(existing, target));
  if (isInside(app, resolvedTarget) || isInside(resolvedTarget, app)) {
    fail('EXPERIENCE_HOME_OVERLAP', '体验目录解析后与代码目录重叠；拒绝继续');
  }
  return target;
}
function ensurePlainDirectory(path) {
  if (existsSync(path)) {
    const s = lstatSync(path);
    if (s.isSymbolicLink() || !s.isDirectory()) fail('EXPERIENCE_PATH_UNSAFE', '体验路径不是普通目录：' + path);
  } else mkdirSync(path, { recursive: true });
}
const HOME_MARKER = '.tiku-experience-manager.json';
const HOME_PRODUCT = 'tiku-pwa-isolated-experience';
export function initializeExperienceHome(home) {
  ensurePlainDirectory(home);
  const marker = join(home, HOME_MARKER);
  if (existsSync(marker)) {
    assertOwnedExperienceHome(home);
    return;
  }
  const entries = readdirSync(home);
  if (entries.length) fail('EXPERIENCE_HOME_NOT_EMPTY', '指定体验目录已存在其他文件且没有本管理器标记；为防止误用或覆盖已有数据，拒绝继续：' + home);
  writeFileSync(marker, JSON.stringify({ product: HOME_PRODUCT, schemaVersion: 1, createdAt: new Date().toISOString() }, null, 2), { flag: 'wx' });
}
export function assertOwnedExperienceHome(home) {
  const marker = join(home, HOME_MARKER);
  if (!existsSync(marker) || lstatSync(marker).isSymbolicLink() || !lstatSync(marker).isFile()) {
    fail('EXPERIENCE_HOME_NOT_OWNED', '体验目录缺少有效的本管理器所有权标记；拒绝读取、启动或停止其中的内容');
  }
  let value;
  try { value = JSON.parse(readFileSync(marker, 'utf8')); }
  catch { fail('EXPERIENCE_HOME_MARKER_INVALID', '体验目录所有权标记无法解析；拒绝继续'); }
  if (value?.product !== HOME_PRODUCT || value?.schemaVersion !== 1) {
    fail('EXPERIENCE_HOME_MARKER_INVALID', '体验目录所有权标记不匹配；拒绝继续');
  }
}
function run(command, args, cwd, env = safeChildEnv({})) {
  const r = spawnSync(command, args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.error || r.status !== 0) {
    const detail = String(r.stderr || r.stdout || r.error?.message || '未知错误').slice(-4000);
    fail('EXPERIENCE_COMMAND_FAILED', command + ' 执行失败（退出码 ' + r.status + '）：' + detail);
  }
  return String(r.stdout || '').trim();
}
export function cleanupOwnedTemporaryPath(target, releasesDir) {
  const root = resolve(releasesDir);
  const path = resolve(target);
  const name = path.slice(path.lastIndexOf(sep) + 1);
  const allowed = /^\.staging-\d+-[0-9a-f-]{36}$/i.test(name) ||
    /^\.archive-\d+-[0-9a-f-]{36}\.tar\.gz$/i.test(name);
  if (dirname(path) !== root || !allowed || !existsSync(root) ||
      lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) {
    fail('EXPERIENCE_TEMP_CLEANUP_UNSAFE', '临时文件清理目标不属于本管理器本轮生成的 releases 直接子项；拒绝删除：' + path);
  }
  function removeEntry(entry) {
    const stat = lstatSync(entry);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      unlinkSync(entry);
      return;
    }
    for (const child of readdirSync(entry)) removeEntry(join(entry, child));
    rmdirSync(entry);
  }
  if (existsSync(path)) removeEntry(path);
}

function findWindowsGnuTar() {
  const candidates = [];
  if (process.platform === 'win32') {
    try {
      const gitPaths = spawnSync('where.exe', ['git'], { encoding: 'utf8', windowsHide: true }).stdout || '';
      for (const gitPath of gitPaths.split(/\r?\n/).map((v) => v.trim()).filter(Boolean)) {
        candidates.push(resolve(dirname(gitPath), '..', 'usr', 'bin', 'tar.exe'));
        candidates.push(resolve(dirname(gitPath), '..', '..', 'usr', 'bin', 'tar.exe'));
      }
    } catch {}
    candidates.push(resolve(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'usr', 'bin', 'tar.exe'));
  }
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const version = spawnSync(candidate, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (version.status === 0 && /GNU tar/i.test(String(version.stdout || ''))) return candidate;
  }
  return null;
}

function extractSourceArchive(archive, staging) {
  if (process.platform === 'win32') {
    const gnuTar = findWindowsGnuTar();
    if (!gnuTar) fail('EXPERIENCE_GNU_TAR_REQUIRED', 'Windows 下未找到 Git for Windows 自带的 GNU tar；为避免中文文件名损坏，拒绝使用系统 bsdtar 解压');
    run(gnuTar, ['--force-local', '-xzf', toGnuTarPath(archive), '-C', toGnuTarPath(staging), '--strip-components=1'], staging, archiveExtractionEnv(gnuTar));
  } else {
    run('tar', ['-xzf', archive, '-C', staging, '--strip-components=1']);
  }
}

function writeJsonAtomic(file, value) {
  const temp = file + '.' + process.pid + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(value, null, 2), { flag: 'wx' });
  renameSync(temp, file);
}
export function seedExperienceData(dataDir) {
  ensurePlainDirectory(dataDir);
  for (const name of ['files', 'backups', 'pglite']) ensurePlainDirectory(join(dataDir, name));
  const stateFile = join(dataDir, 'state.json'), dbFile = join(dataDir, 'state.db'), kekFile = join(dataDir, '.ai-kek');
  const empty = {
    users: [], classes: [], members: [], questions: [], assignments: [], submissions: [],
    attempts: [], changes: [], presence: [], files: [], backups: [], settings: [], audit: [],
    seq: 0, sessions: [],
  };
  const stateStat = lstatOrNull(stateFile), dbStat = lstatOrNull(dbFile);
  if (Boolean(stateStat) !== Boolean(dbStat)) fail('EXPERIENCE_STORE_INCOMPLETE', '体验 JSON 状态与 SQLite 数据库只存在其中一个；为避免自动补空文件覆盖数据，拒绝启动');
  if (stateStat && (stateStat.isSymbolicLink() || !stateStat.isFile())) fail('EXPERIENCE_STATE_UNSAFE', '体验 state.json 不是普通文件');
  if (dbStat && (dbStat.isSymbolicLink() || !dbStat.isFile())) fail('EXPERIENCE_DB_UNSAFE', '体验数据库不是普通文件');
  if (!stateStat) writeFileSync(stateFile, JSON.stringify(empty, null, 2), { flag: 'wx' });
  if (!dbStat) {
    const db = new DatabaseSync(dbFile);
    try {
      db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id=1), json TEXT NOT NULL)');
      db.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(readFileSync(stateFile, 'utf8'));
    } finally { db.close(); }
  } else {
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rows = db.prepare('PRAGMA quick_check').all();
      if (rows.length !== 1 || rows[0].quick_check !== 'ok') fail('EXPERIENCE_DB_INVALID', '体验数据库完整性检查失败');
      const row = db.prepare('SELECT json FROM state WHERE id=1').get();
      if (!row?.json) fail('EXPERIENCE_DB_INVALID', '体验数据库缺少状态记录');
      let dbState, fileState;
      try {
        dbState = JSON.parse(String(row.json));
        fileState = JSON.parse(readFileSync(stateFile, 'utf8'));
      } catch { fail('EXPERIENCE_STATE_INVALID', '体验 SQLite/JSON 状态无法解析；拒绝启动以保护体验数据'); }
      const canonical = (value) => {
        if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
        if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
        return JSON.stringify(value);
      };
      if (!dbState || typeof dbState !== 'object' || Array.isArray(dbState) ||
          !fileState || typeof fileState !== 'object' || Array.isArray(fileState) ||
          canonical(dbState) !== canonical(fileState)) {
        fail('EXPERIENCE_STATE_MISMATCH', '体验 SQLite 主状态与 JSON 快照不一致；拒绝启动，不自动选择或覆盖任何一份数据');
      }
    } finally { db.close(); }
  }
  const aiSetupFile = join(dataDir, 'ai-setup.json');
  const kekStat = lstatOrNull(kekFile), aiSetupStat = lstatOrNull(aiSetupFile);
  if (!kekStat && aiSetupStat) fail('EXPERIENCE_KEY_MISSING', '体验环境已有 AI 配置但独立密钥缺失；拒绝生成新密钥以免旧配置无法解密');
  if (aiSetupStat && (aiSetupStat.isSymbolicLink() || !aiSetupStat.isFile())) fail('EXPERIENCE_AI_SETUP_UNSAFE', '体验 AI 配置不是普通文件');
  if (!kekStat) writeFileSync(kekFile, randomBytes(32).toString('base64'), { flag: 'wx', mode: 0o600 });
  else {
    if (kekStat.isSymbolicLink() || !kekStat.isFile()) fail('EXPERIENCE_KEY_UNSAFE', '体验 AI 密钥文件不是普通文件');
    const keyBytes = Buffer.from(readFileSync(kekFile, 'utf8').trim(), 'base64');
    if (keyBytes.length !== 32) fail('EXPERIENCE_KEY_INVALID', '体验 AI 密钥文件格式无效；拒绝让服务端自动生成替代密钥');
  }
  return { dataDir, stateFile, dbFile, pgliteDir: join(dataDir, 'pglite') };
}
export function safeChildEnv(extra = {}) {
  const env = {};
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'APPDATA', 'HOME', 'XDG_CONFIG_HOME', 'ComSpec']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  Object.assign(env, extra);
  return env;
}

export function archiveExtractionEnv(gnuTarPath, inheritedPath = process.env.PATH || process.env.Path || '') {
  const env = safeChildEnv({});
  for (const key of Object.keys(env)) if (key.toLowerCase() === 'path') delete env[key];
  env.Path = [dirname(gnuTarPath), inheritedPath].filter(Boolean).join(';');
  return env;
}

export function toGnuTarPath(value) {
  return String(value).replace(/\\/g, '/');
}
function assertPort(port, label) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) fail('EXPERIENCE_PORT_INVALID', label + ' 端口无效');
}
async function assertPortFree(port, label) {
  const net = await import('node:net');
  await new Promise((ok, bad) => {
    const s = net.createServer();
    s.once('error', (e) => bad(e.code === 'EADDRINUSE' ? new Error(label + ' 端口 ' + port + ' 已被占用；不会连接或终止未知进程。') : e));
    s.listen(port, '127.0.0.1', () => s.close((e) => e ? bad(e) : ok()));
  });
}
function paths(home) {
  return { releases: join(home, 'releases'), data: join(home, 'data'), logs: join(home, 'logs'), active: join(home, 'active.json'), previous: join(home, 'previous.json'), runtime: join(home, 'runtime.json') };
}
async function prepareExperienceUnlocked({ home = defaultHome(), appRoot = APP_ROOT, branch = RELEASE_BRANCH } = {}) {
  home = validateExperienceHome(home, appRoot);
  initializeExperienceHome(home);
  const p = paths(home);
  for (const d of [p.releases, p.logs, p.data]) ensurePlainDirectory(d);
  const data = seedExperienceData(p.data);
  const staging = join(p.releases, '.staging-' + process.pid + '-' + randomUUID());
  const archive = join(p.releases, '.archive-' + process.pid + '-' + randomUUID() + '.tar.gz');
  let moved = false;
  let sha = '';
  let sourceMethod = 'git-clone';
  try {
    try { run('gh', ['auth', 'status']); }
    catch { fail('GITHUB_AUTH_REQUIRED', '该 GitHub 仓库是私有仓库。本机 GitHub CLI 尚未完成登录，或登录无权访问仓库；请先完成 gh auth login，再重新运行。没有改动现有项目或数据。'); }
    try {
      run('gh', ['repo', 'clone', 'suanxueyaoshi/tiku-pwa', staging, '--', '--depth', '1', '--branch', branch]);
      sha = run('git', ['rev-parse', 'HEAD'], staging);
    } catch (cloneError) {
      // github.com 的 Git 传输不可达时，使用同一 GitHub CLI 登录态经 api.github.com
      // 获取分支当前 SHA，再按不可变 SHA 下载归档；不使用未验证的分支浮动内容。
      cleanupOwnedTemporaryPath(staging, p.releases);
      ensurePlainDirectory(staging);
      const encodedBranch = encodeURIComponent(branch);
      sha = run('gh', ['api', 'repos/suanxueyaoshi/tiku-pwa/commits/' + encodedBranch, '--jq', '.sha']);
      if (!/^[0-9a-f]{40}$/i.test(sha)) fail('EXPERIENCE_SHA_INVALID', 'GitHub API 返回的代码版本 SHA 无效');
      const archiveResult = spawnSync('gh', ['api', 'repos/suanxueyaoshi/tiku-pwa/tarball/' + sha], {
        env: safeChildEnv({}), encoding: 'buffer', windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 100 * 1024 * 1024,
      });
      if (archiveResult.error || archiveResult.status !== 0) {
        const detail = String(archiveResult.stderr || archiveResult.error?.message || '未知错误').slice(-4000);
        fail('EXPERIENCE_ARCHIVE_DOWNLOAD_FAILED', 'GitHub API 源码归档下载失败（退出码 ' + archiveResult.status + '）：' + detail);
      }
      const archiveBytes = archiveResult.stdout;
      if (!Buffer.isBuffer(archiveBytes) || archiveBytes.length < 1024 ||
          archiveBytes[0] !== 0x1f || archiveBytes[1] !== 0x8b) {
        fail('EXPERIENCE_ARCHIVE_INVALID', 'GitHub API 返回的源码归档为空、过小或不是有效 gzip 数据；拒绝解压');
      }
      writeFileSync(archive, archiveBytes, { flag: 'wx' });
      extractSourceArchive(archive, staging);
      cleanupOwnedTemporaryPath(archive, p.releases);
      sourceMethod = 'github-api-tarball';
      if (!existsSync(join(staging, 'server', 'src', 'app.js'))) {
        fail('EXPERIENCE_ARCHIVE_INVALID', 'GitHub API 源码归档缺少应用入口；拒绝安装');
      }
      console.log('Git 克隆不可用，已通过 GitHub API 按固定提交 SHA 获取源码归档：' + sha);
    }
    if (!/^[0-9a-f]{40}$/i.test(sha)) fail('EXPERIENCE_SHA_INVALID', '下载的代码版本 SHA 无效');
    if (!existsSync(join(staging, 'server', 'package-lock.json'))) fail('EXPERIENCE_LOCK_MISSING', '下载版本缺少 server/package-lock.json；拒绝无锁安装');
    if (process.platform === 'win32') {
      run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd ci --no-audit --no-fund'], join(staging, 'server'));
    } else {
      run('npm', ['ci', '--no-audit', '--no-fund'], join(staging, 'server'));
    }
    const release = join(p.releases, sha);
    if (existsSync(release)) cleanupOwnedTemporaryPath(staging, p.releases);
    else { renameSync(staging, release); moved = true; }
    if (existsSync(p.active)) {
      if (lstatSync(p.active).isSymbolicLink() || !lstatSync(p.active).isFile()) fail('EXPERIENCE_ACTIVE_UNSAFE', '当前版本记录不是普通文件；拒绝更新');
      writeJsonAtomic(p.previous, JSON.parse(readFileSync(p.active, 'utf8')));
    }
    writeJsonAtomic(p.active, { sha, branch, releaseDir: release, activatedAt: new Date().toISOString() });
    return { home, sha, releaseDir: release, dataDir: data.dataDir, updated: true, sourceMethod };
  } catch (e) {
    if (!moved) cleanupOwnedTemporaryPath(staging, p.releases);
    cleanupOwnedTemporaryPath(archive, p.releases);
    throw e;
  }
}
export function verifyOwnedServiceProcess(pid, port, scriptPath) {
  if (!Number.isInteger(pid) || pid < 1 || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const expectedScript = resolve(scriptPath);
  if (process.platform === 'win32') {
    const encodedScript = Buffer.from(expectedScript, 'utf8').toString('base64');
    const probe = [
      "$ErrorActionPreference='Stop'",
      `$targetPid=${pid}`,
      `$targetPort=${port}`,
      `$expectedScript=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodedScript}'))`,
      "$proc=Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $targetPid)",
      "if ($null -eq $proc) { exit 2 }",
      "$nodeMatch=[IO.Path]::GetFileName([string]$proc.ExecutablePath) -ieq 'node.exe'",
      "$scriptMatch=([string]$proc.CommandLine).IndexOf($expectedScript,[StringComparison]::OrdinalIgnoreCase) -ge 0",
      "$listeners=@(Get-NetTCPConnection -State Listen -LocalAddress '127.0.0.1' -LocalPort $targetPort -ErrorAction Stop | ForEach-Object { [int]$_.OwningProcess } | Select-Object -Unique)",
      "$ownsPort=$listeners -contains $targetPid",
      "[pscustomobject]@{ valid=($nodeMatch -and $scriptMatch -and $ownsPort) } | ConvertTo-Json -Compress"
    ].join('; ');
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', probe], {
      encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    if (result.error || result.status !== 0) return false;
    try { return JSON.parse(String(result.stdout || '').trim()).valid === true; }
    catch { return false; }
  }
  let commandLine = '';
  const procCmdline = '/proc/' + pid + '/cmdline';
  if (existsSync(procCmdline)) {
    try { commandLine = readFileSync(procCmdline).toString('utf8').split(String.fromCharCode(0)).join(' '); }
    catch { return false; }
  } else {
    const processInfo = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
    if (processInfo.status !== 0) return false;
    commandLine = String(processInfo.stdout || '');
  }
  if (!commandLine.includes(expectedScript)) return false;
  const listener = spawnSync('lsof', ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:LISTEN', '-t'], { encoding: 'utf8' });
  return listener.status === 0 && String(listener.stdout || '').trim().split(/\r?\n/).includes(String(pid));
}

async function requestJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(1000) });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function waitFor(url, instanceId, owned, label) {
  const until = Date.now() + 20000;
  while (Date.now() < until) {
    if (owned.spawnError || owned.child.exitCode !== null || owned.child.signalCode) {
      fail('EXPERIENCE_CHILD_EXITED', label + ' 进程提前退出：' + (owned.spawnError?.message || owned.child.exitCode || owned.child.signalCode));
    }
    try { if ((await requestJson(url))?.instanceId === instanceId) return; } catch {}
    await sleep(250);
  }
  fail('EXPERIENCE_HEALTH_FAILED', label + ' 未通过本次启动实例身份检查');
}
function startChild(script, cwd, env, logFile) {
  const logStat = lstatOrNull(logFile);
  if (logStat && (logStat.isSymbolicLink() || !logStat.isFile())) {
    fail('EXPERIENCE_LOG_UNSAFE', '体验日志不是普通文件；拒绝写入：' + logFile);
  }
  const fd = openSync(logFile, 'a');
  try {
    const child = spawn(process.execPath, [script], { cwd, env, detached: true, windowsHide: true, stdio: ['ignore', fd, fd] });
    const owned = { child, spawnError: null };
    child.once('error', (e) => { owned.spawnError = e; });
    child.unref();
    return owned;
  } finally { closeSync(fd); }
}
function killOwned(owned) {
  if (!owned?.child || !Number.isInteger(owned.child.pid) || owned.child.exitCode !== null || owned.child.signalCode) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(owned.child.pid), '/T', '/F'], { windowsHide: true });
    else owned.child.kill('SIGTERM');
  } catch {}
}
async function rollbackExperienceUnlocked({ home = defaultHome() } = {}) {
  home = validateExperienceHome(home, APP_ROOT);
  assertOwnedExperienceHome(home);
  const p = paths(home);
  if (!existsSync(p.releases) || lstatSync(p.releases).isSymbolicLink() || !lstatSync(p.releases).isDirectory()) {
    fail('EXPERIENCE_RELEASES_UNSAFE', '上一版本目录缺失或不安全；无法安全回滚');
  }
  for (const file of [p.active, p.previous]) {
    if (!existsSync(file) || lstatSync(file).isSymbolicLink() || !lstatSync(file).isFile()) {
      fail('EXPERIENCE_ROLLBACK_UNAVAILABLE', '缺少安全的当前/上一版本记录；无法回滚');
    }
  }
  const current = JSON.parse(readFileSync(p.active, 'utf8'));
  const previous = JSON.parse(readFileSync(p.previous, 'utf8'));
  const target = resolve(previous.releaseDir);
  if (!isInside(p.releases, target) || !existsSync(join(target, 'server', 'src', 'app.js')) ||
      lstatSync(target).isSymbolicLink() || !isInside(realpathSync(p.releases), realpathSync(target))) {
    fail('EXPERIENCE_ROLLBACK_INVALID', '上一版本目录不存在或路径不安全；未切换当前版本');
  }
  writeJsonAtomic(p.previous, current);
  writeJsonAtomic(p.active, { ...previous, activatedAt: new Date().toISOString(), rollback: true });
  return { sha: previous.sha, releaseDir: target, dataDir: p.data };
}
async function startExperienceUnlocked({ home = defaultHome(), apiPort = DEFAULT_API_PORT, webPort = DEFAULT_WEB_PORT, openBrowser = false } = {}) {
  home = validateExperienceHome(home, APP_ROOT);
  assertOwnedExperienceHome(home);
  const p = paths(home);
  const runtimeStat = lstatOrNull(p.runtime);
  if (runtimeStat) {
    if (runtimeStat.isSymbolicLink() || !runtimeStat.isFile()) {
      fail('EXPERIENCE_RUNTIME_UNSAFE', '已有运行记录不是普通文件；拒绝启动第二个体验实例');
    }
    fail('EXPERIENCE_ALREADY_RUNNING', '发现已有体验运行记录。为防止启动第二套服务并覆盖运行记录，请先执行 stop；若上次异常退出，也必须先核验并清理运行记录。');
  }
  for (const dir of [p.releases, p.data, p.logs]) {
    if (!existsSync(dir) || lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) {
      fail('EXPERIENCE_PATH_UNSAFE', '体验目录结构缺失或包含符号链接/非目录路径；拒绝启动');
    }
  }
  if (!existsSync(p.active) || lstatSync(p.active).isSymbolicLink() || !lstatSync(p.active).isFile()) fail('EXPERIENCE_NOT_PREPARED', '体验版本记录不存在或不安全；请先运行 prepare');
  const active = JSON.parse(readFileSync(p.active, 'utf8')), release = resolve(active.releaseDir);
  if (!isInside(p.releases, release) || !existsSync(join(release, 'server', 'src', 'app.js')) ||
      lstatSync(release).isSymbolicLink() || !isInside(realpathSync(p.releases), realpathSync(release))) {
    fail('EXPERIENCE_RELEASE_INVALID', '当前体验版本路径无效；拒绝启动');
  }
  assertPort(apiPort, 'API'); assertPort(webPort, '页面');
  if (apiPort === webPort) fail('EXPERIENCE_PORT_INVALID', '前后端端口不能相同');
  await assertPortFree(apiPort, 'API'); await assertPortFree(webPort, '页面');
  const data = seedExperienceData(p.data), instanceId = randomUUID();
  const shared = {
    DATA_DIR: data.dataDir, STATE_FILE: data.stateFile, DB_FILE: data.dbFile, PGLITE_DIR: data.pgliteDir,
    STORE: 'sqlite', STRICT_STORAGE_PREFLIGHT: '1', HOST: '127.0.0.1',
    NODE_ENV: 'development', AI_LOCAL_OPEN: '0', TIKU_EXPERIENCE_INSTANCE_ID: instanceId,
  };
  const apiEnv = safeChildEnv({ ...shared, PORT: String(apiPort) });
  const webEnv = safeChildEnv({ ...shared, APP_ROOT: release, PORT: String(webPort), IDLE_MIN: '0', AI_BACKEND: 'http://127.0.0.1:' + apiPort });
  let api, web;
  try {
    api = startChild(join(release, 'server', 'src', 'app.js'), release, apiEnv, join(p.logs, 'api.log'));
    web = startChild(join(release, 'tools', 'dev-server.mjs'), release, webEnv, join(p.logs, 'web.log'));
    await waitFor('http://127.0.0.1:' + apiPort + '/health', instanceId, api, 'API');
    await waitFor('http://127.0.0.1:' + webPort + '/__experience-health', instanceId, web, 'PWA 页面');
    writeJsonAtomic(p.runtime, { instanceId, sha: active.sha, apiPid: api.child.pid, webPid: web.child.pid, apiPort, webPort, startedAt: new Date().toISOString() });
  } catch (e) { killOwned(web); killOwned(api); throw e; }
  const url = 'http://127.0.0.1:' + webPort + '/';
  if (openBrowser && process.platform === 'win32') {
    const browser = spawn('cmd', ['/c', 'start', '', url], { detached: true, windowsHide: true, stdio: 'ignore' });
    browser.unref();
  }
  return { url, sha: active.sha, dataDir: data.dataDir, instanceId };
}
async function stopExperienceUnlocked({ home = defaultHome() } = {}) {
  home = validateExperienceHome(home, APP_ROOT);
  assertOwnedExperienceHome(home);
  const p = paths(home);
  if (!existsSync(p.runtime)) return { stopped: false, reason: '没有运行记录' };
  if (lstatSync(p.runtime).isSymbolicLink() || !lstatSync(p.runtime).isFile()) fail('EXPERIENCE_RUNTIME_UNSAFE', '运行记录不是普通文件；未终止任何进程');
  let r;
  try { r = JSON.parse(readFileSync(p.runtime, 'utf8')); }
  catch { fail('EXPERIENCE_RUNTIME_INVALID', '运行记录无法解析；未终止任何进程'); }
  if (!r || typeof r !== 'object' || !/^[0-9a-f-]{36}$/i.test(String(r.instanceId || '')) ||
      !/^[0-9a-f]{40}$/i.test(String(r.sha || '')) ||
      !Number.isInteger(r.apiPort) || r.apiPort < 1 || r.apiPort > 65535 ||
      !Number.isInteger(r.webPort) || r.webPort < 1 || r.webPort > 65535 || r.apiPort === r.webPort ||
      !Number.isInteger(r.apiPid) || r.apiPid < 1 ||
      !Number.isInteger(r.webPid) || r.webPid < 1 || r.apiPid === r.webPid) {
    fail('EXPERIENCE_RUNTIME_INVALID', '运行记录字段无效或两个进程记录冲突；未终止任何进程');
  }
  const release = join(p.releases, r.sha);
  if (!existsSync(release) || lstatSync(release).isSymbolicLink() || !lstatSync(release).isDirectory() ||
      !isInside(realpathSync(p.releases), realpathSync(release))) {
    fail('EXPERIENCE_PROCESS_IDENTITY_MISMATCH', '运行记录对应的代码版本目录无效；未终止任何进程');
  }
  const services = [
    { name: 'API', pid: r.apiPid, port: r.apiPort, url: 'http://127.0.0.1:' + r.apiPort + '/health',
      script: join(release, 'server', 'src', 'app.js'), api: true },
    { name: 'Web', pid: r.webPid, port: r.webPort, url: 'http://127.0.0.1:' + r.webPort + '/__experience-health',
      script: join(release, 'tools', 'dev-server.mjs'), api: false },
  ];
  // A process already stopped by an earlier partial attempt is acceptable only
  // when its port is also free. This permits safe retries without trusting a
  // stale health endpoint or accidentally adopting an unrelated listener.
  for (const service of services) {
    const alive = processIsAlive(service.pid);
    if (alive === null) fail('EXPERIENCE_PROCESS_IDENTITY_MISMATCH', service.name + ' 进程状态无法确认；未终止任何进程');
    if (!alive) {
      await assertPortFree(service.port, service.name);
      continue;
    }
    let health;
    try { health = await requestJson(service.url); } catch { health = null; }
    if (health?.ok !== true || health?.instanceId !== r.instanceId ||
        (service.api && health?.service !== 'tiku-sync')) {
      fail('EXPERIENCE_PROCESS_IDENTITY_MISMATCH', service.name + ' 服务身份与体验记录不一致；为避免误停其他程序，未终止任何进程');
    }
    if (!verifyOwnedServiceProcess(service.pid, service.port, service.script)) {
      fail('EXPERIENCE_PROCESS_IDENTITY_MISMATCH', service.name + ' PID、监听端口与预期服务脚本无法匹配；为避免误停其他程序，未终止任何进程');
    }
  }
  const failures = [];
  for (const service of [services[1], services[0]]) {
    const alive = processIsAlive(service.pid);
    if (alive === false) continue;
    if (alive === null) {
      failures.push(service.pid);
      continue;
    }
    try {
      if (process.platform === 'win32') {
        const result = spawnSync('taskkill', ['/PID', String(service.pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
        if (result.status !== 0 && processIsAlive(service.pid) !== false) failures.push(service.pid);
      } else {
        try { process.kill(service.pid, 'SIGTERM'); }
        catch (error) { if (error?.code !== 'ESRCH') failures.push(service.pid); }
      }
    } catch { if (processIsAlive(service.pid) !== false) failures.push(service.pid); }
  }
  if (failures.length) {
    fail('EXPERIENCE_STOP_FAILED', '以下体验进程尚未确认停止（PID：' + failures.join(', ') + '）；运行记录已保留，可在确认进程退出后安全重试');
  }
  const stopDeadline = Date.now() + 10000;
  while (Date.now() < stopDeadline && services.some((service) => processIsAlive(service.pid) !== false)) {
    await sleep(100);
  }
  for (const service of services) {
    const alive = processIsAlive(service.pid);
    if (alive !== false) {
      fail('EXPERIENCE_STOP_FAILED', '体验进程仍在运行（PID ' + service.pid + '）；运行记录已保留，可安全重试');
    }
    await assertPortFree(service.port, service.name);
  }
  rmSync(p.runtime, { force: true });
  return { stopped: true };
}

export async function prepareExperience(options = {}) {
  const home = validateExperienceHome(options.home || defaultHome(), options.appRoot || APP_ROOT);
  initializeExperienceHome(home);
  return withOperationLock(home, 'prepare/update', () => prepareExperienceUnlocked({ ...options, home }));
}
export async function rollbackExperience(options = {}) {
  const home = validateExperienceHome(options.home || defaultHome(), APP_ROOT);
  assertOwnedExperienceHome(home);
  return withOperationLock(home, 'rollback', () => rollbackExperienceUnlocked({ ...options, home }));
}
export async function startExperience(options = {}) {
  const home = validateExperienceHome(options.home || defaultHome(), APP_ROOT);
  assertOwnedExperienceHome(home);
  return withOperationLock(home, 'start', () => startExperienceUnlocked({ ...options, home }));
}
export async function stopExperience(options = {}) {
  const home = validateExperienceHome(options.home || defaultHome(), APP_ROOT);
  assertOwnedExperienceHome(home);
  return withOperationLock(home, 'stop', () => stopExperienceUnlocked({ ...options, home }));
}

export function parsePrepareBranch(args) {
  const values = args.filter((x) => x.startsWith('--branch='));
  if (values.length > 1) fail('EXPERIENCE_BRANCH_INVALID', '--branch 只能指定一次');
  if (!values.length) return RELEASE_BRANCH;
  const branch = values[0].slice('--branch='.length);
  if (!branch || branch.startsWith('-') || branch.includes('..') || branch.includes('\\\\') ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.endsWith('/') || branch.endsWith('.')) {
    fail('EXPERIENCE_BRANCH_INVALID', '代码分支名称无效；请使用 GitHub 上存在的普通分支名称');
  }
  return branch;
}
function cli() {
  const [command = 'help', ...args] = process.argv.slice(2);
  const h = args.find((x) => x.startsWith('--home='));
  const home = h ? resolve(h.slice(7)) : defaultHome();
  if (command === 'prepare' || command === 'update') {
    const branch = parsePrepareBranch(args);
    return prepareExperience({ home, branch }).then((r) => {
      console.log('独立体验代码已准备完成（未启动服务）。');
      console.log('代码分支：' + branch); console.log('源码获取方式：' + r.sourceMethod);
      console.log('代码版本：' + r.sha); console.log('体验数据：' + r.dataDir); console.log('体验目录：' + r.home);
      console.log('原项目目录、正式数据、账号与 AI 密钥均未复制或修改。');
    });
  }
  if (command === 'rollback') return rollbackExperience({ home }).then((r) => {
    console.log('代码版本已切回：' + r.sha);
    console.log('体验数据未改动；请先 stop，再 start 以启动回滚版本。');
  });
  if (command === 'start') return startExperience({ home, openBrowser: args.includes('--open') }).then((r) => {
    console.log('提库 PWA 独立体验环境已启动。'); console.log('访问地址：' + r.url);
    console.log('代码版本：' + r.sha); console.log('体验数据：' + r.dataDir);
    console.log('体验数据与代码版本分离；更新代码不会重建体验数据库。');
  });
  if (command === 'stop') return stopExperience({ home }).then((r) => console.log(r.stopped ? '体验服务已停止。' : r.reason));
  console.log('用法：node tools/experience-manager.mjs prepare|update [--branch=分支名] [--home=绝对路径]');
  console.log('      node tools/experience-manager.mjs start [--open] [--home=绝对路径]');
  console.log('      node tools/experience-manager.mjs stop [--home=绝对路径]');
  console.log('      node tools/experience-manager.mjs rollback [--home=绝对路径]');
}
const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) cli().catch((e) => { console.error('体验环境操作失败：' + (e.code || 'FAILED') + '：' + e.message); process.exitCode = 1; });
