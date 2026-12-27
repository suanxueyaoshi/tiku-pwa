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

function fail(code, message, extra = {}) {
  const e = new Error(message);
  e.code = code;
  Object.assign(e, extra);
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

/** 预分配档案编号：让「档案已创建、操作记录尚未更新」的时间差也能被恢复定位并清理。 */
function plannedArchiveId() {
  return `pa_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** 新建一份档案（内部用：attach/adopt 走这里，保证版式恒 A3；可传预分配 id） */
async function createArchive({ id = '', key, title, questionIds = [], subject = '', year = '' }) {
  const ids = mergeIds([], questionIds);
  const row = {
    ...(id ? { id } : {}),
    key,
    title: String(title || titleOfKey(key)).slice(0, 80),
    questionIds: ids,
    count: ids.length,
    size: ARCHIVE_SIZE,            // 归档恒 A3，永远不写别的值
    subject, year,
    auto: true,
    createdAt: Date.now(),
  };
  const res = await data.put(TABLE, row);
  return res.id;
}

/**
 * 入库时把一道题挂到它的卷档案上（没有就建）。
 * 只在题库写入成功后调用；失败不影响入库（调用方吞异常）。
 * @returns {Promise<string>} 档案 id（空字符串=这道题不属于任何整卷）
 */
export async function attachQuestion({ key = '', title = '', subject = '', year = '' } = {}, questionId) {
  const k = String(key ?? '').trim();
  if (!k || !questionId) return '';
  const q = await data.get('question', questionId);
  if (!q || q.deleted) throw fail('E_NOT_FOUND', '找不到要归档的正式题目');
  const found = await findByKey(k);
  let archiveId = '';
  let createdId = '';
  let beforeArchive = null;
  let archiveChanged = false;
  try {
    if (!found) {
      archiveId = await createArchive({ key: k, title, questionIds: [questionId], subject, year });
      createdId = archiveId;
      archiveChanged = true;
    } else {
      beforeArchive = {
        deleted: Boolean(found.deleted),
        deletedAt: found.deletedAt ?? null,
        questionIds: [...(found.questionIds ?? [])],
        count: Number(found.count ?? (found.questionIds ?? []).length),
      };
      if (found.deleted) {
        // 同一份卷重新导入：复活原档案，卷名保持用户改过的那个，不被覆盖
        await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
        archiveChanged = true;
      }
      const ids = mergeIds(found.questionIds ?? [], [questionId]);
      if (ids.length !== (found.questionIds ?? []).length) {
        await data.put(TABLE, { id: found.id, questionIds: ids, count: ids.length });
        archiveChanged = true;
      }
      archiveId = found.id;
    }
    // 题上记住归属，这样打开题库/归档都能一眼知道这题来自哪份卷（只写两个引用字段）
    await data.put('question', { id: questionId, paperId: archiveId, paperKey: k });
  } catch (error) {
    // 档案已经更新、题目却没挂上 = 一边有一边没有的假关联；失败必须把档案改回去。
    const rollbackErrors = [];
    if (createdId) {
      try { await data.hardDelete(TABLE, createdId); }
      catch (rollbackError) { rollbackErrors.push({ action: 'remove-created-archive', id: createdId, message: rollbackError?.message ?? String(rollbackError) }); }
    } else if (beforeArchive && archiveChanged) {
      try { await data.put(TABLE, { id: found.id, ...beforeArchive }); }
      catch (rollbackError) { rollbackErrors.push({ action: 'restore-archive', id: found.id, message: rollbackError?.message ?? String(rollbackError) }); }
    }
    if (rollbackErrors.length) {
      throw fail('E_ARCHIVE_ROLLBACK', `整卷归档挂接失败，且档案回滚有 ${rollbackErrors.length} 项未完成；请核对试卷档案与题目归属`, {
        cause: error, rollbackErrors, questionId, archiveId, stage: 'attach-question-rollback',
      });
    }
    if (error && typeof error === 'object' && !error.stage) error.stage = 'attach-question';
    throw error;
  }
  return archiveId;
}

/**
 * 档案批量写题的公共执行器：操作记录里已经写好完整清单与每题原始归属，
 * 每改一道题之前先把该题的原始归属与待执行步骤落盘，再写题、再记已完成步骤。
 * 中途任何一步失败都明确抛出，绝不吞掉，并按完整清单回滚已写题目与档案变更。
 * 浏览器中断后由 recoverArchiveOperation 按同一份记录完成回滚。
 */
async function writeArchiveQuestionLinks(op, plan = [], archiveId, key, steps = []) {
  const originals = { ...(op.originals ?? {}) };
  const done = [...steps];
  const fullPlan = plan.map((item) => (typeof item === 'string'
    ? { id: item, paperId: archiveId, paperKey: key }
    : { id: item.id, paperId: item.paperId, paperKey: item.paperKey }));
  for (const item of fullPlan) {
    const qid = item.id;
    try {
      const current = await data.get('question', qid);
      if (!current || current.deleted) throw fail('E_NOT_FOUND', '找不到要归档的正式题目', { questionId: qid });
      if (!originals[qid]) originals[qid] = { paperId: current.paperId ?? null, paperKey: current.paperKey ?? null };
      // 修改这一道题之前，先把它的原始归属与待执行步骤写入持久化操作记录
      await data.saveOperation({
        ...op, originals, plan: fullPlan, steps: done,
        currentStep: { id: qid, from: originals[qid], to: { paperId: item.paperId, paperKey: item.paperKey } },
      });
      await data.put('question', { id: qid, paperId: item.paperId, paperKey: item.paperKey });
      done.push(qid);
      await data.saveOperation({ ...op, originals, plan: fullPlan, steps: done, currentStep: null });
    } catch (error) {
      const rollback = await rollbackArchiveOperation(op, done, originals, true);
      if (rollback.failed.length) {
        throw fail('E_ARCHIVE_ROLLBACK', `档案批量回写失败，且 ${rollback.failed.length} 道题归属恢复失败；请核对试卷档案`, {
          cause: error, rollbackErrors: rollback.failed, failedId: qid,
          stage: 'archive-question-write', operationId: op.opId, archiveId,
        });
      }
      if (error && typeof error === 'object') {
        error.operationId = op.opId;
        error.archiveId = archiveId;
        error.failedId = qid;
        error.stage = 'archive-question-write';
      }
      throw error;
    }
  }
  return { done, originals };
}

/**
 * 按操作记录把已回写的题目归属、档案变更退回操作前状态（幂等，可重复执行）。
 * 恢复依据**完整操作清单**逐题核对实际状态，不依赖已经完成的 steps；
 * strictSave=true 时逐步写恢复进度，恢复过程中再次关闭会中断，下次按实际状态接着做。
 */
async function rollbackArchiveOperation(op, steps = [], originals = {}, allowArchiveRestore = true, { strictSave = false } = {}) {
  const failed = [];
  const restored = [];
  const mergedOriginals = { ...(op.originals ?? {}), ...originals };
  const allIds = mergeIds([], [...(op.ids ?? []), ...Object.keys(mergedOriginals), ...steps]).reverse();
  for (const qid of allIds) {
    const before = mergedOriginals[qid];
    if (!before) continue;   // 没有原始归属记录的题，绝不擅自改动
    try {
      const cur = await data.get('question', qid).catch(() => null);
      if (!cur) { restored.push(qid); continue; }
      if ((cur.paperId ?? null) === (before.paperId ?? null)
        && (cur.paperKey ?? null) === (before.paperKey ?? null)) { restored.push(qid); continue; }
      await data.put('question', { id: qid, paperId: before.paperId ?? null, paperKey: before.paperKey ?? null });
      restored.push(qid);
      if (strictSave) {
        // 恢复过程中再次关闭时，操作记录仍为未完成状态，下次重开继续按实际状态核对
        await data.saveOperation({ ...op, status: 'needs_recovery', restoredIds: [...restored] });
      }
    } catch (error) {
      if (strictSave) throw error;
      failed.push({ id: qid, message: error?.message ?? String(error) });
    }
  }
  if (allowArchiveRestore && !failed.length) {
    if (op.createdArchiveId) {
      // 预分配的档案 ID 已写进操作记录：即使「档案创建成功、记录未更新」时关闭也能找到并清理。
      // 删除不存在的档案是幂等空操作，不依赖可见性过滤。
      try { await data.hardDelete(TABLE, op.createdArchiveId); }
      catch (error) { failed.push({ id: op.createdArchiveId, message: error?.message ?? String(error) }); }
    } else if (op.beforeArchive && op.archiveId) {
      const cur = await getArchive(op.archiveId).catch(() => null);
      const before = op.beforeArchive;
      const same = cur
        && Boolean(cur.deleted) === Boolean(before.deleted)
        && (cur.deletedAt ?? null) === (before.deletedAt ?? null)
        && Number(cur.count ?? 0) === Number(before.count ?? 0)
        && JSON.stringify(cur.questionIds ?? []) === JSON.stringify(before.questionIds ?? []);
      if (!same) {
        try { await data.put(TABLE, { id: op.archiveId, ...before }); }
        catch (error) { failed.push({ id: op.archiveId, message: error?.message ?? String(error) }); }
      }
    }
  }
  const status = failed.length ? 'needs_recovery' : 'failed';
  if (!strictSave) {
    await data.saveOperation({
      ...op, status, restoredIds: restored, rollbackErrors: failed, rolledBackAt: Date.now(),
    }).catch(() => {});
  }
  return { restored, failed, status };
}

/**
 * 批量挂接（组卷「存进试卷归档」用，第三批）。
 *
 * 与 attachQuestion 的差别只有一条：**不抢别的卷的归属**。
 * 一道题同一时间只记得一个 paperId，如果它已经在别的卷档案里（比如录题时归档的那份真题），
 * 组卷再存一次不应该把它从原卷里"抢"过来——原档案的 questionIds 也不会动，
 * 所以这里跳过回写，只把题加进新档案的 questionIds。
 *
 * @returns {Promise<{archiveId:string,count:number,kept:number,operationId:string}>}
 */
export async function attachMany({ key = '', title = '', subject = '', year = '', questionIds = [] } = {}) {
  const k = String(key ?? '').trim();
  const ids = mergeIds([], questionIds);
  if (!k || !ids.length) return { archiveId: '', count: 0, kept: 0, operationId: '' };

  // 1. 修改任何数据之前，先完整读取题目原始归属与目标档案原状态
  const originals = {};
  for (const qid of ids) {
    const q = await data.get('question', qid).catch(() => null);
    if (!q || q.deleted) throw fail('E_NOT_FOUND', '找不到要归档的正式题目', { questionId: qid });
    originals[qid] = { paperId: q.paperId ?? null, paperKey: q.paperKey ?? null };
  }
  const found = await findByKey(k);
  const beforeArchive = found ? {
    id: found.id,
    deleted: Boolean(found.deleted),
    deletedAt: found.deletedAt ?? null,
    questionIds: [...(found.questionIds ?? [])],
    count: Number(found.count ?? (found.questionIds ?? []).length),
    title: found.title,
    subject: found.subject ?? '',
    year: found.year ?? '',
  } : null;
  const archiveId = found ? found.id : plannedArchiveId();
  const createdArchiveId = found ? '' : archiveId;
  const plan = [];
  let kept = 0;
  for (const qid of ids) {
    const o = originals[qid];
    if (o.paperId && o.paperId !== archiveId) { kept += 1; continue; }
    plan.push({ id: qid, paperId: archiveId, paperKey: k });
  }
  // 2. 操作记录必须先于任何档案/题目数据修改；预分配档案 ID 覆盖「创建成功、记录未更新」时间差
  const op = await data.startOperation({
    type: 'archive-attach-many',
    key: k, ids, plan, kept,
    archiveId, createdArchiveId, beforeArchive, originals,
    targetArchive: found ? null : { key: k, title: String(title || titleOfKey(k)).slice(0, 80), subject, year },
    steps: [],
  });
  try {
    if (!found) {
      await createArchive({ id: createdArchiveId, key: k, title, questionIds: ids, subject, year });
    } else {
      if (found.deleted) await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
      const merged = mergeIds(found.questionIds ?? [], ids);
      if (merged.length !== (found.questionIds ?? []).length) {
        await data.put(TABLE, { id: found.id, questionIds: merged, count: merged.length });
      }
    }
    await data.saveOperation({ ...op, archiveId, createdArchiveId, beforeArchive, originals, plan, steps: [] });
    await writeArchiveQuestionLinks({ ...op, archiveId, createdArchiveId, beforeArchive, originals, plan }, plan, archiveId, k);
    await data.finishOperation(op.id, 'done', { kept, written: plan.length });
    return { archiveId, count: ids.length, kept, operationId: op.opId };
  } catch (error) {
    if (error?.code === 'E_ARCHIVE_ROLLBACK') throw error;   // 已由 writeArchiveQuestionLinks 回滚并记录
    const rolled = await rollbackArchiveOperation(op, [], {}, Boolean(archiveId));
    if (rolled.failed.length) {
      throw fail('E_ARCHIVE_ROLLBACK', `批量归档失败，且档案回滚有 ${rolled.failed.length} 项未完成；请核对试卷档案`, {
        cause: error, rollbackErrors: rolled.failed, operationId: op.opId,
      });
    }
    if (error && typeof error === 'object') error.operationId = op.opId;
    throw error;
  }
}

/** 老卷接管：用户确认后，把一个聚合组落成档案，并给题回写 paperId（操作记录先于数据修改，可恢复）。 */
export async function adoptLegacy(group = {}) {
  const key = String(group.key ?? '').trim();
  const ids = mergeIds([], group.questionIds ?? []);
  if (!key || !ids.length) throw fail('E_VALIDATION', '没有可接管的卷');
  const found = await findByKey(key);
  const originals = {};
  for (const qid of ids) {
    const q = await data.get('question', qid).catch(() => null);
    if (!q || q.deleted) throw fail('E_NOT_FOUND', '找不到要归档的正式题目', { questionId: qid });
    originals[qid] = { paperId: q.paperId ?? null, paperKey: q.paperKey ?? null };
  }
  const beforeArchive = found ? {
    id: found.id,
    deleted: Boolean(found.deleted),
    deletedAt: found.deletedAt ?? null,
    questionIds: [...(found.questionIds ?? [])],
    count: Number(found.count ?? (found.questionIds ?? []).length),
    title: found.title,
    subject: found.subject ?? '',
    year: found.year ?? '',
  } : null;
  const archiveId = found ? found.id : plannedArchiveId();
  const createdArchiveId = found ? '' : archiveId;
  const plan = ids.map((qid) => ({ id: qid, paperId: archiveId, paperKey: key }));
  const op = await data.startOperation({
    type: 'archive-adopt-legacy',
    key, ids, plan,
    archiveId, createdArchiveId, beforeArchive, originals,
    targetArchive: found ? null : { key, title: String(group.title || titleOfKey(key)).slice(0, 80) },
    steps: [],
  });
  try {
    if (found) {
      if (found.deleted) await data.put(TABLE, { id: found.id, deleted: false, deletedAt: null });
      const merged = mergeIds(found.questionIds ?? [], ids);
      await data.put(TABLE, { id: found.id, questionIds: merged, count: merged.length });
    } else {
      await createArchive({ id: createdArchiveId, key, title: group.title, questionIds: ids });
    }
    await data.saveOperation({ ...op, archiveId, createdArchiveId, beforeArchive, originals, plan, steps: [] });
    await writeArchiveQuestionLinks({ ...op, archiveId, createdArchiveId, beforeArchive, originals, plan }, plan, archiveId, key);
    await data.finishOperation(op.id, 'done', {});
    return archiveId;
  } catch (error) {
    if (error?.code === 'E_ARCHIVE_ROLLBACK') throw error;   // 已由 writeArchiveQuestionLinks 回滚并记录
    const rolled = await rollbackArchiveOperation(op, [], {}, Boolean(archiveId));
    if (rolled.failed.length) {
      throw fail('E_ARCHIVE_ROLLBACK', `老卷接管失败，且档案回滚有 ${rolled.failed.length} 项未完成`, {
        cause: error, rollbackErrors: rolled.failed, operationId: op.opId,
      });
    }
    if (error && typeof error === 'object') error.operationId = op.opId;
    throw error;
  }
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

/** 移除档案：只移出归档，题一道不删；操作记录先于档案移除，清归属失败必须报出来并留下可恢复记录。 */
export async function removeArchive(id) {
  const archive = await getArchive(id);
  if (!archive) throw fail('E_NOT_FOUND', '这份卷不在归档里了');
  const ids = Array.isArray(archive.questionIds) ? [...archive.questionIds] : [];
  // 先持久化完整题目清单与原始归属：恢复时据此判断档案是否真的移除、关联是否需要补回。
  const originals = {};
  for (const qid of ids) {
    const q = await data.get('question', qid).catch(() => null);
    if (q) originals[qid] = { paperId: q.paperId ?? null, paperKey: q.paperKey ?? null };
  }
  const op = await data.startOperation({
    type: 'archive-remove',
    archiveId: id,
    ids,
    originals,
    cleared: [],
  });
  let res;
  try {
    res = await data.remove(TABLE, id);
  } catch (error) {
    // 档案本身没移出，题目归属也没动：标记 failed（无需恢复），不要把错误留成 running。
    await data.saveOperation({
      ...op, status: 'failed',
      error: { code: error?.code ?? '', message: error?.message ?? String(error) },
    }).catch(() => {});
    throw error;
  }
  const cleared = [];
  for (const qid of ids) {
    // 先写待清理步骤，再改题；只清"确实指着这份档案"的题，
    // 副本与原卷共用同一批题，移出副本时不能把原卷的归属一起抹掉。
    try {
      await data.saveOperation({ ...op, cleared, currentStep: { id: qid, action: 'clear-link' } });
      const q = await data.get('question', qid).catch(() => null);
      if (q?.paperId === id) await data.put('question', { id: qid, paperId: null });
      cleared.push(qid);
      await data.saveOperation({ ...op, cleared, currentStep: null });
    } catch (error) {
      await data.saveOperation({
        ...op,
        status: 'needs_recovery',
        cleared,
        failedIds: ids.slice(cleared.length),
        error: { code: error?.code ?? '', message: error?.message ?? String(error) },
      }).catch(() => {});
      throw fail('E_ARCHIVE_REMOVE_INCOMPLETE', '档案已移出，但有题目归属未清理完成；请重新打开页面完成恢复', {
        cause: error, operationId: op.opId, archiveId: id, failedIds: ids.slice(cleared.length),
        stage: 'archive-remove-clear',
      });
    }
  }
  await data.finishOperation(op.id, 'done', { cleared });
  return { ok: true, references: res.references ?? [], operationId: op.opId };
}

/** 重新打开页面后按操作记录恢复一次中断的档案操作（幂等）。 */
export async function recoverArchiveOperation(op) {
  if (!op || !String(op.type ?? '').startsWith('archive-')) {
    return { ok: false, reason: '不是档案操作记录' };
  }
  if (op.status === 'done') return { ok: true, operationId: op.opId, alreadyDone: true };
  if (op.type === 'archive-remove') {
    // 先读取档案实际状态，不能只凭操作记录清理题目关联
    const archive = await getArchive(op.archiveId).catch(() => null);
    if (archive) {
      const restored = [];
      const failed = [];
      // 档案仍然有效：绝不清除题目与档案的关联；如有误清则按原始归属补回
      for (const [qid, before] of Object.entries(op.originals ?? {})) {
        try {
          const q = await data.get('question', qid).catch(() => null);
          if (!q) { restored.push(qid); continue; }
          if ((q.paperId ?? null) !== (before.paperId ?? null)
            || (q.paperKey ?? null) !== (before.paperKey ?? null)) {
            await data.put('question', { id: qid, paperId: before.paperId ?? null, paperKey: before.paperKey ?? null });
          }
          restored.push(qid);
        } catch (error) {
          failed.push({ id: qid, message: error?.message ?? String(error) });
        }
      }
      const status = failed.length ? 'needs_recovery' : 'aborted';
      await data.saveOperation({
        ...op, status, archiveStillValid: true, restored, failed, recoveredAt: Date.now(),
      });
      return { ok: !failed.length, operationId: op.opId, status, archiveStillValid: true, restored, failed };
    }
    // 档案确已移除：按完整清单逐题核对实际状态，继续完成剩余关联清理
    const allIds = mergeIds([], [...(op.ids ?? []), ...Object.keys(op.originals ?? {}), ...(op.cleared ?? [])]);
    const cleared = [];
    const failed = [];
    for (const qid of allIds) {
      try {
        const q = await data.get('question', qid).catch(() => null);
        if (q?.paperId === op.archiveId) await data.put('question', { id: qid, paperId: null });
        cleared.push(qid);
        await data.saveOperation({ ...op, status: 'needs_recovery', cleared });
      } catch (error) {
        failed.push({ id: qid, message: error?.message ?? String(error) });
      }
    }
    if (!failed.length) await data.finishOperation(op.id, 'done', { recovered: true, cleared });
    else await data.saveOperation({ ...op, status: 'needs_recovery', cleared, failed });
    return { ok: !failed.length, operationId: op.opId, cleared, failed, status: failed.length ? 'needs_recovery' : 'done' };
  }
  // 批量挂接/老卷接管中断：一律安全回滚到操作前状态，不留下"一边有一边没有"的假成功。
  const rolled = await rollbackArchiveOperation(op, op.steps ?? [], op.originals ?? {}, true, { strictSave: true });
  if (!rolled.failed.length) await data.finishOperation(op.id, 'done', { recovered: true, restoredIds: rolled.restored });
  return { ok: !rolled.failed.length, operationId: op.opId, restored: rolled.restored, failed: rolled.failed, status: rolled.failed.length ? 'needs_recovery' : 'done' };
}

/** 档案摘要（左栏显示用）：以真实题为准确认题数，档案里的 count 只作兜底 */
export function summarize(archive, questions) {
  const list = Array.isArray(questions) ? questions : [];
  return {
    count: list.length || Number(archive?.count) || 0,
    meta: list.length ? archiveMeta(list) : '',
  };
}
