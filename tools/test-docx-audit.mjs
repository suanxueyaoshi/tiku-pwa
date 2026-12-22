// docx 对象对账 + 文字覆盖的回归测试。
// 背景：不想装 LibreOffice 去「把 docx 渲成页面图」。漏图漏题的根因不是看不见页面，
// 而是 document.xml 里引用的图/公式对象没被解析器认领。这里把对账判据锁住。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scanDocxRefs, findBrokenDocxRefs, auditDocxObjects, auditLine, vectorFormulaSignal, vectorFormulaLine } from '../src/modules/parser/docx-audit.js';
import { uncoveredText, looksLikeBody, coverageLine } from '../src/modules/importer/text-coverage.js';
import { buildQualityReport } from '../src/modules/importer/quality-report.js';

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    console.error(`  ✗ ${name}\n    ${e.message}`);
    process.exitCode = 1;
  }
}

/* ---------- 扫引用 ---------- */

const DOC = [
  '<w:p><w:r><w:t>1．已知函数</w:t></w:r><w:r><w:drawing><a:blip r:embed="rId5"/></w:drawing></w:r></w:p>',
  '<w:p><w:r><w:t>2．解方程</w:t></w:r><w:object><v:imagedata r:id="rId7"/><o:OLEObject r:id="rId6"/></w:object></w:p>',
  '<w:p><w:r><w:t>3．看图作答</w:t></w:r><w:pict><v:imagedata r:id="rId8"/></w:pict></w:p>',
].join('');

console.log('\ndocx 对象对账 + 文字覆盖\n');

await test('扫引用：普通图 / 公式 OLE / 公式预览图分得清', () => {
  const refs = scanDocxRefs(DOC);
  assert.equal(refs.length, 4);
  const byRid = Object.fromEntries(refs.map((r) => [r.rid, r]));
  assert.equal(byRid.rId5.kind, 'image');
  assert.equal(byRid.rId8.kind, 'image', 'w:pict 里的 VML 图是普通插图，不是公式预览');
  assert.equal(byRid.rId6.kind, 'ole');
  assert.equal(byRid.rId7.kind, 'formulaPreview');
});

await test('扫引用：段落号与「附近文字」对得上', () => {
  const refs = scanDocxRefs(DOC);
  const byRid = Object.fromEntries(refs.map((r) => [r.rid, r]));
  assert.equal(byRid.rId5.para, 0);
  assert.equal(byRid.rId5.near, '1．已知函数');
  assert.equal(byRid.rId6.para, 1);
  assert.equal(byRid.rId6.near, '2．解方程');
});

await test('扫引用：空文档不炸', () => {
  assert.deepEqual(scanDocxRefs(''), []);
  assert.deepEqual(scanDocxRefs(), []);
});

/* ---------- 对账 ---------- */

const RELS = {
  rId5: 'media/image1.png',
  rId6: 'embeddings/oleObject1.bin',
  rId7: 'media/image2.wmf',
  rId8: 'media/image3.png',
};
const REFS = scanDocxRefs(DOC);
const audit = (o = {}) => auditDocxObjects({ refs: REFS, rels: RELS, ...o });

await test('断链提示：缺失 rId 与包内目标缺失都能被定位，外部链接不误报', () => {
  const refs = [
    { rid: 'rIdMissing', kind: 'image', para: 2, near: '第3题' },
    { rid: 'rIdGone', kind: 'image', para: 4, near: '第5题' },
    { rid: 'rIdExternal', kind: 'image', para: 6, near: '外链' },
  ];
  const broken = findBrokenDocxRefs(refs, {
    rIdGone: 'media/gone.png',
    rIdExternal: 'https://example.com/image.png',
  }, (p) => p !== 'media/gone.png');
  assert.deepEqual(broken.map((x) => x.rid), ['rIdMissing', 'rIdGone']);
  assert.equal(broken[1].target, 'media/gone.png');
});

await test('对账：全认领时一个都不报', () => {
  const r = audit({ claimed: new Set(Object.values(RELS)) });
  assert.equal(r.total, 4);
  assert.equal(r.bound, 4);
  assert.deepEqual(r.unclaimed, []);
});

