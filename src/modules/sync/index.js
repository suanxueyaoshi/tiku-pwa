// 多设备同步（文件版）：导出同步包，在另一台设备合并；不依赖云。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as migrate from '../migrate/index.js';

export const id = 'sync';
export const label = '多设备同步';
export const batch = 3;

// 文件版同步包同样要带走作业与成绩（与 migrate.TABLES 保持一致）
const TABLES = ['question', 'material', 'paper', 'lecture', 'board', 'class', 'concept', 'conceptEdge', 'chapter', 'assignment', 'assignmentSubmission'];

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  if (!['teacher', 'admin'].includes(s.role)) throw fail('E_FORBIDDEN', '只有老师/管理员能同步');
  return s;
}

export async function exportPackage() {
  await me();
  // 文件同步包不带账号/流水/审计；班级与作业三表由 data 层按归属过滤。
  const r = await migrate.exportBackup({ label: '多设备同步', tables: TABLES });
  return { ...r, fileName: r.fileName.replace('数据备份', '同步包').replace('备份', '同步包') };
}

/** 合并：同 id 比 updatedAt，本地新的不覆盖；不合并账号/流水 */
export async function mergePackage(bytes) {
  const s = await me();
  const check = await migrate.validateBackup(bytes);
  if (!check.ok) throw fail('E_BAD_BACKUP', check.errors.join('；'));

  const merged = {};
  const skipped = {};
  for (const table of TABLES) {
    const incoming = check.db.tables?.[table] ?? [];
    const local = new Map((await data.list(table, { limit: 100000, includeDeleted: true })).rows.map((r) => [r.id, r]));
    let n = 0;
    for (const row of incoming) {
      if (!row?.id) continue;
      const old = local.get(row.id);
      if (old && (old.updatedAt ?? 0) >= (row.updatedAt ?? 0)) { skipped[table] = (skipped[table] ?? 0) + 1; continue; }
      // class 走教师本人班级专用合并；作业三表走云同步同款归属校验；其余按所有者硬写。
      await data.applySyncRow(table, row);
      n += 1;
    }
    merged[table] = n;
  }
  await data.put('audit', {
    at: Date.now(), actorId: s.user.id, actorName: s.user.name,
    action: 'sync_merge', targetType: 'system', targetId: 'sync',
    after: { merged, skipped, from: check.manifest.exportedAt },
  });
  return { merged, skipped, manifest: check.manifest };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
