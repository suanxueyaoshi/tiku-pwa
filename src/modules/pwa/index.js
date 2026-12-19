// 装桌面 pwa · 批 6
// 职责：注册 Service Worker、接住"安装到桌面"的提示、报告离线是否可用。
export const id = 'pwa';
export const label = '装桌面';
export const batch = 6;

let registration = null;
let installEvent = null;
let listeners = [];

function notify() {
  for (const fn of listeners) { try { fn(state()); } catch { /* 单个订阅出错不影响别人 */ } }
}

/** 订阅状态变化 */
export function onChange(fn) {
  listeners.push(fn);
  fn(state());
  return () => { listeners = listeners.filter((x) => x !== fn); };
}

/** 当前状态（同步，界面直接读） */
export function state() {
  const standalone = isStandalone();
  return {
    supported: typeof navigator !== 'undefined' && 'serviceWorker' in navigator,
    standalone,
    installed: standalone,
    canInstall: Boolean(installEvent),
    online: typeof navigator === 'undefined' ? true : navigator.onLine,
    swControlled: typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller),
    waiting: Boolean(registration?.waiting),
    scope: registration?.scope ?? '',
  };
}

export function isStandalone() {
  if (typeof window === 'undefined') return false;
  return Boolean(window.matchMedia?.('(display-mode: standalone)')?.matches)
    || window.navigator?.standalone === true;
}

/** 页面启动时调一次 */
export async function register({ onUpdate } = {}) {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return { ok: false, reason: 'unsupported' };

  try {
    registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
  } catch (err) {
    return { ok: false, reason: err?.message ?? 'register-failed' };
  }

  // 有新版本在等待 → 通知界面
  registration.addEventListener('updatefound', () => {
    const sw = registration.installing;
    if (!sw) return;
    sw.addEventListener('statechange', () => {
      if (sw.state === 'installed' && navigator.serviceWorker.controller) {
        onUpdate?.(true);
        notify();
      }
    });
  });

  // 定期 + 回到窗口时检查更新（浏览器不会自己弹）
  const kick = () => registration?.update().catch(() => {});
  setInterval(kick, 30 * 60 * 1000);
  window.addEventListener('focus', kick);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installEvent = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    installEvent = null;
    notify();
  });
  window.addEventListener('online', notify);
  window.addEventListener('offline', notify);

  notify();
  return { ok: true, scope: registration.scope };
}

/** 弹"安装到桌面"（浏览器支持时） */
export async function promptInstall() {
  if (!installEvent) return { ok: false, reason: 'not-available' };
  installEvent.prompt();
  const choice = await installEvent.userChoice.catch(() => ({ outcome: 'dismissed' }));
  if (choice?.outcome === 'accepted') installEvent = null;
  notify();
  return { ok: choice?.outcome === 'accepted', outcome: choice?.outcome ?? 'dismissed' };
}

/** 有新版本时：立刻切到新版 */
export async function applyUpdate() {
  if (registration?.waiting) {
    registration.waiting.postMessage('skip-waiting');
    await new Promise((r) => setTimeout(r, 300));
  }
  // 静态文件是网络优先 + no-store，直接重载就能拿到新版；
  // 不再走 forceRefresh，避免把离线缓存清空。
  if (typeof location !== 'undefined') location.reload();
  return { ok: true, waiting: Boolean(registration?.waiting) };
}

/** 手动检查更新 */
export async function checkUpdate() {
  if (!registration) return { ok: false, reason: 'not-registered' };
  await registration.update().catch(() => {});
  return { ok: true, waiting: Boolean(registration.waiting) };
}

/** 清掉所有缓存（排障用） */
export async function clearCaches() {
  if (typeof caches === 'undefined') return { ok: false };
  const keys = await caches.keys();
  await Promise.all(keys.map((k) => caches.delete(k)));
  return { ok: true, cleared: keys.length };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 服务器版本对照（最可靠的更新信号） ---------------- */

/**
 * 比对两个版本号（YYYYMMDDHHmm-第几版）。
 * 返回 1=a 更新、-1=a 更旧、0=相同、null=格式不认识。
 * 注意必须判方向：只判「不相等」会在「本机比服务器新」时误报有新版本
 * （递增了 build-info 但 version.json 还没重新生成时就会出现）。
 */
export function compareVersionId(a, b) {
  const re = /^(\d{12})-(\d+)$/;
  const ma = re.exec(String(a ?? '').trim());
  const mb = re.exec(String(b ?? '').trim());
  if (!ma || !mb) return null;
  if (ma[1] !== mb[1]) return ma[1] > mb[1] ? 1 : -1;
  const na = Number(ma[2]);
  const nb = Number(mb[2]);
  return na === nb ? 0 : (na > nb ? 1 : -1);
}

/**
 * 拉服务器上的 version.json，和当前界面版本比。
 * 为什么不只靠 service worker：
 *   · 浏览器可能把 sw.js 按 HTTP 缓存压最多 24 小时 → 迟迟发现不了新版本
 *   · version.json 用 cache:'no-store' 拉，基本上第一时间就能看到
 */
export async function checkRemoteVersion(currentId) {
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status}` };
    const data = await res.json();
    const cmp = compareVersionId(data.id, currentId);
    return {
      ok: true,
      remote: data.id ?? '',
      current: currentId ?? '',
      outdated: cmp === 1,   // 只有服务器真的更新才提示
      ahead: cmp === -1,     // 本机更新（构建未同步），静默即可
      comparable: cmp !== null,
    };
  } catch (err) {
    return { ok: false, reason: err?.message ?? 'fetch-failed' };
  }
}

/** 强制刷新：注销 SW + 清缓存 + 带参数重载（卡住时的"大招"） */
export async function forceRefresh() {
  try {
    const regs = await navigator.serviceWorker?.getRegistrations?.() ?? [];
    await Promise.all(regs.map((r) => r.unregister().catch(() => {})));
  } catch { /* 忽略 */ }
  await clearCaches().catch(() => {});
  const url = new URL(location.href);
  url.searchParams.set('v', String(Date.now()));
  location.replace(url.toString());
}