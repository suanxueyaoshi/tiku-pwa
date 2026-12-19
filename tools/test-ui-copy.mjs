// 界面文案与交互契约自检：防止工程话术回潮、班级码规则漂移、状态假承诺复发。
// 纳入 npm run check（tools/test-*.mjs 会被自动枚举）。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { normalizeCode, isCodeValid, formatCode, CODE_LEN } from '../src/modules/class/code.js';
import { TERM, CONFIRM } from '../src/ui/copy.js';

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log('  ✓ ' + name); }
  catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
};
const read = (p) => readFileSync(p, 'utf8');
console.log('\n界面文案 / 交互契约测试\n');

/* ---------- U-1 班级码 ---------- */
test('班级码统一 8 位大写十六进制，与服务端同规则', () => {
  assert.equal(CODE_LEN, 8);
  assert.equal(TERM.classCode, '班级码');
  assert.equal(normalizeCode('ab12-cd34'), 'AB12CD34');
  assert.equal(normalizeCode('AB12 CD34'), 'AB12CD34');
  assert.equal(formatCode('ab12cd34'), 'AB12-CD34');
  assert.ok(isCodeValid('ab12-cd34'));
});

test('不静默截断：6 位旧码与 9 位输入都判无效', () => {
  assert.equal(isCodeValid('ABCDEF'), false);
  assert.equal(isCodeValid('AB12CD345'), false);
  assert.equal(normalizeCode('AB12CD345'), 'AB12CD345');
});

test('登录页不再有 6 位硬截断，错误提示可行动，且没有摆设控件', () => {
  const login = read('src/screens/login.js');
  assert.ok(!login.includes('maxlength="6"'), '输入框还在截断到 6 位');
  assert.ok(login.includes('MSG.codeInvalid'), '没有引用统一错误文案');
  assert.ok(login.includes('isCodeValid'), '没有做归一化校验');
  assert.ok(!login.includes('data-f="remember"'), '又放回无效的「记住我」勾选框');
  assert.ok(!login.includes('MSG.rememberMe'), '还有已删除的词表条目引用');
});

test('学生进班链路也走归一化（带横杠粘贴不会失败）', () => {
  const auth = read('src/modules/auth/index.js');
  const klass = read('src/modules/class/index.js');
  assert.ok(auth.includes('normalizeCode(joinCode)'), 'auth.loginStudent 没归一化');
  assert.ok(klass.includes('normalizeCode(code)'), 'class.resolveByCode 没归一化');
});

/* ---------- U-2 工程话术 ---------- */
const BANNED = [
  [/骨架阶段/, '骨架阶段'], [/PWA\s*新版/, 'PWA 新版'], [/班级还没做/, '班级还没做'],
  [/等批\s*[0-9一二三四五六七八九]/, '等批 N'], [/连接测试服务器/, '连接测试服务器'],
  [/云同步测试/, '云同步测试'], [/发给我能定位/, '发给我能定位'],
  [/技术版合同/, '技术版合同'], [/这是我的 bug/, '这是我的 bug'],
];
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');

test('非 devOnly 页面不出现工程话术', () => {
  const files = readdirSync('src/screens').filter((f) => f.endsWith('.js'))
    .map((f) => `src/screens/${f}`)
    .concat(['src/modules/shell/index.js', 'src/main.js', 'index.html']);
  const hits = [];
  for (const f of files) {
    const raw = read(f);
    if (/devOnly:\s*true/.test(raw)) continue;   // ?dev=1 才出现的自测页豁免
    const text = stripComments(raw);
    for (const [re, label] of BANNED) {
      if (re.test(text)) hits.push(`${f} → ${label}`);
    }
  }
  assert.deepEqual(hits, [], `用户可见界面残留工程话术：\n    ${hits.join('\n    ')}`);
});

test('顶栏品牌与连接状态已产品化', () => {
  const shell = read('src/modules/shell/index.js');
  assert.ok(!shell.includes('data-stage'), '骨架阶段徽章还在');
  assert.ok(shell.includes('TERM.productSub'), '品牌副标题没用词表');
  assert.ok(shell.includes('probeSync'), '缺少后端探活');
  assert.ok(shell.includes("MSG.synced") && shell.includes('MSG.syncOffline'), '缺三态状态');
  assert.ok(read('index.html').includes(TERM.productSub), '浏览器标题还是旧的');
});

