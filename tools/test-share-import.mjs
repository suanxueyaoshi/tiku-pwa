import assert from 'node:assert/strict';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as share from '../src/modules/share/index.js';

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
const me = await auth.session();
const q = await bank.save({ type: 'fill', stem: '分享包安全测试题', difficulty: 'medium', parts: [{ answer: '1', score: 5 }] });
const paper = await compose.create({ title: '分享包安全测试卷', items: [{ questionId: q.id, score: 5 }] });
const exported = await share.exportPaper(paper.id);
const before = (await bank.list({})).total;

const bad = JSON.parse(new TextDecoder().decode(exported.bytes));
bad.paper.items[0].questionId = 'missing-question-id';
await assert.rejects(() => share.importPaper(new TextEncoder().encode(JSON.stringify(bad))),
  (e) => e.code === 'E_BAD_SHARE');
assert.equal((await bank.list({})).total, before, '无效引用必须在写入任何题目之前拒绝');

const imported = await share.importPaper(exported.bytes);
assert.equal(imported.questions, 1);
const importedPaper = await compose.get(imported.paperId);
assert.ok(importedPaper.items[0].questionId);
assert.notEqual(importedPaper.items[0].questionId, q.id, '导入卷必须使用新题目 ID');
const importedQuestion = await bank.get(importedPaper.items[0].questionId);
assert.equal(importedQuestion.ownerId, me.user.id, '导入题目归当前用户所有');
assert.equal(importedQuestion.visibility, 'private', '导入题目默认私有');
const importedIndex = await data.get('searchDoc', importedQuestion.id);
assert.ok(importedIndex && !importedIndex.deleted, '分享导入的题目必须同步建立可用检索索引');
assert.equal(importedIndex.ownerId, me.user.id, '分享导入的检索索引必须保留真实题目所有者');

const repeatedPaper = await compose.create({ title: '重复题目测试卷', items: [{ questionId: q.id, score: 5 }, { questionId: q.id, score: 5 }] });
const repeatedExport = await share.exportPaper(repeatedPaper.id);
assert.equal(repeatedExport.pkg.questions.length, 1, '重复引用的题目在分享包中只保存一份');
assert.equal(repeatedExport.pkg.paper.items.length, 2, '试卷中的两个题目位置均保留');
const missingPaper = await compose.create({ title: '缺题测试卷', items: [{ questionId: 'missing-question-id', score: 5 }] });
await assert.rejects(() => share.exportPaper(missingPaper.id), (e) => e.code === 'E_MISSING_QUESTION',
  '缺失题目引用必须明确拒绝导出，不能静默漏题');

console.log(JSON.stringify({ ok: true, invalidReferenceRejected: true, noPartialWriteOnPreflightFailure: true, validImport: true }, null, 2));
