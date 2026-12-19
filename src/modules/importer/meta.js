// 导入/校对时的轻量元数据推断：年级、来源、章节、真题三标签
// 只做“文字里明确写了”的高置信度匹配，不猜太狠。
import { REGIONS } from '../bank/exam-meta.js';

const GRADES = ['初一', '初二', '初三', '高一', '高二', '高三', '中职一', '中职二', '中职三'];

export function inferGrade(text) {
  const s = String(text ?? '');
  for (const g of GRADES) if (s.includes(g)) return g;
  // 常见写法：高一上 / 高三一轮
  const m = s.match(/(初[一二三]|高[一二三]|中职[一二三])/);
  return m ? m[1] : '';
}

export function inferSource(text) {
  const s = String(text ?? '');
  // (2025·全国Ⅱ卷) / 2024 北京卷 / 2023年全国甲卷
  const m = s.match(/(20\d{2})\s*[·•.\-]?\s*([\u4e00-\u9fa5]{2,18}?(?:卷|模拟|质检|调研|诊断|期末|期中|联考|适应性))/);
  if (m) return `${m[1]}·${m[2]}`;
  // 没有年份时只认很强的来源词
  const m2 = s.match(/(全国[ⅠⅡⅢ甲乙丙]?卷|北京卷|上海卷|天津卷|浙江卷|新课标[ⅠⅡ]?卷)/);
  return m2 ? m2[1] : '';
}

export function inferChapter(text, chapters = []) {
  const s = String(text ?? '');
  let best = null;
  for (const c of chapters) {
    for (const name of [c.section, c.chapter]) {
      const n = String(name ?? '').trim();
      if (n.length < 2) continue;
      if (!s.includes(n)) continue;
      if (!best || n.length > best.name.length) best = { c, name: n };
    }
  }
  if (!best) return { chapterId: '', chapterPath: '' };
  return { chapterId: best.c.id ?? '', chapterPath: best.c.path ?? '' };
}

/**
 * 真题三标签推断（阶段 1：OCR 铺真题）。只在卷首文字明确写了才打，绝不猜。
 * 老师在校对页可改；打错一个标签不会自动入库（逐题确认铁律仍在）。
 * @returns {{year:string, examType:string, region:string}}
 */
export function inferExamMeta(text) {
  const s = String(text ?? '');
  // 年份：明确的「2024年 / 2024 年山东…」，或「2024·全国卷」卷名写法
  const ym = s.match(/(20\d{2})\s*年|(20\d{2})\s*[·•]/);
  const year = (ym?.[1] || ym?.[2] || '');
  // 考试类型：必须真写了「高考 / 普通高校招生考试 / 招生（春季）考试」这类强词，
  // 「春季训练」「模拟卷」不算，避免给模拟题打上真题标签。
  let examType = '';
  if (/(春季高考|春季招生|春季考试|招生（春季）|普通高校招生（春季）|高职(单招|分类考试))/.test(s)) examType = 'spring';
  else if (/(夏季高考|普通高校招生|全国统一高考|夏季招生)/.test(s)) examType = 'summer';
  // 地区：只用真源白名单匹配。带「XX卷」的是命题地区，优先于「全国卷」里的"全国"。
  // 例：「全国统一考试（北京卷）」应取北京，不是全国。
  const withJuan = REGIONS.filter((r) => r && new RegExp(`${r}\\s*卷`).test(s));
  const pool = withJuan.length ? withJuan : REGIONS;
  let region = '';
  for (const r of pool) {
    if (r && s.includes(r) && r.length > region.length) region = r;
  }
  return { year, examType, region };
}

export function inferAll(text, chapters = []) {
  const grade = inferGrade(text);
  const source = inferSource(text);
  const ch = inferChapter(text, chapters);
  const exam = inferExamMeta(text);
  return { grade, source, ...ch, ...exam };
}
