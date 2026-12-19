// 百度 PaddleOCR-VL 两条端点的响应/入参转换（纯函数，不依赖服务端状态）。
// 主：千帆同步端点 POST https://qianfan.baidubce.com/v2/ocr/paddleocr（快，一步返回）
// 备：百度智能云异步端点 aip.baidubce.com/.../paddle-vl-parser/task（提交→轮询→下载 md）
// 端点：POST https://qianfan.baidubce.com/v2/ocr/paddleocr
// 请求体：{ model, file(纯 base64 或 URL), fileType(0=PDF,1=图片), useLayoutDetection, ... }
// 响应体：{ id, result: { layoutParsingResults: [ { markdown: { text }, prunedResult? } ] } }
// 这里集中处理格式差异，让 routes/ai.js 只管发请求、不散落字段猜测。

/** 前端传来的 dataURL → 千帆要的 file + fileType；URL 原样透传 */
export function paddleFileOf(image) {
  const s = String(image || '').trim();
  const m = s.match(/^data:([^;,]+);base64,([\s\S]+)$/i);
  if (m) {
    return {
      file: String(m[2]).replace(/\s/g, ''),
      fileType: /pdf/i.test(m[1]) ? 0 : 1,
    };
  }
  if (/^https?:\/\//i.test(s)) return { file: s, fileType: null };
  return { file: s.replace(/\s/g, ''), fileType: /^JVBERi0/.test(s) ? 0 : 1 };
}

/** 把每页的 Markdown 拼成整页文本；千帆的正文在 result.layoutParsingResults[].markdown.text */
export function paddleTextOf(data) {
  const pages = data?.result?.layoutParsingResults;
  if (!Array.isArray(pages)) return '';
  return pages
    .map((p) => {
      const md = p?.markdown?.text ?? p?.markdown ?? '';
      return typeof md === 'string' ? md : '';
    })
    .filter((s) => s.trim())
    .join('\n\n');
}

function toBox(v, isPosition) {
  if (!Array.isArray(v) || v.length < 4) return null;
  const [a, b, c, d] = v.slice(0, 4).map(Number);
  if (![a, b, c, d].every(Number.isFinite)) return null;
  // position 是 [x, y, w, h]；其它常见 box 是 [x1, y1, x2, y2]
  return isPosition ? [a, b, a + c, b + d] : [a, b, c, d];
}

/**
 * 尽量把千帆的行框映射成前端认识的 bbox_2d（按图切题据此自动成框）。
 * 千帆同步端点不保证返回坐标；拿不到就返回 null——前端会退到手动框选，绝不瞎编框。
 */
export function paddleLayoutOf(data) {
  const pages = data?.result?.layoutParsingResults;
  if (!Array.isArray(pages)) return null;
  const layout = [];
  for (const page of pages) {
    const pruned = page?.prunedResult ?? page?.pruned_result;
    const list = pruned?.parsing_res_list ?? pruned?.layout_parsing_res_list;
    if (!Array.isArray(list)) continue;
    for (const item of list.slice(0, 500)) {
      const text = String(item?.text ?? item?.text_content ?? item?.label ?? '').trim();
      if (!text) continue;
      const raw = item?.box ?? item?.bbox ?? item?.position;
      const box = toBox(raw, Boolean(item?.position) && !item?.box && !item?.bbox);
      if (box) layout.push({ text, bbox_2d: box });
    }
  }
  return layout.length ? layout : null;
}

/** 请求体：只对图片打开方向/扭曲矫正；版面分析默认开（保阅读顺序） */
export function paddleRequestBody(dataUrl, model) {
  const { file, fileType } = paddleFileOf(dataUrl);
  const body = {
    model,
    file,
    useLayoutDetection: true,
    useDocOrientationClassify: true,
    useDocUnwarping: true,
  };
  if (fileType !== null) body.fileType = fileType;
  return body;
}

/* ---------------- 备用：百度智能云 aip 异步端点 ---------------- */

export const AIP_BASE = 'https://aip.baidubce.com/rest/2.0/brain/online/v2/paddle-vl-parser';

/**
 * aip 端点要 application/x-www-form-urlencoded，且 file_data 只收「纯 base64」（不带 data: 前缀）。
 * file_name 必填且要对上后缀，否则会被拒。
 */
export function aipSubmitParams(image, fileName = 'paper.png') {
  const { file } = paddleFileOf(image);
  const name = /^data:application\/pdf/i.test(String(image || '')) ? 'paper.pdf' : fileName;
  const p = new URLSearchParams();
  p.set('file_data', file);
  p.set('file_name', name);
  p.set('recognize_formula', 'true');
  p.set('return_span_boxes', 'true'); // 要行坐标，按图切题要用
  p.set('unwarp', 'true');            // 拍照卷子常有褶皱/倾斜
  return p.toString();
}

/** aip 提交响应：error_code=0 才有 task_id；非 0 返回可读错误 */
export function aipTaskIdOf(data) {
  if (Number(data?.error_code) !== 0) {
    const msg = String(data?.error_msg || '提交失败');
    const code = Number(data?.error_code);
    // 18=QPS 限流，给老师能懂的话，别甩数字
    return { error: code === 18 ? 'paddle_qps_limited' : 'paddle_submit_failed', detail: msg };
  }
  const id = String(data?.result?.task_id || '');
  return id ? { taskId: id } : { error: 'paddle_submit_failed', detail: '没拿到 task_id' };
}

/** aip 轮询：pending/running 继续等，success 拿两个 URL，failed 给原因 */
export function aipQueryStateOf(data) {
  if (Number(data?.error_code) !== 0) {
    return { status: 'failed', error: 'paddle_query_failed', detail: String(data?.error_msg || '查询失败') };
  }
  const r = data?.result || {};
  const status = String(r.status || '');
  if (status === 'success') {
    return {
      status: 'success',
      markdownUrl: String(r.markdown_url || ''),
      parseResultUrl: String(r.parse_result_url || ''),
    };
  }
  if (status === 'failed') {
    return { status: 'failed', error: 'paddle_task_failed', detail: String(r.task_error || '解析失败') };
  }
  return { status: 'pending' };
}

/** 从 aip 下载下来的 JSON（parse_result_url）里抽 bbox，格式转成前端认识的 bbox_2d */
export function aipLayoutOf(json) {
  const pages = Array.isArray(json?.pages) ? json.pages : [];
  const out = [];
  for (const page of pages) {
    for (const it of (Array.isArray(page?.layouts) ? page.layouts : []).slice(0, 500)) {
      const text = String(it?.text || '').trim();
      if (!text) continue;
      const box = toBox(it?.position, true); // position = [x, y, w, h]
      if (box) out.push({ text, bbox_2d: box });
    }
  }
  return out.length ? out : null;
}

/** aip 返回的是 markdown_url，下载后就是纯 Markdown 正文；这里只做防御性清洗 */
export function aipTextOf(md) {
  return String(md || '').trim();
}

/** 公式端点没有 prompt 参数：从 Markdown 里剥出第一个 $...$ / \[...\] 片段 */
export function paddleLatexOf(text) {
  const s = String(text || '');
  const dollar = s.match(/\$([^$]{1,2000})\$/);
  if (dollar) return dollar[1].trim();
  const bracket = s.match(/\\\[([\s\S]{1,2000}?)\\\]/);
  if (bracket) return bracket[1].trim();
  return s.replace(/```/g, '').trim();
}
