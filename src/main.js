// 入口：挂外壳、注册屏幕、按会话决定进哪一屏
// 原则：任何一处坏了，也要把错误显示在页面上，绝不白屏。
import { mount, registerScreen, goScreen, initialScreen, toast } from './modules/shell/index.js';
import * as recovery from './modules/recovery/index.js';
import * as auth from './modules/auth/index.js';
import * as data from './modules/data/index.js';
import * as account from './modules/account/index.js';
import * as pwa from './modules/pwa/index.js';
import { BUILD } from './build-info.js';
import { IS_LITE } from './edition.js';
import { MSG } from './ui/copy.js';
import * as boot from './screens/boot.js';
import * as login from './screens/login.js';
import * as demoBank from './screens/demo-bank.js';
import * as classes from './screens/classes.js';
import * as studentHome from './screens/student-home.js';
import * as studentDashboard from './screens/student-dashboard.js';
import * as usageScreen from './screens/usage.js';
import * as workbenchScreen from './screens/workbench.js';
import * as walkthrough from './screens/walkthrough.js';
import * as bankScreen from './screens/bank.js';
import * as paperArchiveScreen from './screens/bank/paper-archive.js';
import * as composeScreen from './screens/compose.js';
import * as backupScreen from './screens/backup.js';
import * as importScreen from './screens/import.js';
import * as answerFillScreen from './screens/answer-fill.js';
import * as realLabScreen from './screens/real-lab.js';
import * as proofScreen from './screens/proof.js';
import * as acceptanceScreen from './screens/acceptance.js';
import * as boardScreen from './screens/board.js';
import * as paperScreen from './screens/paper.js';
import * as lectureScreen from './screens/lecture.js';
import * as textbookScreen from './screens/textbook.js';
import * as storageScreen from './screens/storage.js';
import * as trashScreen from './screens/trash.js';
import * as studentScreen from './screens/student.js';
import * as drillScreen from './screens/drill.js';
import * as analyticsScreen from './screens/analytics.js';
import * as assignmentScreen from './screens/assignment.js';
import * as pwaScreen from './screens/pwa.js';
import * as knowledgeScreen from './screens/knowledge.js';
import * as settingsScreen from './screens/settings.js';
import * as syncScreen from './screens/sync.js';
import * as cloudScreen from './screens/cloud.js';
import * as shareScreen from './screens/share.js';
import * as assistantScreen from './screens/assistant.js';
import * as bankInventoryScreen from './screens/bank-inventory.js';
import { mountQuestionCart } from './ui/question-cart.js';
import { mountAiAssistant } from './ui/ai-assistant.js';
import * as cartSync from './modules/cart-sync/index.js';
import * as assignmentSync from './modules/assignment-sync/index.js';
import * as cloudClient from './modules/cloud-client/index.js';

const app = document.getElementById('app');

function showFatal(title, detail) {
  app.innerHTML = `
    <div style="max-width:720px;margin:12vh auto;padding:0 20px;font-family:system-ui,'Microsoft YaHei',sans-serif">
      <div style="font-size:15px;color:#b42318;font-weight:700;margin-bottom:8px">${title}</div>
      <pre style="background:#fff;border:1px solid #e4e7ec;border-radius:12px;padding:16px;overflow:auto;
                  font-size:12.5px;line-height:1.6;color:#475467;white-space:pre-wrap"></pre>
      <div style="color:#98a2b3;font-size:12.5px;margin-top:12px">
        请把下面这段信息发给技术支持，以便定位问题。
      </div>
    </div>`;
  app.querySelector('pre').textContent = detail;
}

