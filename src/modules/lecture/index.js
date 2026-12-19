// 讲义 lecture · 批 4
// 一份讲义 = 一串"块"：标题 / 文字 / 材料 / 题目 / 板书图
// 题目是**引用**（存 questionId），题目改了讲义跟着变。
import * as data from '../data/index.js';
import * as auth from '../auth/index.js';
import { buildLectureDocx, lectureFileName } from './docx.js';

export const id = 'lecture';
export const label = '讲义';
export const batch = 4;

export const BLOCK_TYPES = {
  heading: '小标题',
  text: '文字',
  material: '材料',
  question: '题目',
  image: '板书图',
  knowledge: '知识卡',
  tip: '易错提醒',
  summary: '方法总结',
  table: '表格',
};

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

/* ---------------- 讲义 ---------------- */

export async function list() {
  await me();
  const { rows } = await data.list('lecture', { limit: 200 });
  return rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function get(lectureId) {
  return data.get('lecture', lectureId);
}

export async function create({ title = '未命名讲义' } = {}) {
  await me();
  const { id: lid } = await data.put('lecture', { title, blocks: [] });
  return { id: lid };
}

export async function rename(lectureId, title) {
  await data.put('lecture', { id: lectureId, title: String(title ?? '').trim() || '未命名讲义' });
  return { ok: true };
}

export async function remove(lectureId) {
  return data.remove('lecture', lectureId);
}

/* ---------------- 块 ---------------- */

function normalizeBlock(b) {
  const type = Object.keys(BLOCK_TYPES).includes(b?.type) ? b.type : 'text';
  const base = { type };
  if (type === 'heading') return { ...base, text: String(b.text ?? '').slice(0, 200) };
  if (type === 'text') return { ...base, text: String(b.text ?? '').slice(0, 20000) };
  if (type === 'material') return { ...base, title: String(b.title ?? '').slice(0, 100), text: String(b.text ?? '').slice(0, 20000) };
  if (type === 'question') return { ...base, questionId: String(b.questionId ?? ''), showAnswer: Boolean(b.showAnswer), role: String(b.role ?? 'example') };
  if (type === 'image') return { ...base, dataUrl: String(b.dataUrl ?? ''), caption: String(b.caption ?? '').slice(0, 100) };
  if (type === 'knowledge') {
    const k = { ...base, title: String(b.title ?? '知识卡').slice(0, 100), text: String(b.text ?? '').slice(0, 20000) };
    // 从「知识体系」插入的知识卡记住来源节点，讲义里才能显示知识覆盖；旧块不带这个字段，行为不变。
    if (b?.conceptId) k.conceptId = String(b.conceptId).slice(0, 80);
    return k;
  }
  if (type === 'tip' || type === 'summary') return { ...base, text: String(b.text ?? '').slice(0, 20000) };
  if (type === 'table') {
    const rows = Array.isArray(b.rows) ? b.rows.map((r) => (Array.isArray(r) ? r.map((x) => String(x ?? '')) : [])) : [];
    return {
      ...base, rows, spans: b.spans ?? [], cellImages: b.cellImages ?? [], cellLatex: b.cellLatex ?? [],
      headerRows: Number(b.headerRows) || 0,
      colWidths: Array.isArray(b.colWidths) ? b.colWidths.map(Number) : [],
      cellStyles: Array.isArray(b.cellStyles) ? b.cellStyles : [],
    };
  }
  return base;
}

export async function addBlock(lectureId, block, at = null) {
  const l = await get(lectureId);
  const blocks = [...(l.blocks ?? [])];
  const b = normalizeBlock(block);
  if (b.type === 'question' && !b.questionId) throw fail('E_VALIDATION', '题目块要指定题目');
  const index = at == null ? blocks.length : Math.max(0, Math.min(blocks.length, Number(at)));
  blocks.splice(index, 0, b);
  await data.put('lecture', { id: lectureId, blocks });
  return { ok: true, index, count: blocks.length };
}

export async function updateBlock(lectureId, index, patch) {
  const l = await get(lectureId);
  const blocks = [...(l.blocks ?? [])];
  if (!blocks[index]) throw fail('E_NOT_FOUND', '找不到这个块');
  blocks[index] = normalizeBlock({ ...blocks[index], ...patch });
  await data.put('lecture', { id: lectureId, blocks });
  return { ok: true };
}

export async function removeBlock(lectureId, index) {
  const l = await get(lectureId);
  const blocks = [...(l.blocks ?? [])];
  blocks.splice(index, 1);
  await data.put('lecture', { id: lectureId, blocks });
  return { ok: true, count: blocks.length };
}

export async function moveBlock(lectureId, index, dir) {
  const l = await get(lectureId);
  const blocks = [...(l.blocks ?? [])];
  const to = index + dir;
  if (index < 0 || to < 0 || to >= blocks.length) return { ok: false };
  [blocks[index], blocks[to]] = [blocks[to], blocks[index]];
  await data.put('lecture', { id: lectureId, blocks });
  return { ok: true };
}

/** 复制一块，插在它后面；题目仍是引用，不复制题目本身 */
export async function duplicateBlock(lectureId, index) {
  const l = await get(lectureId);
  const blocks = [...(l.blocks ?? [])];
  if (!blocks[index]) throw fail('E_NOT_FOUND', '找不到这个块');
  blocks.splice(index + 1, 0, normalizeBlock({ ...blocks[index] }));
  await data.put('lecture', { id: lectureId, blocks });
  return { ok: true, index: index + 1, count: blocks.length };
}

/* ---------------- 导出 ---------------- */

export async function exportDocx(lectureId, { mode = 'teacher' } = {}) {
  const l = await get(lectureId);
  const blocks = (l.blocks ?? []).map((b) => (b.type === 'question' ? { ...b, showAnswer: mode === 'teacher' && b.showAnswer } : b));
  const questions = {};
  for (const b of blocks) {
    if (b.type !== 'question' || !b.questionId || questions[b.questionId]) continue;
    const q = await data.get('question', b.questionId).catch(() => null);
    if (q) questions[b.questionId] = q;
  }
  const bytes = buildLectureDocx({ ...l, blocks }, questions);
  return { bytes, fileName: lectureFileName(l).replace(/\.docx$/i, mode === 'student' ? '-学生版.docx' : '-教师版.docx'), questions: Object.keys(questions).length };
}

export function describe() {
  return { id, label, batch, implemented: true };
}
