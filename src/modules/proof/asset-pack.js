// 修正资产包（2026-11-22）：把「老师改过的东西」变成能带走、能给别人的文件。
// ---------------------------------------------------------------------------
// 为什么要有它：案例库、自家标定、看板原来全都只活在本机浏览器里——
// 案例库是内存现算、标定在 localStorage、草稿在 IndexedDB 且不进同步协议，
// 换设备、换老师、后来的新使用者一条都吃不到，「越用越准」通不到别人。
// 这里把它们打包成一个可校验、可合并、可导入的 JSON 资产。
//
// 铁律不动：
//   ① 资产只是参考（few-shot / 分档 / 难例候选），不自动改规则、不自动写库、不自动入库；
//   ② 版本不认识或结构不对一律拒绝，不静默兼容旧格式、不猜；
//   ③ 只带修正前后的片段 + 形态指纹，不带账号、不带整题全文、不带 KEY；
//   ④ 黄金集候选只生成文本，永远不自动写进 tools/samples（门禁由开发者过）。
// ---------------------------------------------------------------------------
import { RULES_VERSION } from '../parser/thresholds.js';
import { buildCaseLibrary, CASE_MIN_COUNT } from './case-library.js';
import { hardCasePool } from './feedback.js';
import { DEFAULT_CALIBRATION } from '../importer/rules.js';

export const ASSET_SCHEMA = 'tiku.correction-asset/v1';
export const ASSET_MAX_GROUPS = 200;
export const ASSET_MAX_CASES = 600;
export const ASSET_MAX_HARD_CASES = 200;

const str = (v, n = 200) => String(v ?? '').slice(0, n);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const looseKey = (fp) => String(fp ?? '').split('|').slice(0, 2).join('|');

function cleanCase(c = {}) {
  return {
    id: str(c.id, 80),
    fingerprint: str(c.fingerprint, 120),
    field: str(c.field, 20),
    before: str(c.before, 200),
    after: str(c.after, 200),
    pairs: (Array.isArray(c.pairs) ? c.pairs : []).slice(0, 6)
      .map((p) => ({ before: str(p?.before, 160), after: str(p?.after, 160) })),
    reason: str(c.reason, 40),
    rulesVersion: str(c.rulesVersion, 40),
    aiModel: str(c.aiModel, 60),
    at: num(c.at, 0),
  };
}

function cleanHardCase(c = {}) {
  return {
    id: str(c.id, 80),
    no: str(c.no, 20),
    stem: str(c.stem, 120),
    reason: str(c.reason, 40),
    reasonText: str(c.reasonText, 120),
    note: str(c.note, 200),
    sourceFile: str(c.sourceFile, 200),
    ruleVersion: str(c.ruleVersion, 40),
    changeCount: num(c.changeCount, 0),
    at: num(c.at, 0),
  };
}

export function cleanCalibration(c = {}) {
  const mid = Math.max(60, Math.min(80, num(c?.mid, DEFAULT_CALIBRATION.mid)));
  const high = Math.max(mid + 8, Math.min(95, num(c?.high, DEFAULT_CALIBRATION.high)));
  return { mid, high, samples: Math.max(0, num(c?.samples, 0)), updatedAt: Math.max(0, num(c?.updatedAt, 0)) };
}

/** 把多个案例库合成一个：按形态合并、按「指纹+字段+前后」去重、条数封顶。 */
export function mergeLibraries(...libs) {
  const byFp = new Map();
  const seen = new Set();
  let count = 0;
  for (const lib of libs) {
    for (const g of (Array.isArray(lib?.groups) ? lib.groups : [])) {
      if (!g || typeof g.fingerprint !== 'string' || !Array.isArray(g.cases)) continue;
      const fp = str(g.fingerprint, 120);
      if (!byFp.has(fp)) byFp.set(fp, { fingerprint: fp, looseKey: looseKey(fp), cases: [] });
      const bucket = byFp.get(fp);
      for (const raw of g.cases) {
        if (count >= ASSET_MAX_CASES) break;
        const c = cleanCase(raw);
        const key = [c.fingerprint, c.field, c.before, c.after].join('|');
        if (seen.has(key)) continue;
        seen.add(key);
        bucket.cases.push(c);
        count += 1;
      }
    }
  }
  const groups = [...byFp.values()]
    .filter((g) => g.cases.length)
    .map((g) => ({
      ...g,
      count: g.cases.length,
      updatedAt: Math.max(0, ...g.cases.map((c) => c.at)),
      cases: g.cases.sort((a, b) => b.at - a.at).slice(0, ASSET_MAX_CASES),
    }))
    .sort((a, b) => b.count - a.count || b.updatedAt - a.updatedAt)
    .slice(0, ASSET_MAX_GROUPS);
  return { version: 1, rulesVersion: RULES_VERSION, total: groups.reduce((n, g) => n + g.count, 0), groups };
}

/** 标定合并：样本多的赢，一样多取时间新的。绝不拿别人一小撮样本盖掉自己的大量样本。 */
export function mergeCalibration(a = {}, b = {}) {
  const A = cleanCalibration(a);
  const B = cleanCalibration(b);
  if (B.samples > A.samples || (B.samples === A.samples && B.updatedAt > A.updatedAt)) return B;
  return A;
}

