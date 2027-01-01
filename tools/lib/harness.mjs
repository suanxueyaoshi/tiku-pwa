// 测试公共基座：统一 runner + 内存库初始化，替代每个脚本各抄一份。
// 用法：
//   import assert from 'node:assert/strict';
//   import * as data from '../src/modules/data/index.js';
//   import { test, openFresh } from './lib/harness.mjs';
//   await openFresh();
//   await test('用例名', async () => { ... });
import { createMemoryAdapter } from '../../src/modules/data/adapters/memory.js';
import * as data from '../../src/modules/data/index.js';
import * as auth from '../../src/modules/auth/index.js';
import * as proof from '../../src/modules/proof/index.js';
import { seedDemo } from '../fixtures-demo.mjs';

export { data, auth };

let passed = 0;
let failed = 0;

/** 跑一个用例：失败不中断，最后统一由 process.exitCode 反映 */
export async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${e?.message ?? e}`);
    process.exitCode = 1;
  }
}

/**
 * 起一个干净的内存库。
 * seed: 是否灌演示数据（默认 true）；login: 可传 { account, password } 直接登录老师。
 */
export async function openFresh({ seed = true, login = null } = {}) {
  await data.open({ adapter: createMemoryAdapter() });
  if (seed) await seedDemo(auth);
  if (login) await auth.loginTeacher(login);
  return data;
}

/** 可选：脚本末尾打印一行汇总，方便肉眼核对 */
export function summary() {
  console.log(`\n共 ${passed + failed} 项：通过 ${passed}，失败 ${failed}`);
}

/**
 * 测试用：模拟老师看到 E_APPROVAL_CONFIRM 风险提示后点“仍要入库”。
 * 第一次调用保留真实闸门；确认回执原样带 fingerprint，不伪造、不自动确认。
 */
export async function approveWithTeacherConfirm(id, patch = {}, opts = {}) {
  try {
    return await proof.approve(id, patch, opts);
  } catch (e) {
    if (e.code !== 'E_APPROVAL_CONFIRM') throw e;
    return proof.approve(id, patch, {
      ...opts,
      approval: { ...(e.approval ?? {}), confirmed: true, forced: false, reason: '' },
    });
  }
}

// 供脚本末尾 `console.log(\`通过 ${passed} 项\`)` 沿用旧写法（ESM live binding）
export { passed };
