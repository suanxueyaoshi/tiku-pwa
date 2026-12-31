#!/usr/bin/env node
// 独立的本机数据只读盘点器。不得导入服务端模块或打开 PGlite 原目录。
import {
  createReadStream, lstatSync, readdirSync, realpathSync, openSync, fstatSync, closeSync, constants as fsConstants,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const SECRET_NAMES = new Set(['ai-setup.json', '.ai-kek', '.key-history.jsonl', 'ai-usage.jsonl']);

function inside(root, target) {
  const rel = relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}
function normalizedKey(value) {
  const normalized = resolve(value).normalize('NFC').replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? normalized.toLocaleLowerCase('en-US') : normalized;
}
function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
function safePath(root, file, { finalType = 'file', allowMissingFinal = false } = {}) {
  const target = resolve(file);
  if (!inside(root, target)) return { status: 'outside' };
  const rel = relative(root, target);
  let cursor = root;
  const parts = rel.split(/[\\\\/]+/).filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    cursor = join(cursor, parts[i]);
    const st = safeStat(cursor);
    if (!st) return allowMissingFinal && i === parts.length - 1 ? { status: 'missing', path: target } : { status: 'missing' };
    if (st.isSymbolicLink()) return { status: 'symlink' };
    const isFinal = i === parts.length - 1;
    if (!isFinal && !st.isDirectory()) return { status: 'invalid-parent' };
    if (isFinal && finalType === 'file' && !st.isFile()) return { status: st.isDirectory() ? 'directory' : 'invalid' };
    if (isFinal && finalType === 'directory' && !st.isDirectory()) return { status: 'not-directory' };
    try {
      const actual = realpathSync(cursor);
      if (!inside(root, actual)) return { status: 'outside' };
    } catch { return { status: 'unstable' }; }
  }
  const finalStat = safeStat(target);
  if (!finalStat) return { status: 'missing' };
  if (finalType === 'file' && !finalStat.isFile()) return { status: finalStat.isDirectory() ? 'directory' : 'invalid' };
  if (finalType === 'directory' && !finalStat.isDirectory()) return { status: 'not-directory' };
  return { status: 'present', path: target, stat: finalStat };
}
function openVerifiedReadOnly(root, file) {
  const before = safePath(root, file);
  if (before.status !== 'present') throw new Error('unsafe-path-' + before.status);
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0);
  const fd = openSync(file, flags);
  try {
    const opened = fstatSync(fd);
    const current = safePath(root, file);
    if (current.status !== 'present' || opened.dev !== current.stat.dev || opened.ino !== current.stat.ino || !opened.isFile()) {
      throw new Error('path-changed-during-open');
    }
    return fd;
  } catch (error) { closeSync(fd); throw error; }
}
function hashFile(file, root) {
  const hash = createHash('sha256');
  let fd;
  try { fd = openVerifiedReadOnly(root, file); } catch (error) { return Promise.reject(error); }
  return new Promise((resolveHash, reject) => {
    const stream = createReadStream(null, { fd, autoClose: true });
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolveHash(hash.digest('hex')));
  });
}
function readVerifiedText(root, file) {
  const fd = openVerifiedReadOnly(root, file);
  try { return (awaitlessReadFile)(fd, 'utf8'); } finally { closeSync(fd); }
}
async function jsonlLines(file, root) {
  let count = 0;
  const fd = openVerifiedReadOnly(root, file);
  const input = createReadStream(null, { fd, autoClose: true, encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) if (line.trim()) count++;
  return count;
}
function safeStat(file) {
  try { return lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }
}
async function walk(root, dir = root, files = []) {
  const dirCheck = safePath(root, dir, { finalType: 'directory' });
  if (dirCheck.status !== 'present') { files.push({ path: relative(root, dir), type: 'unsafe-directory', status: dirCheck.status }); return files; }
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a,b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const file = join(dir, entry.name);
    const rel = relative(root, file).split(sep).join('/');
    const st = safeStat(file);
    if (!st) { files.push({ path: rel, type: 'missing-during-scan', status: 'unstable' }); continue; }
    if (st.isSymbolicLink()) {
      files.push({ path: rel, type: 'symlink', size: st.size, status: 'not-followed' });
    } else if (st.isDirectory()) {
      files.push({ path: rel, type: 'directory', status: 'listed' });
      await walk(root, file, files);
    } else if (st.isFile()) {
      const record = { path: rel, type: 'file', size: st.size, status: 'hashed' };
      try { record.sha256 = await hashFile(file, root); }
      catch { record.status = 'unreadable'; }
      files.push(record);
    } else {
      files.push({ path: rel, type: 'other', size: st.size, status: 'not-read' });
    }
  }
  return files;
}
function fingerprint(files) {
  return sha256(Buffer.from(canonical(files.map(({path,type,size,sha256,status}) => ({path,type,size,sha256,status})))));
}
function resolveReference(root, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { status: 'invalid' };
  const value = raw.trim();
  const target = isAbsolute(value) ? resolve(value) : resolve(root, value);
  const checked = safePath(root, target);
  if (checked.status !== 'present') return { status: checked.status };
  return { status: 'present', path: target, size: checked.stat.size };
}
async function inspectReferences(root, state) {
  const result = {};
  for (const [kind, rows, key] of [
    ['attachments', Array.isArray(state?.files) ? state.files : [], 'storageKey'],
    ['backups', Array.isArray(state?.backups) ? state.backups : [], 'file'],
  ]) {
    const counts = { total: rows.length, present: 0, missing: 0, outside: 0, duplicate: 0, symlink: 0, directory: 0, invalid: 0 };
    const seen = new Set();
    for (const row of rows) {
      const raw = row?.[key];
      const resolved = resolveReference(root, raw);
      if (typeof raw === 'string' && raw.trim()) {
        const target = isAbsolute(raw) ? resolve(raw) : resolve(root, raw);
        const dedupe = normalizedKey(target);
        if (seen.has(dedupe)) counts.duplicate++;
        seen.add(dedupe);
      }
      if (Object.hasOwn(counts, resolved.status)) counts[resolved.status]++;
      else counts.invalid++;
    }
    result[kind] = counts;
  }
  return result;
}
function inspectDatabase(root, dbPath, statePath) {
  const result = { mode: 'sqlite', integrity: 'not-checked', schema: 'not-checked', stateRecord: 'not-checked', snapshotMatch: 'not-checked' };
  const dbCheck = safePath(root, dbPath);
  if (dbCheck.status === 'missing') { result.integrity = 'missing'; return result; }
  if (dbCheck.status !== 'present') { result.integrity = 'unsafe-path-' + dbCheck.status; return result; }
  const dbStat = dbCheck.stat;
  // WAL 模式可能需要 SQLite 创建/更新 -shm sidecar；为保证原目录零写入，发现 WAL sidecar 时拒绝打开。
  if (safeStat(dbPath + '-wal') || safeStat(dbPath + '-shm')) { result.integrity = 'wal-sidecar-present-not-opened'; return result; }
  let db;
  try {
    // Node SQLite API 只接受路径而非目录句柄；打开前后均校验路径和文件身份，仍需承认检查/打开间存在极窄 TOCTOU 残余窗口。
    const beforeOpen = safePath(root, dbPath);
    if (beforeOpen.status !== 'present') throw new Error('database-path-changed-before-open');
    db = new DatabaseSync(dbPath, { readOnly: true });
    const afterOpen = safePath(root, dbPath);
    if (afterOpen.status !== 'present' || afterOpen.stat.dev !== beforeOpen.stat.dev || afterOpen.stat.ino !== beforeOpen.stat.ino) throw new Error('database-path-changed-during-open');
    const checks = db.prepare('PRAGMA quick_check').all();
    result.integrity = checks.length === 1 && String(checks[0]?.quick_check).toLowerCase() === 'ok' ? 'ok' : 'failed';
    const columns = db.prepare('PRAGMA table_info(state)').all();
    const names = new Set(columns.map(c => String(c.name)));
    if (!names.has('id') || !names.has('json')) { result.schema = 'invalid'; return result; }
    result.schema = 'valid';
    const row = db.prepare('SELECT json FROM state WHERE id=1').get();
    if (!row) { result.stateRecord = 'missing'; return result; }
    let dbState;
    try { dbState = JSON.parse(String(row.json)); } catch { result.stateRecord = 'invalid-json'; return result; }
    if (!dbState || typeof dbState !== 'object' || Array.isArray(dbState)) { result.stateRecord = 'invalid-shape'; return result; }
    result.stateRecord = 'valid';
    const snapStat = safeStat(statePath);
    if (!snapStat || snapStat.isSymbolicLink() || !snapStat.isFile()) { result.snapshotMatch = 'snapshot-missing-or-unsafe'; return result; }
    let snapshot;
    try {
      // state.json 是唯一允许解析的业务状态文件；报告绝不包含其内容。
      const raw = readVerifiedText(root, statePath);
      snapshot = JSON.parse(raw);
    } catch { result.snapshotMatch = 'invalid'; return result; }
    result.snapshotMatch = canonical(snapshot) === canonical(dbState) ? 'match' : 'mismatch';
  } catch {
    result.integrity = 'unreadable-or-invalid-database';
  } finally {
    try { db?.close(); } catch { /* cleanup */ }
  }
  return result;
}
import { readFileSync as awaitlessReadFile } from 'node:fs';

