// 批量导入断点续跑：把这一批文件的字节 + 每行状态存进独立小库。
// 为什么不进 data 主库：这是临时任务，跑完就清；塞进题库表会带 ownerId/软删/版本迁移一堆无关包袱。
// 隐私模式或 IndexedDB 不可用时静默降级：批量导入照常跑，只是刷新后要重新选文件。
const DB_NAME = 'tiku-import-batch';
const STORE = 'job';
const KEY = 'current';

/** 超过这个总大小就不持久化：防止一次选几百 MB 把浏览器配额吃光 */
export const MAX_PERSIST_BYTES = 200 * 1024 * 1024;

export function batchBytesFit(total) {
  return Number.isFinite(total) && total >= 0 && total <= MAX_PERSIST_BYTES;
}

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

/** files: [{ name, size, lastModified, type, bytes }]；rows: [{ key, subject, status, note }] */
export async function saveBatchJob(files, rows) {
  try {
    const db = await open();
    const total = files.reduce((n, f) => n + (f.bytes?.byteLength ?? f.size ?? 0), 0);
    if (!batchBytesFit(total)) { db.close(); return { ok: false, reason: 'too-large' }; }
    await tx(db, 'readwrite', (os) => os.put({
      id: KEY,
      savedAt: Date.now(),
      files: files.map((f) => ({
        name: f.name, size: f.size, lastModified: f.lastModified,
        type: f.type || '', bytes: f.bytes,
      })),
      rows: rows.map((r) => ({ key: r.key, subject: r.subject || '', status: r.status, note: r.note || '' })),
    }));
    db.close();
    return { ok: true };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export async function loadBatchJob() {
  try {
    const db = await open();
    const job = await tx(db, 'readonly', (os) => os.get(KEY));
    db.close();
    if (!job || !Array.isArray(job.files) || !job.files.length) return null;
    if (job.files.length !== (job.rows?.length ?? 0)) return null;   // 半截记录直接丢，别恢复出错位的队列
    return job;
  } catch {
    return null;
  }
}

export async function clearBatchJob() {
  try {
    const db = await open();
    await tx(db, 'readwrite', (os) => os.delete(KEY));
    db.close();
  } catch { /* 清不掉也不影响导入本身 */ }
}
