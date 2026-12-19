// PaddleOCR-VL 接入回归：协议、Key 槽位隔离、千帆响应解析、按页计费不瞎算。
// 全部纯函数，不发外部请求、不需要百度 Key。
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import { resolveModel, keySlotFor } from '../server/src/ai-models.js';
import { paddleFileOf, paddleTextOf, paddleLayoutOf, paddleLatexOf, paddleRequestBody,
  aipSubmitParams, aipTaskIdOf, aipQueryStateOf, aipLayoutOf } from '../server/src/paddle.js';
import { costOf } from '../server/src/ai-pricing.js';

await test('模型目录：PaddleOCR-VL 走千帆同步端点，不会被当成 chat 模型', () => {
  const m = resolveModel('paddleocr-vl', 'ocr');
  assert.ok(m, '识别目录里必须有 PaddleOCR-VL');
  assert.equal(m.protocol, 'paddle_ocr');
  assert.equal(m.model, 'paddleocr-vl-0.9b');
  assert.equal(m.vendor, 'paddle');
  assert.match(m.baseUrl, /^https:\/\/qianfan\.baidubce\.com\/v2$/);
  assert.equal(resolveModel('paddleocr-vl', 'chat'), null, '识别模型不能当推理模型');
});

await test('Key 槽位隔离：百度 Key 不会被 DeepSeek 的第二把 Key 挤掉', () => {
  const setup = {
    apiKey: 'zhipu.main.key',
    secondaryApiKey: 'deepseek.second.key',
    paddleApiKey: 'bce-v3/ALTAK-test/paddle',
  };
  assert.equal(keySlotFor('paddle', setup), setup.paddleApiKey);
  assert.equal(keySlotFor('deepseek', setup), setup.secondaryApiKey);
  assert.equal(keySlotFor('zhipu', setup), setup.apiKey);
  // 没填百度专用格时返回 null，上层给 need_vendor_key，绝不拿别家 Key 硬撞
  assert.equal(keySlotFor('paddle', { ...setup, paddleApiKey: '' }), null);
});

await test('入参转换：dataURL 剥成纯 base64，PDF/图片 fileType 正确', () => {
  const png = paddleFileOf('data:image/png;base64,iVBORw0KGgo=');
  assert.equal(png.file, 'iVBORw0KGgo=');
  assert.equal(png.fileType, 1);
  const pdf = paddleFileOf('data:application/pdf;base64,JVBERi0xLjQ=');
  assert.equal(pdf.fileType, 0);
  const url = paddleFileOf('https://example.com/paper.png');
  assert.equal(url.file, 'https://example.com/paper.png');
  assert.equal(url.fileType, null);
  const body = paddleRequestBody('data:image/png;base64,iVBORw0KGgo=', 'paddleocr-vl-0.9b');
  assert.equal(body.model, 'paddleocr-vl-0.9b');
  assert.equal(body.fileType, 1);
  assert.equal(body.useLayoutDetection, true, '保阅读顺序');
});

await test('响应解析：多页 Markdown 拼接，bbox 映射，空结果不瞎编', () => {
  const data = {
    result: {
      layoutParsingResults: [
        { markdown: { text: '第1页 $\\frac{1}{2}$' }, prunedResult: {
          parsing_res_list: [
            { text: '第1题', box: [10, 20, 100, 60] },
            { text: '第2题', position: [10, 80, 90, 40] },
          ],
        } },
        { markdown: { text: '第2页' } },
      ],
    },
  };
  assert.equal(paddleTextOf(data), '第1页 $\\frac{1}{2}$\n\n第2页');
  const layout = paddleLayoutOf(data);
  assert.equal(layout.length, 2);
  assert.deepEqual(layout[0].bbox_2d, [10, 20, 100, 60]);
  assert.deepEqual(layout[1].bbox_2d, [10, 80, 100, 120], 'position [x,y,w,h] 要换成角点');
  assert.equal(paddleTextOf({}), '');
  assert.equal(paddleLayoutOf({ result: { layoutParsingResults: [{}] } }), null, '没坐标就返回 null，让前端退到手动框选');
});

await test('aip 备用端点：提交参数、任务状态、坐标解析', () => {
  const params = aipSubmitParams('data:image/png;base64,iVBORw0KGgo=');
  assert.match(params, /file_data=iVBORw0KGgo/); // 末尾 = 会被 URLSearchParams 编码成 %3D
  assert.match(params, /file_name=paper\.png/);
  assert.match(params, /return_span_boxes=true/);
  assert.equal(aipTaskIdOf({ error_code: 0, result: { task_id: 'task-abc' } }).taskId, 'task-abc');
  assert.equal(aipTaskIdOf({ error_code: 18, error_msg: 'qps' }).error, 'paddle_qps_limited');
  assert.equal(aipQueryStateOf({ error_code: 0, result: { status: 'running' } }).status, 'pending');
  const done = aipQueryStateOf({ error_code: 0, result: { status: 'success', markdown_url: 'https://x/md', parse_result_url: 'https://x/json' } });
  assert.equal(done.status, 'success');
  assert.equal(done.markdownUrl, 'https://x/md');
  const layout = aipLayoutOf({ pages: [{ layouts: [{ text: '第1题', position: [10, 20, 90, 40] }] }] });
  assert.deepEqual(layout[0].bbox_2d, [10, 20, 100, 60]);
});

await test('公式与计费：剥出 LaTeX；按页计费的模型不按 token 算钱', () => {
  assert.equal(paddleLatexOf('识别结果：$\\sqrt{x^2+1}$'), '\\sqrt{x^2+1}');
  assert.equal(paddleLatexOf('\\[a+b\\]'), 'a+b');
  const c = costOf('paddleocr-vl', { prompt_tokens: 1200, completion_tokens: 300 });
  assert.equal(c.priced, false, '按页计费不能拿 token 假算');
  assert.equal(c.costCNY, 0);
});