export async function scanLocalData({ root, store = 'unknown', stateFile, dbFile, pgliteDir } = {}) {
  if (!root || !isAbsolute(root)) throw new Error('必须提供绝对路径 --root');
  if (!['sqlite','pglite','unknown'].includes(store)) throw new Error('--store 只能是 sqlite、pglite 或 unknown');
  const sourceRoot = resolve(root);
  const rootStat = safeStat(sourceRoot);
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw new Error('源目录必须是存在的普通目录，不能是符号链接');
  const realRoot = realpathSync(sourceRoot);
  // Windows 路径大小写不敏感：realpath 可能返回磁盘上的规范大小写，不能直接做字符串比较。
  if (normalizedKey(realRoot) !== normalizedKey(sourceRoot)) throw new Error('源目录路径的祖先包含符号链接；请使用真实物理路径');
  const statePath = resolve(stateFile || join(realRoot, 'state.json'));
  const databasePath = resolve(dbFile || join(realRoot, 'state.db'));
  if (!inside(realRoot, statePath) || !inside(realRoot, databasePath)) throw new Error('状态文件和数据库文件必须位于源目录内');
  const rootAgain = realpathSync(sourceRoot);
  if (normalizedKey(rootAgain) !== normalizedKey(realRoot)) throw new Error('源目录在检查期间发生变化');
  const filesBefore = await walk(realRoot);
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    sourceRoot: realRoot,
    storeMode: store,
    scanStable: false,
    files: filesBefore,
    database: store === 'sqlite'
      ? inspectDatabase(realRoot, databasePath, statePath)
      : { mode: store, integrity: 'not-inspected', internalInspection: store === 'pglite' ? 'not-performed' : 'not-applicable' },
    references: { attachments: { total: 0, present: 0, missing: 0, outside: 0, duplicate: 0, symlink: 0, directory: 0, invalid: 0 }, backups: { total: 0, present: 0, missing: 0, outside: 0, duplicate: 0, symlink: 0, directory: 0, invalid: 0 } },
    secrets: {},
    warnings: [],
    errors: [],
    migrationReady: false,
  };
  if (store === 'sqlite' && report.database.stateRecord === 'valid') {
    try {
      const state = JSON.parse(readVerifiedText(realRoot, statePath));
      report.references = await inspectReferences(realRoot, state);
    } catch { report.warnings.push('state-snapshot-unavailable-for-reference-check'); }
  } else if (store === 'pglite') {
    report.warnings.push('pglite-database-internal-state-not-inspected');
  } else if (store === 'unknown') {
    report.warnings.push('store-mode-unknown-database-not-opened');
  }
  for (const name of SECRET_NAMES) {
    const file = join(realRoot, name);
    const st = safeStat(file);
    if (!st) { report.secrets[name] = { exists: false }; continue; }
    const checked = safePath(realRoot, file);
    const item = { exists: true, type: st.isSymbolicLink() ? 'symlink' : st.isFile() ? 'file' : st.isDirectory() ? 'directory' : 'other', size: st.size };
    if (st.isFile() && !st.isSymbolicLink()) {
      try {
        if (checked.status !== 'present') throw new Error('unsafe-secret-path-' + checked.status);
        item.sha256 = await hashFile(file, realRoot);
        if (name.endsWith('.jsonl')) item.nonEmptyLineCount = await jsonlLines(file, realRoot);
      } catch { item.status = 'unreadable'; }
    }
    report.secrets[name] = item;
  }
  const setupPresent = report.secrets['ai-setup.json']?.type === 'file';
  const kekPresent = report.secrets['.ai-kek']?.type === 'file';
  report.secrets.aiKeyPair = {
    setupPresent,
    kekPresent,
    paired: setupPresent && kekPresent,
    status: !setupPresent && !kekPresent ? 'not-configured' : setupPresent && kekPresent ? 'paired' : 'incomplete-or-unsafe',
  };
  if (store === 'pglite') {
    if (!pgliteDir || !isAbsolute(pgliteDir)) report.warnings.push('pglite-dir-not-explicitly-configured');
    else {
      const target = resolve(pgliteDir);
      const checked = safePath(realRoot, target, { finalType: 'directory' });
      report.database.pgliteDirectory = checked.status === 'present' ? 'present' : checked.status;
    }
  }
  const filesAfter = await walk(realRoot);
  report.scanStable = fingerprint(filesBefore) === fingerprint(filesAfter);
  if (!report.scanStable) report.warnings.push('source-changed-during-scan');
  if (filesBefore.some(f => f.status === 'unreadable' || f.status === 'unstable')) report.warnings.push('some-files-could-not-be-hashed');
  return report;
}
function parseArgs(argv) {
  const out = {};
  for (let i=0;i<argv.length;i++) {
    const m = argv[i].match(/^--(root|store|state-file|db-file|pglite-dir|report)=(.*)$/);
    if (m) out[({ 'state-file': 'stateFile', 'db-file': 'dbFile', 'pglite-dir': 'pgliteDir' }[m[1]] || m[1])] = m[2];
    else if (argv[i] === '--help' || argv[i] === '-h') out.help = true;
    else throw new Error('不支持的参数：' + argv[i]);
  }
  return out;
}
export async function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log('用法：node tools/local-data-inventory.mjs --root=<绝对路径> [--store=sqlite|pglite|unknown] [--state-file=<绝对路径>] [--db-file=<绝对路径>] [--pglite-dir=<绝对路径>] [--report=<源目录外的绝对路径>]');
    return;
  }
  const report = await scanLocalData(args);
  const output = JSON.stringify(report, null, 2);
  if (args.report) {
    if (!isAbsolute(args.report)) throw new Error('--report 必须是绝对路径');
    const target = resolve(args.report);
    const source = realpathSync(resolve(args.root));
    const parent = realpathSync(dirname(target));
    const actualTarget = resolve(parent, basename(target));
    if (inside(source, actualTarget)) throw new Error('--report 不得写入源数据目录');
    // 输出报告属于显式请求；不会写入源目录。
    const { writeFileSync } = await import('node:fs');
    writeFileSync(target, output + '\n', { flag: 'wx', mode: 0o600 });
  } else console.log(output);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error('只读盘点失败：' + error.message); process.exitCode = 1; });
}
