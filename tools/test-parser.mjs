import { seedDemo } from './fixtures-demo.mjs';
﻿// parser（docx）测试：文字、图片、公式、端到端入库
// 用法：node tools/test-parser.mjs
import assert from 'node:assert/strict';
import { createMemoryAdapter } from '../src/modules/data/adapters/memory.js';
import * as data from '../src/modules/data/index.js';
import * as auth from '../src/modules/auth/index.js';
import * as importer from '../src/modules/importer/index.js';
import * as proof from '../src/modules/proof/index.js';
import * as parser from '../src/modules/parser/index.js';
import { makeZip } from '../src/modules/compose/zip.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const enc = new TextEncoder();
// 1x1 透明 PNG
const PNG = Uint8Array.from(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
));

const DOC = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
 xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">
<w:body>
  <w:p><w:r><w:t>一、选择题：本题共 4 小题，每小题 5 分</w:t></w:r></w:p>
  <w:p><w:r><w:t>1. 如图，正方体 ABCD 中，求异面直线所成角。</w:t></w:r></w:p>
  <w:p><w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r></w:p>
  <w:p><w:r><w:t>A. 30°　B. 45°　C. 60°　D. 90°</w:t></w:r></w:p>
  <w:p><w:r><w:t>答案：C</w:t></w:r></w:p>
  <w:p><w:r><w:t>2. 已知 </w:t></w:r><m:oMath><m:t>x</m:t><m:t>+1</m:t></m:oMath><w:r><w:t> 求值。</w:t></w:r></w:p>
</w:body></w:document>`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image1.png"/>
</Relationships>`;

function buildDocx({ withMedia = true, withDocument = true } = {}) {
  const files = [];
  if (withDocument) files.push({ name: 'word/document.xml', data: enc.encode(DOC) });
  if (withMedia) {
    files.push({ name: 'word/_rels/document.xml.rels', data: enc.encode(RELS) });
    files.push({ name: 'word/media/image1.png', data: PNG });
  }
  return makeZip(files);
}

console.log('\nparser（docx）测试\n');

await test('解析：段落文字按行读出，页内顺序不乱', async () => {
  const { text } = await parser.parseDocx(buildDocx());
  const lines = text.split('\n');
  assert.equal(lines[0], '一、选择题：本题共 4 小题，每小题 5 分');
  assert.ok(lines[1].startsWith('1. 如图'));
  assert.ok(lines.includes('答案：C'));
});

await test('解析：图片被读出来，text 里有占位符', async () => {
  const { text, images } = await parser.parseDocx(buildDocx());
  assert.equal(images.length, 1);
  assert.equal(images[0].mime, 'image/png');
  assert.ok(images[0].dataUrl.startsWith('data:image/png;base64,'));
  assert.ok(text.includes('[[IMG:0]]'), '正文里要留图片位置');
});

await test('解析：Word 公式（OMML）被包成 $…$，不丢内容', async () => {
  const { text } = await parser.parseDocx(buildDocx());
  assert.ok(text.includes('$x+1$'), `实际：${text}`);
});

await test('解析：不是 Word 文件 → 明确报错', async () => {
  const junk = makeZip([{ name: 'hello.txt', data: enc.encode('hi') }]);
  await assert.rejects(() => parser.parseDocx(junk), /不是 Word 文档/);
});

await data.open({ adapter: createMemoryAdapter() });
await seedDemo(auth);
await auth.loginTeacher({ account: '13800000001', password: 'zhang12345' });

let report;
await test('导入 Word：切出题目、生成草稿、统计带图题数', async () => {
  report = await importer.importDocx(buildDocx(), { source: 'Word 导入 · 测试' });
  assert.equal(report.parsed, 2);
  assert.equal(report.images, 1);
  assert.equal(report.withImage, 1, '第 1 题应带图');
});

await test('草稿：题干里的占位符被清掉，图片挂在题上', async () => {
  const list = await proof.list();
  const q1 = list[0];
  assert.ok(!q1.stem.includes('[[IMG:'));
  assert.equal((q1.images ?? []).length, 1);
  assert.equal(q1.type, 'choice');
  assert.equal(q1.answer, 'C');
});

