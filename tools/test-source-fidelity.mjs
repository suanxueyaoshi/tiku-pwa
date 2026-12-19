import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import { saveSourceDoc } from '../src/modules/importer/index.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';

let passed=0;
const test=async(name,fn)=>{try{await fn();passed++;console.log('  ✓ '+name);}catch(e){console.error('  ✗ '+name+'\n    '+e.message);process.exitCode=1;}};
await data.open({adapter:createMemoryAdapter()});
await auth.createUser({role:'teacher',name:'张老师',account:'13800000001',password:'zhang12345'});
await auth.loginTeacher({account:'13800000001',password:'zhang12345'});

await test('原件保存：大文件不设上限，带 sha256/size', async () => {
  const bytes = new Uint8Array(21 * 1024 * 1024); bytes[0]=1; bytes[bytes.length-1]=2;
  const id = await saveSourceDoc('big.pdf', bytes, { kind: 'pdf', maxBytes: 0 });
  assert.ok(id);
  const row = await data.get('sourceDoc', id);
  assert.equal(row.size, bytes.length);
  assert.match(row.sha256, /^[0-9a-f]{64}$/);
});

await test('草稿带 sourceRef，缺原件时 present=false', () => {
  const d = buildDraft({ no:1, stem:'题', type:'fill', sourceDocId:'pdf-1', page:2, bbox:[1,2,3,4] });
  assert.equal(d.sourceRef.sourceDocId, 'pdf-1');
  assert.equal(d.sourceRef.page, 2);
  assert.equal(d.sourceRef.present, true);
  assert.equal(buildDraft({ no:2, stem:'题2', type:'fill' }).sourceRef.present, false);
});

await test('PDF 保存调用不再带 20MB 上限', () => {
  const src = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
  assert.ok(!src.includes('maxBytes: 20 * 1024 * 1024'));
  assert.match(src, /kind: 'pdf', maxBytes: 0/);
});

console.log(`\n通过 ${passed} 项\n`);
