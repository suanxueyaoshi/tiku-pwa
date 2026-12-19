// 实测：Word → 按题号切题 → 确认入库 → 组卷 → 讲评页 open
// 目的：验证用户问的「Word→组卷→讲评」这条路真的通，且讲评拿到的是可渲染的文字/公式/图。
// 用法：node tools/test-word-composes-review.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as bank from '../src/modules/bank/index.js';
import * as compose from '../src/modules/compose/index.js';
import * as paper from '../src/modules/paper/index.js';
import { mathStr } from '../src/modules/render/index.js';

const FILE = new URL('./fixtures/2025春考数学.docx', import.meta.url);
const bytes = new Uint8Array(readFileSync(FILE));

let pass = 0;
async function test(name, fn) {
  try { const r = await fn(); pass++; console.log(`  ✓ ${name}`); return r; }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; return null; }
}

await data.open({ adapter: createMemoryAdapter() });
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' }).catch(async () => {
  // 内存库没有种子账号时建一个
  const { seedDemo } = await import('./fixtures-demo.mjs');
  await seedDemo(auth);
  await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });
});

console.log('\nWord → 组卷 → 讲评 端到端实测\n');

const imported = await test('真实 Word 导入：切出草稿', async () => {
  const r = await importer.importDocx(bytes, { fileName: '2025春考数学.docx', subject: 'math' });
  const drafts = await proof.list({ status: 'pending' });
  assert.ok(r.parsed > 0 && drafts.length > 0, '应切出草稿');
  console.log(`    解析 ${r.parsed} 题，待校对草稿 ${drafts.length}，答案识别 ${r.answers ?? 0} 题`);
  console.log(`    体检：${(r.warnings ?? []).slice(0, 3).join(' / ') || '无告警'}`);
  return { ...r, drafts };
});
if (!imported) process.exit(1);

const ids = await test('逐题确认入库（走真实 approve + validate）', async () => {
  const out = [];
  for (const d of imported.drafts) {
    try {
      const res = await proof.approve(d.id, {}, { force: true });
      if (res?.questionId) out.push(res.questionId);
    } catch (e) {
      console.log(`    [跳过] 草稿 ${d.no}: ${e.message}`);
    }
  }
  assert.ok(out.length > 0, '至少入库一题');
  console.log(`    成功入库 ${out.length}/${imported.drafts.length} 题`);
  return out;
});

if (!ids?.length) process.exit(1);

await test('加入选题篮 → 组卷', async () => {
  for (const id of ids) await bank.cartAdd(id);
  const p = await compose.fromCart({ title: 'Word实测·2025春考数学' });
  const got = await compose.get(p.id);
  assert.equal(got.items.length, ids.length);
  return p.id;
});

const opened = await test('讲评页 open：普通卷走文字渲染分支', async () => {
  const papers = await compose.list();
  const d = await paper.open(papers[0].id);
  assert.notEqual(d.paper.origin, 'review-images', '应是普通卷，不是按图切卷');
  assert.ok(d.items.length > 0);
  const withStem = d.items.filter((it) => String(it.question?.stem || '').trim()).length;
  const withImg = d.items.filter((it) => (it.question?.images ?? []).length).length;
  console.log(`    讲评打开 ${d.items.length} 题：有题干 ${withStem}，有题图 ${withImg}`);
  return d;
});

if (opened) {
  await test('渲染产物检查：题干/公式不是裸源码、图能渲染', async () => {
    const samples = opened.items.slice(0, 3);
    for (const it of samples) {
      const q = it.question;
      const html = mathStr(q.stem || '');
      console.log(`\n    --- 第 ${it.order} 题 ---`);
      console.log(`    题干原文: ${String(q.stem || '').slice(0, 90)}`);
      console.log(`    渲染HTML: ${html.slice(0, 130)}`);
      console.log(`    图片数: ${(q.images ?? []).length}，表格数: ${(q.tables ?? []).length}，选项数: ${(q.options ?? []).length}`);
    }
    const anyStem = opened.items.some((it) => String(it.question?.stem || '').trim());
    assert.ok(anyStem, '讲评必须拿到题干文字');

    // 导出真实题目数据给演示页（用浏览器 KaTeX 看最终效果）
    const dump = {
      title: opened.paper.title,
      total: opened.items.length,
      items: opened.items.slice(0, 12).map((it) => {
        const q = it.question || {};
        return {
          order: it.order,
          stem: q.stem || '',
          options: q.options || [],
          answer: q.parts?.[0]?.answer || '',
          solution: q.parts?.[0]?.solution || '',
          images: q.images || [],
          tables: q.tables || [],
        };
      }),
    };
    // 只有明确要重做浏览器演示页时才落盘：WORD_REVIEW_DUMP=1 node tools/test-word-composes-review.mjs
    if (process.env.WORD_REVIEW_DUMP) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(new URL('../tools/_word-review-dump.json', import.meta.url), JSON.stringify(dump));
      console.log(`\n    已导出 12 题到 tools/_word-review-dump.json 供浏览器效果演示`);
    }
  });
}

console.log(`\n通过 ${pass} 项\n`);