await test('确认入库：图片跟着进题库', async () => {
  const list = await proof.list();
  let res;
  try {
    res = await proof.approve(list[0].id);
  } catch (e) {
    if (e.code !== 'E_APPROVAL_CONFIRM') throw e;
    res = await proof.approve(list[0].id, {}, {
      approval: { ...(e.approval ?? {}), confirmed: true, forced: false, reason: '' },
    });
  }
  const q = await data.get('question', res.questionId);
  assert.equal((q.images ?? []).length, 1);
  assert.ok(q.images[0].startsWith('data:image/png'));
});

await test('第二题（无图）：图片数组为空，不会误挂别的图', async () => {
  const list = await proof.list();
  assert.equal((list[0].images ?? []).length, 0);
});

await test('没有 document.xml 的文件 → 报"不是 Word"', async () => {
  await assert.rejects(() => importer.importDocx(buildDocx({ withDocument: false })), /不是 Word 文档/);
});


/* ---------- 真实教师文件回归（春季高考数学.docx） ---------- */
const { readFileSync } = await import('node:fs');
const REAL = () => new Uint8Array(readFileSync('tools/fixtures/春季高考数学.docx'));
const REAL_MATH_TYPE = () => new Uint8Array(readFileSync('tools/fixtures/潍坊单招数学.docx'));

await test('真卷：36 题，卷名取卷头第一行', async () => {
  const { text } = await parser.parseDocx(REAL());
  const { title, questions } = (await import('../src/modules/importer/index.js')).splitPaper(text);
  assert.equal(questions.length, 36);
  assert.equal(title, '春季高考数学“妖基计划”');
});

await test('真卷：不能把 <w:tabs> 当成文字读进来（曾经整段 XML 漏出来）', async () => {
  const { text } = await parser.parseDocx(REAL());
  assert.ok(!text.includes('w:tab'), '不应出现 XML 标签');
  assert.ok(!text.includes('<w:'), '不应出现任何 XML 标签');
});

await test('真卷：两张图都读出来，且挂到对应的题上', async () => {
  const { text, images } = await parser.parseDocx(REAL());
  assert.equal(images.length, 2);
  const { questions } = (await import('../src/modules/importer/index.js')).splitPaper(text);
  const withImg = questions.filter((q) => /\[\[IMG:\d+\]\]/.test(q.stem));
  assert.equal(withImg.length, 2);
});

await test('真卷：26 道选择题都有 4 个选项（含"A. 甲B. 乙"没空格的情况）', async () => {
  const { text } = await parser.parseDocx(REAL());
  const { questions } = (await import('../src/modules/importer/index.js')).splitPaper(text);
  const choices = questions.filter((q) => q.type === 'choice');
  assert.equal(choices.length, 26);
  for (const q of choices) assert.equal(q.options.length, 4, `选项数不对：${q.stem.slice(0, 20)}`);
});

await test('真卷：两道题挤在一段里也能拆开（33 和 34）', async () => {
  const { text } = await parser.parseDocx(REAL());
  const { questions } = (await import('../src/modules/importer/index.js')).splitPaper(text);
  const nos = questions.map((q) => q.no);
  assert.ok(nos.includes('33') && nos.includes('34'), `题号序列：${nos.join(',')}`);
});
/* ---------- Word 公式（OMML）→ LaTeX ---------- */
const { ommlToLatex } = await import('../src/modules/parser/omml.js');

await test('OMML：上标 / 分数 / 根号 转成 LaTeX', () => {
  assert.equal(ommlToLatex('<m:oMath><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath>'), 'x^{2}');
  assert.equal(ommlToLatex('<m:oMath><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>'), '\\frac{1}{2}');
  assert.equal(ommlToLatex('<m:oMath><m:rad><m:deg/><m:e><m:r><m:t>3</m:t></m:r></m:e></m:rad></m:oMath>'), '\\sqrt{3}');
});

await test('OMML：组合式（上下标 + 等号 + 分数）顺序不乱', () => {
  const xml = '<m:oMath><m:sSup><m:e><m:r><m:t>a</m:t></m:r></m:e><m:sup><m:r><m:t>n</m:t></m:r></m:sup></m:sSup><m:r><m:t>=</m:t></m:r><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f></m:oMath>';
  assert.equal(ommlToLatex(xml), 'a^{n}=\\frac{1}{2}');
});

await test('OMML：特殊字符被转义，不会破坏 $…$ 定界', () => {
  const out = ommlToLatex('<m:oMath><m:r><m:t>a#b</m:t></m:r></m:oMath>');
  assert.ok(out.includes('\\#'));
});
/* ---------- MathType（OLE + MTEF） ---------- */
const { readOle, isOle } = await import('../src/modules/parser/ole.js');
const { mtefToLatex } = await import('../src/modules/parser/mtef.js');
const { readZip } = await import('../src/modules/migrate/zip-read.js');

