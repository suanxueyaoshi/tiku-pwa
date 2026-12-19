// 试卷档案读写：data 层的唯一入口在这里，界面不直接碰表。
//
// 铁律（2026-11-20 用户拍板）：
//   · 档案只存索引（卷名 / 题号列表 / 版式），**绝不复制题目**——题目仍然只有题库那一份；
//   · 归档版式恒为 A3，导出可以临时换纸，但**不回写档案**；
//   · 改名只改档案，不改题；重名提示后允许（不硬拦）。
import * as data from '../data/index.js';
import {
  ARCHIVE_SIZE, titleOfKey, archiveMeta, sortByNo, normalizeTitle, duplicateOf, mergeIds,
} from './archive.js';

export const TABLE = 'paperArchive';
const LIMIT = 5000;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

/** 全部档案（默认不含回收站） */
export async function listArchives({ includeDeleted = false } = {}) {
  const { rows } = await data.list(TABLE, { limit: LIMIT, includeDeleted });
  return rows.sort((a, b) => String(a.title ?? '').localeCompare(String(b.title ?? ''), 'zh-CN', { numeric: true }));
}

export async function getArchive(id) {
  if (!id) return null;
  return data.get(TABLE, id).catch(() => null);
}

/** 按卷标识找档案（含回收站里的：同名卷二次导入要复活它，而不是再建一份） */
async function findByKey(key) {
  if (!key) return null;
  const rows = await listArchives({ includeDeleted: true });
  return rows.find((a) => a.key === key) ?? null;
}

/** 读档案里的题：顺序按题号，已删的自动跳过（不修改档案） */
export async function questionsOf(archive) {
  const ids = Array.isArray(archive?.questionIds) ? archive.questionIds : [];
  if (!ids.length) return [];
  const rows = await data.getMany('question', ids).catch(() => []);
  const byId = new Map(rows.map((q) => [q.id, q]));
  return sortByNo(ids.map((id) => byId.get(id)).filter(Boolean));
}

/** 新建一份档案（内部用：attach/adopt 走这里，保证版式恒 A3） */
async function createArchive({ key, title, questionIds = [], subject = '', year = '' }) {
  const ids = mergeIds([], questionIds);
  const { id } = await data.put(TABLE, {
    key,
    title: String(title || titleOfKey(key)).slice(0, 80),
    questionIds: ids,
    count: ids.length,
    size: ARCHIVE_SIZE,            // 归档恒 A3，永远不写别的值
    subject, year,
    auto: true,
    createdAt: Date.now(),
  });
  return id;
}

/**
 * 入库时把一道题挂到它的卷档案上（没有就建）。
 * 只在题库写入成功后调用；失败不影响入库（调用方吞异常）。
 * @returns {Promise<string>} 档案 id（空字符串=这道题不属于任何整卷）
 */
export async function attachQuestion({ key = '', title = '', subject = '', year = '' } = {}, questionId) {
  const k = String(key ?? '').trim();
  if (!k || !questionId) return '';
  const found = await findByKey(k);
  let archiveId;
  if (!found) {
    archiveId = await createArchive({ key: k, title, questionIds: [questionId], subject, year });
  } else {
    if (found.deleted) {
      // 同一份卷重新导入：复活原档案，卷名保持用户改过的那个，不被覆盖
      await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
    }
    const ids = mergeIds(found.questionIds ?? [], [questionId]);
    if (ids.length !== (found.questionIds ?? []).length) {
      await data.put(TABLE, { id: found.id, questionIds: ids, count: ids.length });
    }
    archiveId = found.id;
  }
  // 题上记住归属，这样打开题库/归档都能一眼知道这题来自哪份卷（只写两个引用字段）
  await data.put('question', { id: questionId, paperId: archiveId, paperKey: k }).catch(() => {});
  return archiveId;
}

/**
 * 批量挂接（组卷「存进试卷归档」用，第三批）。
 *
 * 与 attachQuestion 的差别只有一条：**不抢别的卷的归属**。
 * 一道题同一时间只记得一个 paperId，如果它已经在别的卷档案里（比如录题时归档的那份真题），
 * 组卷再存一次不应该把它从原卷里"抢"过来——原档案的 questionIds 也不会动，
 * 所以这里跳过回写，只把题加进新档案的 questionIds。
 *
 * @returns {Promise<{archiveId:string,count:number,kept:number}>} kept=保留原归属的题数
 */