/** 难例合并：同源同题同原因只留一条（取较新的）。 */
export function mergeHardCases(...lists) {
  const byKey = new Map();
  for (const list of lists) {
    for (const raw of (Array.isArray(list) ? list : [])) {
      const c = cleanHardCase(raw);
      const key = [c.sourceFile, c.no, c.reason].join('|');
      const old = byKey.get(key);
      if (!old || c.at > old.at) byKey.set(key, c);
    }
  }
  return [...byKey.values()].sort((a, b) => b.at - a.at).slice(0, ASSET_MAX_HARD_CASES);
}

/** 打包：从本机草稿 + 已入库题 + 当前标定，生成一份可导出的资产。 */
export function buildAssetPack({ drafts = [], calibration = null, origin = '' } = {}) {
  const rows = Array.isArray(drafts) ? drafts : [];
  return {
    schema: ASSET_SCHEMA,
    createdAt: Date.now(),
    rulesVersion: RULES_VERSION,
    generator: str(origin, 40) || 'tiku-pwa',
    library: mergeLibraries(buildCaseLibrary(rows)),
    calibration: cleanCalibration(calibration ?? DEFAULT_CALIBRATION),
    hardCases: hardCasePool(rows, { limit: ASSET_MAX_HARD_CASES }).map(cleanHardCase),
  };
}

/** 校验：版本不认识、结构不对、超限一律拒绝。返回清洗过的包，绝不静默兼容。 */
export function validateAssetPack(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: '不是 JSON 对象' };
  if (raw.schema !== ASSET_SCHEMA) {
    return { ok: false, reason: `资产包版本不认识（${str(raw.schema, 40) || '空'}），只接受 ${ASSET_SCHEMA}` };
  }
  const groups = raw?.library?.groups;
  if (!Array.isArray(groups)) return { ok: false, reason: '缺少案例库 groups' };
  if (groups.length > ASSET_MAX_GROUPS) return { ok: false, reason: `形态数超上限 ${ASSET_MAX_GROUPS}，拒绝导入` };
  let count = 0;
  for (const g of groups) {
    if (!g || typeof g.fingerprint !== 'string' || !Array.isArray(g.cases)) return { ok: false, reason: '案例库结构不对' };
    count += g.cases.length;
  }
  if (count > ASSET_MAX_CASES) return { ok: false, reason: `案例数超上限 ${ASSET_MAX_CASES}，拒绝导入` };
  const pack = {
    schema: ASSET_SCHEMA,
    createdAt: num(raw.createdAt, Date.now()),
    rulesVersion: str(raw.rulesVersion, 40),
    generator: str(raw.generator, 40),
    library: mergeLibraries(raw.library),
    calibration: cleanCalibration(raw.calibration),
    hardCases: mergeHardCases(raw.hardCases),
  };
  return { ok: true, pack, reason: '' };
}

/** 合并两份资产（已导入的 + 新导入/本机新造的）。 */
export function mergeAssetPacks(current, incoming) {
  if (!current) return incoming;
  return {
    ...incoming,
    createdAt: Math.max(num(current.createdAt), num(incoming.createdAt)),
    library: mergeLibraries(current.library, incoming.library),
    calibration: mergeCalibration(current.calibration, incoming.calibration),
    hardCases: mergeHardCases(current.hardCases, incoming.hardCases),
  };
}

/** 一句话给界面显示。 */
export function assetPackSummary(pack = {}) {
  const groups = Array.isArray(pack?.library?.groups) ? pack.library.groups : [];
  const ready = groups.filter((g) => g.count >= CASE_MIN_COUNT).length;
  const hard = Array.isArray(pack?.hardCases) ? pack.hardCases.length : 0;
  return `案例 ${pack?.library?.total ?? 0} 条 / ${groups.length} 个形态（${ready} 个已就绪）· 标定样本 ${cleanCalibration(pack?.calibration).samples} 条 · 难例 ${hard} 条`;
}

/**
 * 黄金集候选：只生成文本，绝不写 tools/samples。
 * 开发者拿去人工审核 + 录成 expect.json + 过 corpus 门禁后才能发布给所有人。
 * 这条边界就是「只提示、不自动套用」铁律在跨用户场景的延伸。
 */
export function toGoldenCandidates(pack = {}) {
  const items = (Array.isArray(pack?.hardCases) ? pack.hardCases : []).map((c) => ({
    sourceFile: c.sourceFile,
    no: c.no,
    reason: c.reason,
    reasonText: c.reasonText,
    rulesVersion: c.ruleVersion,
    stemPreview: c.stem,
    at: c.at,
    suggestion: '人工核对原卷后，补 expect.json 并加入 manifest；未审核前不得进门禁',
  }));
  return JSON.stringify({
    note: '这是候选清单，不是黄金集。只供开发者人工审核；不会自动写入 tools/samples，也不会改变任何解析规则。',
    schema: 'tiku.golden-candidates/v1',
    rulesVersion: pack?.rulesVersion ?? RULES_VERSION,
    generatedAt: Date.now(),
    items,
  }, null, 2);
}