try {
  await mount(app);
  // 全局悬浮入口：选题篮按钮插到顶栏「待校对」后面，AI 助理常驻右下角。
  // 两者都只挂一次、挂在 body 上，切屏不会重建，也不依赖当前打开的是哪一页。
  mountQuestionCart({ anchor: app.querySelector('[data-qcart-slot]') });
  mountAiAssistant();
  data.requestPersistence?.().catch(() => {});

  // 试题篮云同步：注入云端请求能力（避免循环依赖），启动变更监听；
  // 已登录时拉一次云端试题篮，与本机按 updatedAt 取新（未登录静默跳过）。
  cartSync.configure({ raw: cloudClient.raw, state: cloudClient.state });
  cartSync.start();
  cartSync.onAuthChange();

  // 作业云同步：学生进不了云同步页，登录后与作业页打开时由作业链路自己拉一次。
  assignmentSync.configure({
    state: cloudClient.state, pull: cloudClient.pull, pushAssignments: cloudClient.pushAssignments,
  });
  assignmentSync.onAuthChange();

  const allScreens = [boot, login, demoBank, classes, studentHome, studentDashboard, usageScreen, workbenchScreen, walkthrough, bankScreen, paperArchiveScreen, composeScreen, backupScreen, importScreen, answerFillScreen, realLabScreen, proofScreen, acceptanceScreen, boardScreen, paperScreen, lectureScreen, textbookScreen, storageScreen, trashScreen, studentScreen, drillScreen, analyticsScreen, pwaScreen, assignmentScreen, knowledgeScreen, settingsScreen, syncScreen, cloudScreen, shareScreen, assistantScreen, bankInventoryScreen];
  for (const mod of allScreens) {
    registerScreen({ ...mod.meta, render: mod.render });
  }

  // Service Worker：失败不影响使用（只是不能离线/装桌面）
  // 有新版本可用时，顶部弹一条横幅（装了桌面的窗口不会自己刷新）
  // 每天自动留一份本机备份（不弹窗、不打断）
  import('./modules/migrate/auto.js').then((m) => m.maybeAutoBackup()).catch(() => {});

  pwa.register({
    onUpdate: () => showUpdateBar(),
  }).catch(() => {});

  // 版本对照：线上版每 5 分钟问一次服务器「现在最新是什么版本」。
  // 单机离线版没有服务器，跳过轮询，避免无意义的定时网络请求。
  if (!IS_LITE) {
    let lastSeen = '';
    async function pollVersion() {
      const r = await pwa.checkRemoteVersion(BUILD?.id ?? '').catch(() => null);
      if (!r?.ok) return;
      if (r.outdated && r.remote !== lastSeen) {
        lastSeen = r.remote;
        showUpdateBar(`服务器上已是 ${r.remote}，你这里是 ${r.current}`, 'version');
      } else if (!r.outdated) {
        // 版本已对齐（如刚递增完 build-info、服务器 version.json 追上）：
        // 撤掉之前因版本不一致弹出的横幅，别让它一直挂着。SW 真更新弹的横幅不动。
        lastSeen = '';
        document.querySelector('[data-update-bar][data-source="version"]')?.remove();
      }
    }
    setInterval(pollVersion, 5 * 60 * 1000);
    window.addEventListener('focus', pollVersion);
    setTimeout(pollVersion, 4000);
  }

  /** 更新前先看有没有未校对草稿，给用户明确承诺 */
  async function pendingDraftCount() {
    try {
      const proof = await import('./modules/proof/index.js');
      const st = await proof.stats();
      return Number(st.pending ?? 0);
    } catch { return 0; }
  }

  async function showUpdateBar(why, source = 'sw') {
    if (document.querySelector('[data-update-bar]')) return;
    const drafts = await pendingDraftCount();
    const bar = document.createElement('div');
    bar.setAttribute('data-update-bar', '1');
    bar.dataset.source = source;   // 'version'=版本对照弹的，可自动撤销；'sw'=真有更新
    // 移动端底部快捷栏高约 70px，横幅必须抬上去，不能压住按钮
    const mobile = window.matchMedia('(max-width: 900px)').matches;
    const bottom = mobile ? 'calc(76px + env(safe-area-inset-bottom, 0px))' : '18px';
    bar.style.cssText = [
      'position:fixed', 'left:50%', 'transform:translateX(-50%)', `bottom:${bottom}`, 'z-index:9999',
      'display:flex', 'align-items:center', 'gap:10px', 'flex-wrap:wrap', 'justify-content:center',
      'max-width:calc(100vw - 24px)',
      'background:#172554', 'color:#fff', 'padding:12px 16px', 'border-radius:12px',
      'box-shadow:0 10px 30px rgba(0,0,0,.25)', 'font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif',
    ].join(';');
    bar.innerHTML = `
      <span>${drafts ? MSG.updateKeepDrafts(drafts) + '。' : ''}有新版本了${why ? `（${why}）` : ''}</span>
      <button data-do-update style="background:#fff;color:#172554;border:0;border-radius:8px;padding:7px 14px;font:inherit;font-weight:700;cursor:pointer">保存并更新</button>
      <button data-later style="background:transparent;color:#c7d2fe;border:0;font:inherit;cursor:pointer">稍后</button>
      <button data-force title="排障用：会清空离线缓存并重新加载页面" style="background:transparent;color:#98a9e8;border:0;font:inherit;font-size:12px;cursor:pointer;text-decoration:underline">重新加载页面</button>`;
    document.body.appendChild(bar);
    bar.querySelector('[data-do-update]').addEventListener('click', async () => {
      await pwa.applyUpdate().catch(() => pwa.forceRefresh());
    });
    bar.querySelector('[data-force]').addEventListener('click', () => pwa.forceRefresh());
    bar.querySelector('[data-later]').addEventListener('click', () => bar.remove());
  }

  const s = await auth.session().catch(() => null);
  if (s) await account.restoreFullBankView().catch(() => {});
  // 中断恢复：浏览器中途关闭/刷新后，按持久化操作记录回滚未完成的整批撤回、移交与档案操作。
  try {
    const rec = await recovery.recoverPendingOperations();
    const notice = recovery.recoveryNotice(rec);
    if (notice) toast(notice, 6000);
    window.__tikuRecoverySummary = rec;
  } catch (recError) {
    console.error('中断恢复失败', recError);
    toast('检测到上次中断，但自动恢复未完成，请核对回收站、归属与待补索引', 8000);
  }
  // URL hash 优先；没有 hash 时按角色落到默认页
  const defaultScreen = !s ? 'login' : s.role === 'student' ? 'student-home' : 'bank';
  await goScreen((await initialScreen()) || defaultScreen);

} catch (err) {
  console.error(err);
  showFatal('启动失败', `${err?.name || 'Error'}: ${err?.message || err}\n\n${(err?.stack || '').split('\n').slice(0, 8).join('\n')}`);
}
