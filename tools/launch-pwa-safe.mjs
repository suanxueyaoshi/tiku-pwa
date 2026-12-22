// 实验性安全启动器：独立于现有桌面启动器，不自动切换、不迁移数据。
// 必须先完成只读数据预检，之后才启动任何会导入业务模块的服务进程。
import { spawn } from 'node:child_process';
import net from 'node:net';
import { once } from 'node:events';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateExternalDataConfig } from './local-data-preflight.mjs';

const APP_ROOT = resolve(dirname(dirname(fileURLToPath(import.meta.url))));
const HOST = '127.0.0.1';
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function assertPort(value, name) {
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`${name} 端口无效`);
  }
}

async function assertPortFree(port, name) {
  await new Promise((resolvePromise, reject) => {
    const server = net.createServer();
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') reject(new Error(`${name} 端口 ${port} 已被占用。为避免连接或终止未知程序，启动器已停止。`));
      else reject(error);
    });
    server.listen(port, HOST, () => server.close((error) => error ? reject(error) : resolvePromise()));
  });
}

async function isReady(port, path, expected) {
  try {
    const response = await fetch(`http://${HOST}:${port}${path}`, { signal: AbortSignal.timeout(1200) });
    if (!response.ok) return false;
    if (expected === 'api') {
      const body = await response.json();
      return body?.ok === true && body?.service === 'tiku-sync';
    }
    const type = response.headers.get('content-type') || '';
    const body = await response.text();
    return type.includes('text/html') && /<html[\s>]/i.test(body);
  } catch {
    return false;
  }
}

function startOwned(script, env, label) {
  const child = spawn(process.execPath, [script], {
    cwd: APP_ROOT,
    env,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  const owned = { child, label, spawnError: null, stderrTail: '' };
  child.stderr?.on('data', (chunk) => {
    owned.stderrTail = (owned.stderrTail + chunk.toString()).slice(-3000);
  });
  child.stderr?.unref?.();
  child.once('error', (error) => { owned.spawnError = error; });
  child.unref();
  return owned;
}

async function stopOwned(owned) {
  const child = owned.child;
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close').catch(() => []);
  try { child.kill(); } catch {}
  await Promise.race([closed, sleep(4000)]);
}

async function waitFor(port, owned, path, expected, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (owned.spawnError) {
      throw new Error(`${owned.label} 启动失败（无法创建子进程）：${owned.spawnError.message}`);
    }
    if (owned.child.exitCode !== null || owned.child.signalCode) {
      throw new Error(`${owned.label} 启动失败（进程已退出）。`);
    }
    // 不再把“端口能 TCP 连接”当作服务就绪，必须收到目标服务的有效 HTTP 响应。
    if (await isReady(port, path, expected)) return;
    await sleep(250);
  }
  throw new Error(`${owned.label} 在规定时间内未就绪（HTTP 身份检查未通过）。${owned.stderrTail ? ` 子进程错误输出：${owned.stderrTail}` : ''}`);
}

export async function startSafePwa({ env = process.env, openBrowser = false, scripts = {} } = {}) {
  const apiPort = Number(env.API_PORT || 8787);
  const webPort = Number(env.WEB_PORT || 5177);
  assertPort(apiPort, 'API');
  assertPort(webPort, 'WEB');
  if (apiPort === webPort) throw new Error('前后端不能使用同一个端口');

  // 关键安全边界：此调用之前不得导入 app.js/store.js/shared.js。
  const data = validateExternalDataConfig({ appRoot: APP_ROOT, env });
  await assertPortFree(apiPort, '后端');
  await assertPortFree(webPort, '页面');

  const childEnv = {
    ...env,
    DATA_DIR: data.dataDir,
    STATE_FILE: data.stateFile,
    DB_FILE: data.dbFile,
    STRICT_STORAGE_PREFLIGHT: '1',
    ...(data.pgliteDir ? { PGLITE_DIR: data.pgliteDir } : {}),
    HOST,
    // 业务模块必须拒绝启动时自动迁移旧版明文 AI 配置；实验启动器只允许显式迁移。
    TIKU_SAFE_LAUNCHER: '1',
  };
  const api = startOwned(scripts.api || join(APP_ROOT, 'server', 'src', 'app.js'), {
    ...childEnv, PORT: String(apiPort),
  }, '后端服务');
  const web = startOwned(scripts.web || join(APP_ROOT, 'tools', 'dev-server.mjs'), {
    ...childEnv,
    APP_ROOT,
    PORT: String(webPort),
    AI_BACKEND: `http://${HOST}:${apiPort}`,
  }, 'PWA 页面服务');

  try {
    await waitFor(apiPort, api, '/health', 'api');
    await waitFor(webPort, web, '/', 'web');
  } catch (error) {
    // 只终止本启动器创建的子进程，绝不按端口号杀未知进程。
    await Promise.all([stopOwned(web), stopOwned(api)]);
    throw error;
  }

  const url = `http://${HOST}:${webPort}/`;
  if (openBrowser && process.platform === 'win32') {
    const browser = spawn('cmd', ['/c', 'start', '', url], { detached: true, windowsHide: true, stdio: 'ignore' });
    browser.unref();
  }
  return { url, apiPid: api.child.pid, webPid: web.child.pid, dataDir: data.dataDir };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  startSafePwa({ openBrowser: process.argv.includes('--open') })
    .then(({ url, dataDir }) => {
      console.log('安全预检通过；实验性服务已就绪。');
      console.log(`数据目录：${dataDir}`);
      console.log(`访问地址：${url}`);
      console.log('本启动器不会修改桌面快捷方式，也不会迁移或删除数据。');
    })
    .catch((error) => {
      console.error(`安全启动失败：${error.code || 'START_FAILED'}：${error.message}`);
      process.exitCode = 1;
    });
}
