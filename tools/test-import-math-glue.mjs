// 2024 山东春季高考数学（解析版）docx 实测回归：
// 313 个 MathType(MTEF) 公式对象转 LaTeX 时，符号命令与后续字符连写成
//   \Rightarrowb=0、\angleSCO、\alphasin\beta …
// LaTeX 把整串当成不存在的命令 → KaTeX 抛错 → 界面降级露出
// "Rightarrowb" / "sinalpha" 这类裸命令名（老师叫它乱码）。
// 本文件锁死修复，避免回退。测试不依赖任何外部 docx，全部用内联样本。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { normalizeLatex, spaceOutGluedCommands } from '../src/modules/render/normalize.js';
import { mathStr } from '../src/modules/render/index.js';
import { fixFunctionNames } from '../src/modules/parser/mtef.js';
import { buildDraft } from '../src/modules/importer/build-draft.js';
import { vectorPlaceholder } from '../src/modules/parser/wmf.js';
import { replaceFormulaMarkers, attachUrlImages } from '../src/modules/importer/markers.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed += 1; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf-8');

console.log('\nMTEF 公式命令粘连 / 占位符 / 题图回归\n');

test('\\Rightarrowb=0 切成合法命令', () => {
  assert.equal(normalizeLatex('\\Rightarrowb=0'), '\\Rightarrow b=0');
  assert.equal(spaceOutGluedCommands('ax^{2}+bx+2\\Rightarrowd=-1'), 'ax^{2}+bx+2\\Rightarrow d=-1');
});

test('\\angleSCO / \\langle0 / \\Rightarrow2 都切开', () => {
  assert.equal(normalizeLatex('\\angleSCO'), '\\angle SCO');
  assert.equal(spaceOutGluedCommands('\\cos\\angleSCO'), '\\cos\\angle SCO');
  assert.equal(spaceOutGluedCommands('\\Rightarrow2=4'), '\\Rightarrow 2=4');
});

test('切开的裸 sin 还能补回 \\sin（顺序：先分隔、后补函数名）', () => {
  const s = fixFunctionNames(spaceOutGluedCommands('\\alphasin\\beta'));
  assert.equal(s, '\\alpha \\sin\\beta');
  assert.equal(fixFunctionNames(spaceOutGluedCommands('\\alphacos\\beta')), '\\alpha \\cos\\beta');
});

test('合法连写绝不误伤：\\sin\\alpha / \\left\\langle / \\frac / \\infty', () => {
  const samples = [
    '\\sin\\alpha',
    '\\left\\langle x\\right\\rangle',
    '\\frac{1}{2}+\\sqrt{3}',
    '\\infty',
    '\\left(x\\right)=ax^{2}',
    '\\begin{matrix}a & b\\\\c & d\\end{matrix}',
  ];
  for (const s of samples) {
    const out = spaceOutGluedCommands(s);
    assert.ok(!out.includes('\\le ft'), `不能把 \\left 切坏：${out}`);
    assert.ok(!out.includes('\\in fty'), `不能把 \\infty 切坏：${out}`);
    assert.ok(!out.includes('\\si n'), `不能把 \\sin 切坏：${out}`);
    assert.equal(out, s, `合法公式不该被改动：${s} → ${out}`);
  }
  // \subseteqq 是合法命令，normalizeLatex 里有专门预处理，端到端不会走到分隔这一步
  assert.equal(normalizeLatex('\\subseteqq'), '\\subseteq');
});

test('历史脏数据渲染时也被 normalizeLatex 自动修好', () => {
  const html = mathStr('所以$ax^{2}-bx+2=ax^{2}+bx+2\\Rightarrowb=0$.');
  assert.ok(!html.includes('Rightarrowb'), '界面不该再露出裸命令名');
  assert.ok(!html.includes('\\Rightarrow'), '不该露出反斜杠源码');
});

test('机器占位符不露出到界面：[[IMG:3]] / [[TBL:1]]', () => {
  assert.ok(!mathStr('根据双曲线[[IMG:3]]渐近线和一个点易得答案').includes('[[IMG'));
  assert.ok(mathStr('根据双曲线[[IMG:3]]渐近线').includes('双曲线'), '正文不能被吞');
  assert.ok(!mathStr('见表[[TBL:1]]').includes('[[TBL'));
});

test('答案区 ## 重复写法噪声被清掉，只留主答案', () => {
  const d = buildDraft({ no: 1, stem: '椭圆', subject: 'math', answer: '$\\frac{1}{2}$##$0.5$', solution: '' });
  assert.equal(d.answer, '$\\frac{1}{2}$');
  assert.ok(!d.answer.includes('##'));
  const d2 = buildDraft({ no: 2, stem: 'x', subject: 'math', answer: '', solution: '解：##$0.5$ 完' });
  assert.ok(!d2.solution.includes('##'));
});

