// 用 PGlite（PostgreSQL WASM）跑同一套 3 客户端 smoke
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'tiku-pglite-'));
const child = spawn(process.execPath, [join(import.meta.dirname, 'test-smoke.mjs')], {
  cwd: join(import.meta.dirname, '..'),
  env: { ...process.env, STORE: 'pglite', PGLITE_DIR: dir },
  stdio: 'inherit',
});
const code = await new Promise((resolve) => child.on('exit', resolve));
await new Promise((r) => setTimeout(r, 200));
try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 句柄可能稍后释放 */ }
if (code !== 0) process.exitCode = code;
else console.log(JSON.stringify({ ok: true, mode: 'pglite' }));
