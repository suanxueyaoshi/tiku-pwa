// 试题篮云同步：登录后按云端账号隔离，LWW + rev 乐观锁。
// 设计要点：
//   - 只同步「题 id + 顺序」，不同步题目本体（题目仍走 question 的同步通道）。
//   - 未登录（本地账号 / LITE）静默跳过，不产生 401 噪音。
//   - 本地改动后防抖自动推；登录后自动拉一次；冲突时按 updatedAt 决定谁赢。
//   - 依赖注入：由 main.js 传入 cloud-client 的 raw/state，避免与 bank 循环依赖。
import * as bank from '../bank/index.js';

let deps = { raw: null, state: () => ({}) };
let enabled = false;
let pushTimer = null;
let pulling = false;
const PUSH_DEBOUNCE = 900;

/** 由 main.js 注入，避免 cart-sync 直接 import cloud-client（后者已 import bank）。 */
export function configure({ raw, state }) {
  deps = { raw: raw ?? deps.raw, state: state ?? deps.state };
}

function loggedIn() {
  try { return Boolean(deps.state().token); } catch { return false; }
}

/** 拉云端试题篮覆盖本地。返回 {applied, ids, rev}；未登录返回 {applied:false, reason}。 */
export async function pull() {
  if (!loggedIn()) return { applied: false, reason: 'not_logged_in' };
  if (pulling) return { applied: false, reason: 'busy' };
  pulling = true;
  try {
    const r = await deps.raw('/api/cart');
    const cloudAt = r.updatedAt ? new Date(r.updatedAt).getTime() : 0;
    const meta = await bank.cartMeta();
    // 云端更旧：不覆盖，反向把本地推上去
    if (cloudAt > 0 && cloudAt > meta.updatedAt) {
      await bank.cartApplyCloud(r.ids ?? [], { rev: Number(r.rev || 0), updatedAt: cloudAt });
      return { applied: true, ids: r.ids ?? [], rev: r.rev };
    }
    // 本地更新或云端为空：把本地推上去
    await push(true);
    return { applied: false, reason: 'local_newer', pushed: true };
  } catch (e) {
    return { applied: false, reason: e?.code || 'error', error: e?.message };
  } finally { pulling = false; }
}

/** 推送本地试题篮到云端。force=true 时不带 baseRev（服务端强制覆盖）。 */
export async function push(force = false) {
  if (!loggedIn()) return { ok: false, reason: 'not_logged_in' };
  try {
    const ids = await bank.cart();
    const meta = await bank.cartMeta();
    const body = { ids, baseRev: force ? null : meta.cloudRev };
    const r = await deps.raw('/api/cart', { method: 'POST', body });
    // 把云端返回的 rev 写回本地（不触发再推送）
    const cur = await bank.cart();
    await bank.cartApplyCloud(cur, { rev: Number(r.rev || 0), updatedAt: r.updatedAt ? new Date(r.updatedAt).getTime() : Date.now() });
    return { ok: true, rev: r.rev, count: ids.length };
  } catch (e) {
    if (e?.code === 'cart_conflict') {
      // 冲突：云端赢了，拉回来覆盖本地（LWW 的兜底，UI 状态以云端为准）
      await bank.cartApplyCloud(e.ids ?? [], { rev: Number(e.rev || 0), updatedAt: e.updatedAt ? new Date(e.updatedAt).getTime() : Date.now() });
      return { ok: false, reason: 'conflict_resolved', ids: e.ids ?? [] };
    }
    return { ok: false, reason: e?.code || 'error', error: e?.message };
  }
}

/** 本地变更后的防抖推送（由事件触发）。 */
function schedulePush() {
  if (!enabled || !loggedIn()) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => { push().catch(() => {}); }, PUSH_DEBOUNCE);
}

/** 启动监听：挂到 document 上，跟随试题篮变更事件。重复调用安全。 */
export function start() {
  if (enabled || typeof document === 'undefined') return;
  enabled = true;
  document.addEventListener(bank.CART_EVENT, (e) => {
    // 避免把"应用云数据"造成的写入再推回去形成回环
    if (e?.detail?.action === 'cloud-apply') return;
    schedulePush();
  });
}

/** 登录态变化后调用：有 token 就拉一次云端，无 token 就不动。 */
export function onAuthChange() {
  if (!loggedIn()) return;
  pull().catch(() => {});
}

export const state = () => ({
  enabled,
  loggedIn: loggedIn(),
  pending: Boolean(pushTimer),
});
