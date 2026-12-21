import assert from 'node:assert/strict';
import { startSafePwa } from './launch-pwa-safe.mjs';

// 缺少外置数据路径时必须在启动任何子进程前失败。
await assert.rejects(
  () => startSafePwa({ env: {} }),
  (error) => error?.code === 'DATA_CONFIG_MISSING',
);
console.log('safe launcher preflight guard: PASS');
