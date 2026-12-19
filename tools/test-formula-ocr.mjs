// 公式图 OCR 替换回归（2026-11-09）
// 验证「带图片 OCR 的数学卷：识别完成后用公式代替图片内容」：
//   ① OLE 预览图（kind=formula）OCR 成功后换成 $latex$、不再保留图片；
//   ② 认不出时保留原图（formulaImages 回退），不丢内容；
//   ③ 多个公式按文档顺序配对、不错位。
// 这里直接喂 ocrMap（模拟 OCR 成功/失败结果），不依赖浏览器/模型，确定性可测。
// 注意：formulaImgIdxs 里的值是 images 数组的真实下标，故测试里按需把图放到对应下标。
import { replaceFormulaMarkers, replaceImageMarkersWithLatex } from '../src/modules/importer/markers.js';
import { strict as assert } from 'node:assert';

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed += 1; console.log('  ✓', name); }
  catch (e) { failed += 1; console.log('  ✗', name, '\n     ', e.message); }
}

console.log('公式图 OCR 替换回归');

// Case B：只有〔公式〕占位，formula 图片下标已按文档顺序配对
await test('〔公式〕OCR 成功 → 换成 $latex$，formulaImages 为空', () => {
  const ocrMap = new Map([[3, 'x^2+1']]);
  const images = []; images[3] = { kind: 'formula', dataUrl: 'data:image/png;base64,AAA' };
  const { stem, formulaImages } = replaceFormulaMarkers('函数 f（〔公式〕）的值域为', [3], ocrMap, images);
  assert.ok(stem.includes('$x^2+1$'), `应替换成公式：${stem}`);
  assert.ok(!stem.includes('〔公式〕'), `不应残留占位：${stem}`);
  assert.equal(formulaImages.length, 0, '成功时不应保留图片');
});

await test('〔公式〕OCR 失败 → 保留占位、原图进 formulaImages', () => {
  const ocrMap = new Map();   // 3 不在 map 里 = 没认出来
  const images = []; images[3] = { kind: 'formula', dataUrl: 'data:image/png;base64,AAA' };
  const { stem, formulaImages } = replaceFormulaMarkers('函数 f（〔公式〕）', [3], ocrMap, images);
  assert.ok(stem.includes('〔公式〕'), `应保留占位：${stem}`);
  assert.equal(formulaImages.length, 1, '原图应进 formulaImages');
  assert.equal(formulaImages[0], 'data:image/png;base64,AAA');
});

// Case A：〔公式〕[[IMG:3]]，applyOcr 已先把 [[IMG:3]] 换成 $latex$（替换时带空格）
await test('Case A：〔公式〕后紧跟已替换的 $latex$ → 直接采用，不重复消耗配对位', () => {
  const ocrMap = new Map([[3, 'x^2']]);
  const images = []; images[3] = { kind: 'formula', dataUrl: 'data:image/png;base64,AAA' };
  const afterOcr = replaceImageMarkersWithLatex('函数（〔公式〕[[IMG:3]]）', ocrMap);
  const { stem, formulaImages } = replaceFormulaMarkers(afterOcr, [3, 7], ocrMap, images);
  assert.ok(stem.includes('$x^2$'), `应含公式：${stem}`);
  assert.ok(!stem.includes('〔公式〕'), `不应残留占位：${stem}`);
  assert.equal(formulaImages.length, 0);
});

await test('多个公式顺序不错位：〔公式〕①→IMG3(成功) 〔公式〕②→IMG7(失败)', () => {
  const ocrMap = new Map([[3, 'a+b']]);   // 7 失败
  const images = []; images[3] = { kind: 'formula', dataUrl: 'data:img/png;base64,AAA' };
  images[7] = { kind: 'formula', dataUrl: 'data:img/png;base64,BBB' };
  const text = '甲（〔公式〕）乙（〔公式〕）';
  const { stem, formulaImages } = replaceFormulaMarkers(text, [3, 7], ocrMap, images);
  assert.ok(stem.includes('$a+b$'), `①应替换：${stem}`);
  assert.ok(stem.includes('〔公式〕'), `②应保留占位：${stem}`);
  assert.equal(formulaImages.length, 1, '只第②个失败应只保留 1 张');
  assert.equal(formulaImages[0], 'data:img/png;base64,BBB');
});

console.log(`\n通过 ${passed} 项，失败 ${failed} 项\n`);
process.exit(failed ? 1 : 0);
