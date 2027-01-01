// 首位管理员跨实例/跨连接原子初始化：存储层原子原语，不依赖模块级串行链。
import assert from 'node:assert/strict';
import { createMemoryAdapter, createMemoryBacking } from '../src/modules/data/adapters/memory.js';
import { createIdbAdapter } from '../src/modules/data/adapters/idb.js';
import { createDataLayer } from '../src/modules/data/layer.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

const adminRow = (n) => ({
  id: 'admin_' + n, role: 'admin', name: '首位管理员' + n,
  account: '1380000300' + n, salt: 's', iterations: 1, passwordHash: 'h',
  mustChangePassword: false,
});

console.log('\n跨实例首位管理员原子初始化测试\n');

await test('内存适配器：两个独立 data 实例共享存储同时初始化，最多一个成功', async () => {
  const backing = createMemoryBacking();
  const layers = [0, 1].map(() => createDataLayer({ initialAdapter: createMemoryAdapter(backing) }));
  await Promise.all(layers.map((l) => l.open()));
  const results = await Promise.allSettled([
    layers[0].initializeFirstAdminAtomic(adminRow(0)),
    layers[1].initializeFirstAdminAtomic(adminRow(1)),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const bad = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, '只能有一个实例成功');
  assert.equal(bad.length, 1, '另一个必须失败');
  assert.equal(bad[0].reason.code, 'E_CONFLICT');
  assert.equal(await layers[0].countUsers(), 1, '最终只存在一个账号');
  assert.equal(await layers[1].countUsers(), 1, '另一实例看到同一个账号');
});

await test('内存适配器：多实例并发仍只有一个成功，完成后重复调用全部拒绝', async () => {
  const backing = createMemoryBacking();
  const layers = Array.from({ length: 6 }, () => createDataLayer({ initialAdapter: createMemoryAdapter(backing) }));
  await Promise.all(layers.map((l) => l.open()));
  const results = await Promise.allSettled(layers.map((l, i) => l.initializeFirstAdminAtomic(adminRow(i))));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected' && r.reason.code === 'E_CONFLICT').length, 5);
  assert.equal(await layers[0].countUsers(), 1);
  const again = await Promise.allSettled([
    layers[0].initializeFirstAdminAtomic(adminRow(7)),
    layers[1].initializeFirstAdminAtomic(adminRow(8)),
  ]);
  assert.ok(again.every((r) => r.status === 'rejected' && r.reason.code === 'E_CONFLICT'));
  assert.equal(await layers[0].countUsers(), 1);
});

/* ---------- 最小 IndexedDB 替身：跨连接共享后端，读写事务按连接顺序串行化 ---------- */
function createFakeIndexedDB() {
  const dbs = new Map();
  let lockTail = Promise.resolve();
  const later = (fn) => setTimeout(fn, 0);

  function makeConnection(state) {
    const indexSets = state.indexes;
    const connection = {
      get version() { return state.version; },
      get objectStoreNames() { return { contains: (n) => state.stores.has(n) }; },
      close() {},
      createObjectStore(name) {
        if (!state.stores.has(name)) state.stores.set(name, new Map());
        if (!indexSets.has(name)) indexSets.set(name, new Set());
        const handle = {
          indexNames: { contains: (n) => indexSets.get(name).has(n) },
          createIndex(idx) { indexSets.get(name).add(idx); return null; },
        };
        return handle;
      },
      transaction(names, mode = 'readonly') {
        const list = Array.isArray(names) ? names : [names];
        for (const n of list) if (!state.stores.has(n)) throw new Error('NotFoundError: ' + n);
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null, _queue: [], _running: false, _done: false };
        let release;
        const lock = new Promise((r) => { release = r; });
        const prev = lockTail;
        lockTail = prev.then(() => lock);
        const requestOf = (run) => {
          const req = { result: undefined, error: null, onsuccess: null, onerror: null };
          tx._queue.push({ req, run });
          return req;
        };
        const pump = () => {
          if (tx._done) return;
          const op = tx._queue.shift();
          if (!op) {
            tx._done = true;
            later(() => {
              if (tx.oncomplete) tx.oncomplete({ target: tx });
              release();
            });
            return;
          }
          let result;
          try { result = op.run(); }
          catch (e) {
            tx.error = e;
            tx._done = true;
            later(() => { if (tx.onerror) tx.onerror({ target: tx }); release(); });
            return;
          }
          op.req.result = result;
          later(() => {
            if (op.req.onsuccess) op.req.onsuccess({ target: op.req });
            pump();
          });
        };
        tx.objectStore = (name) => {
          const map = state.stores.get(name);
          const idxSet = indexSets.get(name) ?? new Set();
          return {
            indexNames: { contains: (n) => idxSet.has(n) },
            getAll: () => requestOf(() => [...map.values()].map((r) => (typeof structuredClone === 'function' ? structuredClone(r) : r))),
            get: (id) => requestOf(() => map.get(id) ?? undefined),
            put: (row) => requestOf(() => { map.set(row.id, row); return row.id; }),
            delete: (id) => requestOf(() => { map.delete(id); return undefined; }),
            count: () => requestOf(() => map.size),
          };
        };
        prev.then(() => {
          if (tx._done) return;
          // 事务创建时还没有请求；等待一拍的请求入队后再启动
          later(pump);
        });
        return tx;
      },
    };
    return connection;
  }

  return {
    open(name, version) {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, transaction: null };
      later(() => {
        let state = dbs.get(name);
        const isNew = !state;
        if (isNew) {
          state = { version: version ?? 1, stores: new Map(), indexes: new Map() };
          dbs.set(name, state);
        }
        req.result = makeConnection(state);
        if (isNew && req.onupgradeneeded) req.onupgradeneeded({ target: req });
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };
}

await test('IndexedDB 适配器：两个独立连接/实例同时初始化，事务串行化保证最多一个成功', async () => {
  const define = (n, v) => Object.defineProperty(globalThis, n, { value: v, configurable: true, writable: true });
  define('indexedDB', createFakeIndexedDB());
  const layers = [0, 1].map(() => createDataLayer({ initialAdapter: createIdbAdapter() }));
  await Promise.all(layers.map((l) => l.open()));
  const results = await Promise.allSettled([
    layers[0].initializeFirstAdminAtomic(adminRow(0)),
    layers[1].initializeFirstAdminAtomic(adminRow(1)),
  ]);
  const ok = results.filter((r) => r.status === 'fulfilled');
  const bad = results.filter((r) => r.status === 'rejected');
  assert.equal(ok.length, 1, '跨连接也只能一个成功');
  assert.equal(bad.length, 1);
  assert.equal(bad[0].reason.code, 'E_CONFLICT');
  assert.equal(await layers[0].countUsers(), 1);
  assert.equal(await layers[1].countUsers(), 1);
  const third = createDataLayer({ initialAdapter: createIdbAdapter() });
  await third.open();
  await assert.rejects(() => third.initializeFirstAdminAtomic(adminRow(2)), (e) => e.code === 'E_CONFLICT');
  assert.equal(await third.countUsers(), 1);
});

console.log(`\n通过 ${passed} 项\n`);
