import { seedDemo } from './fixtures-demo.mjs';
// migrate（备份/恢复）测试：导出 → 校验 → 抹掉 → 恢复，数据要一模一样
// 用法：node tools/test-migrate.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as search from '../src/modules/search/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as klass from '../src/modules/class/index.js';
import * as assignment from '../src/modules/assignment/index.js';
import * as migrate from '../src/modules/migrate/index.js';


let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

console.log('\nmigrate 模块测试\n');

let backup;
const extraBackupRows = {
  template: { id: 'backup-template', title: '备份模板', marker: 'from-backup' },
  practice: { id: 'backup-practice', title: '备份练习', marker: 'from-backup' },
  draft: { id: 'backup-draft', title: '备份草稿', marker: 'from-backup' },
  sourceDoc: { id: 'backup-source', name: '备份原文档', blob: new Blob(['source-attachment-original'], { type: 'text/plain' }), marker: 'from-backup' },
  textbook: { id: 'backup-textbook', name: '备份课本', blob: new Blob(['textbook-attachment-original'], { type: 'application/pdf' }), marker: 'from-backup' },
  paperVersion: { id: 'backup-paper-version', paperId: 'paper-archive-source', version: 1, marker: 'from-backup' },
  boardNote: { id: 'backup-board-note', title: '备份板书', marker: 'from-backup' },
  paperArchive: { id: 'backup-paper-archive', title: '备份整卷', items: [], marker: 'from-backup' },
  settings: { id: 'cart', ids: ['backup-question'], marker: 'from-backup' },
};

await test('准备：建 3 道题 + 1 张卷', async () => {
  for (const s of ['集合运算', '函数单调性', '导数综合']) {
    await bank.save({ type: 'fill', stem: s, difficulty: 'medium', parts: [{ answer: 'A', score: 5 }], subject: 'math' });
  }
  const { rows } = await bank.list({});
  for (const q of rows) await bank.cartAdd(q.id);
  await compose.fromCart({ title: '备份测试卷' });
  assert.equal((await bank.list({})).total, 3);
});

let aid;
await test('准备：布置一份作业（备份要带走作业链路）', async () => {
  const cls = await klass.create({ name: '备份班', grade: '高一' });
  aid = (await assignment.create({ title: '备份作业', paperId: (await compose.list())[0].id, classIds: [cls.id] })).id;
  assert.ok(aid);
});

await test('物理删除题目：仍被试卷或讲义引用时必须拒绝', async () => {
  const q = await bank.save({ type: 'fill', stem: '引用保护测试题', difficulty: 'medium', parts: [{ answer: '1', score: 5 }] });
  const p = await compose.create({ title: '引用保护测试卷', items: [{ questionId: q.id, score: 5 }] });
  await data.remove('question', q.id);
  await assert.rejects(() => data.hardDelete('question', q.id), (e) =>
    e.code === 'E_REFERENCED' && e.references?.some((ref) => ref.table === 'paper' && ref.id === p.id));
  const retained = (await data.list('question', { limit: 1000, includeDeleted: true })).rows.find((row) => row.id === q.id);
  assert.ok(retained?.deleted, '被引用的题目原始记录必须保留在回收站中');
  await data.hardDelete('paper', p.id);
  await data.hardDelete('question', q.id);
  assert.equal(await data.get('question', q.id), null, '解除引用后才允许物理删除');
});

await test('回收站永久删除：题目物理删除时同步清除检索索引', async () => {
  const q = await bank.save({ type: 'fill', stem: '回收站索引清理测试题', difficulty: 'medium', parts: [{ answer: '1', score: 5 }] });
  const before = await data.get('searchDoc', q.id);
  assert.ok(before && !before.deleted, '新题应有有效检索索引');
  // 模拟旧入口直接软删除题目：索引仍存在，永久删除流程必须负责收尾。
  await data.remove('question', q.id);
  const stale = await data.get('searchDoc', q.id);
  assert.ok(stale && !stale.deleted, '测试前置条件：旧索引仍未标记删除');
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const result = await migrate.emptyTrash();
  assert.ok(result.removed >= 1);
  assert.equal(await data.get('question', q.id), null, '题目应被物理删除');
  const after = (await data.list('searchDoc', { limit: 1000, includeDeleted: true })).rows.find((row) => row.id === q.id);
  assert.ok(after?.deleted, '检索索引必须同步标记删除');
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
});

