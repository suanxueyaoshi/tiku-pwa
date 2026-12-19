// Markdown 题卷导入：纯文字容器，本机切题不花钱。
// 验证：UTF-8/BOM、公式分隔符归一化、内嵌图挂题、外链图如实报警、
//       原文凭证入库、真实 importFile 链路、UI 四入口接线。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openFresh, test, summary } from './lib/harness.mjs';
import * as data from '../src/modules/data/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as importer from '../src/modules/importer/index.js';
import {
  decodeMarkdown, normalizeMarkdownMath, extractMarkdownImages,
  parseMarkdown, markdownWarnings,
} from '../src/modules/importer/md.js';
import { diagnoseInput } from '../src/modules/importer/diagnose.js';

console.log('\nMarkdown 题目录入\n');

const enc = new TextEncoder();
const bytes = (s) => enc.encode(s);

await test('UTF-8 解码去 BOM，中文不乱码', () => {
  const s = decodeMarkdown(bytes('\uFEFF# 春考数学\n1. 求函数定义域'));
  assert.ok(!s.startsWith('\uFEFF'), 'BOM 应被去掉，否则第一题题号切不出来');
  assert.match(s, /春考数学/);
  assert.match(s, /定义域/);
});

await test('公式分隔符归一化：\\(...\\) → $...$，\\[...\\] → $$...$$', () => {
  const s = normalizeMarkdownMath('行内 \\(x^2+1\\)，独立 \\[\\frac{1}{2}\\]，原有 $a+b$ 不动');
  assert.ok(s.includes('$x^2+1$'), '行内公式应转成 $...$');
  assert.ok(s.includes('$$\\frac{1}{2}$$'), '块公式应转成 $$...$$');
  assert.ok(s.includes('$a+b$'), '原有 $...$ 不该被重复包');
  assert.ok(!s.includes('\\(') && !s.includes('\\['), '不该再露出反斜杠分隔符');
});

await test('块公式只数一次，不会和行内公式重复计数', () => {
  const p = parseMarkdown(bytes('\\[a+b\\] 与 $x$'));
  assert.equal(p.stats.formulas, 2, '一个块公式 + 一个行内公式 = 2');
});

await test('内嵌图转 [[IMG:n]] 占位，外链图保留原文不丢', () => {
  const md = '1. 看下图 ![](data:image/png;base64,AAA) 作答\n2. 下图 ![](./fig2.png) 是什么';
  const r = extractMarkdownImages(md);
  assert.equal(r.images.length, 1);
  assert.equal(r.images[0], 'data:image/png;base64,AAA');
  assert.ok(r.text.includes('[[IMG:0]]'), '内嵌图要变成占位符才能挂到题上');
  assert.ok(r.text.includes('./fig2.png'), '外链路径要保留原文，不丢信息');
  assert.equal(r.external.length, 1);
  assert.equal(r.external[0].src, './fig2.png');
});

await test('有损提示只报真实风险：内嵌图+公式不该误报缺图', () => {
  const clean = parseMarkdown(bytes('1. 求 $x^2$ ![](data:image/png;base64,AAA)'));
  const cleanW = markdownWarnings(clean.stats, clean.external);
  assert.equal(cleanW.length, 1, '内嵌图干净，只该有 1 条公式核对提示');
  assert.ok(!cleanW[0].includes('抓不到'), '内嵌图不该报缺图');
  const dirty = parseMarkdown(bytes('1. 求 $x^2$ ![](http://x/y.png)'));
  const w = markdownWarnings(dirty.stats, dirty.external);
  assert.equal(w.length, 2, '外链图 + 公式 = 两条提示');
  assert.ok(w[0].includes('抓不到') && w[0].includes('1 处'), '要明确说几张图抓不到');
});

await test('诊断把 .md 认成本机解析、带外链图风险', () => {
  const d = diagnoseInput({ fileName: '卷.md' });
  assert.equal(d.type, 'md');
  assert.equal(d.label, 'Markdown');
  assert.equal(d.route, '本地解析');
  assert.ok(d.risks.some((x) => x.includes('外链')));
  assert.ok(!d.risks.some((x) => x.includes('暂不支持')));
});

// 真链路需要登录（createDrafts 要 session）
await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

await test('importFile 真链路：.md 建草稿、存原文凭证、报告统计', async () => {
  const md = [
    '# 2026 春考数学模拟',
    '1. 已知集合 $A=\\{1,2\\}$，求子集个数（ ）',
    'A．2    B．3    C．4    D．8',
    '2. 计算 $\\frac{1}{2}+\\frac{1}{3}$ 的值。',
    '参考答案：1.C  2.5/6',
  ].join('\n');
  const r = await importer.importFile('模拟卷.md', bytes(md), { subject: 'math' });
  assert.equal(r.kind, 'md');
  assert.ok(r.parsed >= 2, `应切出至少 2 题，实际 ${r.parsed}`);
  assert.ok(r.created >= 2, `应建至少 2 条草稿，实际 ${r.created}`);
  assert.ok(r.mdStats, '应带回 MD 统计');
  assert.ok(r.mdStats.formulas >= 2, `公式应被识别，实际 ${r.mdStats.formulas}`);

  const rows = await proof.list();
  const q1 = rows.find((x) => String(x.no) === '1');
  assert.ok(q1, '第 1 题草稿应存在');
  assert.match(q1.stem, /子集个数/);
  assert.ok(q1.sourceDocId, '草稿应带原文凭证 id');

  const src = await data.get('sourceDoc', q1.sourceDocId);
  assert.ok(src, '原文凭证应真存进库');
  assert.equal(src.kind, 'md');
  assert.ok(src.dataUrl.startsWith('data:application/octet-stream;base64,'));
});

await test('UI 四入口都放行 MD（主选择 / 批量 / 拖拽 / 不支持提示）', () => {
  const s = readFileSync('src/screens/import.js', 'utf8');
  const b = readFileSync('src/screens/import/batch.js', 'utf8');
  const accepts = [...s.matchAll(/<input\b[^>]*>/g)]
    .filter((m) => /data-(?:file|batch-files)\b/.test(m[0]))
    .map((m) => /accept="([^"]+)"/.exec(m[0])?.[1] ?? '');
  assert.equal(accepts.length, 2, '只检查主导入和批量导入两个来源卷选择器');
  assert.ok(accepts.every((x) => x.includes('.md')), '主/批量文件选择器都要收 .md');
  assert.ok(s.includes('docx|doc|pdf|md|markdown|png'), '拖拽与文件校验正则要放行 md');
  assert.ok(b.includes('docx|doc|pdf|md|markdown|png'), '批量过滤正则要含 md');
  assert.ok(s.includes('.md / png'), '不支持提示要列出 .md');
  assert.ok(s.includes('MD 是纯文字'), '预检横幅要说明 MD 有损点');
});

summary();
