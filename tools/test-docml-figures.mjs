// Word 矢量几何图还原：DrawingML → SVG、图注题号、占位区分、不造假。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  drawingToSvg, captionNo, svgDataUrl, custGeomToPath, prstGeomToSvg, textOf,
} from '../src/modules/parser/docml.js';
import { buildCaptionIndex, captionNear } from '../src/modules/parser/index.js';
import { figuresByNumber } from '../src/modules/importer/index.js';
import { answerHeadStart } from '../src/modules/importer/answer-split.js';

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};

const wrap = (body, cx = 1000000, cy = 800000) =>
  `<w:drawing><wp:anchor><wp:extent cx="${cx}" cy="${cy}"/><a:graphic><a:graphicData><wps:wsp><wps:spPr>${body}</wps:spPr></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>`;

await test('custGeom：moveTo/lnTo/cubicBezTo/close → M/L/C/Z，按 ext 缩放', () => {
  const cust = `<a:custGeom><a:pathLst><a:path w="100" h="100">`
    + `<a:moveTo><a:pt x="0" y="0"/></a:moveTo>`
    + `<a:lnTo><a:pt x="100" y="0"/></a:lnTo>`
    + `<a:cubicBezTo><a:pt x="100" y="50"/><a:pt x="50" y="100"/><a:pt x="0" y="100"/></a:cubicBezTo>`
    + `<a:close/></a:path></a:pathLst></a:custGeom>`;
  const d = custGeomToPath(cust, { x: 0, y: 0, cx: 200, cy: 200 });
  assert.match(d, /^M 0\.00 0\.00/);
  assert.match(d, /L 200\.00 0\.00/);
  assert.match(d, /C 200\.00 100\.00 100\.00 200\.00 0\.00 200\.00/);
  assert.match(d, /Z/);
});

await test('预设几何：rect/ellipse/triangle/line 都能出图元；认不出的画框不静默丢', () => {
  const box = { x: 10, y: 20, cx: 100, cy: 50 };
  assert.match(prstGeomToSvg('rect', box), /^<rect /);
  assert.match(prstGeomToSvg('ellipse', box), /^<ellipse /);
  assert.match(prstGeomToSvg('triangle', box), /^<polygon /);
  assert.match(prstGeomToSvg('line', box), /^<line /);
  const unknown = prstGeomToSvg('flowChartFoo', box);
  assert.match(unknown, /^<rect /);
  assert.match(unknown, /stroke-dasharray/, '认不出要留虚线框，不能静默丢');
});

await test('文字：顶点字母/坐标轴标签/图注都能取出来', () => {
  const wsp = `<wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>（第13题图）</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>`;
  assert.equal(textOf(wsp), '（第13题图）');
});

await test('图注题号：「（第13题图）」「第 5 题图」都能抠出来', () => {
  assert.equal(captionNo('（第13题图）'), '13');
  assert.equal(captionNo('第 5 题图'), '5');
  assert.equal(captionNo('（第25题图1）'), '25');
  assert.equal(captionNo('甲的图像'), '');
});

await test('图里的公式要显示成人看得懂的 1/2，不能露出 $\\frac{}{}$ 源码', () => {
  const wsp = '<wps:wsp><wps:txbx><w:txbxContent><w:p><w:r>'
    + '<w:t>y＝3sin($\\frac{1}{2}$x)</w:t>'
    + '</w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>';
  const t = textOf(wsp);
  assert.ok(!t.includes('\\frac'), `不该露出 LaTeX 命令，实际 ${t}`);
  assert.match(t, /1\/2/);
});

