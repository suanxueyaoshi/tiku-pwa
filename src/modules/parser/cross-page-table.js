// 跨页表格拼接（PDF）
// ---------------------------------------------------------------------------
// 一张表跨页时，pdf.js 每页各认出一张独立的表：上一页表在页底、下一页表在页顶，
// 列数相同、列边界几乎重合。不拼的话 Wide 会被切成两张残表，相关题整题错——
// 而且表面看像两张正常表，人工不容易发现。
//
// 设计取舍：
//   · 只认「上一页最后一张 + 下一页第一张」且列边界对齐的，宁可不拼不认错；
//   · 不重排 tableList 索引：把续表的行并进主表，续表条目留空 rows + mergedInto，
//     [[TBL:n]] 占位符索引保持不变，避免动整条文本链的映射；
//   · 重复表头：下一页首行和上一页首行一致（归一化后）才删，不靠猜；
//   · 纯函数，浏览器和 Node 都能直接 import。
import { THRESHOLDS } from './thresholds.js';

const T = THRESHOLDS.table;

const normCell = (s) => String(s ?? '').replace(/\s+/g, '').trim();

/** 两张表的列边界是否对齐（列数相同 + 每列 x 差都在 colTol 内） */
export function columnsAligned(a = [], b = []) {
  if (a.length < T.minLines || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) return false;
    if (Math.abs(a[i] - b[i]) > T.colTol) return false;
  }
  return true;
}

/** 下一页首行是不是上一页首行的重复表头（整行每格都相同才算） */
export function isRepeatedHeader(mainRows = [], contRows = []) {
  const head = mainRows[0];
  const first = contRows[0];
  if (!head || !first || head.length !== first.length) return false;
  return head.every((c, i) => normCell(c) === normCell(first[i]) && normCell(c) !== '');
}

/**
 * 判断一张表是不是「页顶续表」：它所在页的页顶、且紧接在上一张表之后。
 * 用 pageIndex + rowCount 位置关系判断，实际调用方保证传入的是每页第一张表。
 * @param {object} table 表条目，带 xs / rows / box.y（页内 y）
 * @param {number} pageHeight 页高
 */
export function isPageTopTable(table, pageHeight) {
  if (!table || !Array.isArray(table.rows) || !table.rows.length) return false;
  const y = Number(table.box?.y);
  return Number.isFinite(pageHeight) && Number.isFinite(y) && y <= pageHeight * 0.25;
}

/** 上一张表是不是「页底表」 */
export function isPageBottomTable(table, pageHeight) {
  if (!table || !Array.isArray(table.rows) || !table.rows.length) return false;
  const bottom = Number(table.box?.y) + Number(table.box?.h ?? 0);
  return Number.isFinite(pageHeight) && Number.isFinite(bottom) && bottom >= pageHeight * 0.7;
}

/**
 * 把一页中的跨页续表拼进上一页主表。返回是否拼过（原地修改 tables）。
 * @param {Array}  tables      全部页按顺序 append 的表条目（每个带 { xs, rows, spans, box }）
 * @param {Array<number>} pageHeights 每张表所在页的页高，和 tables 一一对应
 * @returns {{merged:number, pairs:Array<{main:number, cont:number, droppedHeader:boolean}>}}
 */
export function mergeCrossPageTables(tables = [], pageHeights = []) {
  const list = Array.isArray(tables) ? tables : [];
  const pairs = [];
  // 从后往前扫：相邻两张表若分属相邻页、主表贴页底、续表贴页顶、列对齐 → 拼。
  // 倒序保证一次拼接不会影响前面还没处理的下标。
  for (let i = list.length - 1; i >= 1; i -= 1) {
    const cont = list[i];
    const main = list[i - 1];
    if (cont?.mergedInto != null || main?.mergedInto != null) continue;
    const hMain = pageHeights[i - 1];
    const hCont = pageHeights[i];
    if (!Number.isFinite(hMain) || !Number.isFinite(hCont) || hMain !== hCont) continue;
    if (!isPageBottomTable(main, hMain) || !isPageTopTable(cont, hCont)) continue;
    if (!columnsAligned(main.xs ?? [], cont.xs ?? [])) continue;
    const droppedHeader = isRepeatedHeader(main.rows, cont.rows);
    const extra = droppedHeader ? cont.rows.slice(1) : cont.rows;
    if (!extra.length) continue;
    main.rows = [...main.rows, ...extra];
    // spans 也跟着拼（续表从主表最后一行之后接着编号）；索引不变，只是 rows 变长
    const mainLen = main.rows.length - extra.length;
    const extraSpans = droppedHeader ? (cont.spans ?? []).slice(1) : (cont.spans ?? []);
    if ((cont.spans ?? []).length && Array.isArray(main.spans)) {
      main.spans = [...main.spans, ...extraSpans];
    }
    // 续表留空壳：[[TBL:i]] 占位符还在原位（不会指向不存在的表），但内容已经并进主表
    cont.rows = [];
    cont.spans = [];
    cont.mergedInto = i - 1;
    pairs.push({ main: i - 1, cont: i, droppedHeader, mergedAtRow: mainLen });
  }
  return { merged: pairs.length, pairs: pairs.reverse() };
}
