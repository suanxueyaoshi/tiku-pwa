// 一键跑完云同步测试：schema + 3 客户端 + 300MB 文件
import { spawnSync } from 'node:child_process';

const steps = [
  ['schema', 'test-schema.mjs'],
  ['3-clients', 'test-smoke.mjs'],
  ['file-upload-security', 'test-file-upload-security.mjs'],
  ['300mb', 'test-file-300mb.mjs'],
  ['ai-proxy', 'test-ai-proxy.mjs'],
  ['ai-image-proxy-security', 'test-ai-image-proxy.mjs'],
  ['pg-export', 'scripts/export-pg.mjs'],
  ['security', 'test-security.mjs'],
  ['admin-bootstrap-race', 'test-admin-bootstrap-race.mjs'],
  ['backup-restore', 'test-backup-restore.mjs'],
  ['roster-removal', 'test-roster-removal.mjs'],
  ['pull-membership', 'test-pull-membership.mjs'],
  ['sync', 'test-sync.mjs'],
  ['assignment-sync', 'test-sync-assignment.mjs'],
  ['multiclass-sync', 'test-sync-multiclass.mjs'],
  ['class-immutable', 'test-class-immutable.mjs'],
  ['class-replace', 'test-sync-class-replace.mjs'],
  ['pglite', 'test-pglite.mjs'],
];
let failed = 0;
for (const [name, file] of steps) {
  console.log(`\n=== ${name} ===`);
  const r = spawnSync(process.execPath, [file], { stdio: 'inherit', cwd: process.cwd() });
  if (r.status !== 0) { failed++; console.error(`FAILED: ${name}`); }
}
console.log(`\n${failed ? 'FAILED' : 'ALL PASSED'} (${steps.length} 项)`);
process.exitCode = failed ? 1 : 0;
