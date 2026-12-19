// 安装包原则回归：功能变更必须同步进安装包脚本与产物清单。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

let passed = 0;
function test(name, fn) { fn(); passed += 1; console.log(`  ✓ ${name}`); }

const read = (rel) => readFileSync(rel, 'utf8');
const script = read('tools/build-installer.mjs');
const pkg = JSON.parse(read('package.json'));
const principle = read('docs/功能必须进安装包原则-2026-12-06.md');
const ignore = read('.gitignore');

test('有可复现的安装包构建命令', () => {
  assert.equal(pkg.scripts['build:installer'], 'node tools/build-installer.mjs');
});

test('内置运行时，不要求目标设备预装 Node', () => {
  assert.ok(script.includes("copyFile(process.execPath, join(app, 'runtime', 'node.exe'))"));
  assert.ok(script.includes('runtime/node.exe'));
});

test('打包产物包含完整版与单机版', () => {
  assert.ok(script.includes("syncDist('dist', 'cloud')"));
  assert.ok(script.includes("syncDist('dist-lite', 'lite')"));
  assert.ok(script.includes('app/dist/index.html'));
  assert.ok(script.includes('app/dist-lite/index.html'));
});

test('安装包必经功能清单校验', () => {
  for (const key of [
    'app/src/ui/paper-preview-modal.js',      // 组卷预览
    'app/src/screens/settings/diagram-studio.js', // 动态演示独立入口
    'app/src/modules/importer/crops-to-bank.js',  // 按图切题保图入库
    'app/src/modules/board/zoomit.js',        // 讲课模式 / ZoomIt
    'app/src/modules/study-plan/index.js',    // 今日计划
    'app/server/src/app.js',                  // 8787 云端接口
  ]) assert.ok(script.includes(`'${key}'`), `清单缺少 ${key}`);
});

test('ZIP 根目录带安装器，并能创建桌面快捷方式', () => {
  assert.ok(script.includes("{ src: join(stage, 'install.cmd'), name: '安装.cmd' }"));
  assert.ok(script.includes("'安装.cmd'"));
  assert.ok(script.includes('make-shortcut.vbs'));
  assert.ok(script.includes('启动提库.cmd'));
});

test('原则文档与忽略规则到位', () => {
  assert.ok(principle.includes('功能每次提交，安装包按需生成'));
  assert.ok(principle.includes('随时能打'));
  assert.ok(principle.includes('不需要每次重新做安装包'));
  assert.ok(ignore.includes('_发布/'));
});

console.log(`\n通过 ${passed} 项\n`);
