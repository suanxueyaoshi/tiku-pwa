// 守卫「有新版本了」提示：必须只在服务器版本真的更新时出现。
// 起因：本机 251 / 服务器 250 时旧逻辑（只判不相等）反复误报。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareVersionId, checkRemoteVersion } from '../src/modules/pwa/index.js';

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}
console.log('\n版本提示方向测试\n');

await test('版本号比较：能按日期时分和序号比大小', () => {
  assert.equal(compareVersionId('202612052218-251', '202612052133-250'), 1);
  assert.equal(compareVersionId('202612052133-250', '202612052218-251'), -1);
  assert.equal(compareVersionId('202612052218-251', '202612052218-251'), 0);
  assert.equal(compareVersionId('202612052218-9', '202612052218-10'), -1, '序号按数字比，不按字符串');
});

await test('格式不认识时不报更新', () => {
  assert.equal(compareVersionId('dev', '202612052218-251'), null);
  assert.equal(compareVersionId('', '202612052218-251'), null);
});

const originalFetch = globalThis.fetch;
function stubRemote(id, status = 200) {
  globalThis.fetch = async () => ({ ok: status >= 200 && status < 300, status, json: async () => ({ id }) });
}
try {
  await test('服务器比本机旧：不提示（本次 bug 的回归）', async () => {
    stubRemote('202612052133-250');
    const r = await checkRemoteVersion('202612052218-251');
    assert.equal(r.ok, true);
    assert.equal(r.outdated, false);
    assert.equal(r.ahead, true);
  });

  await test('服务器比本机新：提示', async () => {
    stubRemote('202612052300-252');
    const r = await checkRemoteVersion('202612052218-251');
    assert.equal(r.outdated, true);
    assert.equal(r.ahead, false);
  });

  await test('版本相同：不提示', async () => {
    stubRemote('202612052218-251');
    const r = await checkRemoteVersion('202612052218-251');
    assert.equal(r.outdated, false);
    assert.equal(r.ahead, false);
  });

  await test('服务器版本格式不对：不提示', async () => {
    stubRemote('unknown');
    const r = await checkRemoteVersion('202612052218-251');
    assert.equal(r.outdated, false);
    assert.equal(r.comparable, false);
  });

  await test('拉取失败：如实返回失败，不当成有更新', async () => {
    stubRemote('', 500);
    const r = await checkRemoteVersion('202612052218-251');
    assert.equal(r.ok, false);
    assert.equal(r.outdated, undefined);
  });
} finally {
  globalThis.fetch = originalFetch;
}

await test('版本已对齐时自动撤掉误报横幅（SW 真更新的横幅不动）', () => {
  const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(main, /data-update-bar\]\[data-source="version"\]/, '没有按来源撤销横幅');
  assert.match(main, /showUpdateBar\([^)]*'version'\)/, '版本提示横幅没标记来源');
});

console.log(`\n通过 ${passed} 项\n`);
