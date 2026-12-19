// 题库盘点（docs/34 待办）：题型 / 科目 / 知识点分布，私人 / 公共双口径。
// 纯函数，只吃题目数组，不碰存储 —— 方便行为级测试，也不会改到任何数据。
import { SUBJECTS, displaySubject, subjectName, UNCLASSIFIED_SUBJECT, subjectOptions } from '../subject/index.js';

const TYPE_NAMES = {};
for (const s of Object.values(SUBJECTS)) {
  for (const [k, v] of Object.entries(s.types)) if (!TYPE_NAMES[k]) TYPE_NAMES[k] = v;
}
const SUBJECT_NAMES = Object.fromEntries(subjectOptions({ includeUnclassified: true }).map((x) => [x.id, x.name]));

function bump(map, key, field = 'count', n = 1) {
  const rec = map.get(key) ?? { id: key, count: 0, privateCount: 0, sharedCount: 0 };
  rec[field] += n;
  rec.count += field === 'count' ? 0 : n;
  map.set(key, rec);
  return rec;
}

function sortRows(map) {
  return [...map.values()].sort((a, b) => b.count - a.count || String(a.id).localeCompare(String(b.id)));
}

/**
 * @param {Array} rows 题目行（来自 data.list('question')，已按可见性过滤）
 * @param {object} opts { conceptNames: { [id]: 名称 } }
 */
export function summarizeInventory(rows = [], { conceptNames = {} } = {}) {
  const live = (rows ?? []).filter((r) => r && !r.deleted && !r.supersededBy && (r.stage ?? 'active') !== 'retired');
  const bySubject = new Map();
  const byType = new Map();
  const byConcept = new Map();
  const rawCounts = new Map();
  let privateCount = 0;
  let sharedCount = 0;
  let missingSubject = 0;
  let withConcept = 0;

  for (const q of live) {
    const shared = q.visibility === 'school';
    if (shared) sharedCount += 1; else privateCount += 1;
    if (!q.subject) missingSubject += 1;

    const sid = displaySubject(q.subject);
    const scope = shared ? 'sharedCount' : 'privateCount';
    bump(bySubject, sid, scope);

    const tid = String(q.type ?? '');
    bump(byType, tid || '(空)', scope);

    const ids = (q.conceptIds ?? []).filter(Boolean);
    if (ids.length) withConcept += 1;
    for (const id of ids) bump(byConcept, String(id), scope);

    if (sid === UNCLASSIFIED_SUBJECT && q.subjectRaw) {
      const rec = rawCounts.get(String(q.subjectRaw)) ?? { raw: String(q.subjectRaw), count: 0 };
      rec.count += 1;
      rawCounts.set(String(q.subjectRaw), rec);
    }
  }

  return {
    total: live.length,
    privateCount,
    sharedCount,
    bySubject: sortRows(bySubject).map((r) => ({ ...r, name: SUBJECT_NAMES[r.id] ?? subjectName(r.id) })),
    byType: sortRows(byType).map((r) => ({ ...r, name: TYPE_NAMES[r.id] ?? r.id })),
    byConcept: sortRows(byConcept).map((r) => ({ ...r, name: conceptNames[r.id] ?? r.id })),
    withConcept,
    missingSubject,
    unclassified: {
      count: bySubject.get(UNCLASSIFIED_SUBJECT)?.count ?? 0,
      raw: [...rawCounts.values()].sort((a, b) => b.count - a.count)
        .map((r) => ({ ...r, name: subjectName(r.raw) })),
    },
  };
}