await test('对账：漏了一张图能指名道姓', () => {
  const claimed = new Set(Object.values(RELS));
  claimed.delete('media/image1.png');
  const r = audit({ claimed });
  assert.equal(r.total, 4);
  assert.equal(r.bound, 3);
  assert.equal(r.unclaimed.length, 1);
  assert.equal(r.unclaimed[0].name, 'image1.png');
  assert.equal(r.unclaimed[0].near, '1．已知函数');
  assert.match(auditLine(r), /image1\.png/);
  assert.match(auditLine(r), /已知函数/);
});

await test('对账：公式本体解出来了，预览图不用——记豁免不报漏', () => {
  const claimed = new Set(['media/image1.png', 'media/image3.png', 'embeddings/oleObject1.bin']);
  const r = audit({ claimed, exempt: new Set(['media/image2.wmf']) });
  assert.equal(r.bound, 4);
  assert.deepEqual(r.unclaimed, []);
});

await test('对账：页眉 logo 记豁免不报漏', () => {
  const refs = [...REFS, { rid: 'rId20', kind: 'image', para: 0, near: '' }];
  const rels = { ...RELS, rId20: 'media/logo.png' };
  const r = auditDocxObjects({ refs, rels, claimed: new Set(Object.values(RELS)), exempt: new Set(['media/logo.png']) });
  assert.equal(r.total, 5);
  assert.equal(r.bound, 5);
});

await test('对账：外部超链接 / 包里没有的目标不算漏', () => {
  const refs = [...REFS, { rid: 'rId30', kind: 'image', para: 0, near: '' }];
  const rels = { ...RELS, rId30: 'https://example.com/a.png' };
  const r = auditDocxObjects({
    refs, rels, claimed: new Set(Object.values(RELS)),
    exists: (p) => !p.startsWith('http'),
  });
  assert.equal(r.total, 4, '包外的目标不进分母');
  assert.deepEqual(r.unclaimed, []);
});

await test('对账：同一张图被引用两次只算一个对象', () => {
  const refs = [...REFS, { rid: 'rId5', kind: 'image', para: 2, near: '3．看图作答' }];
  const r = auditDocxObjects({ refs, rels: RELS, claimed: new Set(Object.values(RELS)) });
  assert.equal(r.total, 4);
});

await test('对账：包里躺着但没人引用的图单列，不算漏', () => {
  const r = audit({ claimed: new Set(Object.values(RELS)), mediaFiles: [...Object.values(RELS).filter((p) => p.startsWith('media/')), 'media/image9.png'] });
  assert.deepEqual(r.unclaimed, []);
  assert.deepEqual(r.orphans, ['media/image9.png']);
});

/* ---------- 文字覆盖 ---------- */

const LINES = [
  '2024年山东省春季高考数学试题',
  '1．已知函数f(x)=x²+1，则f(1)=',
  'A．1 B．2 C．3 D．4',
  '2．下列说法正确的是',
  'A．略',
  '二、多项选择题：本题共4小题',
  '3．设集合A={1,2}，则A∩B=',
  '答案：A',
];

await test('文字覆盖：卷头、分节标题、答案行都不误报', () => {
  const r = uncoveredText(LINES, [
    { lineStart: 1, lineEnd: 4 },
    { lineStart: 6, lineEnd: 6 },
  ]);
  assert.equal(r.checked, true);
  assert.deepEqual(r.uncovered, []);
  assert.equal(r.covered, 5);
});

await test('文字覆盖：正文行没进任何题就报出来', () => {
  const lines = [...LINES, '4．若a>0，b>0，则下列不等式一定成立的是'];
  const r = uncoveredText(lines, [
    { lineStart: 1, lineEnd: 4 },
    { lineStart: 6, lineEnd: 6 },
  ]);
  assert.equal(r.uncovered.length, 1);
  assert.equal(r.uncovered[0].index, 8);
  assert.match(r.uncovered[0].text, /不等式/);
  assert.match(coverageLine(r), /4．若a>0/);
});

await test('文字覆盖：lineEnd 含端点（只盖一行时不会多盖下一行）', () => {
  const r = uncoveredText(['1．第一题的问法比较长一点', '2．第二题的问法也比较长'], [{ lineStart: 0, lineEnd: 0 }]);
  assert.equal(r.uncovered.length, 1);
  assert.equal(r.uncovered[0].index, 1);
});

