// AI 认公式：把校对范围从题干扩到 题干/答案/解析 三个字段。
// ---------------------------------------------------------------------------
// 为什么按字段独立跑而不是合并成一段：
//   · 三条铁律之一是「数量对不上就不替换」——每个字段各自对齐公式数最稳，
//     合并后模型分不清哪条属于哪个字段，一旦错位就是静默改错；
//   · 答案/解析常常没有公式，没公式的字段直接跳过，不多花一次请求。
// 这里只放可单测的纯函数；裁图、发请求、写库都在界面层。
import { formulaSlots } from '../parser/formula-ai.js';

/** 草稿里要参与 AI 认公式的字段（按展示顺序） */
export const FORMULA_FIELDS = [
  { key: 'stem', label: '题干' },
  { key: 'answer', label: '答案' },
  { key: 'solution', label: '解析' },
];

/**
 * 收集草稿里真正含公式的字段。
 * @returns {Array<{key:string, label:string, text:string, slots:number}>}
 */
export function collectFormulaTargets(d = {}) {
  const out = [];
  for (const f of FORMULA_FIELDS) {
    const text = String(d?.[f.key] ?? '');
    if (!text.trim()) continue;
    const slots = formulaSlots(text);
    if (!slots.length) continue;
    out.push({ key: f.key, label: f.label, text, slots: slots.length });
  }
  return out;
}

/** 确认弹窗里的一句话：让玩家知道会改哪几个字段、各几处 */
export function formulaTargetsLine(targets = []) {
  if (!targets.length) return '这道题没有可识别的公式段';
  const total = targets.reduce((n, t) => n + t.slots, 0);
  const detail = targets.map((t) => `${t.label} ${t.slots} 处`).join('、');
  return `共 ${total} 处公式：${detail}`;
}

/**
 * 汇总各字段的替换结果，生成一次性的 update 对象。
 * 只有 ok:true 的字段才写；任何一个字段数量对不上，调用方应先整体中止（不采用）。
 * @param {Array<{key:string, result:{ok:boolean, text:string, replaced:number}}>} replacements
 * @param {object} meta aiModel / aiCasesUsed
 * @returns {{update:object, replaced:number, fields:string[]}}
 */
export function collectFormulaUpdate(replacements = [], meta = {}) {
  const update = {};
  let replaced = 0;
  const fields = [];
  for (const r of replacements) {
    if (!r?.result?.ok) continue;
    update[r.key] = r.result.text;
    replaced += r.result.replaced || 0;
    fields.push(r.key);
  }
  if (meta.aiModel != null) update.aiModel = String(meta.aiModel);
  if (meta.aiCasesUsed != null) update.aiCasesUsed = meta.aiCasesUsed;
  return { update, replaced, fields };
}

/** 对照表按字段分组的一句话（采用前的预览） */
export function formulaFieldLabel(key) {
  return FORMULA_FIELDS.find((f) => f.key === key)?.label ?? String(key);
}
