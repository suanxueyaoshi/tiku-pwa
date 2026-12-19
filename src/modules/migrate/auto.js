// 自动备份：每天一份，留在本机 IndexedDB；导入前再留一份快照。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import * as migrate from './index.js';

const DAY = 24 * 60 * 60 * 1000;

function stamp() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function putBackup(id, label, bytes) {
  await data.put('backup', {
    id,
    label,
    at: Date.now(),
    size: bytes?.length ?? 0,
    bytes,
  });
}

async function trim() {
  const { rows = [] } = await data.list('backup', { includeDeleted: true }).catch(() => ({ rows: [] }));
  const autos = rows.filter((x) => String(x.id).startsWith('auto-')).sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  for (const old of autos.slice(7)) await data.hardDelete('backup', old.id).catch(() => {});
}

export async function maybeAutoBackup() {
  const s = await auth.session().catch(() => null);
  if (!s || s.role !== 'admin') return { ok: false, reason: 'not-admin' };
  const last = await data.get('settings', 'autoBackupAt').catch(() => null);
  if (last?.value && Date.now() - Number(last.value) < DAY) return { ok: true, skipped: true };
  const r = await migrate.exportBackup({ label: '自动备份' });
  await putBackup(`auto-${stamp()}`, '自动备份', r.bytes);
  await data.put('settings', { id: 'autoBackupAt', value: Date.now() }).catch(() => {});
  await trim();
  return { ok: true, size: r.bytes?.length ?? 0, fileName: r.fileName };
}

export async function snapshotBeforeImport() {
  const s = await auth.session().catch(() => null);
  if (!s) return { ok: false, reason: 'not-login' };
  const r = await migrate.exportBackup({ label: '导入前快照' });
  await putBackup('pre-import', '导入前快照', r.bytes);
  return { ok: true, size: r.bytes?.length ?? 0 };
}

export async function storageInfo() {
  try {
    if (!navigator.storage?.estimate) return null;
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0, ratio: e.quota ? (e.usage ?? 0) / e.quota : 0 };
  } catch {
    return null;
  }
}
