// 合成样本清单接入测试分层的完整性校验。
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
const manifest = JSON.parse(readFileSync('tools/fixtures/synthetic/manifest.json', 'utf8'));
assert.equal(manifest.version, 1);
assert.ok(Array.isArray(manifest.cases) && manifest.cases.length >= 5);
const seen = new Set();
for (const item of manifest.cases) {
  assert.equal(item.synthetic, true, `${item.id} 必须明确标记为合成`);
  assert.ok(item.id && !seen.has(item.id), `案例 ID 缺失或重复：${item.id}`);
  seen.add(item.id);
  assert.match(item.test, /^test-[a-z0-9-]+\.mjs$/);
  assert.ok(existsSync(`tools/${item.test}`), `测试脚本不存在：${item.test}`);
  if (item.fixture) {
    assert.ok(item.fixture.startsWith('tools/fixtures/synthetic/'), `${item.id} 只能引用合成夹具目录`);
    assert.ok(existsSync(item.fixture), `合成夹具不存在：${item.fixture}`);
  }
  assert.ok(item.scenario && !/D:\\\\|C:\\\\|真实试卷|学生姓名|密码|密钥/.test(item.scenario));
}
console.log(`合成回归清单：${manifest.cases.length} 个案例均已接入现有测试脚本`);
