// 内存适配器：给 Node 测试用，也是浏览器不支持 IndexedDB 时的兜底
export function createMemoryAdapter() {
  const db = new Map(); // table -> Map(id -> row)
  const idxCache = new Map(); // `${table}|${field}` -> Map(value -> rows[])

  const t = (name) => {
    if (!db.has(name)) db.set(name, new Map());
    return db.get(name);
  };
  const invalidate = (table) => {
    for (const k of [...idxCache.keys()]) if (k.startsWith(table + '|')) idxCache.delete(k);
  };

  return {
    kind: 'memory',
    async init(stores) { for (const s of stores) t(s); },
    async get(table, id) { return t(table).get(id) ?? null; },
    async put(table, row) {
      if (table === 'question' && row.proofDraftId) {
        const duplicate = [...t(table).values()].find((item) => item.proofDraftId === row.proofDraftId && item.id !== row.id);
        if (duplicate) {
          const error = new Error('同一录题草稿已经对应正式题目');
          error.name = 'ConstraintError';
          throw error;
        }
      }
      t(table).set(row.id, row);
      invalidate(table);
      return row.id;
    },
    async all(table) { return [...t(table).values()]; },
    async hardDelete(table, id) { t(table).delete(id); invalidate(table); },
    async count(table) { return t(table).size; },

    // 内存适配器也建一份倒排（写时失效、读时懒建），让 Node 基准/测试与
    // 浏览器 multiEntry 索引同量级，而不是每次查询都全表扫一遍。
    async byIndex(table, name, value, limit = 10000) {
      const key = table + '|' + name;
      if (!idxCache.has(key)) {
        const m = new Map();
        for (const row of t(table).values()) {
          const raw = row[name];
          const vals = Array.isArray(raw) ? raw : [raw];
          for (const v of vals) {
            if (v === undefined || v === null) continue;
            if (!m.has(v)) m.set(v, []);
            m.get(v).push(row);
          }
        }
        idxCache.set(key, m);
      }
      // 与 IndexedDB 索引一致：同一索引键下按主键（id）升序返回。
      return [...(idxCache.get(key).get(value) ?? [])]
        .sort((a, b) => String(a?.id ?? '').localeCompare(String(b?.id ?? '')))
        .slice(0, limit);
    },
    async scan(table, { index = null, desc = true, offset = 0, limit = 100 } = {}) {
      const key = index || 'updatedAt';
      const cmp = (a, b) => {
        const av = a?.[key] ?? 0;
        const bv = b?.[key] ?? 0;
        if (av !== bv) return (av > bv ? 1 : -1) * (desc ? -1 : 1);
        // 同索引值按主键排，和 IndexedDB 索引游标顺序一致，翻页才不会在两套适配器间漂移。
        const idOrder = String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
        return idOrder * (desc ? -1 : 1);
      };
      return [...t(table).values()]
        .filter((r) => !r.deleted)
        .sort(cmp)
        .slice(offset, offset + limit);
    },
    async estimate() {
      let bytes = 0;
      for (const m of db.values()) for (const row of m.values()) bytes += JSON.stringify(row).length;
      return { usage: bytes, quota: Infinity };
    },
  };
}
