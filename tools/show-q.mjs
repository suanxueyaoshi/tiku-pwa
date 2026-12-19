import { seedDemo } from './fixtures-demo.mjs';
// 看第 N 题：草稿长什么样 + 原文对应位置是什import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import { parseDocx } from '../src/modules/parser/index.js';

const file = process.argv[2];
const n = Number(process.argv[3] ?? 11) - 1;
const bytes = new Uint8Array(readFileSync(file));

const parsed = await parseDocx(bytes);
const lines = parsed.text.split('\n');

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
await importer.importDocx(bytes, { source: 'x', fileName: basename(file) });
const drafts = await proof.list();
const d = drafts[n];

console.log(`\n=== ${n + 1} 题（草稿==`);
console.log('stem:', JSON.stringify(d.stem));
console.log('options:', d.options);
console.log('answer:', JSON.stringify(d.answer));
console.log('lineStart/lineEnd:', d.lineStart, d.lineEnd);

console.log(`\n=== 原文${d.lineStart}~${d.lineEnd} ===`);
for (let i = Math.max(0, (d.lineStart ?? 1) - 1); i < Math.min(lines.length, d.lineEnd ?? 0); i++) {
  console.log(`${i + 1}| ${lines[i]}`);
}

console.log('\n=== 原文里含 "25" 的行（前 10 条）===');
lines.forEach((l, i) => { if (l.includes('25') && i < 60) console.log(`${i + 1}| ${l.slice(0, 100)}`); });

