// 停止提库 PWA 的两个本地服务（5177 页面 / 8787 接口），只杀占用这两个端口的进程。
import { spawnSync } from 'node:child_process';

const ports = [5177, 8787];
const netstat = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
if (netstatusError()) process.exit(1);

function netstatusError() {
  if (netstat.error) {
    console.error('无法执行 netstat：', netstat.error.message);
    return true;
  }
  return false;
}

const pids = new Set();
for (const line of String(netstat.stdout ?? '').split(/\r?\n/)) {
  if (!/LISTENING/i.test(line)) continue;
  const m = line.match(/:(\d+)\s+\S+\s+LISTENING\s+(\d+)/i);
  if (!m) continue;
  if (ports.includes(Number(m[1]))) pids.add(m[2]);
}
if (!pids.size) {
  console.log('提库 PWA 的两个端口都没有服务在跑。');
  process.exit(0);
}
for (const pid of pids) {
  if (pid === String(process.pid)) continue;
  const r = spawnSync('taskkill', ['/PID', pid, '/F'], { encoding: 'utf8' });
  console.log(r.status === 0 ? `已停止 PID ${pid}` : `停止 PID ${pid} 失败：${r.stderr?.trim() || '未知原因'}`);
}
