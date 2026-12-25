// 本地账号会话跨标签页通知。只广播“会话已变化”，不传账号、角色或凭据。
export const AUTH_SESSION_CHANGED = 'tiku:auth-session-changed';
const CHANNEL_NAME = 'tiku-auth-session-v1';
const STORAGE_KEY = 'tiku.auth-session.signal.v1';

function dispatchChanged() {
  try {
    if (typeof globalThis.dispatchEvent === 'function' && typeof globalThis.CustomEvent === 'function') {
      globalThis.dispatchEvent(new globalThis.CustomEvent(AUTH_SESSION_CHANGED));
    }
  } catch { /* 非浏览器环境忽略 */ }
}

let channel = null;
if (typeof window !== 'undefined' && typeof globalThis.BroadcastChannel === 'function') {
  try {
    channel = new globalThis.BroadcastChannel(CHANNEL_NAME);
    channel.addEventListener('message', (event) => {
      if (event.data?.type === AUTH_SESSION_CHANGED) dispatchChanged();
    });
  } catch { channel = null; }
}
if (typeof window !== 'undefined' && !channel) {
  window.addEventListener('storage', (event) => {
    if (event.key === STORAGE_KEY && event.newValue) dispatchChanged();
  });
}

export function announceAuthSessionChanged() {
  if (channel) {
    try { channel.postMessage({ type: AUTH_SESSION_CHANGED }); } catch { /* 浏览器关闭通道时忽略 */ }
    return;
  }
  try { localStorage.setItem(STORAGE_KEY, String(Date.now())); } catch { /* 隐私模式无 storage 时忽略 */ }
}
