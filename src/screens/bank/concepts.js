// 题库知识点下拉树（从 bank.js 拆出）
import * as concept from '../../modules/concept/index.js';
import { esc } from '../../ui/util.js';

export async function paintConcepts({ sel }) {
  if (!sel) return;
  const all = await concept.list().catch(() => []);
  if (!all.length) {
    sel.innerHTML = '<option value="">全部知识点（还没建）</option>';
    return;
  }
  const usage = await concept.usage().catch(() => new Map());
  const byParent = new Map();
  for (const c of all) {
    const k = c.parentId ?? null;
    if (!byParent.has(k)) byParent.set(k, []);
    byParent.get(k).push(c);
  }
  const opts = [];
  const walk = (pid, depth) => {
    for (const c of byParent.get(pid) ?? []) {
      const n = usage.get(c.id) ?? 0;
      opts.push(`<option value="${esc(c.id)}">${'　'.repeat(depth)}${esc(c.name)}${n ? `（${n}）` : ''}</option>`);
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  const keep = sel.value;
  sel.innerHTML = '<option value="">全部知识点</option>' + opts.join('');
  sel.value = keep;
}