await test('准备：扩展资料表也必须进入备份', async () => {
  for (const [table, row] of Object.entries(extraBackupRows)) await data.put(table, row);
});

await test('导出：返回 zip 字节 + 清单', async () => {
  backup = await migrate.exportBackup({ label: '第一次备份' });
  assert.ok(backup.bytes.length > 1000);
  assert.equal(backup.fileName.endsWith('.zip'), true);
  assert.equal(backup.manifest.counts.question, 3);
  assert.equal(backup.manifest.counts.paper, 1);
  assert.equal(backup.manifest.counts.assignment, 1, '作业要进备份清单');
  for (const table of Object.keys(extraBackupRows)) {
    assert.ok(backup.manifest.counts[table] >= 1, `${table} 必须进入完整备份清单`);
  }
  assert.equal(backup.manifest.attachmentCount, 2, 'Blob 附件必须单独进入 ZIP');
  assert.ok(backup.manifest.attachmentBytes > 0);
  assert.ok(backup.manifest.checksum);
});

await test('包里四个文件都在', async () => {
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const zip = readZip(backup.bytes);
  assert.ok(zip.has('db.json'));
  assert.ok(zip.has('manifest.json'));
  assert.ok(zip.has('查看备份.html'));
  assert.ok(zip.has('说明书.txt'));
  assert.throws(() => readZip(backup.bytes.slice(0, -1)), /完整中央目录结束标记|中央目录/);
  await assert.rejects(() => zip.text('不存在.txt'), /没有这个文件/);
  const html = await zip.text('查看备份.html');
  assert.ok(html.includes('集合运算'), '人看的网页里应有题目');
});

await test('校验：合法包通过，字段齐全', async () => {
  const r = await migrate.validateBackup(backup.bytes);
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.manifest.schemaVersion >= 2, true);
});

