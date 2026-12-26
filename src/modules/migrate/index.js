import { xmlEsc } from '../esc.js';
// 搬家/备份 migrate · 批 2（D60：旧数据不迁移，只做整库备份/恢复 + 格式升级）
// 备份包结构：manifest.json / db.json / 说明书.txt / 查看备份.html
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as search from '../search/index.js';
import { makeZip } from '../compose/zip.js';
import { readZip } from './zip-read.js';
import { humanError } from '../../ui/errors.js';

export const id = 'migrate';
export const label = '搬家/备份';
export const batch = 2;

const SCHEMA_VERSION = 2;
// 作业链路三张表也必须进备份：换设备导包时不能只带走题目，把老师布置的作业和成绩落下。
// 用户实际创建的资料表全部纳入备份；searchDoc 是可重建索引，session/classIdMap 等内部设置不导出，
 // shareToken、boardSession、backup 属于凭据或临时状态，不放进普通备份包。
const TABLES = [
  'question', 'material', 'paper', 'template', 'lecture', 'board', 'practice',
  'class', 'user', 'attempt', 'assignment', 'assignmentSubmission',
  'ledger', 'audit', 'concept', 'conceptEdge', 'chapter',
  'draft', 'sourceDoc', 'textbook', 'paperVersion', 'boardNote',
  'paperArchive', 'questionFeedback', 'settings',
];

const enc = new TextEncoder();
const BACKUP_PART_BYTES = 64 * 1024 * 1024;
const BACKUP_ATTACHMENT_LIMIT = 400 * 1024 * 1024;

async function binaryBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value && typeof value.arrayBuffer === 'function') return new Uint8Array(await value.arrayBuffer());
  return null;
}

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

