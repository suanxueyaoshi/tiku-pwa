// 云传输抽象：不绑定具体厂商。云端探针用 probe 判断能力。
let transport = null;
let status = { configured: false, lastError: null, lastOkAt: null };
const listeners = new Set();

function notify() {
  for (const fn of listeners) { try { fn({ ...status }); } catch { /* ignore */ } }
}
export function setTransport(next) {
  transport = next || null;
  status = { ...status, configured: Boolean(transport) };
  notify();
}
export function onStatus(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export async function call(path, body = {}, { timeoutMs = 15000 } = {}) {
  if (!transport) {
    const e = new Error('还没配置云同步');
    e.code = 'E_NOT_CONFIGURED';
    throw e;
  }
  let timer;
  try {
    const result = await Promise.race([
      transport.call(path, body),
      new Promise((_, reject) => { timer = setTimeout(() => { const e = new Error('云同步超时'); e.code = 'E_TIMEOUT'; reject(e); }, timeoutMs); }),
    ]);
    clearTimeout(timer);
    const next = { ...status, configured: true, lastError: null, lastOkAt: new Date().toISOString() };
    const changed = next.configured !== status.configured || next.lastError !== status.lastError;
    status = next;
    if (changed) notify();
    return { data: result };
  } catch (e) {
    clearTimeout(timer);
    const code = e.code || (e instanceof TypeError ? 'E_NET' : 'E_CLOUD');
    const err = new Error(e.message || '云同步失败');
    err.code = code;
    status = { ...status, configured: true, lastError: code };
    notify();
    throw err;
  }
}
export async function probe() {
  const caps = transport?.caps ?? [];
  return {
    configured: Boolean(transport),
    checks: [
      { id: 'configured', ok: Boolean(transport), label: '已配置传输层' },
      { id: 'versioned-put', ok: caps.includes('versioned-put'), label: '支持按版本号存取' },
    ],
  };
}