await test('ZIP 结构安全：支持合法数据描述符，并拒绝伪造描述符、本地头不一致和重叠条目', async () => {
  const { makeZip } = await import('../src/modules/compose/zip.js');
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const original = makeZip([
    { name: 'a.txt', data: new TextEncoder().encode('alpha') },
    { name: 'b.txt', data: new TextEncoder().encode('bravo') },
  ]);
  assert.deepEqual(await readZip(original).text('a.txt'), 'alpha');

  const eocd = original.byteLength - 22;
  const centralOffset = new DataView(original.buffer, original.byteOffset, original.byteLength).getUint32(eocd + 16, true);
  const badLocalSize = original.slice();
  new DataView(badLocalSize.buffer).setUint32(22, 0xffffffff, true);
  assert.throws(() => readZip(badLocalSize), /本地文件头与中央目录不一致/);

  // 合法的流式 ZIP：本地头不预写 CRC/大小，压缩数据后附带带签名的数据描述符。
  const single = makeZip([{ name: 'a.txt', data: new TextEncoder().encode('alpha') }]);
  const singleView = new DataView(single.buffer, single.byteOffset, single.byteLength);
  const singleEocd = single.byteLength - 22;
  const singleCentral = singleView.getUint32(singleEocd + 16, true);
  const singleNameLen = singleView.getUint16(26, true);
  const singleExtraLen = singleView.getUint16(28, true);
  const dataStart = 30 + singleNameLen + singleExtraLen;
  const compSize = singleView.getUint32(singleCentral + 20, true);
  const crc = singleView.getUint32(singleCentral + 16, true);
  const rawSize = singleView.getUint32(singleCentral + 24, true);
  const descriptorStart = dataStart + compSize;
  const descriptorZip = new Uint8Array(single.byteLength + 16);
  descriptorZip.set(single.subarray(0, singleCentral), 0);
  const descriptorView = new DataView(descriptorZip.buffer);
  descriptorView.setUint32(descriptorStart, 0x08074b50, true);
  descriptorView.setUint32(descriptorStart + 4, crc, true);
  descriptorView.setUint32(descriptorStart + 8, compSize, true);
  descriptorView.setUint32(descriptorStart + 12, rawSize, true);
  descriptorZip.set(single.subarray(singleCentral), singleCentral + 16);
  const shiftedCentral = singleCentral + 16;
  descriptorView.setUint16(6, 0x0008, true);
  descriptorView.setUint32(14, 0, true);
  descriptorView.setUint32(18, 0, true);
  descriptorView.setUint32(22, 0, true);
  descriptorView.setUint16(shiftedCentral + 8, 0x0008, true);
  descriptorView.setUint32(descriptorZip.byteLength - 6, shiftedCentral, true);
  assert.equal(await readZip(descriptorZip).text('a.txt'), 'alpha');

  const badDescriptor = descriptorZip.slice();
  new DataView(badDescriptor.buffer).setUint32(descriptorStart + 4, crc ^ 1, true);
  assert.throws(() => readZip(badDescriptor), /数据描述符与中央目录不一致/);

  // 不带可选签名的 12 字节描述符也必须可读。
  const unsignedZip = new Uint8Array(single.byteLength + 12);
  unsignedZip.set(single.subarray(0, singleCentral), 0);
  const unsignedView = new DataView(unsignedZip.buffer);
  unsignedView.setUint32(descriptorStart, crc, true);
  unsignedView.setUint32(descriptorStart + 4, compSize, true);
  unsignedView.setUint32(descriptorStart + 8, rawSize, true);
  unsignedZip.set(single.subarray(singleCentral), singleCentral + 12);
  unsignedView.setUint16(6, 0x0008, true);
  unsignedView.setUint32(14, 0, true);
  unsignedView.setUint32(18, 0, true);
  unsignedView.setUint32(22, 0, true);
  unsignedView.setUint16(singleCentral + 12 + 8, 0x0008, true);
  unsignedView.setUint32(unsignedZip.byteLength - 6, singleCentral + 12, true);
  assert.equal(await readZip(unsignedZip).text('a.txt'), 'alpha');

  // 声明 bit 3 却没有描述符，必须拒绝，不能把中央目录后面的字节当作数据。
  const missingDescriptor = single.slice();
  const missingView = new DataView(missingDescriptor.buffer);
  missingView.setUint16(6, 0x0008, true);
  missingView.setUint16(singleCentral + 8, 0x0008, true);
  missingView.setUint32(14, 0, true);
  missingView.setUint32(18, 0, true);
  missingView.setUint32(22, 0, true);
  assert.throws(() => readZip(missingDescriptor), /数据描述符/);

  // 把一个完整的 b.txt 本地记录嵌进 a.txt 的文件内容，再让第二个中央目录条目
  // 指向这个嵌入位置。这样本地头、文件名、CRC 和大小都一致，能真正命中“区域重叠”检查。
  const nested = makeZip([{ name: 'b.txt', data: new TextEncoder().encode('bravo') }]);
  const nestedEocd = nested.byteLength - 22;
  const nestedCentral = new DataView(nested.buffer, nested.byteOffset, nested.byteLength).getUint32(nestedEocd + 16, true);
  const embeddedRecord = nested.slice(0, nestedCentral);
  const overlap = makeZip([
    { name: 'a.txt', data: embeddedRecord },
    { name: 'b.txt', data: new TextEncoder().encode('bravo') },
  ]);
  const overlapEocd = overlap.byteLength - 22;
  const overlapCentral = new DataView(overlap.buffer, overlap.byteOffset, overlap.byteLength).getUint32(overlapEocd + 16, true);
  const secondCentral = overlapCentral + 46 + 5;
  const firstNameLen = new DataView(overlap.buffer).getUint16(26, true);
  const firstExtraLen = new DataView(overlap.buffer).getUint16(28, true);
  const firstDataStart = 30 + firstNameLen + firstExtraLen;
  new DataView(overlap.buffer).setUint32(secondCentral + 42, firstDataStart, true);
  assert.throws(() => readZip(overlap), /本地文件条目发生重叠/);
});

await test('校验：随便一段字节 → E_BAD_ZIP', async () => {
  await assert.rejects(() => migrate.validateBackup(new Uint8Array([1, 2, 3, 4])), (e) => e.code === 'E_BAD_ZIP');
});

