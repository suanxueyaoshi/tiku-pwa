// 内存适配器：给 Node 测试用，也是浏览器不支持 IndexedDB 时的兜底
export function createMemoryBacking() {
  return { db: new Map(), idxCache: new Map() };
}

// 可传入共享 backing，让两个独立适配器/数据层指向同一份存储，用于验证跨实例原子性。
export function createMemoryAdapter(shared = null) {
  const backing = shared && shared.db instanceof Map && shared.idxCache instanceof Map ? shared : createMemoryBacking();
  const db = backing.db; // table -> Map(id -> row)
  const idxCache = backing.idxCache; // table|field -> Map(value -> rows[])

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
    async put(table, row) { t(table).set(row.id, row); invalidate(table); return row.id; },
    // 原子首位账号：检查与写入在同一同步临界区完成，多个实例共享同一 backing 时最多一个成功。
    async createFirstActiveUser(row) {
      const users = t('user');
      if ([...users.values()].some((r) => !r.deleted)) return null;
      users.set(row.id, row);
      invalidate('user');
      return row.id;
    },
    async all(table) { return [...t(table).values()]; },
    async hardDelete(table, id) { t(table).delete(id); invalidate(table); },
    // 内存适配器先校验全部数据，再同步替换；中间不会暴露半份恢复结果。
    async replaceTablesAtomic(tables) {
      const entries = Object.entries(tables || {});
      for (const [name, rows] of entries) {
        if (!Array.isArray(rows) || rows.some((row) => !row || typeof row.id !== 'string' || !row.id)) {
          throw new Error(`恢复数据表「${name}」包含无效记录`);
        }
      }
      for (const [name, rows] of entries) {
        const next = new Map(rows.map((row) => [row.id, row]));
        db.set(name, next);
        invalidate(name);
      }
      return true;
    },
    async count(table) { return t(table).size; },

    // 内存适配器也建一份倒排（写时失效、读时懒建），让 Node 基准/测试与
    // 浏览器 multiEntry 索引同量级，而不是每次查询都全表扫一遍。
    async byIndex(table, name, value, limit = 10000, filter = null) {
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
      return (idxCache.get(key).get(value) ?? []).filter((row) => !filter || filter(row)).slice(0, limit);
    },
    async scan(table, { index = null, desc = true, offset = 0, limit = 100, filter = null } = {}) {
      const key = index || 'updatedAt';
      return [...t(table).values()]
        .filter((r) => !r.deleted && (!filter || filter(r)))
        .sort((a, b) => ((a[key] ?? 0) > (b[key] ?? 0) ? 1 : -1) * (desc ? -1 : 1))
        .slice(offset, offset + limit);
    },
    async estimate() {
      let bytes = 0;
      for (const m of db.values()) for (const row of m.values()) bytes += JSON.stringify(row).length;
      return { usage: bytes, quota: Infinity };
    },
  };
}
