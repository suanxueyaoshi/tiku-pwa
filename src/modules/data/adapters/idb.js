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
  let lastUpgrade = null;

  const wrap = (request) => new Promise((res, rej) => {
    request.onsuccess = () => res(request.result);
    request.onerror = () => rej(request.error);
  });

  const store = (table, mode = 'readonly') => {
    if (!db) {
      const e = new Error('本地库连接正在被其它提库页面升级，请稍等片刻再刷新本页');
      e.code = 'E_DB_CLOSED';
      throw e;
    }
    if (!db.objectStoreNames.contains(table)) {
      const e = new Error(`本地库缺表「${table}」，请刷新页面让系统自动补建`);
      e.code = 'E_NO_STORE';
      throw e;
    }
    return db.transaction([table], mode).objectStore(table);
  };

  /**
   * 旧库可能已经存在多条正式题共用同一个 proofDraftId（历史重复确认/并发入库）。
   * 直接 createIndex(unique:true) 会抛 ConstraintError，导致整个 PWA 打不开。
   * 迁移原则：**不静默删除任何正式题、不丢关联**：
   *   · 同一 proofDraftId 的多条题，只让最早创建的一条保留原值；
   *   · 其余题的 proofDraftId 改成唯一冲突编号，并在 proofDraftIdOriginal /
   *     proofDraftConflictOf 里保留原草稿号与对应主记录，便于人工核对；
   *   · 候选编号 `conflict:${keeper.id}:${row.id}` 可能被旧数据提前占用，
   *     生成时必须检查全库已用编号并自动加后缀，保证全库唯一；
   *   · 在 settings 表写一条迁移报告，逐条记录冲突处理结果；
   *   · 空串 proofDraftId 视作「无关联」，只清这个空字段，不动题目内容。
   * 全部操作在同一个 versionchange 事务内完成，事务失败则整体回滚。
   */
  const prepareProofDraftIdIndex = (d, os, tx, done) => {
    const groups = new Map();
    const emptyRows = [];
    const usedDraftIds = new Set();
    let settled = false;
    const finish = (error, info) => {
      if (settled) return;
      settled = true;
      done(error, info);
    };
    const safePut = (target, row) => {
      try {
        const r = target.put(row);
        if (r && 'onerror' in r) r.onerror = () => finish(r.error);
      } catch (error) { finish(error); }
    };
    // 事务中止（含 createIndex 约束冲突、写入失败）必须整体回滚，不留半迁移状态
    tx.onabort = () => finish(tx.error || new Error('升级事务已中止，已整体回滚'));
    const reserveConflictId = (keeperId, rowId) => {
      const base = `conflict:${keeperId}:${rowId}`;
      let candidate = base;
      let suffix = 2;
      while (usedDraftIds.has(candidate)) candidate = `${base}#${suffix++}`;
      usedDraftIds.add(candidate);
      return { conflictId: candidate, base, renamed: candidate !== base };
    };
    const req = os.openCursor();
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur) {
        try {
          const conflicts = [];
          const emptied = [];
          for (const row of emptyRows) {
            const next = { ...row };
            delete next.proofDraftId;
            safePut(os, next);
            emptied.push({ questionId: row.id, originalDraftId: '' });
          }
          for (const [draftId, rows] of groups) {
            if (rows.length < 2) continue;
            rows.sort((a, b) => (Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0))
              || String(a.id).localeCompare(String(b.id)));
            const keeper = rows[0];
            const kept = { ...keeper };
            const conflictIds = [];
            for (const row of rows.slice(1)) {
              const { conflictId, base, renamed } = reserveConflictId(keeper.id, row.id);
              const originalDraftId = row.proofDraftIdOriginal || draftId;
              const next = {
                ...row,
                proofDraftId: conflictId,
                proofDraftIdOriginal: originalDraftId,
                proofDraftConflictOf: keeper.id,
                proofDraftConflictAt: Date.now(),
              };
              safePut(os, next);
              conflictIds.push(row.id);
              conflicts.push({
                questionId: row.id,
                keeperId: keeper.id,
                originalDraftId,
                conflictId,
                requestedConflictId: base,
                conflictIdRenamed: renamed,
                result: 'assigned-unique-conflict-id',
              });
            }
            if (!kept.proofDraftIdOriginal) {
              // 主记录也标明它发生过冲突，便于后续人工核对，但不改 proofDraftId 本身。
              const existing = Array.isArray(kept.proofDraftConflictIds) ? kept.proofDraftConflictIds : [];
              safePut(os, { ...kept, proofDraftConflictIds: [...new Set([...existing, ...conflictIds])] });
            }
            conflicts.push({
              questionId: keeper.id,
              keeperId: keeper.id,
              originalDraftId: kept.proofDraftIdOriginal || draftId,
              conflictId: kept.proofDraftId,
              result: 'kept-original-draft-id',
            });
          }
          if (conflicts.length || emptied.length) {
            const settings = d.objectStoreNames.contains('settings')
              ? tx.objectStore('settings')
              : d.createObjectStore('settings', { keyPath: 'id' });
            safePut(settings, {
              id: `idb-proofDraftId-migration-${Date.now().toString(36)}`,
              kind: 'idb-migration',
              name: 'proofDraftId-unique-index',
              at: Date.now(),
              conflicts,
              emptied: emptied.map((e) => e.questionId),
              emptiedDetails: emptied,
              note: '旧库存在重复 proofDraftId；已保留全部正式题，仅将冲突项改指全库唯一冲突编号并保留原草稿号。',
            });
          }
          os.createIndex('proofDraftId', 'proofDraftId', { unique: true });
          finish(null, { conflicts, emptied: emptied.length });
        } catch (error) { finish(error); }
        return;
      }
      const row = cur.value;
      if (row && typeof row.proofDraftId === 'string') {
        if (row.proofDraftId.trim()) {
          const key = row.proofDraftId;
          usedDraftIds.add(key);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(row);
        } else {
          emptyRows.push(row);
        }
      }
      cur.continue();
    };
    req.onerror = () => finish(req.error);
  };

  const createMissing = (d, tx) => new Promise((resolve, reject) => {
    let conflictWork = null;
    for (const name of wanted) {
      let os;
      const existed = d.objectStoreNames.contains(name);
      if (!existed) {
        os = d.createObjectStore(name, { keyPath: 'id' });
        os.createIndex('ownerId', 'ownerId', { unique: false });
      } else {
        os = tx.objectStore(name);   // 自愈：老库里已存在的表也要补新索引
      }
      if (name === 'question' && !os.indexNames.contains('proofDraftId')) {
        // 一份录题草稿最多只能对应一道正式题；唯一索引同时防住多标签页并发确认。
        // 旧库可能已有重复 proofDraftId：先按 prepareProofDraftIdIndex 安全迁移（不删正式题）再建唯一索引；新库直接建。
        if (existed) {
          conflictWork = new Promise((res, rej) => {
            prepareProofDraftIdIndex(d, os, tx, (error, info) => {
              if (error) rej(error); else res(info);
            });
          });
        } else {
          os.createIndex('proofDraftId', 'proofDraftId', { unique: true });
        }
      }
      if (!os.indexNames.contains('updatedAt')) {
        // 与内存适配器/游标分页统一按 updatedAt 排序；老库自动补索引。
        os.createIndex('updatedAt', 'updatedAt', { unique: false });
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
    if (conflictWork) conflictWork.then(resolve, reject);
    else resolve(null);
  });

  // 别的标签页升级本地库（补表/补索引）时，浏览器会强制关闭本页的旧连接；
  // 若不处理，本页后续事务会抛 InvalidStateError: The database connection is closing。
  // 处理：标记连接作废，并在升级结束后用最新版本自动重开，页面无需刷新。
  let initPending = false;
  let reopenTimer = null;
  const reopenSoon = () => {
    if (reopenTimer) return;
    reopenTimer = setTimeout(async () => {
      reopenTimer = null;
      for (let i = 0; i < 6; i++) {
        try {
          const fresh = await openAt(null);
          if (db) fresh.close();
          else { db = fresh; return; }
        } catch { /* 另一页还在升级，稍后再试 */ }
        await new Promise((r) => setTimeout(r, 150));
      }
    }, 60);
  };

  const openAt = (version) => new Promise((res, rej) => {
    const req = version ? indexedDB.open(DB_NAME, version) : indexedDB.open(DB_NAME);
    let upgradeError = null;
    let upgradeInfo = null;
    req.onupgradeneeded = () => {
      createMissing(req.result, req.transaction).then((info) => { upgradeInfo = info; }, (error) => {
        upgradeError = error;
        try { req.transaction.abort(); } catch {}
      });
    };
    req.onblocked = () => rej(new Error('本地库被另一个标签页占用，请关掉其它标签页再刷新'));
    req.onsuccess = () => {
      if (upgradeError) { req.result.close(); rej(upgradeError); return; }
      const conn = req.result;
      conn.onversionchange = () => {
        try { conn.close(); } catch {}
        if (db === conn) { db = null; if (!initPending) reopenSoon(); }
      };
      if (upgradeInfo) lastUpgrade = upgradeInfo;
      res(conn);
    };
    req.onerror = () => rej(upgradeError || req.error);
  });

  const missingStores = () => wanted.filter((n) => !db.objectStoreNames.contains(n));
  const missingIndexes = () => {
    // 连接若被其它标签页升级关闭，这里会抛 InvalidStateError，交由 init() 捕获后重开重试
    {
      if (db.objectStoreNames.contains('class')) {
        const classes = db.transaction(['class'], 'readonly').objectStore('class');
        if (!classes.indexNames.contains('joinCode')) return true;
      }
      let missing = false;
      for (const name of wanted) {
        if (!db.objectStoreNames.contains(name)) { missing = true; continue; }
        const os = db.transaction([name], 'readonly').objectStore(name);
        if (!os.indexNames.contains('updatedAt')) missing = true;
        if (name === 'question' && !os.indexNames.contains('proofDraftId')) missing = true;
      }
      if (missing) return true;
      if (!db.objectStoreNames.contains('searchDoc')) return true;
      const docs = db.transaction(['searchDoc'], 'readonly').objectStore('searchDoc');
      return ['terms', 'updatedAt', 'stage', 'conceptIds', 'buckets', 'formulas', 'formulaTokens'].some((n) => !docs.indexNames.contains(n));
    }
  };

  const indexOrNull = (table, name) => {
    const os = store(table);
    return os.indexNames.contains(name) ? os.index(name) : null;
  };

  return {
    kind: 'idb',
    lastUpgradeInfo() { return lastUpgrade; },

    async init(stores) {
      wanted = stores;
      initPending = true;
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        for (let attempt = 0; attempt < 6; attempt++) {
          db = await openAt(null);                       // 先按现有版本打开
          let missing = false;
          try {
            missing = missingStores().length > 0 || missingIndexes();
          } catch {
            // 检查期间连接被别的标签页升级关闭：丢掉这个连接，稍后按最新版本重开
            try { db?.close(); } catch {}
            db = null;
            await wait(150);
            continue;
          }
          if (!missing) return;
          const nextVersion = (db.version || 1) + 1;   // 缺表/缺索引 → 升一级补建（老数据保留）
          try { db.close(); } catch {}
          db = null;
          try {
            db = await openAt(nextVersion);
          } catch {
            // 另一页抢先升级（VersionError）或升级被占：回到循环按最新版本重开
            await wait(150);
            continue;
          }
          try {
            if (!missingStores().length && !missingIndexes()) return;
          } catch { /* 连接又被升级关闭，继续重试 */ }
          await wait(150);
        }
        throw new Error('本地库初始化未完成：请关掉其它提库页面后重新打开本页');
      } finally {
        initPending = false;
        // 若 init 期间本连接又被其它页升级关闭，结束前补一次自动重开
        if (!db) reopenSoon();
      }
    },

    get(table, id) { return wrap(store(table).get(id)); },
    all(table) { return wrap(store(table).getAll()); },
    getMany(table, ids = []) {
      if (!ids.length) return Promise.resolve([]);
      const os = store(table);
      const tx = os.transaction;
      return new Promise((resolve, reject) => {
        const out = new Array(ids.length).fill(null);
        try {
          ids.forEach((id, i) => { const r = os.get(id); r.onsuccess = () => { out[i] = r.result ?? null; }; });
        } catch (e) { reject(e); return; }
        tx.oncomplete = () => resolve(out);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    },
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
      const key = index || 'updatedAt';
      const src = os.indexNames.contains(key) ? os.index(key) : os;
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
