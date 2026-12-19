// 板书归档：把笔迹按「哪张卷的哪道题」存下来。
//
// 为什么要有这一层：黑板本身只有一条记录，换题时底图换了、笔迹就只能清空，
// 上一题讲过的演算过程会永久丢掉。这里给每道题单独存一份笔迹，
// 于是「讲评某题 → 圈画/演算 → 换下一题 → 再回来」和「隔天重讲」都能接着用。
//
// key 设计：来源 + 卷 id + 题 id。同一道题出现在不同卷子里，板书各归各的；
// 从题库直接讲（没有卷 id）用 '-' 占位。
import * as data from '../data/index.js';
import { normalizeStroke } from './index.js';

const TABLE = 'boardNote';

export function noteKey({ source = 'bank', paperId = null, questionId } = {}) {
  const q = String(questionId ?? '').trim();
  if (!q) return '';
  const from = String(source) === 'paper' ? 'paper' : 'bank';
  return `${from}:${paperId ? String(paperId) : '-'}:${q}`;
}

function cleanStrokes(strokes) {
  return (strokes ?? []).map(normalizeStroke).filter((s) => s.points.length > 0);
}

/** 存这题的板书。空笔迹视为「这题没板书」，把归档清掉而不是留一条空记录。 */
export async function saveNote({ source = 'bank', paperId = null, questionId, index = null, title = '', strokes = [] } = {}) {
  const key = noteKey({ source, paperId, questionId });
  if (!key) return null;
  const clean = cleanStrokes(strokes);
  if (!clean.length) {
    await clearNote({ source, paperId, questionId });
    return null;
  }
  // 显式复活：clearNote 是软删，同 id 再写必须把 deleted 清掉，否则笔迹永远读不回来。
  await data.put(TABLE, {
    id: key,
    source: String(source) === 'paper' ? 'paper' : 'bank',
    paperId: paperId ? String(paperId) : null,
    questionId: String(questionId),
    index: Number.isFinite(Number(index)) ? Number(index) : null,
    title: String(title ?? '').slice(0, 120),
    strokes: clean,
    deleted: false,
    deletedAt: null,
  });
  return { id: key, count: clean.length };
}

/** 读这题上次的板书；没有就返回空数组。 */
export async function loadNote(ctx = {}) {
  const key = noteKey(ctx);
  if (!key) return [];
  const row = await data.get(TABLE, key).catch(() => null);
  return cleanStrokes(row?.strokes ?? []);
}

/** 老师清空黑板时，这题的板书也一起清掉，免得下次又冒出来。 */
export async function clearNote(ctx = {}) {
  const key = noteKey(ctx);
  if (!key) return false;
  const row = await data.get(TABLE, key).catch(() => null);
  if (!row) return false;
  await data.remove(TABLE, key);
  return true;
}

/** 一张卷里哪些题存过板书 → Map<questionId, 笔数>，讲评页用来显示「已存板书」。 */
export async function listForPaper(paperId) {
  const out = new Map();
  if (!paperId) return out;
  const { rows } = await data.list(TABLE, {
    where: { source: 'paper', paperId: String(paperId) },
    limit: 1000,
  }).catch(() => ({ rows: [] }));
  for (const r of rows) {
    const n = (r.strokes ?? []).length;
    if (n) out.set(String(r.questionId), n);
  }
  return out;
}

export function describe() {
  return { id: 'boardNote', label: '按题板书', implemented: true };
}