await test('文字覆盖：没有 lines 时明确说「没核对」，不假装 100%', () => {
  const r = uncoveredText([], [{ lineStart: 0, lineEnd: 3 }]);
  assert.equal(r.checked, false);
  assert.deepEqual(r.uncovered, []);
  assert.equal(coverageLine(r), '');
});

await test('正文判定：短行 / 纯符号 / 占位符 / 纯选项骨架都不算', () => {
  assert.equal(looksLikeBody('答案：A'), false);
  assert.equal(looksLikeBody('[[IMG:3]]'), false);
  assert.equal(looksLikeBody('A．1 B．2 C．3 D．4'), false);
  assert.equal(looksLikeBody('① ② ③'), false);
  assert.equal(looksLikeBody('已知函数f(x)在R上单调递增，则实数a的取值范围是'), true);
});

/* ---------- 接进质量报告 ---------- */

await test('质量报告：多出「对象覆盖」「漏读文字」两行', () => {
  const rep = buildQualityReport({
    questions: [{ no: '1', stem: 'x', answer: 'A', solution: 's', tags: ['t'] }],
    sourceText: '1．已知函数',
    objectAudit: { total: 4, bound: 3, unclaimed: [{ name: 'image1.png', near: '1．已知函数', para: 0, kind: 'image' }], orphans: [] },
    coverage: { checked: true, total: 8, covered: 7, uncovered: [{ index: 7, text: '4．若a>0，则不等式' }] },
  });
  const keys = rep.rows.map((r) => r.key);
  assert.ok(keys.includes('objects'));
  assert.ok(keys.includes('coverage'));
  const obj = rep.rows.find((r) => r.key === 'objects');
  assert.equal(obj.value, '3/4');
  assert.equal(obj.level, 'warn', '漏 1 个是 warn');
  assert.match(obj.hint, /image1\.png/);
  const cov = rep.rows.find((r) => r.key === 'coverage');
  assert.equal(cov.value, '1');
  assert.equal(cov.level, 'warn');
});

await test('质量报告：PDF 没有嵌入对象概念，这一行给 na 而不是 0 分', () => {
  const rep = buildQualityReport({ questions: [], objectAudit: null });
  const obj = rep.rows.find((r) => r.key === 'objects');
  assert.equal(obj.level, 'na');
  assert.equal(obj.value, '—');
});

await test('质量报告：漏得多就升级成 bad', () => {
  const rep = buildQualityReport({
    questions: [],
    objectAudit: { total: 5, bound: 2, unclaimed: [{ name: 'a.png' }, { name: 'b.png' }, { name: 'c.png' }] },
  });
  assert.equal(rep.rows.find((r) => r.key === 'objects').level, 'bad');
});

/* ---------- 接线：真代码里确实调了 ---------- */

const parserSrc = readFileSync(new URL('../src/modules/parser/index.js', import.meta.url), 'utf8');
const importerSrc = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
const qrSrc = readFileSync(new URL('../src/modules/importer/quality-report.js', import.meta.url), 'utf8');

await test('接线：parseDocx 用原始 docXml 扫引用（转换后 w:object 就没了）', () => {
  assert.match(parserSrc, /const docxRefs = scanDocxRefs\(docXml\)/);
  assert.match(parserSrc, /refs:\s*docxRefs/);
  assert.match(parserSrc, /audit,\s*\/\/ 对象对账/);
});

await test('接线：DOCX 显式分页符转为 PAGE 标记', () => {
  assert.ok(parserSrc.includes('w:type=') && parserSrc.includes('page'));
  assert.ok(parserSrc.includes('[[PAGE:${docxPage}]]'));
  assert.match(parserSrc, /brokenRelationships/);
});

await test('接线：OLE 读了就算消费，解出的公式把预览图记豁免', () => {
  assert.match(parserSrc, /claimedPaths\.add\(path\)/);
  assert.match(parserSrc, /exemptPaths\.add\(rels\[imgRid\]\)/);
});

await test('接线：页眉页脚 rels 单独解析并豁免', () => {
  assert.match(parserSrc, /_rels\\\/\(header\|footer\)/);
});

