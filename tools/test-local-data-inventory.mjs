import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, lstatSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { scanLocalData } from './local-data-inventory.mjs';

const temp = mkdtempSync(join(tmpdir(), 'tiku-inventory-'));
let passed = 0;
function hashTree(root) {
  const rows = [];
  function visit(dir) {
    for (const name of readdirSync(dir).sort()) {
      const file = join(dir, name), st = lstatSync(file);
      const rel = file.slice(root.length + 1);
      if (st.isSymbolicLink()) rows.push([rel, 'link']);
      else if (st.isDirectory()) { rows.push([rel, 'dir']); visit(file); }
      else rows.push([rel, createHash('sha256').update(readFileSync(file)).digest('hex')]);
    }
  }
  visit(root);
  return JSON.stringify(rows);
}
function seed(root, state, { snapshot = state, schema = true } = {}) {
  mkdirSync(join(root, 'files'), { recursive: true });
  mkdirSync(join(root, 'backups'), { recursive: true });
  writeFileSync(join(root, 'files', 'a.bin'), 'synthetic attachment');
  writeFileSync(join(root, 'backups', 'b.json'), '{"private":"synthetic backup body"}');
  writeFileSync(join(root, 'state.json'), JSON.stringify(snapshot));
  const db = new DatabaseSync(join(root, 'state.db'));
  if (schema) {
    db.exec('CREATE TABLE state (id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
    db.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(JSON.stringify(state));
  }
  db.close();
}
try {
  const unknown = join(temp, 'unknown'); mkdirSync(unknown);
  writeFileSync(join(unknown, 'state.db'), 'not a database');
  const beforeUnknown = hashTree(unknown);
  const unknownReport = await scanLocalData({ root: unknown });
  assert.equal(unknownReport.storeMode, 'unknown');
  assert.equal(unknownReport.database.integrity, 'not-inspected');
  assert.equal(unknownReport.warnings.includes('store-mode-unknown-database-not-opened'), true);
  assert.equal(hashTree(unknown), beforeUnknown);
  passed++; console.log('  ✓ unknown 模式不打开数据库且源目录不变');

  if (process.platform === 'win32') {
    const caseVariantRoot = unknown.toUpperCase();
    const caseVariantReport = await scanLocalData({ root: caseVariantRoot });
    assert.equal(caseVariantReport.storeMode, 'unknown');
    assert.equal(caseVariantReport.scanStable, true);
    passed++; console.log('  ✓ Windows 目录路径大小写变体仍可识别为同一真实目录');
  }

  const pg = join(temp, 'pglite'); mkdirSync(join(pg, 'pglite'), { recursive: true });
  writeFileSync(join(pg, 'pglite', 'data.bin'), 'synthetic pglite bytes');
  const pgBefore = hashTree(pg);
  const pgReport = await scanLocalData({ root: pg, store: 'pglite', pgliteDir: join(pg, 'pglite') });
  assert.equal(pgReport.database.internalInspection, 'not-performed');
  assert.equal(pgReport.database.pgliteDirectory, 'present');
  assert.equal(hashTree(pg), pgBefore);
  passed++; console.log('  ✓ PGlite 只做文件盘点，不打开数据库');

  const good = join(temp, 'sqlite-good'); mkdirSync(good);
  const state = {
    files: [
      { id: 'f1', storageKey: join(good, 'files', 'a.bin') },
      { id: 'f2', storageKey: join(good, 'files', 'a.bin') },
      { id: 'f3', storageKey: join(good, 'files', 'missing.bin') },
      { id: 'f4', storageKey: join(temp, 'outside.bin') },
      { id: 'f5', storageKey: join(good, 'files') },
    ],
    backups: [{ id: 'b1', file: join(good, 'backups', 'b.json') }],
    questions: [{ stem: 'NEVER-REPORT-QUESTION-BODY' }],
  };
  writeFileSync(join(temp, 'outside.bin'), 'outside');
  seed(good, state);
  writeFileSync(join(good, 'ai-setup.json'), JSON.stringify({ provider: { apiKey: 'SYNTHETIC-SECRET-DO-NOT-LEAK' } }));
  writeFileSync(join(good, '.ai-kek'), 'SYNTHETIC-KEK-DO-NOT-LEAK');
  writeFileSync(join(good, '.key-history.jsonl'), '{"secret":"HISTORY-SECRET"}\n');
  writeFileSync(join(good, 'ai-usage.jsonl'), '{"usage":1}\n');
  const beforeGood = hashTree(good);
  const report = await scanLocalData({ root: good, store: 'sqlite' });
  assert.equal(report.database.integrity, 'ok');
  assert.equal(report.database.schema, 'valid');
  assert.equal(report.database.snapshotMatch, 'match');
  assert.equal(report.references.attachments.present, 2);
  assert.equal(report.references.attachments.duplicate, 1);
  assert.equal(report.references.attachments.missing, 1);
  assert.equal(report.references.attachments.outside, 1);
  assert.equal(report.references.attachments.directory, 1);
  assert.equal(report.references.backups.present, 1);
  assert.equal(report.secrets.aiKeyPair.paired, true);
  const serialized = JSON.stringify(report);
  for (const forbidden of ['SYNTHETIC-SECRET-DO-NOT-LEAK','SYNTHETIC-KEK-DO-NOT-LEAK','HISTORY-SECRET','NEVER-REPORT-QUESTION-BODY','synthetic backup body']) {
    assert.equal(serialized.includes(forbidden), false);
  }
  assert.equal(report.migrationReady, false);
  assert.equal(hashTree(good), beforeGood);
  passed++; console.log('  ✓ SQLite、引用检查、密钥脱敏及源目录前后哈希一致');

  const mismatch = join(temp, 'mismatch'); mkdirSync(mismatch);
  seed(mismatch, { files: [], backups: [] }, { snapshot: { files: [{ storageKey: 'different' }], backups: [] } });
  const mismatchReport = await scanLocalData({ root: mismatch, store: 'sqlite' });
  assert.equal(mismatchReport.database.snapshotMatch, 'mismatch');
  passed++; console.log('  ✓ SQLite 与 JSON 快照不一致可识别');

  const bad = join(temp, 'bad-db'); mkdirSync(bad);
  writeFileSync(join(bad, 'state.json'), '{}');
  writeFileSync(join(bad, 'state.db'), 'broken');
  const badReport = await scanLocalData({ root: bad, store: 'sqlite' });
  assert.equal(badReport.database.integrity, 'unreadable-or-invalid-database');
  passed++; console.log('  ✓ 损坏数据库安全报告，不输出底层异常');

  const wal = join(temp, 'wal-sidecar'); mkdirSync(wal);
  seed(wal, { files: [], backups: [] });
  writeFileSync(join(wal, 'state.db-wal'), 'synthetic wal marker');
  const walBefore = hashTree(wal);
  const walReport = await scanLocalData({ root: wal, store: 'sqlite' });
  assert.equal(walReport.database.integrity, 'wal-sidecar-present-not-opened');
  assert.equal(hashTree(wal), walBefore);
  passed++; console.log('  ✓ WAL sidecar 存在时拒绝打开数据库，源目录不变');

  const wrong = join(temp, 'wrong-schema'); mkdirSync(wrong);
  writeFileSync(join(wrong, 'state.json'), '{}');
  const wrongDb = new DatabaseSync(join(wrong, 'state.db'));
  wrongDb.exec('CREATE TABLE other (id INTEGER)');
  wrongDb.close();
  const wrongReport = await scanLocalData({ root: wrong, store: 'sqlite' });
  assert.equal(wrongReport.database.schema, 'invalid');
  passed++; console.log('  ✓ 错误数据库结构可识别');

  const unpaired = join(temp, 'unpaired'); mkdirSync(unpaired);
  writeFileSync(join(unpaired, 'ai-setup.json'), '{"x":1}');
  const unpairedReport = await scanLocalData({ root: unpaired });
  assert.equal(unpairedReport.secrets.aiKeyPair.paired, false);
  passed++; console.log('  ✓ AI 配置与 KEK 不成对可识别');

  const symlinkRoot = join(temp, 'symlink');
  mkdirSync(symlinkRoot);
  try {
    symlinkSync(join(good, 'files', 'a.bin'), join(symlinkRoot, 'linked.bin'), 'file');
    const symlinkReport = await scanLocalData({ root: symlinkRoot });
    assert.ok(symlinkReport.files.some(x => x.path === 'linked.bin' && x.type === 'symlink'));
    assert.equal(symlinkReport.files.find(x => x.path === 'linked.bin').sha256, undefined);
    passed++; console.log('  ✓ 符号链接仅记录、不跟随');
  } catch (error) {
    if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error;
    console.log('  - 当前系统权限不允许创建符号链接，跳过该项');
  }

  // 父目录符号链接逃逸：DB/state 文件名本身是普通文件，但父目录指向源目录外。
  const ancestorRoot = join(temp, 'ancestor-symlink-root');
  const outsideDir = join(temp, 'outside-target');
  mkdirSync(ancestorRoot); mkdirSync(outsideDir);
  const outsideState = { files: [], backups: [], marker: 'OUTSIDE-STATE-MUST-NOT-BE-READ' };
  writeFileSync(join(outsideDir, 'state.json'), JSON.stringify(outsideState));
  const outsideDb = new DatabaseSync(join(outsideDir, 'state.db'));
  outsideDb.exec('CREATE TABLE state (id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
  outsideDb.prepare('INSERT INTO state(id,json) VALUES(1,?)').run(JSON.stringify(outsideState));
  outsideDb.close();
  try {
    symlinkSync(outsideDir, join(ancestorRoot, 'linked-parent'), 'dir');
    const ancestorBefore = hashTree(outsideDir);
    const ancestorReport = await scanLocalData({
      root: ancestorRoot,
      store: 'sqlite',
      dbFile: join(ancestorRoot, 'linked-parent', 'state.db'),
      stateFile: join(ancestorRoot, 'linked-parent', 'state.json'),
    });
    assert.match(ancestorReport.database.integrity, /^unsafe-path-symlink$/);
    assert.equal(JSON.stringify(ancestorReport).includes('OUTSIDE-STATE-MUST-NOT-BE-READ'), false);
    assert.equal(hashTree(outsideDir), ancestorBefore);
    assert.ok(ancestorReport.files.some(x => x.path === 'linked-parent' && x.type === 'symlink'));
    passed++; console.log('  ✓ DB/state 父目录指向源目录外时拒绝访问');
  } catch (error) {
    if (!['EPERM','EACCES','ENOTSUP'].includes(error.code)) throw error;
    console.log('  - 当前系统权限不允许创建目录符号链接，跳过父目录逃逸项');
  }

  console.log('\n只读数据盘点测试通过 ' + passed + ' 项\n');
} finally {
  rmSync(temp, { recursive: true, force: true });
}
