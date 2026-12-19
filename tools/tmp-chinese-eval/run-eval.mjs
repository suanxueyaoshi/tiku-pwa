// 语文卷实测：把真实卷文本喂进现有 splitPaper，看切题结果长什么样。
// 只读评测脚本，不改任何业务代码。
import { readFileSync } from 'node:fs';
import { splitPaper } from '../../src/modules/importer/index.js';

const raw = readFileSync(new URL('./yuwen-raw.txt', import.meta.url), 'utf-8');
const res = splitPaper(raw, { subject: 'chinese' });

console.log('卷名:', res.title);
console.log('切出题数:', res.questions.length);
console.log('警告:', JSON.stringify(res.warnings));
console.log('----逐题概览----');
for (const q of res.questions) {
  const stemHead = String(q.stem).replace(/\s+/g, ' ').slice(0, 42);
  const opts = (q.options ?? []).map((o) => String(o).replace(/\s+/g, ' ').slice(0, 18)).join(' | ');
  console.log(
    `#${String(q.no).padStart(3)} [${q.type}] 分=${q.score ?? '-'} 组=${q.group || '-'} ` +
    `干${String(q.stem).length}字 选项${(q.options ?? []).length}个 答=${JSON.stringify(String(q.answer).slice(0, 30))} 析${String(q.solution).length}字`,
  );
  console.log(`     干: ${stemHead}`);
  if (opts) console.log(`     选: ${opts}`);
}
// 重点核对
const byNo = Object.fromEntries(res.questions.map((q) => [String(q.no), q]));
const checks = [
  ['10', '古诗鉴赏：题干是否包含整首诗（材料混入题干）'],
  ['11', '现代文阅读：齐鲁文化材料去哪了'],
  ['21', '默写：三个小空是否保留'],
  ['23', '应用文修改：表格内容是否保留'],
  ['29', '作文：例文是否被当成答案'],
];
console.log('\n----重点核对----');
for (const [no, why] of checks) {
  const q = byNo[no];
  if (!q) { console.log(`#${no} (${why})：⚠️ 没切出这道题`); continue; }
  console.log(`#${no} (${why})`);
  console.log(`   题干前120字: ${String(q.stem).replace(/\s+/g, ' ').slice(0, 120)}`);
  console.log(`   答案前80字: ${String(q.answer).replace(/\s+/g, ' ').slice(0, 80)}`);
}