await test('跨页原文：DOCX 行区间含末行，并向草稿传递结束页', () => {
  assert.ok(importerSrc.includes('(q.lineEnd ?? start) + 1'), 'DOCX sourceText 必须包含闭区间最后一行');
  assert.ok(importerSrc.includes('pageEnd,'), 'DOCX 草稿必须记录结束页');
});

await test('接线：两条导入通道都算文字覆盖，docx 还带对象对账', () => {
  assert.match(importerSrc, /objectAudit:\s*parsedDoc\.audit/);
  assert.equal((importerSrc.match(/coverage:\s*uncoveredText\(/g) ?? []).length, 2);
});

await test('接线：质量报告渲染行不写死 6 行（卡是按 rows 循环的）', () => {
  assert.match(qrSrc, /key: 'objects'/);
  assert.match(qrSrc, /key: 'coverage'/);
});

/* ---------- 公式是「画」出来的（2023 山东春考数学就是这种卷） ---------- */

const graphXml = '<wps:wsp><wps:wsp><wps:wsp><v:line/><v:line/><v:line/><v:line/><v:line/><v:line/><v:line/><v:line/>';
const gapText = '函数f (x)＝ 的定义域是（ ）． 则角 是（ ）． 则 m＝ 的值是 ． 又 g(x)＝ 的图像关于原点对称';

await test('图形公式：等号后空着 + 满是图形 → 判为「公式是图形」', () => {
  const s = vectorFormulaSignal(graphXml, gapText);
  assert.ok(s.shapes >= 3 && s.lines >= 8);
  assert.ok(s.gaps >= 3, `gaps=${s.gaps}`);
  assert.equal(s.graphOnly, true);
});

await test('图形公式：等号后空着但没图形 → 不判（那该当切题 bug 查，不是「画出来的」）', () => {
  const s = vectorFormulaSignal('', gapText);
  assert.equal(s.graphOnly, false);
});

await test('图形公式：有图形但公式齐全 → 不判（普通插图卷）', () => {
  const s = vectorFormulaSignal(graphXml, '已知 a＝2，b＝3，则 a+b＝5． 求 c＝4 的值．');
  assert.equal(s.gaps, 0);
  assert.equal(s.graphOnly, false);
});

await test('图形公式：填空横线 / 等号后有内容都不算空缺', () => {
  assert.equal(vectorFormulaSignal(graphXml, '则实数 m＝____． 又 a＝2，b＝(3，4)．').gaps, 0);
});

await test('图形公式：等号后跟空格再跟标点的**不算**空缺（那是填空题作答横线）', () => {
  // 实测 2023 卷有 3 处 `m＝       ．`，一开始被当成「公式缺失」报了假警报。
  // 真正的空缺是「等号后空格接中文」：`f (x)＝ 的定义域`。
  assert.equal(vectorFormulaSignal(graphXml, 'x＝． y＝ ， z＝      ．').gaps, 0);
});

await test('图形公式：提示文案说清楚「改规则拿不回来」，并给出另存 PDF + AI 认公式的路', () => {
  const line = vectorFormulaLine(vectorFormulaSignal(graphXml, gapText));
  assert.match(line, /矢量图形/);
  assert.match(line, /另存为 PDF/);
  assert.match(line, /AI 认公式/);
  assert.match(line, /改规则也拿不回来/);
});

await test('图形公式：干净卷不出这句（不刷屏）', () => {
  assert.equal(vectorFormulaLine(vectorFormulaSignal('', '已知 a＝2．')), '');
});

await test('接线：Word 导入把这条放在警告最前面，别被别的提示淹没', () => {
  assert.match(importerSrc, /parsedDoc\.formulaSignal\?\.graphOnly/);
  assert.match(importerSrc, /warnings\.unshift\(vectorFormulaLine/);
});

await test('接线：parseDocx 返回 formulaSignal（用原始 docXml 数图形）', () => {
  const parserSrc = readFileSync('src/modules/parser/index.js', 'utf8');
  assert.match(parserSrc, /const formulaSignal = vectorFormulaSignal\(docXml, lines\.join/);
  assert.match(parserSrc, /formulaSignal,/);
});

console.log(`\n共 ${passed} 项通过`);
if (process.exitCode) console.error('有失败项');
