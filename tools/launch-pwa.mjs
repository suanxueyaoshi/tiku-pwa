// 提库 · 一键启动（无窗口）
// 双击 VBS 后由这里干活：起 8787 接口 + 5177 预览，等端口就绪再开浏览器。
// 所有子进程都用 detached + windowsHide，父进程退出后继续跑，不会留黑框。
import { spawn } from 'node:child_process';
import { mkdirSync, openSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const logDir = join(root, 'logs');
mkdirSync(logDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listening(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    let done = false;
    const finish = (v) => { if (!done) { done = true; s.destroy(); resolve(v); } };
    s.setTimeout(800);
    s.once('connect', () => finish(true));
    s.once('timeout', () => finish(false));
    s.once('error', () => finish(false));
  });
}

function start(name, script, logName) {
  const fd = openSync(join(logDir, logName), 'a');
  const child = spawn(process.execPath, [script], {
    cwd: root,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', fd, fd],
  });
  child.unref();
  console.log(`已启动 ${name}（pid ${child.pid}）`);
}

function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
}

const noOpen = process.argv.includes('--no-open');
const notes = [];

// 8787：云同步 / AI 接口。已有进程就不重复起，避免端口冲突。
if (await listening(8787)) notes.push('8787 已在运行');
else { start('接口服务 8787', join(root, 'server', 'src', 'app.js'), 'server.log'); notes.push('8787 启动中'); }

// 5177：PWA 页面。
if (await listening(5177)) notes.push('5177 已在运行');
else { start('PWA 预览 5177', join(root, 'tools', 'dev-server.mjs'), 'dev.log'); notes.push('5177 启动中'); }

let ready = false;
for (let i = 0; i < 40; i += 1) {
  if (await listening(5177)) { ready = true; break; }
  await sleep(500);
}

console.log(notes.join('；'));
if (!ready) {
  console.error('5177 没起来。看 logs/dev.log 最后几行，那里有真实报错。');
  process.exitCode = 1;
} else {
  const url = 'http://127.0.0.1:5177/';
  console.log(`就绪：${url}`);
  if (!noOpen) openBrowser(url);
}
