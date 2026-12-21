import assert from 'node:assert/strict';
import { startSafePwa } from './launch-pwa-safe.mjs';

// 缺少外置数据路径时必须在启动任何子进程前失败。
await assert.rejects(
  () => startSafePwa({ env: {} }),
  (error) => error?.code === 'DATA_CONFIG_MISSING',
);
console.log('safe launcher preflight guard: PASS');

await assert.rejects(
  () => startSafePwa({ env: { API_PORT: 'not-a-port', DATA_DIR: '/missing', STATE_FILE: '/missing/state.json', DB_FILE: '/missing/state.db' } }),
  /API 端口无效/,
);
await assert.rejects(
  () => startSafePwa({ env: { API_PORT: '8787', WEB_PORT: '8787', DATA_DIR: '/missing', STATE_FILE: '/missing/state.json', DB_FILE: '/missing/state.db' } }),
  /不能使用同一个端口/,
);
console.log('safe launcher invalid port guards: PASS');
