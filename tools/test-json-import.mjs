// JSON 题目录入：别的 AI / 老师给结构化题卡，本机直接建草稿。
// 验证：模板合法、字段映射、图片归属、别名、同题号合并、坏文件报错、importFile 路由。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openFresh, test, summary } from './lib/harness.mjs';
import * as proof from '../src/modules/proof/index.js';
import * as importer from '../src/modules/importer/index.js';
import { importJson, jsonTemplate } from '../src/modules/importer/json.js';

console.log('\nJSON 题目录入\n');
await openFresh({ login: { account: '13800000001', password: 'zhang12345' } });

const bytes = (obj) => new TextEncoder().encode(typeof obj === 'string' ? obj : JSON.stringify(obj));
const row = async (no) => (await proof.list()).find((x) => String(x.no) === String(no));

await test('页面下载的 JSON 示例本身合法，且字段齐全', () => {
  const raw = jsonTemplate();
  const j = JSON.parse(raw);
  assert.ok(Array.isArray(j.questions) && j.questions.length >= 2);
  assert.ok(j.questions[0].stem && j.questions[0].options && j.questions[0].answer);
  assert.ok(j._字段说明.images.includes('data:image'));
});

await test('标准 JSON：题干/选项/答案/解析/题型都进草稿，图挂到题上', async () => {
  const r = await importJson('样卷.json', bytes({
    title: 'JSON 实测卷',
    questions: [{
      no: 901, stem: '已知集合 A={0,1}，求子集个数（ ）',
      options: ['A. 2', 'B. 3', 'C. 4', 'D. 8'],
      answer: 'C', solution: '子集个数为 2^2=4', type: 'choice', score: 5,
      images: ['data:image/png;base64,AAA'],
    }],
  }), { subject: 'math' });
  assert.equal(r.kind, 'json');
  assert.equal(r.parsed, 1);
  assert.equal(r.created, 1);
  assert.equal(r.answers, 1);
  assert.equal(r.title, 'JSON 实测卷');
  const q = await row(901);
  assert.ok(q, '草稿应建出来');
  assert.match(q.stem, /子集个数/);
  assert.equal(q.options.length, 4);
  assert.equal(q.answer, 'C');
  assert.match(q.solution, /2\^2=4|2^2=4/);
  assert.equal(q.type, 'choice');
  assert.deepEqual(q.stemImages, ['data:image/png;base64,AAA'], '校对页只认 stemImages');
  assert.match(q.source, /JSON 导入/);
});

await test('字段别名与对象选项：question / choices / {key,text} / 答案 / 解析', async () => {
  const r = await importJson('别名.json', bytes({
    items: [{
      number: 902, question: '函数 f(x)=x+1 的定义域是（ ）',
      choices: [{ key: 'A', text: 'R' }, { key: 'B', text: '[0,+∞)' }],
      答案: 'A', 解析: '一次函数定义域为全体实数', 题型: '选择题',
    }],
  }));
  assert.equal(r.created, 1);
  const q = await row(902);
  assert.match(q.stem, /定义域/);
  assert.deepEqual(q.options, ['A. R', 'B. [0,+∞)']);
  assert.equal(q.answer, 'A');
  assert.equal(q.type, 'choice');
});

await test('本地路径图片跳过并明说，data URL / http 链接保留', async () => {
  const r = await importJson('图.json', bytes({
    questions: [{
      no: 903, stem: '如图所示，求角 A',
      images: ['data:image/jpeg;base64,BBB', 'https://example.com/a.png', 'C:/Users/me/a.png'],
    }],
  }));
  assert.equal(r.created, 1);
  assert.ok(r.warnings.some((w) => w.includes('C:/Users/me/a.png') && w.includes('已跳过')));
  const q = await row(903);
  assert.deepEqual(q.stemImages, ['data:image/jpeg;base64,BBB', 'https://example.com/a.png']);
});

