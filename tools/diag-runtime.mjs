// 提库 PWA · 本机运行环境诊断（只读）
// 用法：
//   node tools/diag-runtime.mjs                 同时看网页服务(5177)与同步后端(8787)
//   node tools/diag-runtime.mjs --json          只输出结构化 JSON（字段白名单）
//   node tools/diag-runtime.mjs --web-port=5177 --sync-port=8787
//   node tools/diag-runtime.mjs --web-url=http://127.0.0.1:5177/__diag/runtime
// 说明：只请求本机 /__diag/runtime；不读真实数据库、不写任何文件、不上传任何数据。
// 真实配置由服务进程内部给出，不拿当前 PowerShell 环境变量替运行中的进程猜。

const argv = process.argv.slice(2);
function opt(name, fallback) {
  const hit = argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : '';
}
const asJson = argv.includes('--json');
const webPort = opt('web-port', process.env.TIKU_WEB_PORT || '5177');
const syncPort = opt('sync-port', process.env.TIKU_SYNC_PORT || '8787');
const webUrl = opt('web-url', `http://127.0.0.1:${webPort}/__diag/runtime`);
const syncUrl = opt('sync-url', `http://127.0.0.1:${syncPort}/__diag/runtime`);

// 只允许请求本机回环的固定诊断路径，避免被当成任意 URL 探测器。
function isLocalEndpoint(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:') return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost' && u.hostname !== '[::1]' && u.hostname !== '::1') return false;
    return u.pathname === '/__diag/runtime';
  } catch { return false; }
}
if (!isLocalEndpoint(webUrl) || !isLocalEndpoint(syncUrl)) {
  console.error('诊断脚本只允许请求本机回环的 /__diag/runtime（--web-url / --sync-url 不是本机诊断地址）');
  process.exit(2);
}

// 唯一允许输出的字段（服务端多回的任何内容都不打印）
const DIAG_FIELDS = ['ok', 'pid', 'role', 'projectRoot', 'dataDir', 'storageType', 'dbFile', 'stateFile', 'aiConfigExists', 'port'];

async function probe(url) {
  let r;
  try {
    r = await fetch(url, { signal: AbortSignal.timeout(2000), headers: { accept: 'application/json' } });
  } catch (e) {
    return { state: 'down', detail: String(e?.cause?.code || e?.code || e?.message || e) };
  }
  // 403/404：端口有响应但没这个端点 —— 旧进程没重启，或非本机/生产被拒
  if (r.status === 403 || r.status === 404) return { state: 'no-endpoint', status: r.status };
  if (!r.ok) return { state: 'error', status: r.status };
  let data;
  try { data = await r.json(); } catch { return { state: 'error', status: r.status, detail: 'bad_json' }; }
  if (!data || typeof data !== 'object' || data.ok !== true) return { state: 'error', status: r.status };
  const safe = {};
  for (const k of DIAG_FIELDS) safe[k] = data[k] ?? null;
  return { state: 'ok', data: safe };
}

const roleLabel = (role) => (role === 'web' ? '网页服务（本地预览）' : role === 'sync-backend' ? '同步后端（云同步 / AI 代理）' : String(role || '未知'));
const storageLabel = (t) => (t === 'sqlite' ? 'SQLite（主存储）+ JSON 快照' : t === 'pglite' ? 'PGlite（PostgreSQL WASM）' : t === 'json' ? '仅 JSON 快照（SQLite 未使用）' : String(t || '未知'));

function lines(kind, res, url) {
  const title = kind === 'web' ? '网页服务（提库 PWA 本地预览）' : '同步后端（云同步 / AI 代理）';
  const out = [`== ${title} ==`];
  if (res.state === 'down') {
    out.push(`状态：未运行 / 连不上（${url}；${res.detail}）`);
    return out;
  }
  if (res.state === 'no-endpoint') {
    out.push(`状态：端口有响应，但当前进程没有诊断端点（HTTP ${res.status}）——多半是旧进程，需要重启该服务后生效`);
    out.push(`探测地址：${url}`);
    return out;
  }
  if (res.state === 'error') {
    out.push(`状态：探测失败（HTTP ${res.status}${res.detail ? '，' + res.detail : ''}）`);
    out.push(`探测地址：${url}`);
    return out;
  }
  const d = res.data;
  out.push('状态：运行中（诊断可用）');
  out.push(`PID：${d.pid}`);
  out.push(`服务角色：${roleLabel(d.role)}`);
  out.push(`项目根目录：${d.projectRoot}`);
  if (kind === 'web') {
    out.push('数据目录：—（网页服务只做静态页 + /api 转发，不直接读写数据目录）');
    out.push('存储类型：—（不直接读写数据库）');
    out.push('数据库路径：—');
    out.push('状态文件：—');
    out.push('AI 配置文件：—（不直接读 AI 配置）');
  } else {
    out.push(`数据目录：${d.dataDir}`);
    out.push(`存储类型：${storageLabel(d.storageType)}`);
    out.push(`数据库路径：${d.dbFile ?? '—'}`);
    out.push(`状态文件：${d.stateFile ?? '—'}`);
    out.push(`AI 配置文件：${d.aiConfigExists ? '存在' : '不存在'}（位于数据目录下 ai-setup.json）`);
  }
  out.push(`监听端口：${d.port}`);
  out.push(`探测地址：${url}`);
  return out;
}

const web = await probe(webUrl);
const sync = await probe(syncUrl);

if (asJson) {
  const pack = (url, r) => (r.state === 'ok'
    ? { url, state: 'ok', ...r.data }
    : { url, state: r.state, status: r.status ?? null, detail: r.detail ?? null });
  console.log(JSON.stringify({ web: pack(webUrl, web), sync: pack(syncUrl, sync) }, null, 2));
} else {
  console.log(lines('web', web, webUrl).join('\n'));
  console.log('');
  console.log(lines('sync', sync, syncUrl).join('\n'));
  console.log('');
  console.log('提示：诊断字段仅包含 PID / 角色 / 项目根 / 数据目录 / 存储类型 / 数据库与状态文件路径 / AI 配置是否存在 / 端口；不包含任何密钥、令牌、密码或业务数据。');
}