await test('拒绝缺失校验码的旧式/伪造备份', async () => {
  const { makeZip } = await import('../src/modules/compose/zip.js');
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const enc = new TextEncoder();
  const zip = readZip(backup.bytes);
  const manifest = JSON.parse(await zip.text('manifest.json'));
  delete manifest.checksum;
  const dbText = await zip.text('db.json');
  const tampered = makeZip([
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) },
    { name: 'db.json', data: enc.encode(dbText) },
  ]);
  const r = await migrate.validateBackup(tampered);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('缺少有效校验码')));
});

await test('恢复：抹掉全部数据后能从备份还原', async () => {
  // 模拟备份后这些扩展资料又被修改；恢复必须还原备份时的原始版本。
  for (const [table, row] of Object.entries(extraBackupRows)) {
    await data.put(table, { id: row.id, marker: 'changed-after-export', ...(row.blob ? { blob: new Blob(['changed-after-export']) } : {}) });
  }
  // 模拟"清缓存"：先清除试卷和讲义引用，再清除题目。
  // 物理删除题目会保护所有历史引用（包括已软删文档），不能直接粗暴清库。
  for (const t of ['paper', 'lecture', 'question']) {
    const rows = (await data.list(t, { limit: 1000, includeDeleted: true })).rows;
    for (const r of rows) await data.hardDelete(t, r.id);
  }
  assert.equal((await bank.list({})).total, 0);

  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const r = await migrate.restoreBackup(backup.bytes);
  assert.equal(r.ok, true);
  assert.equal(r.restored.question, 3);
  assert.equal(r.restored.paper, 1);
  // restoreBackup 整表替换 settings，会清除当前登录会话；恢复后按原数据归属重新登录教师，
  // 再读取教师自己的扩展资料，避免把“会话已清除/归属不可见”误判为恢复失败。
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  for (const [table, row] of Object.entries(extraBackupRows)) {
    const restoredRow = await data.get(table, row.id);
    assert.equal(restoredRow?.marker, 'from-backup', `${table} 必须恢复到备份时的内容`);
    if (row.blob) assert.equal(await restoredRow.blob.text(), await row.blob.text(), `${table} 的真实附件字节必须恢复`);
  }
  const restoredQuestions = (await data.list('question', { limit: 1000 })).rows;
  for (const q of restoredQuestions) {
    const doc = await data.get('searchDoc', q.id);
    assert.ok(doc && !doc.deleted, `恢复后的题目 ${q.id} 必须重建有效检索索引`);
    assert.equal(doc.ownerId, q.ownerId, '检索索引归属必须与恢复后的题目一致');
  }
});

await test('恢复后：题目内容一致（题干、答案都在）', async () => {
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
  const { rows } = await bank.list({});
  assert.equal(rows.length, 3);
  const stems = rows.map((q) => q.stem).sort();
  assert.deepEqual(stems, ['函数单调性', '导数综合', '集合运算'].sort());
  assert.equal(rows[0].parts[0].answer, 'A');
});

await test('整批恢复适配器：多表替换成功，预检失败不改变旧数据', async () => {
  const adapter = createMemoryAdapter();
  await adapter.init(['question', 'paper']);
  await adapter.put('question', { id: 'old-q', stem: '旧题' });
  await adapter.put('paper', { id: 'old-p', title: '旧卷' });
  await adapter.replaceTablesAtomic({
    question: [{ id: 'new-q', stem: '新题' }],
    paper: [{ id: 'new-p', title: '新卷' }],
  });
  assert.deepEqual((await adapter.all('question')).map((r) => r.id), ['new-q']);
  assert.deepEqual((await adapter.all('paper')).map((r) => r.id), ['new-p']);
  await assert.rejects(() => adapter.replaceTablesAtomic({
    question: [{ id: 'would-delete-old' }],
    paper: [{ stem: '缺少 ID' }],
  }));
  assert.deepEqual((await adapter.all('question')).map((r) => r.id), ['new-q'],
    '预检失败不能清掉已经恢复成功的数据');
  assert.deepEqual((await adapter.all('paper')).map((r) => r.id), ['new-p']);
});

await test('恢复后：卷子还在，且指向的题能打开', async () => {
  const papers = await compose.list();
  assert.equal(papers.length, 1);
  const p = await compose.get(papers[0].id);
  assert.equal(p.items.length, 3);
  const q = await bank.get(p.items[0].questionId);
  assert.ok(q.stem);
});

