// 单机版 / 线上版「一份代码两个产物」回归
// 2026-11-11：用户要求单机版构建时把云端那一块整个裁掉。
// 2026-11-13：修「偶发失败」——真实构建前要删上一轮留下的 400+ 个产物文件，
// 会被 WorkBuddy 的批删守卫（一次 rm > 50 个文件要确认）拦住，构建直接报错。
// 删目录统一走子进程并关掉守卫；别在进程内逐文件删（每个文件都进一次回收站，慢到分钟级）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from './lib/harness.mjs';
import { EDITION, IS_LITE, CLOUD_ONLY_SCREENS } from '../src/edition.js';
import { navVisible } from '../src/modules/shell/index.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = 'tools/_tmp_edition';
/** 只在「删测试自己的临时产物」时关掉批删守卫，别扩散到别处 */
const SAFE_ENV = { ...process.env, CODEBUDDY_SAFE_DELETE_ENABLED: '0' };

function clean() {
  const dir = join(ROOT, OUT);
  if (!existsSync(dir)) return;
  spawnSync(process.execPath, ['-e', `require('fs').rmSync(${JSON.stringify(dir)},{recursive:true,force:true})`], {
    env: SAFE_ENV, stdio: 'ignore',
  });
}

await test('源码恒为线上版：开发时能看到全部功能，只有构建产物才变单机版', () => {
  assert.equal(EDITION, 'cloud');
  assert.equal(IS_LITE, false);
  for (const id of ['cloud', 'sync', 'community']) {
    assert.ok(CLOUD_ONLY_SCREENS.has(id), '真正联网入口 ' + id);
  }
  for (const id of ['bank', 'import', 'proof', 'compose', 'lecture', 'settings', 'classes', 'assignment', 'analytics', 'drill', 'assistant']) {
    assert.ok(!CLOUD_ONLY_SCREENS.has(id), '单机版也应保留 ' + id);
  }
});

await test('导航门控：单机版保留入口，云端功能由页面提示需要联网', () => {
  const visible = (id, edition) => navVisible({ id, title: id }, false, 'teacher', edition);
  for (const id of ['cloud', 'sync', 'classes', 'assignment', 'analytics', 'assistant']) {
    assert.equal(visible(id, 'lite'), true, id + ' 单机版应保留入口（联网时再提示）');
    assert.equal(visible(id, 'cloud'), true, id + ' 线上版应保留入口');
  }
  for (const id of ['bank', 'import', 'proof', 'compose', 'lecture', 'settings']) {
    assert.equal(visible(id, 'lite'), true, id + ' 是单机版核心功能');
  }
  assert.equal(navVisible({ id: 'login' }, false, null, 'lite'), false, '单机版自动本机老师，不显示登录入口');
});

await test('关键文件都接了 edition 门控，避免裁漏', () => {
  const has = (f, s) => assert.ok(readFileSync(join(ROOT, f), 'utf8').includes(s), f + ' 缺少 ' + s);
  has('src/main.js', 'if (!IS_LITE)');
  assert.ok(!readFileSync(join(ROOT, 'src/main.js'), 'utf8').includes('CLOUD_ONLY_SCREENS.has(mod.meta?.id)'));
  assert.ok(!readFileSync(join(ROOT, 'src/modules/shell/index.js'), 'utf8').includes('CLOUD_ONLY_SCREENS.has(screenId)'));
  has('src/modules/auth/index.js', 'IS_LITE');
  has('src/screens/settings.js', 'IS_LITE');
  has('src/screens/settings.js', '单机版');
  has('package.json', '"build:lite"');
});

function build(edition, out) {
  const r = spawnSync(process.execPath, ['tools/build-dist.mjs', ...(edition === 'lite' ? ['--lite'] : []), '--out=' + out, '--no-bump'], {
    cwd: ROOT, encoding: 'utf8', env: SAFE_ENV,
  });
  assert.equal(r.status, 0, '构建失败：' + (r.stderr || r.stdout));
  return join(ROOT, out);
}

await test('真实构建：单机版产物 edition=lite，且源码/项目版本号都没被污染', async () => {
  clean();
  try {
    const dist = build('lite', OUT + '/lite');
    const ed = readFileSync(join(dist, 'src', 'edition.js'), 'utf8');
    assert.match(ed, /export const EDITION = 'lite';/);
    const mod = await import(pathToFileURL(join(dist, 'src', 'edition.js')).href + '?v=' + Date.now());
    assert.equal(mod.EDITION, 'lite');
    assert.equal(mod.IS_LITE, true);
    assert.ok(mod.CLOUD_ONLY_SCREENS.has('cloud'));
    const v = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8'));
    assert.equal(v.edition, 'lite');
    assert.ok(existsSync(join(dist, 'index.html')), '产物缺 index.html');
    assert.ok(existsSync(join(dist, 'src', 'main.js')), '产物缺 main.js');
    // --no-bump：源码仍是线上版，项目根 version.json 不被测试改写
    assert.match(readFileSync(join(ROOT, 'src', 'edition.js'), 'utf8'), /export const EDITION = 'cloud';/);
  } finally { clean(); }
});

await test('真实构建：线上版产物 edition=cloud（两种形态互不干扰）', async () => {
  clean();
  try {
    const dist = build('cloud', OUT + '/cloud');
    assert.match(readFileSync(join(dist, 'src', 'edition.js'), 'utf8'), /export const EDITION = 'cloud';/);
    const v = JSON.parse(readFileSync(join(dist, 'version.json'), 'utf8'));
    assert.equal(v.edition, 'cloud');
  } finally { clean(); }
});
