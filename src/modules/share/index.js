// 分享（文件版）：把一张试卷和它的题导出成一个 JSON 包；对方导入后变成自己的卷子。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as compose from '../compose/index.js';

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
  const questions = [];
  for (const item of paper.items ?? []) {
    const q = await data.get('question', item.questionId).catch(() => null);
    if (q) questions.push(q);
  }
  const pkg = { app: 'tiku-pwa-share', version: 1, exportedAt: Date.now(), paper, questions };
  return { pkg, bytes: new TextEncoder().encode(JSON.stringify(pkg)), fileName: `试卷分享-${paper.title || '试卷'}.json` };
}

export async function importPaper(bytes) {
  const s = await me();
  let pkg;
  try { pkg = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw fail('E_BAD_JSON', '不是有效的分享文件'); }
  if (pkg.app !== 'tiku-pwa-share' || !pkg.paper || !Array.isArray(pkg.questions)) throw fail('E_BAD_SHARE', '这个文件不是提库分享包');
  if (!pkg.questions.length) throw fail('E_EMPTY', '分享包里没有题目');

  const idMap = new Map();
  for (const q of pkg.questions) {
    const row = { ...q, source: `${q.source ?? ''}（分享）`.trim(), visibility: 'private' };
    delete row.id;
    const { id } = await data.put('question', row);
    idMap.set(q.id, id);
  }
  const items = (pkg.paper.items ?? []).map((it) => ({ ...it, questionId: idMap.get(it.questionId) ?? it.questionId }));
  const paper = { ...pkg.paper, title: `${pkg.paper.title || '分享试卷'}（导入）`, items };
  delete paper.id;
  const { id: paperId } = await data.put('paper', paper);
  await data.put('audit', {
    at: Date.now(), actorId: s.user.id, actorName: s.user.name,
    action: 'share_import', targetType: 'paper', targetId: paperId,
    after: { title: paper.title, questions: idMap.size },
  });
  return { paperId, title: paper.title, questions: idMap.size };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
