// 启动落地页与深链回跳：纯函数 + 会话级存储封装，不依赖 DOM，便于行为级回归测试。
// 目标：未登录点开 #compose，登录后应回到 compose；浏览器后退到空 hash 时界面要跟着回落。
export const PENDING_KEY = 'tiku.pendingScreen';

const fallbackOf = (session) => (
  !session ? 'login' : session.role === 'student' ? 'student-home' : 'workbench'
);

/**
 * 启动 / 登录成功后的落地页决策。
 * 角色白名单仍由 goScreen 的门禁兜底，这里只负责「优先级 + 深链记忆」。
 */
export function pickLanding({ session = null, hash = '', pending = '', screenIds = [] } = {}) {
  const known = (id) => Boolean(id) && screenIds.includes(id);
  const fallback = fallbackOf(session);

  if (!session) {
    // 未登录：记住想去的地方，等登录成功后回跳。login 自身不必记。
    return {
      screen: 'login',
      remember: known(hash) && hash !== 'login' ? hash : null,
      consumePending: false,
    };
  }

  if (known(pending) && pending !== 'login') {
    return { screen: pending, remember: null, consumePending: true };
  }
  if (known(hash) && hash !== 'login') {
    return { screen: hash, remember: null, consumePending: Boolean(pending) };
  }
  return { screen: fallback, remember: null, consumePending: Boolean(pending) };
}

/** 浏览器后退：有 state/hash 用之，空 hash 回落到当前角色的默认页。 */
export function pickPopstate({ stateScreen = '', hash = '', role = null } = {}) {
  const id = stateScreen || hash;
  if (id) return id;
  return fallbackOf(role ? { role } : null);
}

const storage = () => {
  try { return globalThis.sessionStorage ?? null; } catch { return null; }
};

export function storePending(id) {
  const s = storage();
  if (!s || !id) return;
  try { s.setItem(PENDING_KEY, id); } catch { /* 隐私模式 / 嵌入环境忽略 */ }
}

export function readPending() {
  const s = storage();
  if (!s) return '';
  try { return s.getItem(PENDING_KEY) || ''; } catch { return ''; }
}

export function clearPending() {
  const s = storage();
  if (!s) return;
  try { s.removeItem(PENDING_KEY); } catch { /* 忽略 */ }
}
