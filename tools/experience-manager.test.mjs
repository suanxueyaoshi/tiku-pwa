import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isInside, seedExperienceData, validateExperienceHome } from './experience-manager.mjs';

const root = mkdtempSync(join(tmpdir(), 'tiku-experience-manager-'));
try {
  const app = join(root, 'app'), home = join(root, 'experience');
  mkdirSync(app);
  assert.equal(validateExperienceHome(home, app), home);
  assert.throws(() => validateExperienceHome(join(app, 'inside'), app), /必须与当前代码目录完全分离/);
  assert.equal(isInside(home, join(home, 'data')), true);
  assert.equal(isInside(home, join(root, 'other')), false);
  const data = seedExperienceData(join(home, 'data'));
  assert.equal(JSON.parse(readFileSync(data.stateFile, 'utf8')).users.length, 0);
  const db = new DatabaseSync(data.dbFile, { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
    assert.equal(JSON.parse(db.prepare('SELECT json FROM state WHERE id=1').get().json).users.length, 0);
  } finally { db.close(); }
  const changed = JSON.parse(readFileSync(data.stateFile, 'utf8'));
  changed.users.push({ id: 'synthetic-user' });
  writeFileSync(data.stateFile, JSON.stringify(changed));
  seedExperienceData(data.dataDir);
  assert.equal(JSON.parse(readFileSync(data.stateFile, 'utf8')).users[0].id, 'synthetic-user');
  const partial = join(home, 'partial-data');
  mkdirSync(partial);
  writeFileSync(join(partial, 'state.json'), '{"users":[]}');
  assert.throws(() => seedExperienceData(partial), /只存在其中一个/);
  const brokenKeyDir = join(home, 'broken-key-data');
  mkdirSync(brokenKeyDir);
  writeFileSync(join(brokenKeyDir, 'ai-setup.json'), '{}');
  assert.throws(() => seedExperienceData(brokenKeyDir), /独立密钥缺失/);
  const formal = join(root, 'formal-data');
  mkdirSync(formal);
  const marker = join(formal, 'do-not-touch.txt');
  writeFileSync(marker, 'protected');
  seedExperienceData(data.dataDir);
  assert.equal(readFileSync(marker, 'utf8'), 'protected');
  console.log('experience manager synthetic isolation tests: PASS');
} finally { rmSync(root, { recursive: true, force: true }); }
