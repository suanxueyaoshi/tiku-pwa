// 旧 ai-setup.json 明文 → AES-256-GCM 密文迁移；启动后不能留明文。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from './lib/harness.mjs';

const KEY = '33'.repeat(32);

await test('旧 ai-setup.json 明文启动时自动迁移成密文，服务正常起', async () => {
  const port = 19250 + Math.floor(Math.random() * 30);
  const dir = mkdtempSync(join(tmpdir(), 'tiku-key-migration-'));
  const setupFile = join(dir, 'ai-setup.json');
  writeFileSync(setupFile, JSON.stringify({
    'u-legacy': { apiKey: 'legacy.secret.123', secondaryApiKey: 'second.secret.456', chatModelId: 'glm-4-flash', ocrModelId: 'glm-ocr' },
  }), 'utf8');

  const child = spawn(process.execPath, ['server/src/app.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env, PORT: String(port), STATE_FILE: join(dir, 'state.json'), DATA_DIR: dir,
      NODE_ENV: 'production', CORS_ORIGIN: 'http://127.0.0.1:5177', AI_SETUP_KEK: KEY,
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      try { if ((await fetch(base + '/health')).ok) up = true; } catch { /* 等 */ }
      await sleep(150);
    }
    assert.ok(up, '服务端没起来（可能迁移时抛错）');
    const raw = readFileSync(setupFile, 'utf8');
    assert.ok(!raw.includes('legacy.secret.123'));
    assert.ok(!raw.includes('second.secret.456'));
    assert.ok(raw.includes('enc:v1:'));
  } finally {
    child.kill();
    await sleep(300);
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* Windows 文件锁 */ }
  }
});
