// 改法记忆的落盘：独立小库，不进题库主表。
// 跟 batch-store 同一个理由：这是「老师习惯」的辅助数据，丢了不影响题库；
// 塞进主库会带 ownerId / 软删 / 版本迁移一堆无关包袱。
// IndexedDB 不可用（隐私模式等）时静默降级：识别照常跑，只是记不住改法。
import { MEMORY_VERSION } from './correction-map.js';

const DB_NAME = 'tiku-correction-memory';
const STORE = 'memory';
const KEY = 'current';

function open() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined' || !indexedDB.open) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction([STORE], mode);
    const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

/** 读记忆库；没有 / 版本不对 / 存不了都当「没有」，不抛给界面 */
export async function loadMemory() {
  try {
    const db = await open();
    const rec = await tx(db, 'readonly', (os) => os.get(KEY));
    db.close();
    if (!rec || rec.version !== MEMORY_VERSION || !Array.isArray(rec.rules)) return null;
    return {
      version: rec.version, minHits: rec.minHits, updatedAt: rec.updatedAt,
      total: rec.rules.length, rules: rec.rules,
    };
  } catch {
    return null;
  }
}

/** 整库覆盖写（规则数有上限，重写比逐条同步简单且不会留半截） */
export async function saveMemory(memory) {
  try {
    const rules = Array.isArray(memory?.rules) ? memory.rules : [];
    const db = await open();
    await tx(db, 'readwrite', (os) => os.put({
      id: KEY,
      version: MEMORY_VERSION,
      minHits: Number(memory?.minHits) || 0,
      updatedAt: Number(memory?.updatedAt) || Date.now(),
      rules,
    }));
    db.close();
    return { ok: true, count: rules.length };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export async function clearMemory() {
  try {
    const db = await open();
    await tx(db, 'readwrite', (os) => os.delete(KEY));
    db.close();
  } catch { /* 清不掉也不影响识别 */ }
}
