// 语文切题器独立验证：直接调 splitPaperChinese 跑真实卷 fixture
import { readFileSync } from 'node:fs';
import { splitPaperChinese } from '../../src/modules/importer/chinese.js';

const raw = readFileSync(new URL('./yuwen-raw.txt', import.meta.url), 'utf-8');
const res = splitPaperChinese(raw);

const pad = (s, n) => String(s).padEnd(n, ' ');

console.log('卷名:', res.title);
console.log('题数:', res.questions.length, '| 材料组:', res.materialGroups.length);
console.log('警告:', JSON.stringify(res.warnings));
console.log('');
console.log('== 材料组 ==');
for (const g of res.materialGroups) {
  console.log(`${g.id} [${g.type}] 《${g.title}》${g.author ? ' / ' + g.author : ''} ${g.source ? ' ' + g.source : ''} 正文${g.text.length}字${g.translation ? ' 译文' + g.translation.length + '字' : ''} 挂题: ${g.questionNos.join(',')}${g.tableIdxs.length ? ' 表格' + g.tableIdxs.join(',') : ''}`);
}
console.log('');
console.log('== 逐题 ==');
for (const q of res.questions) {
  const head = String(q.stem).replace(/\s+/g, ' ').slice(0, 36);
  console.log(`${pad('#' + q.no, 4)} [${pad(q.type, 9)}] ${pad(q.group, 9)} 分=${String(q.score ?? '-').padEnd(3)} 选${(q.options ?? []).length} 干${String(q.stem).length} 答${String(q.answer).length} 析${String(q.solution).length} 材=${q.materialId ?? '-'}${q.materialId ? '/' + q.materialRole : ''}`);
  console.log(`      干: ${head}`);
  const ans = String(q.answer).replace(/\n/g, ' ⏎ ').slice(0, 60);
  if (ans) console.log(`      答: ${ans}`);
}
console.log('');
// 验收断言
const byNo = Object.fromEntries(res.questions.map((q) => [String(q.no), q]));
const g = Object.fromEntries(res.materialGroups.map((x) => [x.id, x]));
const checks = [];
const eq = (name, actual, expect) => checks.push(`${name}: ${JSON.stringify(actual) === JSON.stringify(expect) ? '✓' : '✗ ' + JSON.stringify(actual) + ' ≠ ' + JSON.stringify(expect)}`);
eq('题数 29', res.questions.length, 29);
eq('题号 1..29 连续', res.questions.map((q) => Number(q.no)).join(','), Array.from({ length: 29 }, (_, i) => i + 1).join(','));
eq('材料组 8 个', res.materialGroups.length, 8);
eq('G1 poem 阙题', [g.G1?.type, g.G1?.title, g.G1?.questionNos.join(',')], ['poem', '阙题', '10']);
eq('G2 modern 齐鲁', [g.G2?.type, g.G2?.questionNos.join(',')], ['modern', '11,12,13']);
eq('G4 classical 有译文', [g.G4?.type, (g.G4?.translation ?? '').length > 100, g.G4?.questionNos.join(',')], ['classical', true, '17,18,19,20']);
eq('G7 literary 牡丹', [g.G7?.type, g.G7?.title, g.G7?.author, g.G7?.questionNos.join(',')], ['literary', '牡丹的风骨', '顾晓蕊', '24,25,26,27,28']);
eq('G8 essay-material', [g.G8?.type, g.G8?.questionNos.join(',')], ['essay-material', '29']);
eq('G6 applied 表格', [g.G6?.type, g.G6?.tableIdxs.join(',')], ['applied', '0']);
eq('21 dictation', [byNo['21']?.type, byNo['21']?.answer.split('\n').length], ['dictation', 3]);
eq('21 无 $ 污染', /\$/.test(byNo['21']?.stem ?? ''), false);
eq('29 essay 例文入解析', [byNo['29']?.type, byNo['29']?.answer, /^【例文】/.test(byNo['29']?.solution ?? '')], ['essay', '', true]);
eq('11 答案 B', byNo['11']?.answer, 'B');
eq('20 答案 D', byNo['20']?.answer, 'D');
eq('24 答案分条', (byNo['24']?.answer ?? '').split('\n').length >= 2, true);
eq('11-20 有解析', ['11', '14', '17', '20'].every((n) => (byNo[n]?.solution ?? '').length > 30), true);
eq('1-10 分值 2', ['1', '5', '10'].every((n) => byNo[n]?.score === 2), true);
eq('11-16 分值 3', ['11', '16'].every((n) => byNo[n]?.score === 3), true);
eq('17-20 分值 3', ['17', '20'].every((n) => byNo[n]?.score === 3), true);
eq('24-28 分值 3', ['24', '28'].every((n) => byNo[n]?.score === 3), true);
eq('29 分值 45', byNo['29']?.score, 45);
eq('23 分值 4(小节)', byNo['23']?.score, 4);
eq('10 poem 类型', byNo['10']?.type, 'poem');
eq('22 short', byNo['22']?.type, 'short');
eq('23 short', byNo['23']?.type, 'short');
eq('题干无 $ ', res.questions.some((q) => /\$/.test(q.stem)), false);
console.log('== 验收断言 ==');
console.log(checks.join('\n'));
const fails = checks.filter((c) => c.includes('✗')).length;
console.log(`\n${fails === 0 ? '全部通过' : fails + ' 项未过'}`);
process.exit(fails === 0 ? 0 : 1);
