import { seedDemo } from './fixtures-demo.mjs';
﻿import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as textbook from '../src/modules/textbook/index.js';
import { makeZip } from '../src/modules/compose/zip.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
console.log('\ntextbook 测试\n');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
let id;

await test('电子课本：文件按类型分流（pdf/图片/docx/pptx）', () => {
  assert.equal(textbook.kindOf('a.pdf'), 'pdf');
  assert.equal(textbook.kindOf('b.PNG'), 'image');
  assert.equal(textbook.kindOf('c.docx'), 'docx');
  assert.equal(textbook.kindOf('d.pptx'), 'pptx');
  assert.equal(textbook.kindOf('e.xyz'), 'other');
});

await test('电子课本：能上传、能列、能删', async () => {
  const r = await textbook.addFile({ name: '第一章.png', mime: 'image/png', dataUrl: PNG });
  id = r.id;
  const files = await textbook.list();
  assert.equal(files.length, 1);
  assert.equal(files[0].kind, 'image');
  await textbook.removeFile(id);
  assert.equal((await textbook.list()).length, 0);
});

await test('电子课本：批注能存能取能清', async () => {
  const r = await textbook.addFile({ name: 'x.png', mime: 'image/png', dataUrl: PNG });
  await textbook.saveStrokes(r.id, [{ tool: 'pen', color: '#f00', width: 3, points: [{ x: 1, y: 2 }] }]);
  assert.equal((await textbook.getStrokes(r.id)).length, 1);
  await textbook.clearStrokes(r.id);
  assert.equal((await textbook.getStrokes(r.id)).length, 0);
  await textbook.removeFile(r.id);
});

await test('电子课本：空笔迹不存', async () => {
  const r = await textbook.addFile({ name: 'y.png', mime: 'image/png', dataUrl: PNG });
  await textbook.saveStrokes(r.id, [{ tool: 'pen', points: [] }]);
  assert.equal((await textbook.getStrokes(r.id)).length, 0);
  await textbook.removeFile(r.id);
});

await test('电子课本：空文件拒绝', async () => {
  await assert.rejects(() => textbook.addFile({ name: 'empty.png' }), (e) => e.code === 'E_VALIDATION');
});

await test('电子课本：PPT 能抽出每页文字', async () => {
  const enc = new TextEncoder();
  const slide1 = `<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>第一页标题</a:t></a:r></a:p><a:p><a:r><a:t>要点一</a:t></a:r></a:p></p:sld>`;
  const slide2 = `<?xml version="1.0"?><p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:p><a:r><a:t>第二页</a:t></a:r></a:p></p:sld>`;
  const pptx = makeZip([
    { name: 'ppt/slides/slide1.xml', data: enc.encode(slide1) },
    { name: 'ppt/slides/slide2.xml', data: enc.encode(slide2) },
  ]);
  const b64 = Buffer.from(pptx).toString('base64');
  const slides = await textbook.pptxTextAsync(`data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${b64}`);
  assert.equal(slides.length, 2);
  assert.deepEqual(slides[0].texts, ['第一页标题', '要点一']);
  assert.equal(slides[1].texts[0], '第二页');
});


await test('大文件：60MB Blob 也能存（不再 40MB 限制）', async () => {
  const big = new Blob([new Uint8Array(60 * 1024 * 1024)], { type: 'application/pdf' });
  const r = await textbook.addFile({ name: '大文件.pdf', mime: 'application/pdf', blob: big, size: big.size });
  const f = await textbook.get(r.id);
  assert.equal(f.size, 60 * 1024 * 1024);
  assert.ok(f.blob instanceof Blob);
  assert.equal(f.dataUrl, undefined, '不该再存 dataURL 字符串');
  await textbook.removeFile(r.id);
});

await test('大文件：Blob 字节能取出来给 docx/pptx 解析', async () => {
  const r = await textbook.addFile({ name: 'x.bin', blob: new Blob([new Uint8Array([1, 2, 3])]), size: 3 });
  const out = await textbook.bytesOf(await textbook.get(r.id));
  assert.deepEqual([...out], [1, 2, 3]);
  await textbook.removeFile(r.id);
});console.log(`\n通过 ${passed} 项\n`);
