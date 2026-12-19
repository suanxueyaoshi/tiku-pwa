// 把测试期 state.json / state.db 导出成 PostgreSQL SQL，并用 PGlite 验证可执行。
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PGlite } from '@electric-sql/pglite';

const root = join(import.meta.dirname, '..', '..');
const dataDir = join(root, 'server', 'data');
let state = { users: [], classes: [], members: [], questions: [], changes: [], presence: [], files: [] };
const dbFile = join(dataDir, 'state.db');
if (existsSync(dbFile)) {
  const db = new DatabaseSync(dbFile);
  const row = db.prepare('SELECT json FROM state WHERE id=1').get();
  if (row?.json) state = JSON.parse(row.json);
  db.close();
} else if (existsSync(join(dataDir, 'state.json'))) {
  state = JSON.parse(readFileSync(join(dataDir, 'state.json'), 'utf8'));
}

const q = (v) => v == null ? 'null' : `'${String(v).replaceAll("'", "''")}'`;
const n = (v) => Number(v || 0);
const out = [];
out.push('-- generated from server/data');
for (const u of state.users ?? []) {
  out.push(`insert into users(id,role,name,username,password_hash,created_at,disabled) values (${q(u.id)},${q(u.role)},${q(u.name)},${q(u.username)},${q(u.passwordHash)},${q(u.createdAt ?? new Date().toISOString())},${Boolean(u.disabled)}) on conflict (id) do nothing;`);
}
for (const c of state.classes ?? []) {
  out.push(`insert into classes(id,teacher_id,name,code_hash,code_hint,active,created_at) values (${q(c.id)},${q(c.teacherId)},${q(c.name)},${q(c.code)},null,${c.active !== false},${q(c.createdAt ?? new Date().toISOString())}) on conflict (id) do nothing;`);
}
for (const m of state.members ?? []) {
  out.push(`insert into class_members(class_id,user_id,role,joined_at) values (${q(m.classId)},${q(m.userId)},${q(m.role ?? 'student')},${q(m.joinedAt ?? new Date().toISOString())}) on conflict (class_id,user_id) do nothing;`);
}
for (const x of state.questions ?? []) {
  out.push(`insert into questions(id,owner_id,class_id,subject,rev,updated_at,deleted,payload) values (${q(x.id)},${q(x.ownerId)},${q(x.classId)},${q(x.subject)},${n(x.rev)},${q(x.updatedAt ?? new Date().toISOString())},${Boolean(x.deleted)},${q(JSON.stringify(x.payload ?? {}))}::jsonb) on conflict (id) do nothing;`);
}
for (const x of state.changes ?? []) {
  out.push(`insert into sync_changes(seq,user_id,entity,entity_id,rev,op,payload,created_at) values (${n(x.seq)},${q(x.userId)},${q(x.entity)},${q(x.entityId)},${n(x.rev)},${q(x.op)},${q(JSON.stringify(x.payload ?? {}))}::jsonb,${q(x.createdAt ?? new Date().toISOString())}) on conflict (seq) do nothing;`);
}
for (const x of state.files ?? []) {
  out.push(`insert into files(id,owner_id,class_id,name,size,mime,storage_key,status,created_at) values (${q(x.id)},${q(x.ownerId)},${q(x.classId)},${q(x.name)},${n(x.size)},${q(x.mime)},${q(x.storageKey)},${q(x.status)},${q(x.createdAt ?? new Date().toISOString())}) on conflict (id) do nothing;`);
}
for (const x of state.presence ?? []) {
  out.push(`insert into presence(user_id,device_id,role,last_seen) values (${q(x.userId)},${q(x.deviceId)},${q(x.role)},${q(x.lastSeen ?? new Date().toISOString())}) on conflict (user_id,device_id) do nothing;`);
}
const sql = out.join('\n') + '\n';
mkdirSync(dataDir, { recursive: true });
const outFile = join(dataDir, 'export-pg.sql');
writeFileSync(outFile, sql, 'utf8');
const db = new PGlite();
await db.exec(readFileSync(join(root, 'server', 'schema.sql'), 'utf8'));
await db.exec(sql);
const counts = await db.query("select 'users' as t,count(*)::int as n from users union all select 'questions',count(*)::int from questions union all select 'changes',count(*)::int from sync_changes");
console.log(JSON.stringify({ ok: true, file: outFile, bytes: Buffer.byteLength(sql), counts: counts.rows }, null, 2));
