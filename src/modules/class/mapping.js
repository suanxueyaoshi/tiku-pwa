// 本地班级 ID ↔ 云端班级 ID 的持久映射。
// 两个 ID 空间不同，禁止用名称猜测或直接比较；没有可靠映射时调用方必须显式拒绝/待绑定。
import * as data from '../data/index.js';

const SETTINGS_ID = 'classIdMap';
let writeChain = Promise.resolve();

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

const clean = (v) => String(v ?? '').trim();

/** 读取映射表；始终返回可写的普通对象副本。 */
export async function readMap() {
  await data.open();
  const row = await data.get('settings', SETTINGS_ID).catch(() => null);
  return {
    cloudToLocal: { ...(row?.cloudToLocal ?? {}) },
    localToCloud: { ...(row?.localToCloud ?? {}) },
  };
}

export function toLocal(map, cloudClassId) {
  const id = clean(cloudClassId);
  return id ? (map?.cloudToLocal?.[id] ?? null) : null;
}

export function toCloud(map, localClassId) {
  const id = clean(localClassId);
  return id ? (map?.localToCloud?.[id] ?? null) : null;
}

/** 批量映射云端→本地；未建立的返回在 missing 里。 */
export function mapCloudIds(map, cloudIds = []) {
  const mapped = [];
  const missing = [];
  for (const cid of cloudIds.map(clean).filter(Boolean)) {
    const local = toLocal(map, cid);
    if (local) { if (!mapped.includes(local)) mapped.push(local); }
    else if (!missing.includes(cid)) missing.push(cid);
  }
  return { mapped, missing };
}

/** 批量映射本地→云端；未建立的返回在 missing 里。 */
export function mapLocalIds(map, localIds = []) {
  const mapped = [];
  const missing = [];
  for (const lid of localIds.map(clean).filter(Boolean)) {
    const cloud = toCloud(map, lid);
    if (cloud) { if (!mapped.includes(cloud)) mapped.push(cloud); }
    else if (!missing.includes(lid)) missing.push(lid);
  }
  return { mapped, missing };
}

async function persist(map) {
  await data.put('settings', { id: SETTINGS_ID, ...map });
}

/**
 * 建立/更新一条绑定。只有管理员或本地班级的管理教师能绑定。
 * 同一个云端班只能绑一个本地班；同一个本地班重新绑定时替换旧的云端班。
 */
export function bindClass(localClassId, cloudClassId) {
  const run = async () => {
    const local = clean(localClassId);
    const cloud = clean(cloudClassId);
    if (!local || !cloud) throw fail('E_VALIDATION', '绑定需要本地班级 ID 和云端班级 ID');
    const actor = data.getActor();
    if (!actor?.id) throw fail('E_AUTH', '请先登录再绑定班级');
    if (actor.role !== 'admin') {
      const cls = await data.get('class', local).catch(() => null);
      if (!cls || !(cls.teacherIds ?? []).includes(actor.id)) throw fail('E_FORBIDDEN', '只能绑定自己管理的班级');
    }
    const map = await readMap();
    for (const [c, l] of Object.entries(map.cloudToLocal)) if (l === local && c !== cloud) delete map.cloudToLocal[c];
    for (const [l, c] of Object.entries(map.localToCloud)) if (c === cloud && l !== local) delete map.localToCloud[l];
    map.localToCloud[local] = cloud;
    map.cloudToLocal[cloud] = local;
    await persist(map);
    return { localClassId: local, cloudClassId: cloud };
  };
  writeChain = writeChain.then(run, run);
  return writeChain;
}

export function unbindLocalClass(localClassId) {
  const run = async () => {
    const local = clean(localClassId);
    if (!local) throw fail('E_VALIDATION', '缺少本地班级 ID');
    const actor = data.getActor();
    if (!actor?.id) throw fail('E_AUTH', '请先登录');
    if (actor.role !== 'admin') {
      const cls = await data.get('class', local).catch(() => null);
      if (!cls || !(cls.teacherIds ?? []).includes(actor.id)) throw fail('E_FORBIDDEN', '只能解绑自己管理的班级');
    }
    const map = await readMap();
    const cloud = map.localToCloud[local];
    delete map.localToCloud[local];
    if (cloud) delete map.cloudToLocal[cloud];
    await persist(map);
    return { ok: true, removedCloudId: cloud ?? null };
  };
  writeChain = writeChain.then(run, run);
  return writeChain;
}

export function describe() {
  return { id: 'class-mapping', label: '班级 ID 映射', batch: 8, implemented: true };
}
