// 版本号规范：YYYYMMDDHHmm-第几版，例如 202611201843-36。
import { readFile, writeFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const file = join(ROOT, 'src', 'build-info.js');
const old = await readFile(file, 'utf8').catch(() => '');
const oldId = old.match(/id:\s*'([^']+)'/)?.[1] ?? '';
const note = old.match(/note:\s*'([^']*)'/)?.[1] ?? '界面与交互迭代';
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const nowStamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}`;
const prevStamp = /^\d{12}-/.test(oldId) ? oldId.slice(0, 12) : '';
// 本机时钟回拨时也不能让版本号变小，否则客户端按时间戳比较会永远不提示更新
const stamp = prevStamp && nowStamp < prevStamp ? prevStamp : nowStamp;
// 并发防降级：不能只看工作区当前 id；git 历史里可能已有更高的版本号。
let historyMax = 0;
try {
  const commits = execFileSync('git', ['log', '-n', '200', '--format=%H', '--', 'src/build-info.js'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  for (const hash of commits) {
    const src = execFileSync('git', ['show', `${hash}:src/build-info.js`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const hid = src.match(/id:\s*'([^']+)'/)?.[1] ?? '';
    const n = Number(hid.match(/-(\d+)$/)?.[1] || 0);
    if (n > historyMax) historyMax = n;
  }
} catch { /* 非 git 环境/浅克隆：退回当前文件 */ }
const prev = oldId.match(/-(\d+)$/);
const seq = Math.max(prev ? Number(prev[1]) + 1 : 1, historyMax + 1);
const id = `${stamp}-${seq}`;
const at = `${now.getFullYear()}.${pad(now.getMonth() + 1)}.${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
await writeFile(file, `// 版本号规范：YYYYMMDDHHmm-第几版，例如 202611201843-36。
export const BUILD = {
  id: '${id}',
  at: '${at}',
  note: '${note.replaceAll("'", "")}',
};
`, 'utf8');
console.log(`版本号 = ${id}`);
// 递增后立刻把号同步到所有载体（sw / index / version.json / status.json / dist），
// 否则「本机新、服务器旧」会让 PWA 反复误报有新版本。
const synced = spawnSync(process.execPath, [join(ROOT, 'tools', 'sync-version.mjs')], { stdio: 'inherit' });
if (synced.status !== 0) {
  console.error('❌ 版本载体同步失败，请手动执行 node tools/sync-version.mjs');
  process.exitCode = 1;
}