await test('整块转换：有形状就出 SVG，画布按包围盒收紧（不留大片空白）', () => {
  const xml = wrap(
    `<a:xfrm><a:off x="100000" y="200000"/><a:ext cx="300000" cy="400000"/></a:xfrm>`
    + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>`
    + `<a:ln w="9525"><a:solidFill><a:sysClr val="windowText" lastClr="000000"/></a:solidFill></a:ln>`,
  );
  const r = drawingToSvg(xml);
  assert.ok(r, '应转出 SVG');
  assert.match(r.svg, /<svg /);
  assert.match(r.svg, /<rect /);
  assert.match(r.svg, /viewBox="[\d.-]+ [\d.-]+ [\d.-]+ [\d.-]+"/);
  // SVG 用户单位已换成 pt：原始 extent 1000000 EMU = 78.7pt，收紧后应接近 300000 EMU ≈ 23.6pt
  const vb = /viewBox="(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+)"/.exec(r.svg);
  assert.ok(Number(vb[3]) < 40, `画布应收紧，实际宽 ${vb[3]}pt`);
});

await test('组合图形：wgp/wpg:grpSp 多层 chOff/chExt 串联，文字不能被甩到画布外', () => {
  // 复刻 2023 山东春考第18题图的变换链：外层 chOff=894680，内层 chExt=2295×2658（放大约 635 倍）。
  // 旧代码只递归 wpg:wgp、漏掉 wpg:grpSp，文字留在 9881 的原始坐标 → 缩成小点。
  const xml = '<w:drawing><wp:anchor><wp:extent cx="1457325" cy="1687830"/><a:graphic><a:graphicData>'
    + '<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1457325" cy="1687830"/>'
    + '<a:chOff x="894680" y="0"/><a:chExt cx="1457325" cy="1687830"/></a:xfrm></wpg:grpSpPr>'
    + '<wpg:grpSp><wpg:grpSpPr><a:xfrm><a:off x="894680" y="0"/><a:ext cx="1457325" cy="1687830"/>'
    + '<a:chOff x="8314" y="3619"/><a:chExt cx="2295" cy="2658"/></a:xfrm></wpg:grpSpPr>'
    + '<wps:wsp><wps:spPr><a:xfrm><a:off x="9881" y="4754"/><a:ext cx="1905" cy="1905"/></a:xfrm>'
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>'
    + '<wps:txbx><w:txbxContent><w:p><w:r><w:t>A</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>'
    + '</wpg:grpSp></wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing>';
  const r = drawingToSvg(xml);
  assert.ok(r, '应转出 SVG');
  const m = /<text x="(-?[\d.]+)" y="(-?[\d.]+)"/.exec(r.svg);
  assert.ok(m, '应有文字标注');
  const x = Number(m[1]); const y = Number(m[2]);
  // 手算：box.x = 9881×635 − (894680 + 8314×635) = 995045 EMU ≈ 78.35pt；
  // 形状宽 1905×635 EMU ≈ 95.25pt，文字居中即 x≈126pt、y≈104.4pt。
  assert.ok(Math.abs(x - 126) < 2, `文字 x 应落在变换后的形状中心（约 126pt），实际 ${x}`);
  assert.ok(Math.abs(y - 104.4) < 2, `文字 y 应落在变换后的形状中心（约 104pt），实际 ${y}`);
});

await test('flipV：custGeom 曲线带垂直翻转时不能画到图外', () => {
  const cust = '<a:custGeom><a:pathLst><a:path w="100" h="100">'
    + '<a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="100"/></a:lnTo>'
    + '</a:path></a:pathLst></a:custGeom>';
  const normal = custGeomToPath(cust, { cx: 100, cy: 100 });
  const flipped = custGeomToPath(cust, { cx: 100, cy: 100 }, '<a:xfrm flipV="1">');
  assert.match(normal, /^M 0\.00 0\.00 L 100\.00 100\.00/);
  assert.match(flipped, /^M 0\.00 100\.00 L 100\.00 0\.00/);
});

await test('整块转换：a:xfrm 开标签上的 flipH 必须传到直线，不能漏成短斜线', () => {
  // 复刻 2023 山东春考第27题 B→A 虚线：漏掉 flipH 会从「左下→右上」变成「左上→右下」。
  const xml = wrap(
    '<a:xfrm flipH="1"><a:off x="100000" y="200000"/><a:ext cx="300000" cy="200000"/></a:xfrm>'
    + '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>',
  );
  const r = drawingToSvg(xml);
  const m = /<line x1="([\d.]+)" y1="([\d.]+)" x2="([\d.]+)" y2="([\d.]+)"/.exec(r.svg);
  assert.ok(m, '应画出直线');
  // box = x 7.87pt, y 15.75pt, w 23.62pt, h 15.75pt；flipH 后 x1 应在右边。
  assert.ok(Math.abs(Number(m[1]) - 31.5) < 0.5, `x1 应在右边（≈31.5pt），实际 ${m[1]}`);
  assert.ok(Math.abs(Number(m[3]) - 7.87) < 0.5, `x2 应在左边（≈7.87pt），实际 ${m[3]}`);
});

await test('a:xfrm rot=270°：竖轴不能再画成横轴', () => {
  // 2023 山东春考第5/13/18/25/30 题的坐标轴都用 rot="16200000" 表示转 270°。
  // 旧代码只读 flip、不读 rot，横着的 straightConnector1 直接被当横轴用。
  const xml = wrap(
    '<a:xfrm rot="16200000"><a:off x="100000" y="200000"/><a:ext cx="300000" cy="0"/></a:xfrm>'
    + '<a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom>',
  );
  const r = drawingToSvg(xml);
  assert.match(r.svg, /transform="rotate\(270 [\d.-]+ [\d.-]+\)"/, '旋转角必须进 SVG');
  const vb = /viewBox="[\d.-]+ [\d.-]+ ([\d.-]+) ([\d.-]+)"/.exec(r.svg);
  assert.ok(Number(vb[2]) > Number(vb[1]), `旋转后画布应比宽更高，实际宽×高 ${vb[1]}×${vb[2]}`);
});

await test('箭头：a:tailEnd 必须在 SVG 里画出 marker，不能只剩一根光杆', () => {
  const xml = wrap(
    '<a:xfrm><a:off x="0" y="0"/><a:ext cx="300000" cy="0"/></a:xfrm>'
    + '<a:prstGeom prst="line"><a:avLst/></a:prstGeom>'
    + '<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill>'
    + '<a:tailEnd type="triangle"/></a:ln>',
  );
  const r = drawingToSvg(xml);
  assert.match(r.svg, /<defs><marker id="arrow-000000"/, '箭头 marker 要内嵌在 SVG 里');
  assert.match(r.svg, /marker-end="url\(#arrow-000000\)"/);
});

await test('组容器 flipH：子形状要跟着镜像，不能停在原坐标', () => {
  const xml = '<w:drawing><wp:anchor><wp:extent cx="1000000" cy="500000"/><a:graphic><a:graphicData>'
    + '<wpg:wgp><wpg:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/>'
    + '<a:chOff x="0" y="0"/><a:chExt cx="1000000" cy="500000"/></a:xfrm></wpg:grpSpPr>'
    + '<wpg:grpSp><wpg:grpSpPr><a:xfrm flipH="1"><a:off x="200000" y="0"/><a:ext cx="400000" cy="300000"/>'
    + '<a:chOff x="0" y="0"/><a:chExt cx="400000" cy="300000"/></a:xfrm></wpg:grpSpPr>'
    + '<wps:wsp><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100000" cy="100000"/></a:xfrm>'
    + '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>'
    + '<wps:txbx><w:txbxContent><w:p><w:r><w:t>P</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp>'
    + '</wpg:grpSp></wpg:wgp></a:graphicData></a:graphic></wp:anchor></w:drawing>';
  const r = drawingToSvg(xml);
  const m = /<text x="([\d.-]+)"/.exec(r.svg);
  assert.ok(m, '应有文字标注');
  // 子框 x=0..100000，在 flipH 的组里落到 600000..500000，中心 550000 EMU ≈ 43.31pt
  assert.ok(Math.abs(Number(m[1]) - 43.31) < 1.5, `镜像后文字中心应约 43.3pt，实际 ${m[1]}`);
});

await test('描边色不会被当成填充（以前整块图变黑）', () => {
  const xml = wrap(
    `<a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>`
    + `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>`
    + `<a:ln w="9525"><a:solidFill><a:srgbClr val="000000"/></a:solidFill></a:ln>`,
  );
  const r = drawingToSvg(xml);
  assert.match(r.svg, /fill="none"/, 'noFill 的形状必须是透明填充');
  assert.match(r.svg, /stroke="#000000"/);
});

await test('画不出来返回 null，绝不返回空白图', () => {
  assert.equal(drawingToSvg('<w:drawing><wp:extent cx="0" cy="0"/></w:drawing>'), null);
  assert.equal(drawingToSvg('<w:drawing><wp:extent cx="100" cy="100"/></w:drawing>'), null);
});

await test('dataURL 带 tiku-figure 标记，前端才不会当成 WMF 占位灰条', () => {
  const u = svgDataUrl('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  assert.match(u, /^data:image\/svg\+xml;name=tiku-figure;base64,/);
});

await test('答案区标题判据：独立成行的「数学答案」能被识别，题干里的「答案：C」不算', () => {
  assert.ok(answerHeadStart('题干……\n数学答案\n27.证明……') > 0);
  assert.equal(answerHeadStart('1．下列正确的是（ ）\n答案：C\n下一题'), -1);
});

await test('同题号多图：题干图优先，答案区补画的辅助点不串进题干；只有答案图时才兜底', () => {
  const figs = [
    { no: '27', section: 'question', dataUrl: 'Q27-clean' },
    { no: '27', section: 'answer', dataUrl: 'A27-with-G' },
    { no: '18', section: 'answer', dataUrl: 'A18-only' },
  ];
  const m = figuresByNumber(figs);
  assert.deepEqual(m.get('27'), ['Q27-clean'], '第27题只能用不带 G 的题干图');
  assert.deepEqual(m.get('18'), ['A18-only'], '题干区没图时才用答案区图兜底');
});

await test('接线：parseDocx 在切段落之前先整块取图（文本框里有 w:p 会切碎 drawing）', () => {
  const src = readFileSync(new URL('../src/modules/parser/index.js', import.meta.url), 'utf8');
  const beforeSplit = src.slice(src.indexOf("const re = /<w:drawing>"), src.indexOf('const paragraphs = withTables.split'));
  assert.match(beforeSplit, /drawingToSvg\(block\)/);
  assert.match(beforeSplit, /captionNo\(r\.caption\)\) \|\| captionNear\(/, '题注要图形内优先、正文就近兜底');
  assert.match(src, /figures: images\.filter\(\(x\) => x\.kind === 'figure'\)/);
  assert.match(src, /section: x\.section \?\? 'question'/, 'figure 必须把题干/答案区标记透传给 importer');
});

await test('兜底：图形内无题注时，按图在正文里的位置就近取题注', () => {
  const idx = [
    { at: 100, no: '5' },
    { at: 300, no: '9' },
    { at: 500, no: '13' },
  ];
  // 图在 200~250：后面最近的是 300 的「9」
  assert.equal(captionNear(idx, 200, 50), '9');
  // 图在 400~420：后面最近的是 500 的「13」
  assert.equal(captionNear(idx, 400, 20), '13');
  // 图在最后一条题注之后：退回图前最近的一条
  assert.equal(captionNear(idx, 600, 30), '13');
  // 完全没有索引：空，不瞎猜
  assert.equal(captionNear([], 100, 20), '');
});

await test('题注索引：只收正文里成对的「（第N题图）」，不误收别的 w:t', () => {
  const xml = '<w:p><w:t>题干文字</w:t></w:p>'
    + '<w:p><w:t>（第5题图）</w:t></w:p>'
    + '<w:p><w:t>（第25题图1）</w:t></w:p>'
    + '<w:p><w:t>第X题图</w:t></w:p>';
  const idx = buildCaptionIndex(xml);
  assert.equal(idx.length, 2, '只收两个规范的题注');
  assert.equal(idx[0].no, '5');
  assert.equal(idx[1].no, '25');
  assert.ok(idx[0].at > 0, '要记录 XML 偏移供就近匹配');
});

await test('接线：importer 按图注题号挂 stemImages，不靠浮动图的段落位置', () => {
  const src = readFileSync(new URL('../src/modules/importer/index.js', import.meta.url), 'utf8');
  assert.match(src, /figuresByNo/);
  assert.match(src, /stemImages = \[\.\.\.marksOf\(q\.stem\)\.map\(srcOf\)\.filter\(Boolean\), \.\.\.figsForQ\]/);
  assert.match(src, /x\.kind !== 'figure'/, 'figure 不能重复进普通 images');
});

await test('接线：校对页区分真矢量图与 WMF 占位', () => {
  const src = readFileSync(new URL('../src/screens/proof.js', import.meta.url), 'utf8');
  assert.match(src, /startsWith\('data:image\/svg\+xml'\) && !s\.includes\('tiku-figure'\)/);
});

console.log(`\n通过 ${passed} 项\n`);