await test('OLE：能识别复合文档并列出流', async () => {
  const zip = readZip(new Uint8Array(readFileSync('tools/fixtures/潍坊单招数学.docx')));
  const bin = await zip.bytes('word/embeddings/oleObject1.bin');
  assert.equal(isOle(bin), true);
  const ole = readOle(bin);
  assert.ok(ole.names.includes('Equation Native'), `流：${ole.names.join(',')}`);
});

await test('MTEF：已知公式转成 LaTeX（集合写法）', async () => {
  const zip = readZip(new Uint8Array(readFileSync('tools/fixtures/潍坊单招数学.docx')));
  const ole = readOle(await zip.bytes('word/embeddings/oleObject1.bin'));
  const latex = mtefToLatex(ole.get('Equation Native'));
  assert.ok(latex.includes('\\left\\{'), `实际：${latex}`);
  assert.ok(latex.includes('-2,-1,1,2'), `实际：${latex}`);
});

await test('MTEF：真卷 266 个公式全部能解出，没有空值', async () => {
  const zip = readZip(new Uint8Array(readFileSync('tools/fixtures/潍坊单招数学.docx')));
  const names = zip.names.filter((n) => /embeddings\/oleObject\d+\.bin$/.test(n));
  assert.equal(names.length, 266);
  let empty = 0;
  for (const n of names) {
    const ole = readOle(await zip.bytes(n));
    if (!mtefToLatex(ole.get('Equation Native'))) empty++;
  }
  assert.equal(empty, 0);
});

await test('真卷（MathType）：题干里出现 LaTeX，不再是〔公式〕占位', async () => {
  const r = await parser.parseDocx(REAL_MATH_TYPE());
  assert.equal(r.formulaFailed, 0);
  assert.equal(r.formulaDecoded, 266);
  assert.ok(r.text.includes('$'), '正文里应有 $…$');
  assert.ok(!r.text.includes('〔公式〕'), '不该再有占位符');
});
/* ---------- 空上标 / 无穷 / 空矩阵（真实卷子里出现的坑） ---------- */
const JINGMAO = () => new Uint8Array(readFileSync('tools/fixtures/经贸单招数学.docx'));

await test('空上标不再出现：^{} 一个都不许有', async () => {
  const r = await parser.parseDocx(JINGMAO());
  assert.equal((r.text.match(/\^\{\}/g) || []).length, 0, '还有空上标');
});

await test('上标内容正确：x^{2} 而不是 x^{}', async () => {
  const r = await parser.parseDocx(JINGMAO());
  assert.ok(r.text.includes('x^{2}'), '应能读到 x^{2}');
});

await test('\\infty 不能被劈成 \\in fty', async () => {
  const r = await parser.parseDocx(JINGMAO());
  assert.equal((r.text.match(/\\in fty/g) || []).length, 0);
  assert.ok(r.text.includes('\\infty'), '应有正常无穷符号');
});

await test('空矩阵噪点被清掉：单行矩阵拆壳，空矩阵消失', async () => {
  const r = await parser.parseDocx(JINGMAO());
  assert.ok(!/\\begin\{matrix\}\s*\\\\/.test(r.text), '仍有空首行矩阵');
});
await test('向量：箭头在字母上方（\vec），不是前面放一个 \to', async () => {
  const r = await parser.parseDocx(new Uint8Array(readFileSync('tools/fixtures/潍坊单招数学.docx')));
  assert.ok(r.text.includes('\\vec{'), '应出现 \\vec');
  assert.equal((r.text.match(/\\to\b/g) || []).length, 0, '不该再有裸 \to');
});
await test('关系符后面要留空格：不能出现 \lex / \ge0 这种', async () => {
  const r = await parser.parseDocx(JINGMAO());
  const bad = r.text.match(/\\le(?!ft|q)[A-Za-z0-9]|\\ge(?!q)[A-Za-z0-9]|\\ne(?!q)[A-Za-z0-9]|\\in(?!fty)[A-Za-z]/g) || [];
  assert.equal(bad.length, 0, `粘字母 ${bad.length} 处：${bad.slice(0, 5).join(',')}`);
});console.log(`\n通过 ${passed} 项\n`);