export async function attachMany({ key = '', title = '', subject = '', year = '', questionIds = [] } = {}) {
  const k = String(key ?? '').trim();
  const ids = mergeIds([], questionIds);
  if (!k || !ids.length) return { archiveId: '', count: 0, kept: 0 };

  const found = await findByKey(k);
  let archiveId;
  if (!found) {
    archiveId = await createArchive({ key: k, title, questionIds: ids, subject, year });
  } else {
    if (found.deleted) await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
    const merged = mergeIds(found.questionIds ?? [], ids);
    if (merged.length !== (found.questionIds ?? []).length) {
      await data.put(TABLE, { id: found.id, questionIds: merged, count: merged.length });
    }
    archiveId = found.id;
  }

  let kept = 0;
  for (const qid of ids) {
    const q = await data.get('question', qid).catch(() => null);
    if (!q) continue;
    if (q.paperId && q.paperId !== archiveId) { kept += 1; continue; }
    await data.put('question', { id: qid, paperId: archiveId, paperKey: k }).catch(() => {});
  }
  return { archiveId, count: ids.length, kept };
}

/** 老卷接管：用户确认后，把一个聚合组落成档案，并给题回写 paperId */export async function adoptLegacy(group = {}) {
  const key = String(group.key ?? '').trim();
  const ids = mergeIds([], group.questionIds ?? []);
  if (!key || !ids.length) throw fail('E_VALIDATION', '没有可接管的卷');
  const found = await findByKey(key);
  let id;
  if (found) {
    if (found.deleted) await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
    const merged = mergeIds(found.questionIds ?? [], ids);
    await data.put(TABLE, { id: found.id, questionIds: merged, count: merged.length });
    id = found.id;
  } else {
    id = await createArchive({ key, title: group.title, questionIds: ids });
  }
  for (const qid of ids) {
    await data.put('question', { id: qid, paperId: id, paperKey: key }).catch(() => {});
  }
  return id;
}

/**
 * 改名：只改档案，不动一道题。
 * @returns {Promise<{ok:true, id:string, title:string, duplicates:Array<object>}>}
 *          重名不拦，duplicates 给界面提示用
 */
export async function renameArchive(id, nextTitle) {
  const archive = await getArchive(id);
  if (!archive) throw fail('E_NOT_FOUND', '这份卷不在归档里了');
  const title = String(nextTitle ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!title) throw fail('E_VALIDATION', '卷名不能为空');
  if (normalizeTitle(title) === normalizeTitle(archive.title)) {
    return { ok: true, id, title: archive.title, duplicates: [] };
  }
  const all = await listArchives();
  const duplicates = duplicateOf(all, title, id);
  await data.put(TABLE, { id, title });
  return { ok: true, id, title, duplicates };
}

/** 另存为副本：新档案共用同一批题（题还是那一份，不动） */
export async function duplicateArchive(id) {
  const archive = await getArchive(id);
  if (!archive) throw fail('E_NOT_FOUND', '这份卷不在归档里了');
  const all = await listArchives();
  let title = `${archive.title}（副本）`;
  let n = 2;
  while (duplicateOf(all, title).length) { title = `${archive.title}（副本 ${n}）`; n += 1; }
  const newId = await createArchive({
    key: `${archive.key}#copy-${Date.now().toString(36)}`,   // 副本独立身份，不抢原卷的并档位
    title,
    questionIds: archive.questionIds ?? [],
    subject: archive.subject ?? '',
    year: archive.year ?? '',
  });
  return { id: newId, title };
}

/** 移除档案：只移出归档，题一道不删（题还在题库里） */
export async function removeArchive(id) {
  const archive = await getArchive(id);
  if (!archive) throw fail('E_NOT_FOUND', '这份卷不在归档里了');
  const res = await data.remove(TABLE, id);
  for (const qid of archive.questionIds ?? []) {
    // 只清"确实指着这份档案"的题：副本与原卷共用同一批题，
    // 移出副本时不能把原卷的归属一起抹掉。
    const q = await data.get('question', qid).catch(() => null);
    if (q?.paperId === id) await data.put('question', { id: qid, paperId: null }).catch(() => {});
  }
  return { ok: true, references: res.references ?? [] };
}

/** 档案摘要（左栏显示用）：以真实题为准确认题数，档案里的 count 只作兜底 */
export function summarize(archive, questions) {
  const list = Array.isArray(questions) ? questions : [];
  return {
    count: list.length || Number(archive?.count) || 0,
    meta: list.length ? archiveMeta(list) : '',
  };
}