export async function exportBackup({ label: note = '', tables = null } = {}) {
  await data.open();
  const s = await auth.session();

  // 老师文件同步包不带账号/流水/审计；管理员整库备份才带认证字段（原始行）。
  const allowed = tables ?? (s?.role === 'admin' ? TABLES : TABLES.filter((t) => !['user', 'ledger', 'audit'].includes(t)));
  const dump = {};
  const counts = {};
  for (const t of allowed) {
    dump[t] = t === 'user'
      ? await data.exportRowsRaw(t, { includeDeleted: true })
      : (await data.list(t, { limit: 100000, includeDeleted: true })).rows;
    counts[t] = dump[t].length;
  }

  // Blob/二进制附件单独作为 ZIP 文件保存，不塞进 JSON，也不转成 base64。
  const attachmentFiles = [];
  let attachmentBytes = 0;
  let attachmentCount = 0;
  for (const table of Object.keys(dump)) {
    for (const row of dump[table]) {
      if (!Object.prototype.hasOwnProperty.call(row, 'blob') || row.blob == null) continue;
      if (!FILE_TABLES[table]) throw fail('E_BAD_BACKUP', `${table} 表含有未登记的二进制附件字段`);
      const bytes = await binaryBytes(row.blob);
      if (!bytes) throw fail('E_BAD_BACKUP', `${table} / ${row.id} 的附件格式无法安全打包`);
      attachmentBytes += bytes.byteLength;
      attachmentCount++;
      if (attachmentBytes > BACKUP_ATTACHMENT_LIMIT) throw fail('E_TOO_LARGE', '附件总量超过本地备份包的安全上限（480 MB）');
      const parts = [];
      const partCount = Math.max(1, Math.ceil(bytes.byteLength / BACKUP_PART_BYTES));
      for (let part = 0; part < partCount; part++) {
        const offset = part * BACKUP_PART_BYTES;
        const name = `attachments/${table}/${encodeURIComponent(row.id)}.${String(part).padStart(4, '0')}.bin`;
        const chunk = bytes.slice(offset, Math.min(bytes.byteLength, offset + BACKUP_PART_BYTES));
        attachmentFiles.push({ name, data: chunk });
        parts.push(name);
      }
      row.blobBackup = { parts, size: bytes.byteLength, type: String(row.blob.type ?? row.mime ?? '') };
      delete row.blob;
    }
  }

  const dbJson = JSON.stringify({ schemaVersion: SCHEMA_VERSION, exportedAt: Date.now(), exportedBy: s?.user?.name ?? '', tables: dump }, null, 1);
  const manifest = {
    app: 'tiku-pwa',
    schemaVersion: SCHEMA_VERSION,
    exportedAt: Date.now(),
    exportedBy: s?.user?.name ?? '',
    note,
    counts,
    attachmentCount,
    attachmentBytes,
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
    ...attachmentFiles,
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
          <span class="tag">${xmlEsc(q.difficulty ?? '')}</span>
          <span class="tag">${xmlEsc(q.type ?? '')}</span></div>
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
  <div class="sub">导出时间 ${new Date(manifest.exportedAt).toLocaleString('zh-CN')}　·　共 ${xmlEsc(manifest.counts?.question ?? 0)} 道题　·　格式 v${xmlEsc(manifest.schemaVersion ?? '')}　·　校验码 ${xmlEsc(manifest.checksum ?? '')}</div>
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
  if (!db.tables || typeof db.tables !== 'object' || Array.isArray(db.tables)) errors.push('db.json 里没有有效的 tables');
  else {
    for (const [table, rows] of Object.entries(db.tables)) {
      if (!TABLES.includes(table)) errors.push(`备份包含不支持的数据表：${table}`);
      if (!Array.isArray(rows)) { errors.push(`数据表 ${table} 不是有效列表`); continue; }
      const ids = new Set();
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim()) {
          errors.push(`数据表 ${table} 存在缺少有效 ID 的记录`);
          continue;
        }
        if (ids.has(row.id)) errors.push(`数据表 ${table} 存在重复记录 ID：${row.id}`);
        ids.add(row.id);
      }
    }
  }
  if (typeof manifest.checksum !== 'string' || !/^[0-9a-f]{8}$/i.test(manifest.checksum)) errors.push('备份缺少有效校验码');
  else if (manifest.checksum !== checksum(dbText)) errors.push('校验码不符（文件可能在传输中损坏）');
  if (manifest.schemaVersion > SCHEMA_VERSION) errors.push(`备份是更高版本（v${manifest.schemaVersion}），当前程序读不了`);

  let seenAttachments = 0;
  let seenAttachmentBytes = 0;
  if (db.tables && typeof db.tables === 'object' && !Array.isArray(db.tables)) {
    for (const [table, rows] of Object.entries(db.tables)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) {
        const ref = row?.blobBackup;
        if (ref === undefined) continue;
        if (!FILE_TABLES[table] || !ref || !Array.isArray(ref.parts) || !ref.parts.length
            || !Number.isSafeInteger(ref.size) || ref.size < 0 || typeof ref.type !== 'string') {
          errors.push(`数据表 ${table} 存在无效附件索引`);
          continue;
        }
        let size = 0;
        for (const name of ref.parts) {
          if (typeof name !== 'string' || !name.startsWith(`attachments/${table}/`) || !zip.has(name)) {
            errors.push(`数据表 ${table} 的附件文件缺失或路径无效`);
            continue;
          }
          try { size += (await zip.bytes(name)).byteLength; }
          catch { errors.push(`数据表 ${table} 的附件文件校验失败`); }
        }
        if (size !== ref.size) errors.push(`数据表 ${table} 的附件大小与清单不一致`);
        seenAttachments++;
        seenAttachmentBytes += size;
      }
    }
  }
  if (Number(manifest.attachmentCount ?? 0) !== seenAttachments) errors.push('附件数量与清单不一致');
  if (Number(manifest.attachmentBytes ?? 0) !== seenAttachmentBytes) errors.push('附件总字节数与清单不一致');

  return { ok: errors.length === 0, errors, manifest, db, zip };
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

  const { db, manifest, zip } = check;
  const restored = {};

  // 先把 ZIP 内的二进制分片还原为 Blob，再交给原子多表恢复；任何分片缺失/损坏都在写库前失败。
  for (const rows of Object.values(db.tables)) {
    for (const row of rows) {
      const ref = row.blobBackup;
      if (!ref) continue;
      const parts = [];
      let size = 0;
      for (const name of ref.parts) {
        const bytes = await zip.bytes(name);
        parts.push(bytes);
        size += bytes.byteLength;
      }
      const joined = new Uint8Array(size);
      let offset = 0;
      for (const part of parts) { joined.set(part, offset); offset += part.byteLength; }
      row.blob = typeof Blob === 'function' ? new Blob([joined], { type: ref.type }) : joined;
      delete row.blobBackup;
    }
  }

  // 恢复前先验证当前管理员身份仍然存在，并保护所有现有管理员账号。
  // 备份可以恢复教师/学生资料，但不能凭一份可重新计算校验码的 ZIP
  // 新增管理员、替换当前管理员密码，或把现有管理员降级。
  const currentUsers = await data.exportRowsRaw('user', { includeDeleted: true });
  const currentAdmins = currentUsers.filter((u) => u?.role === 'admin');
  const currentActor = currentAdmins.find((u) => u.id === s.user.id && !u.deleted && u.status !== 'disabled');
  if (!currentActor) throw fail('E_FORBIDDEN', '当前管理员账号状态已变化，拒绝恢复备份');
  if (Object.prototype.hasOwnProperty.call(db.tables, 'user')) {
    const incomingUsers = db.tables.user;
    const knownAdminIds = new Set(currentAdmins.map((u) => u.id));
    for (const user of incomingUsers) {
      if (!['admin', 'teacher', 'student'].includes(user.role)) {
        throw fail('E_BAD_BACKUP', `备份中存在无效账号角色：${user.id}`);
      }
      if (user.role === 'admin' && !knownAdminIds.has(user.id)) {
        throw fail('E_BAD_BACKUP', `备份试图新增管理员账号：${user.id}`);
      }
    }
    const nonAdminRows = incomingUsers.filter((u) => !knownAdminIds.has(u.id));
    // 当前所有管理员记录都以本机现存值为准，不接受备份覆盖认证字段或角色。
    db.tables.user = [...nonAdminRows, ...currentAdmins];
  }

  if (mode !== 'replace' && mode !== 'merge') {
    throw fail('E_VALIDATION', '不支持的恢复模式');
  }

  const tablesToRestore = {};
  const partialFailures = [];
  for (const t of TABLES) {
    // 只处理备份包里真实存在的表：教师同步包不含账号/流水，管理员恢复时不能把它清空。
    if (!Object.prototype.hasOwnProperty.call(db.tables, t)) continue;
    const rows = db.tables[t] ?? [];
    if (mode === 'merge') {
      // 合并模式逐条尝试；单条失败会进入清单，不会悄悄中断后续记录。
      let succeeded = 0;
      for (const row of rows) {
        try {
          await data.restorePut(t, row);
          succeeded++;
        } catch (error) {
          partialFailures.push({
            table: t, id: String(row?.id ?? ''),
            code: String(error?.code ?? 'E_RESTORE_ROW'),
            message: String(error?.message ?? '记录恢复失败'),
          });
        }
      }
      restored[t] = succeeded;
    } else {
      tablesToRestore[t] = rows;
    }
  }
  if (mode === 'replace') {
    Object.assign(restored, await data.restoreTablesAtomic(tablesToRestore));
  }

  // 索引和审计收尾失败也要明确报告，不能把部分完成伪装成全部成功。
  if (Object.prototype.hasOwnProperty.call(db.tables, 'question')) {
    try {
      await search.rebuildIndex();
    } catch (error) {
      partialFailures.push({
        table: 'searchDoc', id: '*', code: String(error?.code ?? 'E_REBUILD_INDEX'),
        message: String(error?.message ?? '检索索引重建失败'),
      });
    }
  }
  try {
    await data.put('audit', {
      at: Date.now(), actorId: s.user.id, actorName: s.user.name,
      action: 'restore_backup', targetType: 'system', targetId: 'backup',
      after: { restored, from: manifest.exportedAt, partialFailures: partialFailures.length },
    });
  } catch (error) {
    partialFailures.push({
      table: 'audit', id: '*', code: String(error?.code ?? 'E_AUDIT_WRITE'),
      message: String(error?.message ?? '恢复审计记录写入失败'),
    });
  }
  return { ok: partialFailures.length === 0, partial: partialFailures.length > 0, restored, partialFailures, manifest };
}

