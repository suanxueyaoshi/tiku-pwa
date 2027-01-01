import assert from 'node:assert/strict';
import { auditBatch } from '../src/modules/proof/batch-audit.js';
import { seedDemo } from './fixtures-demo.mjs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as proof from '../src/modules/proof/index.js';
let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const okApproval = { version: 1, blockers: [], warnings: [], confirmedAt: 123 };
const base = { id: 'd1', status: 'approved', no: '1', questionId: 'q1', approval: okApproval, sourceDocId: 'doc1', answer: 'A', stem: '题干' };
test('拒绝题不参与题号完整性判断', () => { const r=auditBatch([base,{id:'r1',status:'rejected',no:'1'}],{bankQuestionIds:['q1']}); assert.equal(r.rejected.length,1); assert.equal(r.blockers.some(x=>x.code==='DUP_NO'),false); });
test('题号真值未知必须人工核验', () => { const r=auditBatch([base],{bankQuestionIds:['q1']}); assert.ok(r.reviews.some(x=>x.code==='COVERAGE_NA')); assert.equal(r.auditable,false); });
test('题库关联不存在必须阻塞', () => { assert.ok(auditBatch([base]).blockers.some(x=>x.code==='QUESTION_NOT_FOUND')); });
test('已批准缺 questionId 必须阻塞', () => { assert.ok(auditBatch([{...base,questionId:''}],{bankQuestionIds:['q1']}).blockers.some(x=>x.code==='QUESTION_LINK_MISSING')); });
test('历史审批回执缺失需复核', () => { assert.ok(auditBatch([{...base,approval:null}],{bankQuestionIds:['q1']}).reviews.some(x=>x.code==='APPROVAL_RECEIPT_MISSING')); });
test('硬阻断回执必须阻塞', () => { assert.ok(auditBatch([{...base,approval:{blockers:['SOURCE_MISSING'],warnings:[]}}],{bankQuestionIds:['q1']}).blockers.some(x=>x.code==='APPROVAL_BLOCKER_RECORDED')); });
test('风险警告无二次确认必须阻塞', () => { assert.ok(auditBatch([{...base,approval:{blockers:[],warnings:['LOW_CONFIDENCE']}}],{bankQuestionIds:['q1']}).blockers.some(x=>x.code==='APPROVAL_CONFIRMATION_MISSING')); });
test('答案文本不等于答案来源已核验', () => { assert.ok(auditBatch([base],{bankQuestionIds:['q1']}).reviews.some(x=>x.code==='ANSWER_SOURCE_UNVERIFIED')); });
test('来源编号不等于原件和原页已验证', () => { assert.ok(auditBatch([base],{bankQuestionIds:['q1']}).reviews.some(x=>x.code==='SOURCE_PAGE_UNVERIFIED')); });
test('待校对题不能算完成', () => { assert.ok(auditBatch([{id:'p',status:'pending',no:'2'}]).blockers.some(x=>x.code==='PENDING')); });

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
await proof.addDrafts([{ stem: '严格读取测试题甲' }, { stem: '严格读取测试题乙' }]);
await assert.rejects(
  () => proof.list({ status: 'all', limit: 1, strict: true }),
  (error) => error.code === 'E_LIST_TRUNCATED' && error.total >= 2 && error.returned === 1,
);
const complete = await proof.list({ status: 'all', limit: 10, strict: true });
assert.ok(complete.length >= 2);
passed++;
console.log('  ✓ 严格读取发现 limit 截断，并允许完整读取');

console.log(`\n批次审计测试通过 ${passed} 项\n`);
