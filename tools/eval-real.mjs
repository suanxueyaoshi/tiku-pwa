// 真实卷子评测：读 eval-set.json，输出每份卷的页数/文字层/切题数。
// 用法：node tools/eval-real.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { parsePdf } from '../src/modules/parser/pdf.js';
import { splitPaper, splitAnswerKey } from '../src/modules/importer/index.js';

const set = JSON.parse(readFileSync('tools/eval-set.json', 'utf8').replace(/^\uFEFF/, ''));
function crossingsOf(layout = [], maxNo = Infinity) {
  const nos = new Set();
  const heading = /^(第[一二三四五六七八九十]+[章节单元]|[一二三四五六七八九十]+、|选择|填空|解答|注意|参考|解析|答案|页|共|目录)/;
  for (const pg of layout ?? []) {
    let cur = null;
    for (const l of pg.lines ?? []) {
      const text = String(l.text ?? '').trim();
      const m = /^\s*(\d{1,3})\s*[.．、]/.exec(text);
      if (m) cur = m[1];
      const across = l.col < 0 && l.x1 < pg.width * 0.4 && l.x2 > pg.width * 0.6;
      const body = text.length >= 12 && text.length <= 120 && /[\u4e00-\u9fa5]/.test(text) && !heading.test(text);
      const inBody = l.y > pg.height * 0.08 && l.y < pg.height * 0.92;
      if (across && body && inBody && cur && Number(cur) > 0 && Number(cur) <= maxNo) nos.add(Number(cur));
    }
  }
  return [...nos].sort((a, b) => a - b);
}
const rows = [];
for (const item of set.files ?? []) {
  try {
    const bytes = new Uint8Array(readFileSync(item.path));
    const p = await parsePdf(bytes);
    const parsed = p.hasText ? splitPaper(splitAnswerKey(p.text).body, { dedupeByNo: !/章节|练习/.test(item.note || '') }).questions ?? [] : [];
    rows.push({
      file: item.name || item.path.split(/[\\/]/).pop(),
      pages: p.pages,
      text: p.hasText ? '有' : '无',
      chars: String(p.text ?? '').length,
      questions: p.hasText ? parsed.length : null,
      nos: p.hasText ? parsed.map((q) => Number(q.no)).filter(Number.isFinite) : [],
      crossings: p.hasText ? crossingsOf(p.pageLayout, parsed.length) : [],
      expected: item.expectedQuestions ?? null,
      note: item.note || '',
    });
  } catch (e) {
    rows.push({ file: item.name || item.path, pages: 0, text: '错', chars: 0, questions: null, expected: item.expectedQuestions ?? null, note: e.message });
  }
}
const head = '| 文件 | 页数 | 文字层 | 字符 | 切题 | 题号 | 题号异常 | 跨栏题号 | 应有 | 说明 |\n|---|---:|---|---:|---:|---|---:|---:|---:|---|';
const body = rows.map((r) => { const nos=[...new Set(r.nos)].sort((a,b)=>a-b); const gaps=nos.length ? (nos[nos.length-1]-nos[0]+1-nos.length) : 0; const dup=r.nos.length-nos.length; const join=Math.max(0,gaps)+Math.max(0,dup); return `| ${r.file} | ${r.pages} | ${r.text} | ${r.chars} | ${r.questions ?? '-'} | ${nos.length ? `${nos[0]}~${nos[nos.length-1]}` : '-'} | ${nos.length ? join : '-'} | ${r.crossings?.length ? r.crossings.join(',') : '-'} | ${r.expected ?? '-'} | ${r.note} |`; }).join('\n');
const out = `# 真实卷子评测结果\n\n${head}\n${body}\n`;
writeFileSync('docs/评测-真实卷子-结果.md', out, 'utf8');
console.log(out);
const bad = rows.filter((r) => r.expected != null && r.questions != null && r.questions !== r.expected);
if (bad.length) { console.error(`不达标 ${bad.length} 份`); process.exitCode = 1; }
