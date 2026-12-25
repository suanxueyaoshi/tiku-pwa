// 分享（文件版）：把一张试卷和它的题导出成一个 JSON 包；对方导入后变成自己的卷子。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as compose from '../compose/index.js';
import * as bank from '../bank/index.js';
import * as search from '../search/index.js';

export const id = 'share';
export const label = '分享';
export const batch = 4;

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  if (!['teacher', 'admin'].includes(s.role)) throw fail('E_FORBIDDEN', '只有老师/管理员能分享');
  return s;
}

export async function exportPaper(paperId) {
  await me();
  const paper = await compose.get(paperId);
  if (!paper) throw fail('E_NOT_FOUND', '找不到这张卷子');
  // 同一道题可能在试卷中出现多次，分享包只保存一份题目，再由多个试卷项共同引用。
  // 若某道题已删除、不可见或引用损坏，必须明确报错，不能静默导出一张缺题试卷。
  const byId = new Map();
  for (const item of paper.items ?? []) {
    const questionId = String(item?.questionId ?? '').trim();
    if (!questionId) throw fail('E_BAD_PAPER', '试卷中存在没有题目编号的项目，无法导出');
    if (byId.has(questionId)) continue;
    const q = await data.get('question', questionId).catch(() => null);
    if (!q) throw fail('E_MISSING_QUESTION', `试卷引用的题目「${questionId}」不存在或当前无权读取，已停止导出`);
    byId.set(questionId, q);
  }
  const questions = [...byId.values()];
  const pkg = { app: 'tiku-pwa-share', version: 1, exportedAt: Date.now(), paper, questions };
  return { pkg, bytes: new TextEncoder().encode(JSON.stringify(pkg)), fileName: `试卷分享-${paper.title || '试卷'}.json` };
}

export async function importPaper(bytes) {
  const s = await me();
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 50 * 1024 * 1024) {
    throw fail('E_BAD_SHARE', '分享文件格式不正确或超过 50MB');
  }
  let pkg;
  try { pkg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw fail('E_BAD_JSON', '不是有效的分享文件'); }
  if (pkg.app !== 'tiku-pwa-share' || pkg.version !== 1
      || !pkg.paper || typeof pkg.paper !== 'object' || Array.isArray(pkg.paper)
      || !Array.isArray(pkg.paper.items) || !Array.isArray(pkg.questions)) {
    throw fail('E_BAD_SHARE', '这个文件不是有效的提库分享包');
  }
  if (!pkg.questions.length) throw fail('E_EMPTY', '分享包里没有题目');
  if (pkg.questions.length > 5000 || pkg.paper.items.length > 10000) {
    throw fail('E_BAD_SHARE', '分享包题目数量超过安全上限');
  }

  // 先完整核对引用关系，再开始写入；不能让缺失的题目引用沿用原作者 ID。
  const sourceIds = new Set();
  for (const q of pkg.questions) {
    if (!q || typeof q !== 'object' || Array.isArray(q) || typeof q.id !== 'string' || !q.id.trim()) {
      throw fail('E_BAD_SHARE', '分享包中存在无效题目');
    }
    if (sourceIds.has(q.id)) throw fail('E_BAD_SHARE', `分享包中存在重复题目 ID：${q.id}`);
    sourceIds.add(q.id);
  }
  for (const item of pkg.paper.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
        || typeof item.questionId !== 'string' || !sourceIds.has(item.questionId)) {
      throw fail('E_BAD_SHARE', '试卷引用了分享包中不存在的题目，已停止导入');
    }
  }

  const idMap = new Map();
  const createdQuestions = [];
  let paperId = null;
  try {
    for (const q of pkg.questions) {
      const row = { ...q, source: `${q.source ?? ''}（分享）`.trim(), visibility: 'private', license: 'private' };
      delete row.id;
      delete row.ownerId; // 所有权由本机数据层按当前登录人重新写入
      delete row.deleted; delete row.deletedAt; delete row.rev;
      delete row.createdAt; delete row.updatedAt;
      // 分享导入也必须走正式题库入库流程：字段校验、学科归一化、题目快照和检索索引都不能绕过。
      const result = await bank.save(row, { force: true });
      idMap.set(q.id, result.id);
      createdQuestions.push(result.id);
    }
    const items = pkg.paper.items.map((it) => ({ ...it, questionId: idMap.get(it.questionId) }));
    const paper = { ...pkg.paper, title: `${String(pkg.paper.title || '分享试卷').slice(0, 120)}（导入）`, items };
    delete paper.id;
    delete paper.ownerId;
    delete paper.deleted; delete paper.deletedAt; delete paper.rev;
    delete paper.createdAt; delete paper.updatedAt;
    const created = await data.put('paper', paper);
    paperId = created.id;
    await data.put('audit', {
      at: Date.now(), actorId: s.user.id, actorName: s.user.name,
      action: 'share_import', targetType: 'paper', targetId: paperId,
      after: { title: paper.title, questions: idMap.size },
    });
    return { paperId, title: paper.title, questions: idMap.size };
  } catch (error) {
    // 任一步失败都尽力撤销本次创建，避免留下半张卷或一批孤儿题目。
    if (paperId) await data.hardDelete('paper', paperId).catch(() => {});
    for (const id of createdQuestions.reverse()) {
      await search.removeIndex(id).catch(() => {});
      await data.hardDelete('question', id).catch(() => {});
    }
    throw error;
  }
}

export function describe() {
  return { id, label, batch, implemented: true };
}
