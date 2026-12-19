// Excel / CSV 题库导入：零成本、100% 准确的入口。
// 学校已有的电子题库（Excel）→ 直接进题库，不需要任何 AI。
//
// 用法：
//   const { rows } = await parseSheet(bytes)        // 二维数组
//   const { mapping } = mapColumns(rows)            // 认出哪列是什么
//   const questions = rowsToQuestions(rows, mapping) // 转成题目

const SCRIPT = '/src/vendor/xlsx/xlsx.core.min.js';

let loading = null;
/** 浏览器里动态加载 SheetJS（只加载一次） */
function loadXlsx() {
  if (typeof window === 'undefined') return Promise.reject(new Error('Excel 解析需要浏览器环境'));
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = SCRIPT;
    s.onload = () => (window.XLSX ? resolve(window.XLSX) : reject(new Error('Excel 库没加载上')));
    s.onerror = () => reject(new Error('Excel 库加载失败（可能被拦截了）'));
    document.head.appendChild(s);
  });
  return loading;
}

/** CSV / TXT 文本解码：默认 UTF-8，可切 GBK/GB18030（学校导出的 CSV 常见） */
export function decodeBytes(bytes, encoding = 'utf-8') {
  const label = String(encoding || 'utf-8').toLowerCase();
  try {
    return new TextDecoder(label === 'gbk' ? 'gbk' : label).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

/** 猜分隔符：逗号 / 制表符 / 分号；只看第一行 */
export function detectDelimiter(text) {
  const first = String(text ?? '').split(/\r?\n/).find((l) => l.trim()) ?? '';
  const n = (ch) => first.split(ch).length - 1;
  const comma = n(',');
  const tab = n('\t');
  const semi = n(';');
  if (tab > comma && tab >= semi) return '\t';
  if (semi > comma) return ';';
  return ',';
}

/** CSV → 二维数组（支持引号、换行、逗号/制表符/分号） */
export function parseCsv(text, { delimiter = null } = {}) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const sep = delimiter || detectDelimiter(s);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === sep) { row.push(cell); cell = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => String(x ?? '').trim()));
}

/** 读整个工作簿（用于多工作表选择） */
export async function parseWorkbook(bytes) {
  const XLSX = await loadXlsx();
  const wb = XLSX.read(bytes, { type: 'array' });
  const sheets = wb.SheetNames.map((name) => {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: '' });
    return { name, rows: rows.filter((r) => r.some((x) => String(x ?? '').trim())) };
  });
  return { sheets };
}

/** 读 .xlsx/.xls（浏览器）；可指定工作表 */
export async function parseXlsx(bytes, { sheetName = '' } = {}) {
  const XLSX = await loadXlsx();
  const wb = XLSX.read(bytes, { type: 'array' });
  const name = sheetName && wb.SheetNames.includes(sheetName) ? sheetName : wb.SheetNames[0];
  const sheet = wb.Sheets[name];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
  return { rows: rows.filter((r) => r.some((x) => String(x ?? '').trim())), sheetName: name };
}

/* ---------------- 列名识别 ---------------- */

const ALIASES = {
  no: ['题号', '序号', '编号', 'no', 'no.', 'id'],
  stem: ['题干', '题目', '试题', '内容', '题目内容', 'stem', 'question'],
  a: ['a', '选项a', '选项1', 'a选项', '①'],
  b: ['b', '选项b', '选项2', 'b选项', '②'],
  c: ['c', '选项c', '选项3', 'c选项', '③'],
  d: ['d', '选项d', '选项4', 'd选项', '④'],
  e: ['e', '选项e', '选项5', 'e选项', '⑤'],
  answer: ['答案', '正确答案', '参考答案', 'answer', 'key'],
  solution: ['解析', '解答', '详解', '分析', 'solution'],
  concept: ['知识点', '考点', 'tag', '知识点/考点'],
  chapter: ['教材章节', '章节', 'chapter'],
  difficulty: ['难度', 'difficulty', '难易'],
  type: ['题型', 'type', '类型'],
  score: ['分值', '分数', 'score'],
  source: ['来源', '出处', 'source'],
};

const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s　:：()（）[\]【】.。、]/g, '');

/**
 * 从表头（或前几行）认出每一列是什么。
 * @returns {{ mapping: object, headerRow: number }}
 */
export function mapColumns(rows) {
  // 在前 5 行里找"最像表头"的一行（能认出 ≥3 列）
  let best = { score: 0, row: 0, mapping: {} };
  for (let r = 0; r < Math.min(5, rows.length); r++) {
    const mapping = {};
    let score = 0;
    (rows[r] ?? []).forEach((cell, i) => {
      const key = norm(cell);
      if (!key) return;
      for (const [field, names] of Object.entries(ALIASES)) {
        if (mapping[field] != null) continue;
        if (names.some((n) => key === norm(n) || key.includes(norm(n)))) {
          mapping[field] = i;
          score++;
          break;
        }
      }
    });
    if (score > best.score) best = { score, row: r, mapping };
  }

  const mapping = best.mapping;
  // 没认出来：按"最常见的位置"兜底（题号/题干/ABCD/答案）
  if (mapping.stem == null) {
    const guess = (rows[best.row] ?? []).findIndex((c, i) => String(c ?? '').length > 12 && i !== mapping.no);
    if (guess >= 0) mapping.stem = guess;
  }
  return { mapping, headerRow: best.score >= 3 ? best.row : -1 };
}

const TYPE_MAP = {
  选择: 'choice', 单选: 'choice', 单项: 'choice',
  多选: 'multi', 多项: 'multi',
  填空: 'fill', 判断: 'judge', 解答: 'solve', 计算: 'solve', 证明: 'solve', 简答: 'solve', 材料: 'material',
};

const DIFF_MAP = { 易: 'easy', 简单: 'easy', 中: 'medium', 中等: 'medium', 难: 'hard', 困难: 'hard' };

/**
 * 二维表格 → 题目数组。
 * @param {Array<Array>} rows
 * @param {object} mapping
 * @param {{skipHeader?: number}} opts
 */
export function rowsToQuestions(rows, mapping, { skipHeader = -1 } = {}) {
  const out = [];
  const cell = (row, idx) => (idx == null ? '' : String(row[idx] ?? '').trim());

  rows.forEach((row, i) => {
    if (i <= skipHeader) return;
    const stem = cell(row, mapping.stem);
    if (!stem) return;

    const options = ['a', 'b', 'c', 'd', 'e']
      .map((k) => cell(row, mapping[k]))
      .filter(Boolean)
      .map((text, idx) => `${'ABCDE'[idx]}. ${text}`);

    const rawType = cell(row, mapping.type);
    const type = TYPE_MAP[rawType.replace(/[题\s]/g, '')] ?? (options.length >= 2 ? 'choice' : 'fill');

    out.push({
      no: cell(row, mapping.no) || String(i - Math.max(skipHeader, 0)),
      stem,
      options,
      answer: cell(row, mapping.answer),
      solution: cell(row, mapping.solution),
      type,
      difficulty: DIFF_MAP[cell(row, mapping.difficulty)] ?? 'medium',
      score: Number(cell(row, mapping.score)) || 5,
      tags: cell(row, mapping.concept).split(/[、,，;；/]/).map((x) => x.trim()).filter(Boolean),
      source: cell(row, mapping.source),
      chapter: cell(row, mapping.chapter),
    });
  });
  return out;
}

export function describe() {
  return { id: 'xlsx', implemented: true };
}
