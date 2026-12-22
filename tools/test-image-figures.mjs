// 图片录入带图回归（2026-11-26）：
//   GLM-OCR 的 ![](page=,bbox=) 以前被 cleanMd 剥掉，整页识别只留下文字，
//   老师导 JPG 后所有题都没图。现在解析框 → 回原页裁图 → 按题号挂 stemImages。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, openFresh, data } from './lib/harness.mjs';

const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
};
const OCR = readFileSync(new URL('./fixtures/2023山东春考数学-第1页-GLMOCR.md', import.meta.url), 'utf8');

const { parseFigureBoxes } = await import('../src/modules/importer/figure-boxes.js');
const { cropFigureBoxes, normalizeBox } = await import('../src/modules/importer/figure-crops.js');
const SRC = (p) => readFileSync(new URL('../src/' + p, import.meta.url), 'utf8');

await test('从真实 GLM-OCR 占位读出 3 张图，题号按最近的「5.」「9.」归属', () => {
  const figs = parseFigureBoxes(OCR);
  assert.equal(figs.length, 3);
  // 新版多带 source 字段（标识框来自占位符还是 layout），核心三字段不变
  assert.deepEqual(
    { no: figs[0].no, page: figs[0].page, bbox: figs[0].bbox },
    { no: '5', page: 0, bbox: [1134, 905, 1440, 1162] },
  );
  assert.equal(figs[1].no, '9');
  assert.equal(figs[2].no, '9');
});

await test('答案区的图形不能混进题干（同题号会有解析辅助图）', () => {
  const md = [
    '5. 如图所示，求函数图像。',
    '![](page=0,bbox=[10,10,100,100])',
    '参考答案与试题解析',
    '5. 解析：作辅助线如图。',
    '![](page=0,bbox=[20,20,120,120])',
  ].join('\n');
  const figs = parseFigureBoxes(md);
  assert.equal(figs.length, 1);
  assert.deepEqual(figs[0].bbox, [10, 10, 100, 100]);
});

await test('并排题图：图框纵向压住相邻题 band 时，唯一提示「如图」的题优先', () => {
  const md = [
    '8. 如图所示，已知直线 m 与 l 垂直。',
    '9. 某运动队进行接力赛排列组合。',
    '![](page=2,bbox=[981,1163,1191,1347])',
  ].join('\n');
  const layout = [[
    { label: 'text', bbox_2d: [10, 1155, 973, 1242], content: '8. 如图所示，已知直线 m 与 l 垂直。' },
    { label: 'text', bbox_2d: [10, 1220, 973, 1300], content: '9. 某运动队进行接力赛排列组合。' },
  ]];
  const figs = parseFigureBoxes(md, layout);
  assert.equal(figs.length, 1);
  assert.equal(figs[0].no, '8', '不能因 OCR 文本流先出现第9题而把并排图错挂给第9题');
});

await test('并排题图：没有唯一图指示词时不猜，保留未归属状态', () => {
  const md = [
    '8. 直线 m 与 l 的关系。',
    '9. 某运动队进行接力赛排列组合。',
    '![](page=2,bbox=[981,1163,1191,1347])',
  ].join('\n');
  const layout = [[
    { label: 'text', bbox_2d: [10, 1155, 973, 1242], content: '8. 直线 m 与 l 的关系。' },
    { label: 'text', bbox_2d: [10, 1220, 973, 1300], content: '9. 某运动队进行接力赛排列组合。' },
  ]];
  const figs = parseFigureBoxes(md, layout);
  assert.equal(figs.length, 1, '歧义图必须保留记录，不能丢弃或挂到最近题号');
  assert.equal(figs[0].no, '', '歧义图不得归属任何题目');
  assert.equal(figs[0].unassigned, true);
  assert.equal(figs[0].reason, 'ambiguous-layout-owner');
  assert.deepEqual(figs[0].candidateNos, ['8', '9']);
});

await test('并排题图：两题都提示有图时不猜，图注仍优先', () => {
  const md = [
    '8. 如图所示，求直线。',
    '9. 图中阴影部分的面积。',
    '![](page=2,bbox=[981,1163,1191,1347])',
    '第9题图',
  ].join('\n');
  const layout = [[
    { label: 'text', bbox_2d: [10, 1155, 973, 1242], content: '8. 如图所示，求直线。' },
    { label: 'text', bbox_2d: [10, 1220, 973, 1300], content: '9. 图中阴影部分的面积。' },
  ]];
  const figs = parseFigureBoxes(md, layout);
  assert.equal(figs[0].no, '9', '图注优先级高于空间启发式');
});

await test('原有两题之间的 R2 空隙规则保持不变', () => {
  const md = [
    '12. 求函数值。',
    '![](page=2,bbox=[100,170,300,210])',
    '13. 如图所示，求圆柱体积。',
  ].join('\n');
  const layout = [[
    { label: 'text', bbox_2d: [10, 100, 500, 160], content: '12. 求函数值。' },
    { label: 'text', bbox_2d: [10, 220, 500, 280], content: '13. 如图所示，求圆柱体积。' },
  ]];
  const figs = parseFigureBoxes(md, layout);
  assert.equal(figs[0].no, '13');
});

await test('S59 回归：相邻两题都声明需要图片、无图注时必须保留未归属', () => {
  const md = [
    '8. 如图所示，求直线 m 与 l 的关系。',
    '9. 图中阴影部分的面积。',
    '![](page=2,bbox=[981,1163,1191,1347])',
  ].join('\\n');
  const layout = [[
    { label: 'text', bbox_2d: [10, 1155, 973, 1242], content: '8. 如图所示，求直线 m 与 l 的关系。' },
    { label: 'text', bbox_2d: [10, 1220, 973, 1300], content: '9. 图中阴影部分的面积。' },
  ]];
  const figs = parseFigureBoxes(md, layout);
  assert.equal(figs.length, 1, '歧义图片必须保留，不能丢弃');
  assert.equal(figs[0].no, '', '不能静默挂到最近题号（尤其不能挂给第9题）');
  assert.equal(figs[0].unassigned, true);
  assert.equal(figs[0].reason, 'ambiguous-layout-owner');
});