/* ---------- U-3 状态与更新横幅 ---------- */
test('本机会话统一 30 天，且不存在无效果的「记住我」长会话开关', () => {
  const auth = read('src/modules/auth/index.js');
  const copy = read('src/ui/copy.js');
  assert.match(auth, /export const SESSION_DAYS = 30;/, '本机会话应与云端一致为 30 天');
  assert.ok(!auth.includes('SESSION_DAYS_REMEMBER'), '又出现了与普通会话等长的「记住我」常量');
  assert.ok(!auth.includes('remember'), '登录接口还留着无效的 remember 参数');
  assert.ok(!copy.includes('rememberMe'), '词表里还留着已删除的承诺文案');
});

test('更新横幅提示草稿、去掉黑话、不遮挡移动端底栏', () => {
  const main = read('src/main.js');
  assert.ok(main.includes('updateKeepDrafts'), '没查草稿数');
  assert.ok(!main.includes('立即更新'), '按钮还是老文案');
  assert.ok(main.includes('保存并更新') && main.includes('重新加载页面'), '按钮文案没换');
  assert.ok(main.includes('safe-area-inset-bottom'), '移动端位置没处理');
});

/* ---------- U-4 / U-5 导航与路由 ---------- */
test('导航按工作流分组，工作台/录题/待校对回到侧栏', () => {
  const shell = read('src/modules/shell/index.js');
  assert.ok(shell.includes("'工作', '上课', '班级'"), '分组顺序没按工作流');
  assert.ok(shell.includes("workbench: '工作'"), '工作台没进侧栏');
  const hidden = shell.match(/const HIDDEN_NAV = new Set\(\[([^\]]*)\]/)?.[1] ?? '';
  assert.ok(!hidden.includes("'import'") && !hidden.includes("'proof'"), '录题/校对仍被侧栏隐藏');
});

test('URL 路由、后退与异步竞态令牌都在', () => {
  const shell = read('src/modules/shell/index.js');
  assert.ok(shell.includes('history.pushState'), '没有写 hash');
  assert.ok(shell.includes("addEventListener('popstate'"), '没监听后退');
  assert.ok(shell.includes('navSeq'), '缺快速连点防竞态');
  assert.ok(read('src/main.js').includes('initialScreen()'), '启动没有优先读 URL');
});

test('角色门禁仍以会话为准，改 hash 不能越权', () => {
  const shell = read('src/modules/shell/index.js');
  assert.ok(shell.includes('STUDENT_SCREENS.has(screenId)'), '缺学生端门禁');
  assert.ok(shell.includes('screenId !== \'login\''), '缺未登录门禁');
});

/* ---------- U-11 / 文档与术语一致性 ---------- */
test('破坏性操作确认文案集中在 copy.js，页面里不硬编码', () => {
  assert.ok(CONFIRM.rotateCode, '缺换发班级码确认文案');
  assert.ok(CONFIRM.restoreBackup, '缺恢复备份确认文案');
  const cloud = read('src/screens/cloud.js');
  assert.ok(cloud.includes('CONFIRM.restoreBackup'), '恢复备份没有用词表');
  assert.ok(!cloud.includes('覆盖当前题库'), '恢复备份文案仍硬编码在页面里');
});

test('仓库内的历史方案已标注实施状态，不会被当成现行决策', () => {
  const doc = read('docs/交互最终方案.md');
  assert.ok(doc.includes('历史归档') && doc.includes('状态说明'), '方案文档缺实施状态说明');
  assert.ok(doc.includes('实际落地'), '没有逐条列出被覆盖的决策');
});

test('注释与构建说明不再沿用旧术语', () => {
  const targets = [
    'server/src/app.js', 'src/modules/cloud-client/index.js', 'src/modules/auth/index.js',
    'src/modules/registry.js', 'src/modules/class/code.js', 'src/build-info.js',
    'tools/bump-build.mjs', 'server/README.md', 'server/cloud-flow-test.html',
  ];
  const stale = [/测试版/, /测试客户端/, /班级口令/, /骨架阶段/, /可预测口令/, /默认口令/];
  const hits = [];
  for (const f of targets) {
    for (const re of stale) if (re.test(read(f))) hits.push(`${f} → ${re.source}`);
  }
  assert.deepEqual(hits, [], `注释里仍有旧话术：\n    ${hits.join('\n    ')}`);
});

console.log(`\n通过 ${passed} 项\n`);
