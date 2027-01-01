// IndexedDB 适配器：浏览器里的真仓库
// 取舍：主键 id 由客户端生成（离线也能建），只建 ownerId 一个索引；
//       其余过滤条件在内存里筛。一期几千题够用，上万题再加索引。
//
// 关于版本演进（踩过的坑）：
//   IndexedDB 的表（object store）只能在"升级"时创建。
//   以前把版本写死成 1，后来代码里加了新表（draft），老库里没有这张表，
//   一访问就报 "One of the specified object stores was not found"。
//   现在改成**自愈**：打开后检查缺哪些表，缺就升一级补上，老数据不动。
const DB_NAME = 'tiku';

export function createIdbAdapter() {
  let db = null;
  let wanted = [];

  const wrap = (request) => new Promise((res, rej) => {
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error);
  });

  const store = (table, mode = 'readonly') => {
    if (!db.objectStoreNames.contains(table)) {
      const e = new Error(`本地库缺表「${table}」，请刷新页面让系统自动补建`);
      e.code = 'E_NO_STORE';
      throw e;
    }
    return db.transaction([table], mode).objectStore(table);
  };

  const createMissing = (d, tx) => {
    for (const name of wanted) {
      let os;
      if (!d.objectStoreNames.contains(name)) {
        os = d.createObjectStore(name, { keyPath: 'id' });
        os.createIndex('ownerId', 'ownerId', { unique: false });
      } else {
        os = tx.objectStore(name);   // 自愈：老库里已存在的表也要补新索引
      }
      if (name === 'class' && !os.indexNames.contains('joinCode')) os.createIndex('joinCode', 'joinCode', { unique: false });
      if (name === 'searchDoc') {
        if (!os.indexNames.contains('terms')) os.createIndex('terms', 'terms', { unique: false, multiEntry: true });
        if (!os.indexNames.contains('updatedAt')) os.createIndex('updatedAt', 'updatedAt', { unique: false });
        if (!os.indexNames.contains('stage')) os.createIndex('stage', 'stage', { unique: false });
        if (!os.indexNames.contains('conceptIds')) os.createIndex('conceptIds', 'conceptIds', { unique: false, multiEntry: true });
        if (!os.indexNames.contains('buckets')) os.createIndex('buckets', 'buckets', { unique: false, multiEntry: true });
        if (!os.indexNames.contains('formulas')) os.createIndex('formulas', 'formulas', { unique: false, multiEntry: true });
        if (!os.indexNames.contains('formulaTokens')) os.createIndex('formulaTokens', 'formulaTokens', { unique: false, multiEntry: true });
      }
    }
  };

  const openAt = (version) => new Promise((res, rej) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    req.onupgradeneeded = () => createMissing(req.result, req.transaction);
    req.onblocked = () => rej(new Error('本地库被另一个标签页占用，请关掉其它标签页再刷新'));
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });

  const missingStores = () => wanted.filter((n) => !db.objectStoreNames.contains(n));
  const missingIndexes = () => {
    try {
      if (db.objectStoreNames.contains('class')) {
        const classes = db.transaction(['class'], 'readonly').objectStore('class');
        if (!classes.indexNames.contains('joinCode')) return true;
      }
      if (db.objectStoreNames.contains('searchDoc')) {
        const docs = db.transaction(['searchDoc'], 'readonly').objectStore('searchDoc');
        if (['terms', 'updatedAt', 'stage', 'conceptIds', 'buckets', 'formulas', 'formulaTokens'].some((n) => !docs.indexNames.contains(n))) return true;
      }
      return false;
    } catch { return false; }
  };

  const indexOrNull = (table, name) => {
    const os = store(table);
    return os.indexNames.contains(name) ? os.index(name) : null;
  };

  return {
    kind: 'idb',

    async init(stores) {
      wanted = stores;
      db = await openAt(null);                       // 先按现有版本打开
      if (missingStores().length || missingIndexes()) {
        const nextVersion = (db.version || 1) + 1;   // 缺表/缺索引 → 升一级补建（老数据保留）
        db.close();
        db = await openAt(nextVersion);
      }
    },

    get(table, id) { return wrap(store(table).get(id)); },
    all(table) { return wrap(store(table).getAll()); },
    hardDelete(table, id) { return wrap(store(table, 'readwrite').delete(id)); },
    count(table) { return wrap(store(table).count()); },

    async byIndex(table, name, value, limit = 10000, filter = null) {
      const idx = indexOrNull(table, name);
      if (!idx) return null;                       // 老库没这个索引 → 交给 data 层等价兜底
      return new Promise((res, rej) => {
        const out = [];
        const req = idx.openCursor(IDBKeyRange.only(value));
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur || out.length >= limit) { res(out); return; }
          if (!filter || filter(cur.value)) out.push(cur.value);
          cur.continue();
        };
        req.onerror = () => rej(req.error);
      });
    },

    async scan(table, { index = null, desc = true, offset = 0, limit = 100, filter = null } = {}) {
      const os = store(table);
      const src = index && os.indexNames.contains(index) ? os.index(index) : os;
      return new Promise((res, rej) => {
        const out = [];
        let eligible = 0;
        const req = src.openCursor(null, desc ? 'prev' : 'next');
        req.onsuccess = () => {
          const cur = req.result;
          if (!cur || out.length >= limit) { res(out); return; }
          const row = cur.value;
          if (!row?.deleted && (!filter || filter(row))) {
            if (eligible >= offset) out.push(row);
            eligible += 1;
          }
          cur.continue();
        };
        req.onerror = () => rej(req.error);
      });
    },

    async put(table, row) {
      await wrap(store(table, 'readwrite').put(row));
      return row.id;
    },

    // 管理员账号修改：在同一个 user 写事务里读取管理员名单、检查最后管理员并写回。
    // 同一 IndexedDB object store 的 readwrite 事务跨标签页串行，避免两个标签各自看到“两名管理员”后同时降级。
    async updateAccountUserAtomic(id, patch) {
      return new Promise((resolve, reject) => {
        let failure = null;
        let result = null;
        const tx = db.transaction(['user'], 'readwrite');
        const os = tx.objectStore('user');
        const req = os.getAll();
        const abort = (code, message) => {
          failure = Object.assign(new Error(message), { code });
          try { tx.abort(); } catch { /* transaction may already be inactive */ }
        };
        req.onerror = () => abort('E_STORAGE', req.error?.message || '读取账号失败');
        req.onsuccess = () => {
          const rows = req.result || [];
          const current = rows.find((u) => u.id === id && !u.deleted);
          if (!current) return abort('E_NOT_FOUND', '没有这个账号');
          const removesAdmin = current.role === 'admin' && current.status !== 'disabled'
            && ((patch.role !== undefined && patch.role !== 'admin') || patch.status === 'disabled');
          if (removesAdmin) {
            const admins = rows.filter((u) => !u.deleted && u.role === 'admin' && u.status !== 'disabled');
            if (admins.length <= 1) return abort('E_FORBIDDEN', '这是最后一个管理员，不能降级或停用');
          }
          result = { ...current, ...patch, id: current.id, updatedAt: Date.now(), rev: (current.rev ?? 0) + 1 };
          const putReq = os.put(result);
          putReq.onerror = () => abort('E_STORAGE', putReq.error?.message || '保存账号失败');
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || tx.error || new Error('管理员账号修改事务已回滚'));
        tx.onerror = () => { if (!failure) failure = tx.error || new Error('管理员账号修改事务失败'); };
      });
    },

    // 管理员删除账号：账号停用、凭据撤销、班级名单清理在同一跨标签事务内完成。
    async removeAccountUserAtomic(id) {
      return new Promise((resolve, reject) => {
        let failure = null;
        let result = null;
        const tx = db.transaction(['user', 'class'], 'readwrite');
        const userStore = tx.objectStore('user');
        const classStore = tx.objectStore('class');
        let users = null;
        let classes = null;
        let processed = false;
        const abort = (code, message) => {
          failure = Object.assign(new Error(message), { code });
          try { tx.abort(); } catch { /* transaction may already be inactive */ }
        };
        const finish = () => {
          if (processed || !users || !classes) return;
          processed = true;
          const user = users.find((x) => x.id === id && !x.deleted);
          if (!user) return abort('E_NOT_FOUND', '没有这个账号');
          if (user.role === 'admin' && user.status !== 'disabled') {
            const admins = users.filter((x) => !x.deleted && x.role === 'admin' && x.status !== 'disabled');
            if (admins.length <= 1) return abort('E_FORBIDDEN', '这是最后一个管理员，不能删除');
          }
          const hit = (m) => m.studentId === id
            || (user.studentNo && m.studentNo && m.studentNo === user.studentNo)
            || (!user.studentNo && m.name === user.name && !m.studentNo);
          let removedFrom = 0;
          for (const cls of classes) {
            const members = cls.members ?? [];
            if (!members.some(hit)) continue;
            removedFrom++;
            classStore.put({ ...cls, members: members.filter((m) => !hit(m)), updatedAt: Date.now(), rev: (cls.rev ?? 0) + 1 });
          }
          const nextUser = {
            ...user, status: 'disabled', deleted: true, deletedAt: Date.now(),
            classIds: [], studentKeyHash: null, keyHash: null,
            updatedAt: Date.now(), rev: (user.rev ?? 0) + 1,
          };
          userStore.put(nextUser);
          result = { ok: true, removedFrom };
        };
        const userReq = userStore.getAll();
        const classReq = classStore.getAll();
        userReq.onerror = () => abort('E_STORAGE', userReq.error?.message || '读取账号失败');
        classReq.onerror = () => abort('E_STORAGE', classReq.error?.message || '读取班级失败');
        userReq.onsuccess = () => { users = userReq.result || []; finish(); };
        classReq.onsuccess = () => { classes = classReq.result || []; finish(); };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(failure || tx.error || new Error('管理员账号删除事务已回滚'));
        tx.onerror = () => { if (!failure) failure = tx.error || new Error('管理员账号删除事务失败'); };
      });
    },

    // 整批替换多张表：所有 clear/put 都在同一个 IndexedDB 事务中。
    // 任意一条写入失败，浏览器会回滚整个事务，不会留下半份恢复结果。
    async replaceTablesAtomic(tables) {
      const names = Object.keys(tables || {});
      if (!names.length) return true;
      for (const name of names) {
        if (!db.objectStoreNames.contains(name)) throw new Error(`本地库缺表「${name}」，无法恢复`);
        if (!Array.isArray(tables[name])) throw new Error(`恢复数据表「${name}」格式不正确`);
      }
      return new Promise((res, rej) => {
        const tx = db.transaction(names, 'readwrite');
        tx.oncomplete = () => res(true);
        tx.onerror = () => rej(tx.error || new Error('备份恢复事务失败'));
        tx.onabort = () => rej(tx.error || new Error('备份恢复事务已回滚'));
        try {
          for (const name of names) {
            const os = tx.objectStore(name);
            os.clear();
            for (const row of tables[name]) os.put(row);
          }
        } catch (error) {
          // 例如遇到浏览器不能结构化保存的内容时，必须主动中止事务；
          // 不能只让 Promise 报错却让前面排队的 clear 继续提交。
          try { tx.abort(); } catch { /* 事务可能已自动中止 */ }
          rej(error);
        }
      });
    },

    // 原子首位账号：单个 readwrite 事务覆盖「检查无有效账号 + 写入」。
    // IndexedDB 对同一 object store 的读写事务跨连接/跨标签页串行化，后到的连接必然看到已写入账号。
    async createFirstActiveUser(row) {
      return new Promise((res, rej) => {
        let outcome;
        const tx = db.transaction(['user'], 'readwrite');
        const os = tx.objectStore('user');
        const req = os.getAll();
        req.onerror = () => rej(req.error);
        req.onsuccess = () => {
          const rows = req.result || [];
          if (rows.some((r) => !r.deleted)) { outcome = null; return; }
          outcome = row.id;
          const putReq = os.put(row);
          putReq.onerror = () => rej(putReq.error);
        };
        tx.oncomplete = () => res(outcome === undefined ? null : outcome);
        tx.onerror = () => rej(tx.error || new Error('事务失败'));
        tx.onabort = () => rej(tx.error || new Error('事务已中止'));
      });
    },

    async estimate() {
      if (navigator.storage?.estimate) {
        const { usage = 0, quota = 0 } = await navigator.storage.estimate();
        return { usage, quota };
      }
      return { usage: 0, quota: 0 };
    },
  };
}