test('WMF/EMF 占位图是紧凑小图，不再撑满题面', () => {
  const svg = decodeURIComponent(vectorPlaceholder('wmf'));
  assert.ok(svg.includes('width="200"'), svg);
  assert.ok(svg.includes('height="48"'), svg);
  assert.ok(!svg.includes('320'), '老版 320×120 大卡片不能回来');
});

test('公式认不出时保留〔公式〕文字，不挂占位 SVG 到题面', () => {
  const ph = { dataUrl: vectorPlaceholder('wmf'), mime: 'image/svg+xml' };
  const r = replaceFormulaMarkers('〔公式〕', [0], new Map(), [ph]);
  assert.equal(r.formulaImages.length, 0);
  assert.ok(r.stem.includes('〔公式〕'));
  // 真 PNG 回退图仍要保留
  const png = { dataUrl: 'data:image/png;base64,AAAA', mime: 'image/png' };
  const r2 = replaceFormulaMarkers('〔公式〕', [0], new Map(), [png]);
  assert.equal(r2.formulaImages.length, 1);
});

test('源码接线：solution 清洗 / 校对页图片收敛 / normalize 统一分隔', () => {
  const imp = read('src/modules/importer/index.js');
  assert.ok(imp.includes('const solution = stripImg(applyOcr(solutionRaw));'), 'solution 必须和题干/选项同款清洗');
  const proof = read('src/screens/proof.js');
  assert.ok(proof.includes("s.startsWith('data:image/svg+xml')"), 'WMF 占位 SVG 有单独分支');
  assert.ok(proof.includes('〔WMF 公式未转换〕'), '占位只留紧凑文字提示、不再挂灰卡片');
  assert.ok(proof.includes('max-height:96px'), '题图缩到 96px');
  assert.ok(proof.includes('data-img-zoom'), '缩略图可点开看原图');
  assert.ok(proof.includes("openImageZoom({ title: '题图'"), '点开走现成的大图弹窗');
  assert.doesNotMatch(proof, /max-height:150px/, '旧的 150px 兜底渲染已收敛');
  assert.ok(proof.includes('${imageStrip([src])}'), '兜底那段也走统一 imageStrip');
  const norm = read('src/modules/render/normalize.js');
  assert.ok(norm.includes('spaceOutGluedCommands(s)'), 'normalizeLatex 必须统一做命令分隔');
});

test('\\supset eq 合并回 \\supseteq（截图：{0} ⊃ eq∅）', () => {
  const a = normalizeLatex('\\left\\{0\\right\\}\\supset eq\\varnothing');
  assert.ok(a.includes('\\supseteq'), a);
  assert.ok(!/\bsupset eq\b/.test(a), a);
  assert.equal(normalizeLatex('\\subseteq'), '\\subseteq', '合法命令不被改坏');
  assert.equal(normalizeLatex('\\supseteq'), '\\supseteq', '合法命令不被改坏');
});

test('MTEF 误框的不等号还原成 < >，真的向量夹角不动', () => {
  const b = normalizeLatex('\\sin\\alpha\\left\\langle 0,\\cos\\alpha\\right\\rangle 0');
  assert.ok(b.includes('< 0'), b);
  assert.ok(b.includes('> 0'), b);
  assert.ok(!b.includes('\\langle'), b);
  const c = normalizeLatex('\\left\\langle \\vec{a},\\vec{b}\\right\\rangle=90^{\\circ}');
  assert.ok(c.includes('\\left\\langle'), '真的向量夹角要保留');
  assert.ok(c.includes('\\right\\rangle'), c);
});

test('WMF 占位 SVG 不混进题图，且 images 下标不错位', () => {
  const ph = vectorPlaceholder('wmf');
  const png = 'data:image/png;base64,AAAA';
  const r = attachUrlImages([{ stem: 'A [[IMG:0]] B [[IMG:1]]', options: [] }], [ph, png])[0];
  assert.ok(!JSON.stringify(r).includes('data:image/svg+xml'), '占位 SVG 不该出现在任何题图字段');
  assert.ok(r.images.includes(png), '真图仍保留');
  assert.equal(r.stemImages.length, 1, '占位项当「无图」处理，不占位置');
  assert.ok(r.stemImages.includes(png), '真图按原下标挂上，没有串题');
  const imp = read('src/modules/importer/index.js');
  assert.ok(imp.includes("images[i]?.mime === 'image/svg+xml'"), 'withImages 同样按 mime 过滤占位');
});

console.log(`\n通过 ${passed} 项\n`);
