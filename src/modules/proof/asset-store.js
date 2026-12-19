// 修正资产的落地读写。纯逻辑在 asset-pack.js，这里只管 IndexedDB + localStorage。
// ---------------------------------------------------------------------------
// 存 settings 表（系统表，登录即可读写），所以资产跟着这台设备的浏览器走；
// 跨设备 / 跨老师靠「导出 JSON → 传文件 → 导入」，不依赖服务端、不需要运维。
//
// 关键：案例库的来源从「只读 draft」扩成三路——
//   ① 本机草稿（含未确认修正）② 已入库题（change_log 跟着题走、能随同步过来）
//   ③ 导入的资产包。
// 这样「前面的老师改过什么」才真的会出现在后来者的 AI 认公式参考里。
// ---------------------------------------------------------------------------
import * as data from '../data/index.js';
import { loadCalibration, saveCalibration } from '../importer/rules.js';
import { buildCaseLibrary } from './case-library.js';
import {
  buildAssetPack, validateAssetPack, mergeAssetPacks, mergeCalibration,
  mergeLibraries, toGoldenCandidates, assetPackSummary,
} from './asset-pack.js';

export const ASSET_KEY = 'correctionAsset';

/** 读当前生效的资产。坏数据当没有，绝不让它挡住校对主流程。 */
export async function loadAsset() {
  try {
    const row = await data.get('settings', ASSET_KEY);
    if (!row?.pack) return null;
    const v = validateAssetPack(row.pack);
    return v.ok ? v.pack : null;
  } catch { return null; }
}

export async function saveAsset(pack) {
  const v = validateAssetPack(pack);
  if (!v.ok) throw new Error(v.reason);
  await data.put('settings', { id: ASSET_KEY, pack: v.pack });
  return v.pack;
}

/** 本机可见的修正来源：草稿（含未确认）+ 已入库题（change_log 跟着题走）。 */
export async function loadLocalRows() {
  const [drafts, questions] = await Promise.all([
    data.list('draft', { limit: 500 }).catch(() => ({ rows: [] })),
    data.list('question', { limit: 500 }).catch(() => ({ rows: [] })),
  ]);
  return [...(drafts.rows ?? []), ...(questions.rows ?? [])];
}

/** AI 认公式时用的案例库：本机草稿 + 已入库题 + 导入资产，三路合并去重。 */
export async function libraryWithAsset() {
  const asset = await loadAsset();
  return mergeLibraries(buildCaseLibrary(await loadLocalRows()), asset?.library ?? null);
}

/** 导出当前这台机器上攒下的全部修正资产（含之前导入过的），合并成一份。 */
export async function exportCurrentAsset({ origin = '' } = {}) {
  const local = buildAssetPack({ drafts: await loadLocalRows(), calibration: loadCalibration(), origin });
  const imported = await loadAsset();
  return mergeAssetPacks(imported, local);
}

/** 导入一份资产：校验 → 合并 → 落盘 → 标定取样本更多的那份。 */
export async function importAssetPack(raw) {
  const v = validateAssetPack(raw);
  if (!v.ok) return { ok: false, reason: v.reason };
  const merged = mergeAssetPacks(await loadAsset(), v.pack);
  await saveAsset(merged);
  saveCalibration(mergeCalibration(loadCalibration(), v.pack.calibration));
  return { ok: true, pack: merged };
}

export { toGoldenCandidates, assetPackSummary };
