import { xmlEsc } from '../esc.js';
// 搬家/备份 migrate · 批 2（D60：旧数据不迁移，只做整库备份/恢复 + 格式升级）
// 备份包结构：manifest.json / db.json / 说明书.txt / 查看备份.html
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import { makeZip } from '../compose/zip.js';
import { readZip } from './zip-read.js';
import { humanError } from '../../ui/errors.js';

export const id = 'migrate';
export const label = '搬家/备份';
export const batch = 2;

const SCHEMA_VERSION = 2;
// 作业链路三张表也必须进备份：换设备导包时不能只带走题目，把老师布置的作业和成绩落下。
const TABLES = ['question', 'material', 'paper', 'lecture', 'board', 'class', 'user', 'attempt', 'assignment', 'assignmentSubmission', 'ledger', 'audit', 'concept', 'conceptEdge', 'chapter'];

const enc = new TextEncoder();

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 轻校验码：用来发现"文件传坏了"，不是加密 */
function checksum(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/* ---------------- 导出 ---------------- */

export async function exportBackup({ label: note = '' } = {}) {
  await data.open();
  const s = await auth.session();

  const dump = {};
  const counts = {};
  for (const t of TABLES) {
    dump[t] = (await data.list(t, { limit: 100000, includeDeleted: true })).rows;
    counts[t] = dump[t].length;
  }

  const dbJson = JSON.stringify({ schemaVersion: SCHEMA_VERSION, exportedAt: Date.now(), exportedBy: s?.user?.name ?? '', tables: dump }, null, 1);
  const manifest = {
    app: 'tiku-pwa',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    exportedBy: s?.user?.name ?? '',
    note,
    counts,
    checksum: checksum(dbJson),
  };

  const readme = [
    '提库 · 数据备份包',
    '',
    `导出时间：${new Date().toLocaleString('zh-CN')}`,
    `导出人：${manifest.exportedBy || '（未登录）'}`,
    `格式版本：v${SCHEMA_VERSION}`,
    '',
    '文件说明：',
    '  manifest.json    —— 校验信息（版本、条数、校验码）',
    '  db.json          —— 全部数据（程序用，别手改）',
    '  查看备份.html    —— 双击用浏览器打开，能看题、能搜（不需要装任何软件）',
    '  说明书.txt       —— 就是本文件',
    '',
    '怎么恢复：',
    '  1. 打开「提库」→ 左侧「备份与恢复」',
    '  2. 选「从备份恢复」→ 选中这个 zip',
    '  3. 系统会先校验，再问你确认（会覆盖当前数据）',
    '',
    '注意：db.json 是一段文字，可以用记事本打开，但里面是给程序看的；',
    '     想人看，请打开「查看备份.html」。',
  ].join('\n');

  const html = buildViewer(dump.question ?? [], manifest);

  const bytes = makeZip([
    { name: 'manifest.json', data: enc.encode(JSON.stringify(manifest, null, 2)) },
    { name: '说明书.txt', data: enc.encode(readme) },
    { name: '查看备份.html', data: enc.encode(html) },
    { name: 'db.json', data: enc.encode(dbJson) },
  ]);

  if (s) {
    await data.put('audit', {
      at: Date.now(), actorId: s.user.id, actorName: s.user.name,
      action: 'export_backup', targetType: 'system', targetId: 'backup',
      after: { counts, checksum: manifest.checksum },
    });
  }

  const stamp = new Date().toISOString().slice(0, 10);
  return { bytes, fileName: `提库备份-${stamp}.zip`, manifest };
}

/** 备份包里那个"给人看"的网页 */
function buildViewer(questions, manifest) {
  const rows = questions.map((q, i) => `
    <tr>
      <td class="n">${i + 1}</td>
      <td>
        <div class="stem">${xmlEsc(q.stem)}</div>
        ${(q.options ?? []).length ? `<div class="opts">${(q.options ?? []).map((o) => `<span>${xmlEsc(o)}</span>`).join('')}</div>` : ''}
        <div class="ans">答案：${xmlEsc(q.parts?.[0]?.answer ?? '')}</div>
        <div class="meta">${(q.tags ?? []).map((t) => `<span class="tag">${xmlEsc(t)}</span>`).join('')}
          <span class="tag">${q.difficulty ?? ''}</span>
          <span class="tag">${q.type ?? ''}</span></div>
      </td>
    </tr>`).join('');

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>提库备份 · ${new Date(manifest.exportedAt).toLocaleDateString('zh-CN')}</title>
<style>
  body{margin:0;padding:28px;background:#f7f8fa;color:#101828;font:15px/1.8 "Microsoft YaHei",system-ui,sans-serif}
  .wrap{max-width:900px;margin:0 auto}
  h1{font-size:20px;margin:0 0 4px}
  .sub{color:#667085;font-size:13px;margin-bottom:18px}
  .card{background:#fff;border:1px solid #e4e7ec;border-radius:12px;overflow:hidden}
  table{width:100%;border-collapse:collapse}
  td{padding:12px 14px;border-bottom:1px solid #f2f4f7;vertical-align:top}
  .n{color:#98a2b3;width:44px;font-family:monospace}
  .stem{white-space:pre-wrap}
  .opts{margin-top:6px;color:#475467}
  .opts span{display:block}
  .ans{margin-top:6px;color:#067647;font-size:13px}
  .meta{margin-top:6px}
  .tag{display:inline-block;background:#f2f4f7;color:#475467;border-radius:99px;padding:1px 8px;font-size:12px;margin-right:6px}
  input{width:100%;padding:9px 12px;border:1px solid #e4e7ec;border-radius:10px;font:inherit;margin-bottom:14px}
</style></head><body><div class="wrap">
  <h1>提库 · 数据备份</h1>
  <div class="sub">导出时间 ${new Date(manifest.exportedAt).toLocaleString('zh-CN')}　·　共 ${manifest.counts.question ?? 0} 道题　·　格式 v${manifest.schemaVersion}　·　校验码 ${manifest.checksum}</div>
  <input id="kw" placeholder="搜题干或标签…">
  <div class="card"><table id="t"><tbody>${rows}</tbody></table></div>
</div>
<script>
  var kw = document.getElementById('kw');
  kw.addEventListener('input', function () {
    var k = kw.value.trim();
    var trs = document.querySelectorAll('#t tbody tr');
    for (var i = 0; i < trs.length; i++) {
      trs[i].style.display = !k || trs[i].textContent.indexOf(k) >= 0 ? '' : 'none';
    }
  });
</script>
</body></html>`;
}

/* ---------------- 校验 ---------------- */

export async function validateBackup(bytes) {
  let zip;
  try { zip = readZip(bytes); }
  catch (e) { throw fail('E_BAD_ZIP', `这不是有效的备份包：${humanError(e, '文件损坏')}`); }

  if (!zip.has('manifest.json') || !zip.has('db.json')) {
    throw fail('E_BAD_ZIP', '备份包不完整（缺 manifest.json 或 db.json）');
  }

  const manifest = JSON.parse(await zip.text('manifest.json'));
  const dbText = await zip.text('db.json');
  const db = JSON.parse(dbText);

  const errors = [];
  if (manifest.app !== 'tiku-pwa') errors.push('不是提库的备份包');
  if (!db.tables) errors.push('db.json 里没有 tables');
  if (manifest.checksum && manifest.checksum !== checksum(dbText)) errors.push('校验码不符（文件可能在传输中损坏）');
  if (manifest.schemaVersion > SCHEMA_VERSION) errors.push(`备份是更高版本（v${manifest.schemaVersion}），当前程序读不了`);

  return { ok: errors.length === 0, errors, manifest, db };
}

/* ---------------- 恢复 ---------------- */

/**
 * 从备份恢复。默认 replace：先清空再导入（会提示确认）。
 * 恢复后会把 schemaVersion 升级到当前版本（现在 2 → 2 是空操作，留好位置）。
 */
export async function restoreBackup(bytes, { mode = 'replace' } = {}) {
  const s = await auth.session();
  if (!s || s.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复备份');

  const check = await validateBackup(bytes);
  if (!check.ok) throw fail('E_BAD_BACKUP', check.errors.join('；'));

  const { db, manifest } = check;
  const restored = {};

  for (const t of TABLES) {
    const rows = db.tables[t] ?? [];
    if (mode === 'replace') {
      // 清空该表（含已删）
      const existing = await data.list(t, { limit: 100000, includeDeleted: true });
      for (const row of existing.rows) await data.hardDelete(t, row.id, { force: true });
    }
    for (const row of rows) await data.hardPut(t, row);
    restored[t] = rows.length;
  }

  await data.put('audit', {
    at: Date.now(), actorId: s.user.id, actorName: s.user.name,
    action: 'restore_backup', targetType: 'system', targetId: 'backup',
    after: { restored, from: manifest.exportedAt },
  });

  return { ok: true, restored, manifest };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 存储清理（只管"文件"，绝不碰题目） ---------------- */

/** 哪些表算"可清理的文件"，以及怎么算体积 */
const FILE_TABLES = {
  textbook: { label: '电子课本文件', sizeOf: (r) => Number(r.size) || (r.blob?.size ?? String(r.dataUrl ?? '').length * 0.75) },
  sourceDoc: { label: '导入的原文档', sizeOf: (r) => Number(r.size) || String(r.dataUrl ?? '').length * 0.75 },
};

/** 存储概况：总量 + 各表条数与体积 */
export async function storageStats() {
  await data.open();
  let usage = 0;
  let quota = 0;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    const est = await navigator.storage.estimate();
    usage = est.usage ?? 0;
    quota = est.quota ?? 0;
  }

  const tables = {};
  for (const t of TABLES) {
    const rows = (await data.list(t, { limit: 100000, includeDeleted: true })).rows;
    let bytes = 0;
    for (const r of rows) {
      const cfg = FILE_TABLES[t];
      bytes += cfg ? cfg.sizeOf(r) : JSON.stringify(r).length * 2;
    }
    tables[t] = { count: rows.length, bytes: Math.round(bytes) };
  }

  return { usage, quota, free: Math.max(0, quota - usage), tables };
}

/** 列出可清理的文件（只读，不动数据） */
export async function listFiles(table) {
  if (!FILE_TABLES[table]) throw fail('E_VALIDATION', '这张表不是文件表，不能在这里清理');
  await data.open();
  const rows = (await data.list(table, { limit: 100000 })).rows;
  return rows
    .map((r) => ({
      id: r.id,
      name: r.name ?? r.title ?? '(未命名)',
      size: Math.round(FILE_TABLES[table].sizeOf(r)),
      at: r.createdAt ?? r.importedAt ?? 0,
    }))
    .sort((a, b) => (b.size - a.size));
}

/** 删一个文件（只允许文件表） */
export async function deleteFile(table, id) {
  if (!FILE_TABLES[table]) throw fail('E_VALIDATION', '这张表不是文件表');
  await data.hardDelete(table, id);
  return { ok: true };
}

/** 批量清理：只清文件表；可限定"只清早于 N 天前"。仍被草稿/正式题目引用的原件跳过不删。 */
export async function pruneFiles(table, { olderThanDays = 0 } = {}) {
  if (!FILE_TABLES[table]) throw fail('E_VALIDATION', '这张表不是文件表');
  await data.open();
  const rows = (await data.list(table, { limit: 100000 })).rows;
  const cutoff = olderThanDays > 0 ? Date.now() - olderThanDays * 86400000 : Infinity;
  let removed = 0;
  let bytes = 0;
  const skipped = [];
  for (const r of rows) {
    const at = r.createdAt ?? r.importedAt ?? 0;
    if (at >= cutoff) continue;
    const size = FILE_TABLES[table].sizeOf(r);
    try {
      await data.hardDelete(table, r.id);
      bytes += size;
      removed++;
    } catch (error) {
      if (['E_REFERENCED', 'E_REFERENCED_HIDDEN'].includes(error?.code)) {
        skipped.push({ id: r.id, name: r.name ?? r.title ?? '', reason: error.code });
        continue;
      }
      throw error;
    }
  }
  if (removed) {
    const s = await auth.session();
    await data.put('audit', {
      at: Date.now(), actorId: s?.user?.id ?? '', actorName: s?.user?.name ?? '',
      action: 'prune_files', targetType: 'system', targetId: table,
      after: { removed, bytes: Math.round(bytes), skipped: skipped.length },
    });
  }
  return { removed, bytes: Math.round(bytes), skipped: skipped.length, skippedItems: skipped };
}

/** 已删题目（回收站）里有多少 */
export async function trashStats() {
  await data.open();
  const rows = (await data.list('question', { limit: 100000, includeDeleted: true })).rows;
  const trashed = rows.filter((r) => r.deleted);
  return { count: trashed.length };
}

/** 彻底清空回收站（**这是删题目**，界面上要双重确认） */
export async function emptyTrash() {
  await data.open();
  // data.trash 已按写权限过滤：普通教师只处理自己删掉的题，管理员可处理全部。
  const trashed = await data.trash('question');
  // 先检查全部记录；只要有一题仍被有效内容引用，就整批停止，避免清到一半。
  const blocked = [];
  for (const r of trashed) {
    const refs = await data.references('question', r.id);
    const hidden = await data.hasHiddenReferences('question', r.id);
    if (refs.length || hidden) blocked.push({ id: r.id, refs, hidden });
  }
  if (blocked.length) {
    const count = blocked.length;
    throw fail('E_REFERENCED', `回收站中有 ${count} 道题仍被有效内容使用（可能包括其他老师的私有讲义或试卷）。为避免断链和泄露他人资料，已停止，本次没有永久删除任何题目。`);
  }
  const removed = [];
  try {
    for (const r of trashed) {
      await data.hardDelete('question', r.id);
      removed.push(r);
    }
  } catch (error) {
    // 物理删除中途失败：尽量把已删记录恢复回回收站，不能留下半清空状态。
    const rollbackErrors = [];
    for (const row of removed.reverse()) {
      try { await data.hardPut('question', row); }
      catch (rollbackError) { rollbackErrors.push({ id: row.id, message: rollbackError?.message ?? String(rollbackError) }); }
    }
    if (rollbackErrors.length) {
      throw fail('E_TRASH_ROLLBACK', `清空回收站中断，且有 ${rollbackErrors.length} 道题未能恢复；请立即核对回收站`, {
        cause: error, rollbackErrors, removedIds: removed.map((r) => r.id),
      });
    }
    throw error;
  }
  const n = removed.length;
  const s = await auth.session();
  await data.put('audit', {
    at: Date.now(), actorId: s?.user?.id ?? '', actorName: s?.user?.name ?? '',
    action: 'empty_trash', targetType: 'question', targetId: 'trash',
    after: { removed: n },
  });
  return { removed: n };
}
/** 黑板列表（含底图占的体积） */
export async function listBoards() {
  await data.open();
  const rows = (await data.list('board', { limit: 500 })).rows;
  return rows.map((b) => ({
    id: b.id,
    name: b.title ?? '黑板',
    strokes: (b.strokes ?? []).length,
    bytes: Math.round((b.background?.dataUrl?.length ?? 0) * 0.75 + (b.backgroundHtml?.html?.length ?? 0) * 2),
    at: b.createdAt ?? 0,
  })).sort((a, b) => b.bytes - a.bytes);
}

export async function deleteBoard(boardId) {
  await data.hardDelete('board', boardId);
  return { ok: true };
}