export function describe() {
  return { id, label, batch, implemented: true };
}

/* ---------------- 存储清理（只管"文件"，绝不碰题目） ---------------- */

/** 哪些表算"可清理的文件"，以及怎么算体积 */
const FILE_TABLES = {
  textbook: { label: '电子课本文件', sizeOf: (r) => Number(r.size) || (r.blob?.size ?? String(r.dataUrl ?? '').length * 0.75) },
  sourceDoc: { label: '导入的原文档', sizeOf: (r) => Number(r.size) || (r.blob?.size ?? String(r.dataUrl ?? '').length * 0.75) },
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

/** 批量清理：只清文件表；可限定"只清早于 N 天前" */
export async function pruneFiles(table, { olderThanDays = 0 } = {}) {
  if (!FILE_TABLES[table]) throw fail('E_VALIDATION', '这张表不是文件表');
  await data.open();
  const rows = (await data.list(table, { limit: 100000 })).rows;
  const cutoff = olderThanDays > 0 ? Date.now() - olderThanDays * 86400000 : Infinity;
  let removed = 0;
  let bytes = 0;
  for (const r of rows) {
    const at = r.createdAt ?? r.importedAt ?? 0;
    if (at >= cutoff) continue;
    bytes += FILE_TABLES[table].sizeOf(r);
    await data.hardDelete(table, r.id);
    removed++;
  }
  if (removed) {
    const s = await auth.session();
    await data.put('audit', {
      at: Date.now(), actorId: s?.user?.id ?? '', actorName: s?.user?.name ?? '',
      action: 'prune_files', targetType: 'system', targetId: table,
      after: { removed, bytes: Math.round(bytes) },
    });
  }
  return { removed, bytes: Math.round(bytes) };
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
  const rows = (await data.list('question', { limit: 100000, includeDeleted: true })).rows;
  let n = 0;
  const blocked = [];
  for (const r of rows) {
    if (r.deleted) {
      // 回收站永久删除必须同步删除检索索引；若历史试卷/讲义仍引用题目，保留题目记录并报告原因。
      await search.removeIndex(r.id);
      try {
        await data.hardDelete('question', r.id);
        n++;
      } catch (error) {
        if (error?.code !== 'E_REFERENCED') throw error;
        blocked.push({ id: r.id, references: error.references ?? [] });
      }
    }
  }
  const s = await auth.session();
  await data.put('audit', {
    at: Date.now(), actorId: s?.user?.id ?? '', actorName: s?.user?.name ?? '',
    action: 'empty_trash', targetType: 'question', targetId: 'trash',
    after: { removed: n },
  });
  return { removed: n, blocked };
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