await test('裁图：坏框/小框丢弃，好框按题号裁出', async () => {
  const cropper = {
    width: 1468, height: 2052,
    crop(box) { return 'data:image/jpeg;base64,' + Buffer.from(JSON.stringify(box)).toString('base64'); },
  };
  const out = await cropFigureBoxes('data:image/jpeg;base64,AA', [
    { no: '5', page: 0, bbox: [1134, 905, 1440, 1162] },
    { no: '9', page: 0, bbox: [1400, 1598, 2000, 1726] }, // 右边越界，钳回页内
    { no: '', page: 0, bbox: [0, 0, 300, 300] },          // 没题号：不挂
    { no: '', page: 0, bbox: [400, 400, 700, 700], unassigned: true, reason: 'ambiguous-layout-owner', candidateNos: ['8', '9'] },
    { no: '7', page: 0, bbox: [1, 1, 3, 3] },             // 噪声框：丢弃
  ], { cropper });
  assert.equal(out.length, 3, '未归属图也必须保留元数据');
  assert.equal(out[0].no, '5');
  assert.equal(out[1].no, '9');
  assert.deepEqual(out[0].bbox, [1134, 905, 1440, 1162]);
  assert.equal(out[1].bbox[2], 1468, '越界坐标要钳到页宽');
  assert.equal(out[2].unassigned, true);
  assert.deepEqual(out[2].candidateNos, ['8', '9']);
  assert.equal(out[2].dataUrl, undefined, '歧义图不能复制挂到候选题');
  assert.equal(normalizeBox([1, 1, 3, 3], 100, 100), null);
});

await test('歧义图信息保存在校对草稿', () => {
  assert.ok(SRC('modules/importer/build-draft.js').includes('figureConflictDetails'));
  assert.ok(SRC('modules/proof/index.js').includes('figureConflictDetails'));
  assert.ok(SRC('modules/proof/approval.js').includes('IMAGE_CONFLICT'));
});

await test('裁图不可用时仍保留歧义图原页坐标与候选题号', async () => {
  const out = await cropFigureBoxes('not-a-decodable-image', [{ no: '', page: 1, bbox: [20, 30, 120, 130], unassigned: true, candidateNos: ['8', '9'] }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].unassigned, true);
  assert.deepEqual(out[0].candidateNos, ['8', '9']);
});

await test('识别层一路透传 figures，AI 在 cleanMd 之前就已读走图片框', () => {
  const ai = SRC('modules/ai/index.js');
  assert.ok(ai.includes('parseFigureBoxes(j.text, j.layout)'), '代理通道要在清洗前读框，并带上 layout 补表格框');
  assert.ok(ai.includes('figures: parseFigureBoxes(raw, j.layout)'), '直连通道同样要读框并带 layout');
  const route = SRC('modules/importer/route.js');
  assert.ok(route.includes('figures: r?.figures ?? []'));
  const rec = SRC('modules/importer/recognize.js');
  assert.ok(rec.includes('winner.figures?.length'));
  assert.ok(rec.includes('figures: out.figures ?? []'), '缓存也要存图框');
});

await test('真实图片导入：第 5/9 题的草稿带上了从原页裁出的图', async () => {
  await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

  // 用真实 OCR 结果冒充云端返回；页图用假 canvas，只记录裁切坐标，不依赖浏览器。
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true, status: 200,
    json: async () => ({ ok: true, text: OCR, model: 'glm-ocr' }),
  });
  globalThis.Image = class {
    constructor() { this.naturalWidth = 1468; this.naturalHeight = 2052; }
    set src(_v) { queueMicrotask(() => this.onload?.()); }
  };
  globalThis.document = {
    createElement() {
      const c = { width: 0, height: 0, box: null };
      c.getContext = () => ({
        fillStyle: '', fillRect() {},
        drawImage(_img, sx, sy, sw) { c.box = [sx, sy, sw]; },
      });
      c.toDataURL = () => 'data:image/jpeg;base64,' + Buffer.from(JSON.stringify(c.box)).toString('base64');
      return c;
    },
  };
  mem.set('tiku.cloud.config', JSON.stringify({ server: 'http://127.0.0.1:8787', token: 'test' }));

  try {
    const imp = await import('../src/modules/importer/index.js');
    const proof = await import('../src/modules/proof/index.js');
    const r = await imp.importImage('data:image/jpeg;base64,QUJD');
    assert.equal(r.figures, 3, `应裁出 3 张图，实际 ${r.figures}`);
    assert.ok(r.warnings.some((w) => /图形/.test(w)));
    const rows = await proof.list();
    const q5 = rows.find((q) => String(q.no) === '5');
    const q9 = rows.find((q) => String(q.no) === '9');
    assert.ok(q5?.stemImages?.length, '第 5 题没挂图');
    assert.equal(q9?.stemImages?.length, 2, '第 9 题应挂两个三视图');
    const box = JSON.parse(Buffer.from(q5.stemImages[0].split(',')[1], 'base64').toString());
    assert.ok(Array.isArray(box) && box.length === 3, '裁图应带着框坐标落到草稿');
  } finally {
    globalThis.fetch = prevFetch;
    delete globalThis.Image;
    delete globalThis.document;
    await data.close?.().catch?.(() => {});
  }
});
