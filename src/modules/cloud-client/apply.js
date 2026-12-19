// 把服务端 pull 的一批变更应用到本地；失败就停在该条之前，游标不能越过。
import { humanError } from '../../ui/errors.js';
export async function applyPullChanges(changes, { save, setRev, softDelete } = {}) {
  let lastOk = null;
  const failed = [];
  for (const ch of changes ?? []) {
    try {
      if (ch.op === 'delete') await softDelete(ch);
      else await save(ch);
      await setRev(ch);
      lastOk = Number(ch.seq) || lastOk;
    } catch (e) {
      failed.push({ entityId: ch.entityId, reason: humanError(e) });
      break;
    }
  }
  return { lastOk, failed };
}