await test('非管理员不能恢复', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000002', password: 'li12345678' });
  await assert.rejects(() => migrate.restoreBackup(backup.bytes), (e) => e.code === 'E_FORBIDDEN');
});

await test('校验码被改动 → 校验不过', async () => {
  await auth.logout();
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const { makeZip } = await import('../src/modules/compose/zip.js');
  const enc = new TextEncoder();
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const zip = readZip(backup.bytes);
  const manifest = JSON.parse(await zip.text('manifest.json'));
  const dbText = await zip.text('db.json');
  manifest.checksum = 'deadbeef';
  const tampered = makeZip([
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest)) },
    { name: 'db.json', data: enc.encode(dbText) },
  ]);
  const r = await migrate.validateBackup(tampered);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => e.includes('校验码')));
});


await test('管理员恢复保护：备份不能替换当前管理员凭据或新增管理员', async () => {
  const { makeZip } = await import('../src/modules/compose/zip.js');
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const current = await data.exportRowsRaw('user', { includeDeleted: true });
  const session = await auth.session();
  const currentAdmin = current.find((u) => u.id === session.user.id && u.role === 'admin');
  assert.ok(currentAdmin);
  const originalHash = currentAdmin.passwordHash;
  const backup = await migrate.exportBackup({ label: '管理员保护测试' });
  const zip = readZip(backup.bytes);
  const manifest = JSON.parse(await zip.text('manifest.json'));
  const db = JSON.parse(await zip.text('db.json'));
  const adminRow = db.tables.user.find((u) => u.id === currentAdmin.id);
  assert.ok(adminRow);
  adminRow.passwordHash = 'attacker-controlled-hash';
  const checksum = (str) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(16).padStart(8, '0');
  };
  const make = async (m, d) => {
    const entries = [];
    for (const name of zip.names) {
      if (name === 'manifest.json') entries.push({ name, data: new TextEncoder().encode(JSON.stringify(m)) });
      else if (name === 'db.json') entries.push({ name, data: new TextEncoder().encode(d) });
      else entries.push({ name, data: await zip.bytes(name) });
    }
    return makeZip(entries);
  };
  let dbText = JSON.stringify(db);
  manifest.checksum = checksum(dbText);
  await migrate.restoreBackup(await make(manifest, dbText));
  let after = await data.exportRowsRaw('user', { includeDeleted: true });
  assert.equal(after.find((u) => u.id === currentAdmin.id).passwordHash, originalHash,
    '当前管理员密码哈希必须保持不变');

  // 上一次合法恢复替换了 settings，当前会话已失效；伪造备份保护测试必须重新以管理员身份执行。
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const forged = JSON.parse(dbText);
  forged.tables.user.push({ id: 'forged-admin', role: 'admin', name: '伪造管理员', passwordHash: 'x' });
  dbText = JSON.stringify(forged);
  manifest.checksum = checksum(dbText);
  const forgedBackup = await make(manifest, dbText);
  await assert.rejects(() => migrate.restoreBackup(forgedBackup),
    (e) => e.code === 'E_BAD_BACKUP' && /新增管理员/.test(e.message));
  after = await data.exportRowsRaw('user', { includeDeleted: true });
  assert.equal(after.some((u) => u.id === 'forged-admin'), false);
});


await test('备份查看网页：题型与难度字段必须转义，不能注入 HTML', async () => {
  // 前面的备份恢复会替换 settings 并清除会话；此测试明确使用管理员身份写入测试题。
  await auth.loginTeacher({ account: '13800000000', password: 'admin12345' });
  const hostile = '<img src=x onerror=alert(1)>';
  await data.put('question', { stem: '查看器安全测试题', type: hostile, difficulty: hostile, parts: [{ answer: '安全' }] });
  const exported = await migrate.exportBackup({ label: '查看器转义测试' });
  const { readZip } = await import('../src/modules/migrate/zip-read.js');
  const html = await readZip(exported.bytes).text('查看备份.html');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), '恶意题型/难度应作为普通文字显示');
  assert.equal(html.includes(hostile), false, '查看器中不能保留未转义的 img 标签');
});

console.log(`\n通过 ${passed} 项\n`);