await test('同题号重复合并：题干取最长、选项并集，不堆两条草稿', async () => {
  const r = await importJson('重复.json', bytes({
    questions: [
      { no: 904, stem: '已知 a>b，判断', options: ['A. 对'] },
      { no: 904, stem: '已知 a>b，判断下列不等式一定成立的是', options: ['A. 对', 'B. 错'], answer: 'A' },
    ],
  }));
  assert.equal(r.parsed, 1);
  assert.equal(r.created, 1);
  assert.ok(r.warnings.some((w) => w.includes('同题号重复')));
  const q = await row(904);
  assert.match(q.stem, /下列不等式/);
  assert.deepEqual(q.options, ['A. 对', 'B. 错']);
  assert.equal(q.answer, 'A');
});

await test('直接给数组也能导；坏 JSON 报中文错、不静默吞掉', async () => {
  const ok = await importJson('数组.json', bytes([{ no: 905, stem: '填空：1+1=___', answer: '2' }]));
  assert.equal(ok.created, 1);
  assert.equal((await row(905)).answer, '2');
  await assert.rejects(
    () => importJson('坏.json', bytes('{ this is not json')),
    /JSON 读不了/,
  );
  await assert.rejects(
    () => importJson('空.json', bytes({ title: '没有题' })),
    /没找到题目/,
  );
});

