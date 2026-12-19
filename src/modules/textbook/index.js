// 电子课本 textbook · 批 4
// 用户定义：**不是做课本，是把已有文件（PDF/PPT/Word/图片）打开看，并且能像黑板一样批注。**
// 存法：文件本体以 dataURL 存在本地库；批注按文件存笔迹（和黑板同一套）。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import { readZip } from '../migrate/zip-read.js';
import { parseDocx } from '../parser/index.js';

export const id = 'textbook';
export const label = '电子课本';
export const batch = 4;

// 不再设 40MB 硬限制：二进制存 Blob，只受浏览器配额约束（见 quota()）

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

async function me() {
  const s = await auth.session();
  if (!s) throw fail('E_AUTH', '请先登录');
  return s;
}

/* ---------------- 文件 ---------------- */

export function kindOf(name, mime = '') {
  const ext = String(name).toLowerCase().split('.').pop();
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp'].includes(ext) || mime.startsWith('image/')) return 'image';
  if (ext === 'docx') return 'docx';
  if (ext === 'pptx') return 'pptx';
  if (ext === 'doc') return 'doc';
  if (ext === 'ppt') return 'ppt';
  return 'other';
}

/**
 * 存文件。优先存 **Blob**（二进制原样，不做 base64 膨胀），
 * 这样 100MB 的 PDF 也只占 100MB，而不是 133MB。
 * 旧数据（dataUrl 字符串）仍然兼容。
 */
export async function addFile({ name, mime = '', blob = null, dataUrl = '', size = 0 }) {
  await me();
  const realSize = Number(size) || (blob ? blob.size : Math.round(String(dataUrl).length * 0.75));
  if (!blob && !dataUrl) throw fail('E_VALIDATION', '文件内容为空');
  if (!realSize) throw fail('E_VALIDATION', '文件是空的');

  const row = {
    name: String(name ?? '未命名文件').slice(0, 200),
    mime: String(mime || ''),
    kind: kindOf(name, mime),
    size: realSize,
    strokes: [],
  };
  if (blob) row.blob = blob;
  else row.dataUrl = String(dataUrl);

  const { id: fileId } = await data.put('textbook', row);
  return { id: fileId, size: realSize };
}

/** 取文件字节（Blob 和旧 dataUrl 都支持） */
export async function bytesOf(file) {
  if (file?.blob) return new Uint8Array(await file.blob.arrayBuffer());
  if (file?.dataUrl) return dataUrlToBytes(file.dataUrl);
  throw fail('E_NOT_FOUND', '文件内容不见了');
}

/** 给 <img>/<embed> 用的地址（Blob 用 objectURL，记得用完 revoke） */
export function urlOf(file) {
  if (file?.blob) return URL.createObjectURL(file.blob);
  return file?.dataUrl ?? '';
}

/** 还能存多少（浏览器给的总配额） */
export async function quota() {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  const { usage = 0, quota: total = 0 } = await navigator.storage.estimate();
  return { usage, quota: total, free: Math.max(0, total - usage) };
}

export async function list() {
  await me();
  const { rows } = await data.list('textbook', { limit: 200 });
  return rows
    .map((r) => ({ id: r.id, name: r.name, kind: r.kind, size: r.size, addedAt: r.createdAt, strokeCount: (r.strokes ?? []).length }))
    .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
}

export async function get(fileId) {
  return data.get('textbook', fileId);
}

export async function removeFile(fileId) {
  return data.remove('textbook', fileId);
}

/* ---------------- 批注（和黑板同一套笔迹） ---------------- */

export async function getStrokes(fileId) {
  const f = await get(fileId);
  return f?.strokes ?? [];
}

export async function saveStrokes(fileId, strokes) {
  await me();
  const clean = (strokes ?? [])
    .filter((s) => Array.isArray(s?.points) && s.points.length)
    .map((s) => ({
      tool: ['pen', 'highlighter', 'eraser'].includes(s.tool) ? s.tool : 'pen',
      color: String(s.color ?? '#111827'),
      width: Math.min(40, Math.max(1, Number(s.width ?? 3))),
      points: s.points.map((p) => ({ x: Number(p.x) || 0, y: Number(p.y) || 0 })),
    }));
  await data.put('textbook', { id: fileId, strokes: clean });
  return { ok: true, count: clean.length };
}

export async function clearStrokes(fileId) {
  await data.put('textbook', { id: fileId, strokes: [] });
  return { ok: true };
}

/* ---------------- 取正文（给不能直接预览的格式） ---------------- */

/** docx → 文字（复用导入用的解析器） */
export async function docxText(fileOrDataUrl) {
  const bytes = typeof fileOrDataUrl === 'string' ? dataUrlToBytes(fileOrDataUrl) : await bytesOf(fileOrDataUrl);
  const r = await parseDocx(bytes);
  return r.text;
}

/** pptx → 每页文字（PPT 是 zip，幻灯片正文在 a:t 里） */
export async function pptxTextAsync(fileOrDataUrl) {
  const bytes = typeof fileOrDataUrl === 'string' ? dataUrlToBytes(fileOrDataUrl) : await bytesOf(fileOrDataUrl);
  const zip = readZip(bytes);
  const slides = zip.names
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)/)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)/)?.[1] ?? 0);
      return na - nb;
    });

  const out = [];
  for (const name of slides) {
    const xml = await zip.text(name);
    const texts = [...xml.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)]
      .map((m) => m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim())
      .filter(Boolean);
    out.push({ slide: Number(name.match(/slide(\d+)/)?.[1] ?? out.length + 1), texts });
  }
  return out;
}

function dataUrlToBytes(dataUrl) {
  const b64 = String(dataUrl).split(',')[1] ?? '';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function describe() {
  return { id, label, batch, implemented: true };
}
