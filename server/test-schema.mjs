// 用 PGlite（PostgreSQL WASM）验证 schema.sql 能建表
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DATA_DIR } from './src/routes/shared.js';

// routes/ 比 app.js 深一层；ROOT 少一个 .. 会把数据写到 server/server/data。
if (!process.env.DATA_DIR && resolve(DATA_DIR) !== resolve('./data')) {
  throw new Error('DATA_DIR 指向错误：' + DATA_DIR);
}

const db = new PGlite();
await db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
const r = await db.query("select table_name from information_schema.tables where table_schema='public' order by table_name");
const tables = r.rows.map((x) => x.table_name);
const need = ['users', 'classes', 'class_members', 'questions', 'sync_changes', 'files', 'presence', 'backups'];
const missing = need.filter((x) => !tables.includes(x));
if (missing.length) throw new Error('缺表：' + missing.join(','));
console.log(JSON.stringify({ ok: true, tables }, null, 2));
