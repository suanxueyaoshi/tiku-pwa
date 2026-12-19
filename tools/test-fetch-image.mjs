// /api/ai/fetch-image 回归：签名图固化接口的 SSRF 白名单与图片识别。
// 浏览器里 fetch 跨域签名图会被 CORS 拦，这条路放服务端同源转发；必须严防被当任意 URL 跳板。
import assert from 'node:assert/strict';
import { test } from './lib/harness.mjs';
import { safeImageUrl, imageMime } from '../server/src/routes/misc.js';

await test('fetch-image 白名单：只放行 Paddle 自家域名，挡住 SSRF', () => {
  const ok = [
    'https://pplines-online.bj.bcebos.com/a.jpg?authorization=x',
    'http://x.bcebos.com/a.png',
    'https://a.baidu.com/img.gif',
    'https://paddleocr.com/a.webp',
  ];
  for (const u of ok) assert.ok(safeImageUrl(u), '应放行：' + u);
  const blocked = [
    'http://127.0.0.1:8787/api/ai/setup',
    'http://localhost/secret',
    'https://evil.com/a.jpg',
    'https://bcebos.com.evil.com/a.jpg',
    'https://notbcebos.com/a.jpg',
    'file:///etc/passwd',
    'javascript:alert(1)',
    '',
  ];
  for (const u of blocked) assert.equal(safeImageUrl(u), '', '应拒绝：' + u);
});

await test('fetch-image 按文件头认图，不信上游 content-type', () => {
  assert.equal(imageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])), 'image/jpeg');
  assert.equal(imageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
  assert.equal(imageMime(Buffer.from('GIF89a----')), 'image/gif');
  assert.equal(imageMime(Buffer.from('RIFF----WEBP')), 'image/webp');
  assert.equal(imageMime(Buffer.from('<html>not an image</html>')), '', 'HTML 不能当图');
  assert.equal(imageMime(Buffer.from('')), '');
});
