// 本地 AI 代理一键启动（解决「浏览器直连智谱被 CORS 拦截」）
//
// 用法：
//   npm run ai:proxy
// 首次运行会问一次智谱 API Key，保存到 tools/.ai-key.local（已加入 .gitignore，不进仓库）。
// 也可以不落盘，直接：ZHIPU_API_KEY=你的key npm run ai:proxy
//
// 它会：① 先验一次 Key 是否有效（避免起完服务才发现 401）
//       ② 自动配好 AI_* / OCR_* 环境变量
//       ③ 启动 server/src/app.js（只听 127.0.0.1:8787）
// 保持这个窗口开着，再按屏幕提示在 PWA 里切「云同步代理」模式即可。
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KEY_FILE = join(ROOT, 'tools', '.ai-key.local');
// 可用环境变量覆盖：换成自建中转地址，或避开 8787 端口冲突
const ZHIPU_BASE = String(process.env.ZHIPU_BASE_URL || 'https://open.bigmodel.cn/api/paas/v4').replace(/\/$/, '');
const PORT = String(process.env.PORT || '8787');

let key = String(process.env.ZHIPU_API_KEY || '').trim();
if (!key && existsSync(KEY_FILE)) key = readFileSync(KEY_FILE, 'utf8').trim();
if (!key) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  console.log('\n还没找到智谱 API Key。');
  console.log('去 https://open.bigmodel.cn/apikey/platform 新建，用弹窗里的「复制」按钮拿完整两段式字符串。\n');
  try { key = (await rl.question('粘贴 API Key（直接回车退出）：')).trim(); } catch { key = ''; }
  rl.close();
  if (key) {
    writeFileSync(KEY_FILE, key + '\n', 'utf8');
    console.log('已保存到 tools/.ai-key.local（已 gitignore，不进仓库、不进浏览器；符合智谱「勿暴露于浏览器/客户端」的要求）。\n');
  }
}
if (!key) { console.log('没有 Key，已退出。'); process.exit(1); }
if (!key.includes('.')) {
  console.log('⚠️ 这把 Key 看起来不是完整的两段式（缺少「.后半段」）。');
  console.log('   列表页只显示半截，必须重新创建并用弹窗的「复制」按钮拿完整字符串。\n');
}

// 先验 Key：用免费文本模型发一个最小请求，401 就直接说清楚，别等到导入试卷才发现
console.log('正在验证 API Key…');
try {
  const r = await fetch(ZHIPU_BASE + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
    body: JSON.stringify({ model: 'glm-4-flash', messages: [{ role: 'user', content: '回复OK' }], max_tokens: 8 }),
  });
  if (r.status === 401 || r.status === 403) {
    console.log('\n✗ API Key 无效或已失效（HTTP ' + r.status + '）：' + (await r.json().catch(() => ({})))?.error?.message);
    console.log('  网址没错，Key 也是从那里拿的；错误码 1000 的意思是「格式合法，但平台查不到这把 Key」。');
    console.log('  常见原因：Key 被删除、新建 Key 后旧的立即失效，或官方检测到 Key 出现在聊天 / 浏览器等公开环境后自动失效。');
    console.log('  请去 open.bigmodel.cn/apikey/platform 点「添加新的 API Key」重建，用弹窗的「复制」按钮拿完整字符串。');
    console.log('  重建后重新运行本命令（会覆盖 tools/.ai-key.local）。\n');
    process.exit(1);
  }
  if (r.status === 200) console.log('✓ Key 有效');
  else console.log('⚠️ 验证请求返回 HTTP ' + r.status + '（可能只是模型名变更），继续启动服务；稍后在页面里点「测试连接」确认。');
} catch (e) {
  console.log('⚠️ 没能连到智谱（' + String(e?.message || e) + '），继续启动服务；请检查网络。');
}

const env = {
  ...process.env,
  PORT,
  // 模型 / 地址 / 协议由服务端目录 server/src/ai-models.js 决定，不用再配这些 env
  AI_API_KEY: key,
  OCR_API_KEY: key,
};
console.log('\n🚀 启动本地 AI 代理  http://127.0.0.1:' + PORT);
console.log('   识别 = glm-ocr   推理 = glm-4-flash（免费且稳定）   Key 只在服务端，不进浏览器\n');
console.log('──────── 接下来（保持本窗口开着）────────');
console.log('1. 题库网页还没打开的话，双击项目里的 start-app.cmd（会自动开浏览器）');
console.log('2. 左侧「多设备同步」→ 注册（用户名密码随便填）→ 登录');
console.log('3. 设置页 →「配置 AI」→ 模式选「走云同步代理（Key 在服务器）」→ 点「保存」');
console.log('4. 回设置页点「测试连接」，看到两条 ✓ 就成了');
console.log('────────────────────────────────────────\n');

const child = spawn(process.execPath, ['server/src/app.js'], { cwd: ROOT, env, stdio: 'inherit' });
const stop = () => { child.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
child.on('exit', (code) => process.exit(code ?? 0));
