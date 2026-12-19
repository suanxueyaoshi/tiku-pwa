// 后端体检：查前端 + 后端，重点抓「后端端口被别的进程占了」这个坑。
// 现象：前端开着、AI 测试通过，但录题 OCR 报 502 —— 多半是后端端口上跑的不是本项目服务。
// 用法：node tools/check-backend.mjs        （返回码 0=全好，1=有问题）
//       node tools/check-backend.mjs --json  （机器可读）
// 端口可用环境变量覆盖，便于测试：FRONT_PORT / BACK_PORT。
// 只读探测，不改任何文件、不动任何进程。
import http from 'node:http';
import { execFileSync } from 'node:child_process';

const JSON_MODE = process.argv.includes('--json');
const FRONT_PORT = Number(process.env.FRONT_PORT || process.env.PORT || 5177);
const BACK_PORT = Number(process.env.BACK_PORT || 8787);
const findings = [];
const ok = (msg) => findings.push({ level: 'ok', msg });
const bad = (msg) => findings.push({ level: 'bad', msg });
const tip = (msg) => findings.push({ level: 'tip', msg });

function httpGet(port, path, timeout = 2500) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path, timeout }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: body.slice(0, 500) }));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function portOwner(port) {
  // Windows：netstat 找监听 PID，tasklist 查进程名；失败返回 null，不致命。
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const line = out.split('\n').find((l) => new RegExp(`127\\.0\\.0\\.1:${port}\\s+.*LISTENING`).test(l));
    const pid = line?.trim().split(/\s+/).pop();
    if (!pid) return null;
    let name = '';
    try {
      const tl = execFileSync('tasklist', ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      name = tl.split(',')[0]?.replace(/"/g, '') || '';
    } catch { /* 非 Windows 或没权限，忽略 */ }
    return { pid, name };
  } catch { return null; }
}

const front = await httpGet(FRONT_PORT, '/version.json');
if (front) ok(`前端 ${FRONT_PORT} 在跑`);
else bad(`前端 ${FRONT_PORT} 没在跑 —— 双击「启动提库.cmd」`);

// /api/ai/pricing 是本项目后端独有路由，返回 ok:true 即可确认是自家服务
const pricing = await httpGet(BACK_PORT, '/api/ai/pricing');
const owner = portOwner(BACK_PORT);
const isOurs = pricing && pricing.status === 200 && /"ok"\s*:\s*true/.test(pricing.body);
if (isOurs) {
  ok(`后端 ${BACK_PORT} 是本项目服务（AI 路由正常）`);
} else if (pricing || owner) {
  const who = owner ? `${owner.name || '进程'}（PID ${owner.pid}）` : '某个进程';
  bad(`后端 ${BACK_PORT} 被 ${who} 占着，但它不是本项目的后端 —— 这就是录题 OCR 报 502 的原因`);
  tip(`处理：双击「停止服务器.cmd」；或任务管理器结束 PID ${owner?.pid ?? '占用者'}；再双击「启动提库.cmd」重新起服务。`);
} else {
  bad(`后端 ${BACK_PORT} 没有服务在监听 —— 云端 OCR 会失败`);
  tip('处理：双击「启动提库.cmd」（同时起前后端），别只开前端。');
}

tip('旧的「检查服务器.cmd」只查前端，不查后端，所以会出现「前端活着但录题报 502」。');

if (JSON_MODE) {
  console.log(JSON.stringify({ ok: findings.every((f) => f.level !== 'bad'), findings }, null, 2));
} else {
  console.log('\n=== 提库后端体检 ===\n');
  for (const f of findings) {
    const tag = f.level === 'ok' ? '[好]' : f.level === 'bad' ? '[问题]' : '[建议]';
    console.log(`${tag} ${f.msg}`);
  }
  const hasBad = findings.some((f) => f.level === 'bad');
  console.log(`\n=== 结论：${hasBad ? '有问题，按建议处理后再录题' : '一切正常，可以录题'} ===\n`);
}
process.exit(findings.some((f) => f.level === 'bad') ? 1 : 0);
