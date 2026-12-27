// 中断恢复总入口：重新打开页面时识别持久化批次操作记录，
// 把浏览器中途关闭前的「running / needs_recovery」操作安全回滚并明确提示，
// 绝不留下半批删除、半批换归属、档案一边有一边没有的静默状态。
export const id = 'recovery';
export const label = '中断恢复';
export const batch = 9;

import * as data from '../data/index.js';
import * as bank from '../bank/index.js';
import * as registry from '../standard-paper/registry.js';
import * as search from '../search/index.js';

/**
 * 扫描并恢复所有未完成操作。
 * @returns {Promise<{total:number, recovered:number, remaining:number, results:Array, pendingIndex:Array}>}
 */
export async function recoverPendingOperations() {
  // 恢复是最高权限启动动作：临时打开管理员全库视图，才能按实际状态核对
  // 教师私有档案/题目/索引（完成后恢复原开关，不改变用户设置）。
  const prevOverride = data.getAdminOverride();
  if (data.getActor().role === 'admin') data.setAdminOverride(true);
  try {
    return await recoverPendingOperationsInner();
  } finally {
    data.setAdminOverride(prevOverride);
  }
}

async function recoverPendingOperationsInner() {
  const ops = await data.listOperations({ status: ['running', 'needs_recovery', 'failed'] });
  const results = [];
  for (const op of ops) {
    try {
      let result;
      if (op.type === 'transfer-owner') result = await data.recoverTransferOperation(op);
      else if (op.type === 'batch-remove') result = await bank.recoverBatchRemove(op);
      else if (String(op.type ?? '').startsWith('archive-')) result = await registry.recoverArchiveOperation(op);
      else result = { ok: true, operationId: op.opId, skipped: true, reason: '未知操作类型' };
      results.push({ type: op.type, operationId: op.opId, ...result });
    } catch (error) {
      results.push({
        type: op.type,
        operationId: op.opId,
        ok: false,
        status: 'needs_recovery',
        reason: error?.message ?? String(error),
      });
    }
  }
  // 顺带把历史上残留的检索索引待补记录再刷一次；刷不掉的如实留在待补里。
  const flush = await search.flushPendingIndex().catch(() => ({ repaired: 0, remaining: 0, failed: [] }));
  const remaining = results.filter((r) => r.status === 'needs_recovery' || r.ok === false).length;
  return {
    total: results.length,
    recovered: results.filter((r) => r.ok).length,
    remaining,
    results,
    pendingIndex: {
      repaired: flush.repaired ?? 0,
      remaining: flush.remaining ?? 0,
      failed: flush.failed ?? [],
    },
  };
}

/** 启动页提示文案：不写"通过"，只说清楚恢复/仍待处理了几项。 */
export function recoveryNotice(summary) {
  if (!summary || (!summary.total && !summary.pendingIndex?.remaining)) return '';
  const parts = [];
  if (summary.recovered) parts.push(`已自动恢复 ${summary.recovered} 次中断操作`);
  if (summary.remaining) parts.push(`${summary.remaining} 项仍需人工核对`);
  if (summary.pendingIndex?.remaining) parts.push(`${summary.pendingIndex.remaining} 条检索索引待补`);
  return parts.length ? `检测到上次中断：${parts.join('，')}。` : '';
}
