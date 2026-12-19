// 真题元数据三标签（2026-11-17）：年份 / 考试类型 / 地区。
// 单一真源：编辑器、校对页、筛选下拉、展示角标都从这里取值域，避免多处硬编码漂移。

/** 考试类型：值 → 中文。空串表示"没标"，不进下拉的必填。 */
export const EXAM_TYPES = [
  ['', '（未标）'],
  ['spring', '春季高考'],
  ['summer', '夏季高考'],
];
export const EXAM_TYPE_LABEL = { spring: '春季高考', summer: '夏季高考' };

export function examTypeLabel(v = '') {
  return EXAM_TYPE_LABEL[v] || String(v || '');
}

/** 年份下拉：当前年前后 12 年（够覆盖近五年真题，留余量）。 */
export function yearOptions(selected = '') {
  const now = new Date().getFullYear();
  const years = [];
  for (let y = now + 1; y >= now - 12; y -= 1) years.push(String(y));
  if (selected && !years.includes(String(selected))) years.unshift(String(selected));
  return years;
}

/** 常见地区（可手填其它）。这里的地区指命题/适用地区，不是题的来源平台。 */
export const REGIONS = ['', '全国', '山东', '北京', '上海', '天津', '浙江', '江苏', '广东', '湖南', '湖北', '河北', '福建', '辽宁', '重庆', '四川', '陕西', '河南', '安徽', '江西'];
