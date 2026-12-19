// 作业云同步：登录后拉一次、作业变动后推一次。
// 学生进不了云同步页，所以作业链路必须自己触发，不能等老师手动点按钮。
// 依赖注入 cloud-client 的 state/raw/pull/pushAssignments，避免与 bank/cloud 循环依赖。
let deps = null;
let syncing = false;

export function configure(next) {
  deps = { ...(deps ?? {}), ...(next ?? {}) };
}

function loggedIn() {
  try { return Boolean(deps?.state?.()?.token); } catch { return false; }
}
function enabled() {
  // 单机版没云端账号，静默跳过；只在真的登录了云端才同步
  return Boolean(deps?.pull && deps?.pushAssignments && loggedIn());
}

/** 拉云端作业/成绩到本地。未登录、正在同步时静默跳过，不打断界面。 */
export async function pull() {
  if (!enabled() || syncing) return { applied: false, reason: 'skipped' };
  syncing = true;
  try {
    const r = await deps.pull();
    return { applied: true, ...r };
  } catch (e) {
    return { applied: false, reason: e?.code || 'error', error: e?.message };
  } finally { syncing = false; }
}

/** 把本地作答/作业推上云。失败只记返回值，不抛给学生界面。 */
export async function push() {
  if (!enabled()) return { pushed: 0, reason: 'skipped' };
  try {
    return await deps.pushAssignments();
  } catch (e) {
    return { pushed: 0, reason: e?.code || 'error', error: e?.message };
  }
}

/** 登录态变化：有云端 token 就拉一次 */
export function onAuthChange() {
  if (enabled()) pull().catch(() => {});
}

export const state = () => ({ enabled: enabled(), syncing });