await test('PaddleOCR-VL 结果 JSON：parsing_res_list 直接切成题，图片缺失明说', async () => {
  const img = (name) => `<div style="text-align:center"><img src="imgs/${name}" alt="Image" /></div>`;
  const paddle = [{
    prunedResult: {
      parsing_res_list: [
        { block_label: 'doc_title', block_content: '# 山东省 2021 年普通高校招生（春季）考试', block_bbox: [0, 0, 100, 10] },
        { block_label: 'doc_title', block_content: '# 数 学', block_bbox: [0, 10, 100, 20] },
        { block_label: 'aside_text', block_content: '姓名', block_bbox: [0, 20, 20, 40] },
        { block_label: 'paragraph_title', block_content: '## 一、选择题', block_bbox: [0, 40, 100, 60] },
        {
          block_label: 'text',
          block_content: '1. 已知集合 A={0,1}，则子集个数是（ ）\n\nA. 2 B. 3 C. 4 D. 8',
          block_bbox: [0, 60, 100, 120],
        },
        { block_label: 'text', block_content: '2. 已知函数图像如图所示，则（ ）', block_bbox: [0, 120, 100, 160] },
        { block_label: 'image', block_content: img('stem.jpg'), block_bbox: [10, 160, 90, 220] },
        { block_label: 'text', block_content: 'A.', block_bbox: [0, 220, 20, 240] },
        { block_label: 'image', block_content: img('a.jpg'), block_bbox: [10, 240, 90, 300] },
        { block_label: 'text', block_content: 'B.', block_bbox: [0, 300, 20, 320] },
        { block_label: 'image', block_content: img('b.jpg'), block_bbox: [10, 320, 90, 380] },
        { block_label: 'text', block_content: 'C.', block_bbox: [0, 380, 20, 400] },
        { block_label: 'image', block_content: img('c.jpg'), block_bbox: [10, 400, 90, 460] },
        { block_label: 'text', block_content: 'D.', block_bbox: [0, 460, 20, 480] },
        {
          block_label: 'text',
          block_content: '3. 下表给出了 f(x) 的值\n\n$\\underline{\\text{山东省2021年普通高校招生（春季）考试}}$',
          block_bbox: [0, 480, 100, 540],
        },
        {
          block_label: 'table',
          block_content: '<table><tr><td>x</td><td>0</td></tr><tr><td>y</td><td>1</td></tr></table>',
          block_bbox: [0, 540, 100, 600],
        },
        { block_label: 'text', block_content: '则 f(0)=（ ）\n\nA. 0 B. 1 C. 2 D. 3', block_bbox: [0, 600, 100, 660] },
        { block_label: 'footer', block_content: '山东省2021年普通高校招生（春季）考试', block_bbox: [0, 660, 100, 680] },
      ],
    },
  }];
  const r = await importJson('21-1.jpg_by_PaddleOCR-VL-1.6.json', bytes(paddle), { subject: 'math' });
  assert.equal(r.kind, 'json');
  assert.equal(r.parsed, 3);
  assert.equal(r.created, 3);
  assert.match(r.title, /山东省 2021/);
  assert.ok(r.warnings.some((w) => w.includes('还有 4 张图没补上')), JSON.stringify(r.warnings));
  const q1 = await row(1);
  const q2 = await row(2);
  const q3 = await row(3);
  assert.equal(q1.options.length, 4);
  assert.ok(q2.options.every((o) => o.includes('见图')), `选项图应留占位：${q2.options.join(' / ')}`);
  assert.doesNotMatch(q3.stem, /山东省2021/);
  assert.deepEqual(q3.tables?.[0]?.rows, [['x', '0'], ['y', '1']], 'Paddle 表格要进结构化 tables，校对页才画得出表格');
  assert.doesNotMatch(q3.stem, /\[\[TBL|<table>|【表】/, '占位和源码不该泄进题干');
  assert.equal(q3.options.length, 4);
  for (const q of [q1, q2, q3]) assert.doesNotMatch(`${q.stem}\n${q.options.join('\n')}`, /\[\[(?:IMG|PAGE):/);
});

await test('Paddle 服务结果 markdown.images 自带图片：base64 / 签名 URL 直接落草稿', async () => {
  const stem = 'data:image/jpeg;base64,STEMIMG';
  const option = 'data:image/jpeg;base64,OPTIONIMG';
  const blocks = [
    { block_label: 'text', block_content: '12. 已知函数图像如图所示（ ）', block_bbox: [0, 0, 100, 20] },
    { block_label: 'image', block_content: '<img src="imgs/stem.jpg" />', block_bbox: [10, 20, 90, 80] },
    { block_label: 'text', block_content: 'A.', block_bbox: [0, 80, 20, 100] },
    { block_label: 'image', block_content: '<img src="imgs/a.jpg" />', block_bbox: [10, 100, 90, 160] },
    { block_label: 'text', block_content: 'B. 2', block_bbox: [0, 160, 100, 180] },
  ];
  const base64Paddle = [{ prunedResult: { parsing_res_list: blocks }, markdown: {
    text: '', images: { 'imgs/stem.jpg': stem, 'imgs/a.jpg': option },
  } }];
  const r = await importJson('自带图.json', bytes(base64Paddle), { subject: 'math' });
  assert.equal(r.created, 1);
  assert.ok(r.warnings.some((w) => w.includes('补回 2 张题图')), JSON.stringify(r.warnings));
  const q = await row(12);
  assert.deepEqual(q.stemImages, [stem]);
  assert.deepEqual(q.optionImages[0], [option], '选项图必须按选项槽位存二维数组，否则校对页 .map 会炸');

  // 签名 URL：浏览器里 fetch 会被 CORS 拦，所以不能靠 fetch——URL 必须原样挂进草稿，<img> 自己显示。
  const urlBlocks = structuredClone(blocks).slice(0, 2);
  urlBlocks[0].block_content = '13. 已知函数图像如图所示（ ）';
  const urlPaddle = [{ prunedResult: { parsing_res_list: urlBlocks }, markdown: {
    text: '', images: { 'imgs/stem.jpg': 'https://pplines-online.bj.bcebos.com/stem.jpg?authorization=x' },
  } }];
  const r2 = await importJson('链接图.json', bytes(urlPaddle), { subject: 'math' });
  assert.equal(r2.created, 1);
  assert.ok(r2.warnings.some((w) => w.includes('补回 1 张题图')));
  const q2 = await row(13);
  assert.ok(q2.stemImages.includes('https://pplines-online.bj.bcebos.com/stem.jpg?authorization=x'),
    '签名 URL 必须原样进草稿，不能在浏览器里 fetch');

  // 后端在线时固化成 data URL：图不随签名过期。
  const urlBlocks2 = structuredClone(urlBlocks);
  urlBlocks2[0].block_content = '14. 已知函数图像如图所示（ ）';
  const urlPaddle2 = [{ prunedResult: { parsing_res_list: urlBlocks2 }, markdown: {
    text: '', images: { 'imgs/stem.jpg': 'https://pplines-online.bj.bcebos.com/stem.jpg?authorization=x' },
  } }];
  const r3 = await importJson('固化图.json', bytes(urlPaddle2), {
    subject: 'math',
    fetchImage: async () => 'data:image/jpeg;base64,BAKED',
  });
  assert.equal(r3.created, 1);
  assert.ok(r3.warnings.some((w) => w.includes('1 张已固化为本地图片')));
  const q3 = await row(14);
  assert.ok(q3.stemImages.includes('data:image/jpeg;base64,BAKED'));

  // 后端固化失败（没配/401/过期）：退回签名 URL，图照样挂上，不阻断导入。
  const urlBlocks3 = structuredClone(urlBlocks);
  urlBlocks3[0].block_content = '15. 已知函数图像如图所示（ ）';
  const urlPaddle3 = [{ prunedResult: { parsing_res_list: urlBlocks3 }, markdown: {
    text: '', images: { 'imgs/stem.jpg': 'https://pplines-online.bj.bcebos.com/stem.jpg?authorization=x' },
  } }];
  const r4 = await importJson('兜底图.json', bytes(urlPaddle3), {
    subject: 'math',
    fetchImage: async () => { throw new Error('502'); },
  });
  assert.equal(r4.created, 1);
  const q4 = await row(15);
  assert.ok(q4.stemImages.includes('https://pplines-online.bj.bcebos.com/stem.jpg?authorization=x'));
});

await test('Paddle JSON 配原页图：按 bbox 裁图，题干图进 stemImages、选项图进 optionImages', async () => {
  const paddle = [{
    prunedResult: {
      parsing_res_list: [
        { block_label: 'text', block_content: '11. 已知函数图像如图所示（ ）', block_bbox: [0, 0, 100, 20] },
        { block_label: 'image', block_content: '<img src="imgs/stem.jpg" />', block_bbox: [10, 20, 90, 80] },
        { block_label: 'text', block_content: 'A.', block_bbox: [0, 80, 20, 100] },
        { block_label: 'image', block_content: '<img src="imgs/a.jpg" />', block_bbox: [10, 100, 90, 160] },
        { block_label: 'text', block_content: 'B. 2', block_bbox: [0, 160, 100, 180] },
      ],
    },
  }];
  const cropper = async () => ({
    width: 1000, height: 1000,
    crop: (box) => `data:image/jpeg;base64,CROP_${box.join('_')}`,
  });
  const r = await importJson('配图.json', bytes(paddle), {
    subject: 'math',
    pageImages: ['data:image/jpeg;base64,PAGE'],
    cropper,
  });
  assert.equal(r.created, 1);
  assert.ok(r.warnings.some((w) => w.includes('补回 2 张题图')));
  const q = await row(11);
  assert.equal(q.stemImages.length, 1);
  assert.match(q.stemImages[0], /CROP_10_20_90_80/);
  assert.deepEqual(q.optionImages[0], ['data:image/jpeg;base64,CROP_10_100_90_160']);
});

await test('importFile 按扩展名路由到 JSON 通道', async () => {
  const r = await importer.importFile('路由.json', bytes({
    questions: [{ no: 906, stem: '路由测试题', answer: 'A' }],
  }), { subject: 'math' });
  assert.equal(r.kind, 'json');
  assert.equal(r.created, 1);
  assert.ok(await row(906));
});

await test('JSON 入口只在「更多方式」里，主入口不收 JSON', () => {
  const ui = readFileSync(new URL('../src/screens/import.js', import.meta.url), 'utf8');
  const mainInput = ui.match(/<input type="file" accept="([^"]+)" data-file class="sr-only">/);
  assert.ok(mainInput, '应找到主入口文件输入框');
  assert.ok(!mainInput[1].includes('.json'), '主入口 accept 不应含 .json');
  assert.ok(ui.includes('<section class="intake-section" data-json-card>'), '更多方式里应有 JSON 题卡片');
  assert.ok(/data-intake="json"/.test(ui), '更多方式里应有 JSON 入口 chip');
  assert.ok(ui.includes('data-json-file') && ui.includes('data-json-pick'), 'JSON 应有独立选文件入口');
  assert.ok(ui.includes('data-json-image-file') && ui.includes('data-json-image-pick'), 'Paddle 结果应有可选的原页图补图入口');
  assert.ok(ui.includes('PaddleOCR-VL'), '入口文案要说明也收 PaddleOCR 结果 JSON');
  assert.ok(ui.includes('主入口只收 Word / PDF / 图片'), '拖错地方要给明确去向');
  assert.ok(ui.includes('JSON 题卡请走下面'), '拖 JSON 到主入口要指到更多方式');
});

summary();
