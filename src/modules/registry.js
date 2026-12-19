// 模块注册表：新增一间房，只改这一个数组
export const MODULE_IDS = [
  // 批 1 · 地基与身份
  'data', 'cloud', 'auth', 'account', 'class', 'render', 'shell',
  // 批 2 · 出题闭环
  'importer', 'parser', 'ocr', 'proof', 'bank', 'compose', 'migrate',
  // 批 3 · 多设备同步
  'sync',
  // 批 4 · 教学与互动
  'paper', 'lecture', 'textbook', 'board', 'share',
  // 批 5 · 学生侧
  'practice', 'student',
  // 批 6 · 收尾
  'pwa', 'assistant',
  // 批 7–8 · 二期
  'concept', 'drill', 'assignment', 'analytics',
  // 批 9 · 大题库检索（docs/检索方案.md）
  'search',
];

/**
 * 动态加载全部模块。返回：{ ok: [meta...], failed: [{id, error}...] }
 * 启动自检只验证“每个模块都能被加载”，不做业务。
 */
export async function loadAll() {
  const ok = [];
  const failed = [];
  for (const id of MODULE_IDS) {
    try {
      const mod = await import(`./${id}/index.js`);
      const meta = typeof mod.describe === 'function' ? mod.describe() : {};
      ok.push({ id, label: mod.label ?? id, batch: mod.batch ?? 0, implemented: Boolean(meta.implemented) });
    } catch (err) {
      failed.push({ id, error: err.message });
    }
  }
  return { ok, failed };
}
