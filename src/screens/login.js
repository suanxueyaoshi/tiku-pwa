// 登录页：三种人三个门。
import * as auth from '../modules/auth/index.js';
import * as klass from '../modules/class/index.js';
import { normalizeCode, isCodeValid } from '../modules/class/code.js';
import { MSG, TERM } from '../ui/copy.js';
import { toast, goAfterLogin } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { humanError } from '../ui/errors.js';
import { IS_LITE } from '../edition.js';

export const meta = { id: 'login', title: '登录', group: '开始' };

export async function render(el) {
  // 单机版没有账号体系，不进「首次建管理员」流程；这一页只用来切到学生。
  if (!IS_LITE && (await auth.countUsers()) === 0) return renderFirstSetup(el);

  el.innerHTML = `
    <h1 class="h1">${IS_LITE ? '切到学生' : '进哪个门？'}</h1>
    <p class="lede">${IS_LITE
      ? '老师不用登录，打开就是本机老师。学生用老师给的' + TERM.classCode + '，从名单里点自己的名字；刷新后回到本机老师。'
      : '老师用手机号 + 密码登录；学生用老师给的' + TERM.classCode + '，从名单里点自己的名字。'}</p>

    <div class="card">
      ${IS_LITE ? '' : `
      <div class="row" style="gap:8px;margin-bottom:14px">
        <button class="btn" data-tab="staff" aria-pressed="true">管理员 / 老师</button>
        <button class="btn" data-tab="student">学生</button>
      </div>`}

      <div data-pane="staff" ${IS_LITE ? 'hidden' : ''}>
        <div style="display:grid;gap:10px;max-width:360px">
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">手机号</div>
            <input data-f="account" autocomplete="username" inputmode="numeric"
              aria-describedby="login-msg"
              style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit" placeholder="11 位手机号">
          </label>
          <label>
            <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">密码</div>
            <input data-f="password" type="password" autocomplete="current-password"
              aria-describedby="login-msg"
              style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit" placeholder="至少 8 位">
          </label>
          <div class="row">
            <button class="btn btn-primary" data-login>登录</button>
            <span data-msg id="login-msg" role="alert" style="font-size:var(--f-sm);color:var(--bad)"></span>
          </div>
        </div>
      </div>

      <div data-pane="student" ${IS_LITE ? '' : 'hidden'}>
        <p style="color:var(--ink-2);margin:0 0 10px">
          输老师给的 8 位${TERM.classCode}（可以连着横杠一起粘贴），然后<strong>从名单里点自己的名字</strong> —— 不用密码。
        </p>
        <div class="row">
          <input data-f="joinCode" inputmode="text" autocomplete="off" aria-label="${TERM.classCode}"
            aria-describedby="stu-msg" placeholder="如 AB12-CD34"
            style="width:190px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;letter-spacing:2px;text-transform:uppercase">
          <button class="btn btn-primary" data-find>查名单</button>
          <span data-stu-msg id="stu-msg" role="alert" style="font-size:var(--f-sm);color:var(--bad)"></span>
        </div>
        <div data-roster style="margin-top:12px"></div>
      </div>
    </div>

    `;

  el.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => {
    el.querySelectorAll('[data-tab]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    el.querySelector('[data-pane="staff"]').hidden = b.dataset.tab !== 'staff';
    el.querySelector('[data-pane="student"]').hidden = b.dataset.tab !== 'student';
    const focusTarget = b.dataset.tab === 'staff' ? '[data-f="account"]' : '[data-f="joinCode"]';
    el.querySelector(focusTarget)?.focus();
  }));

  const msg = el.querySelector('[data-msg]');
  const submit = async () => {
    msg.textContent = '';
    const accountInput = el.querySelector('[data-f="account"]');
    accountInput.removeAttribute('aria-invalid');
    const account = accountInput.value.trim();
    const password = el.querySelector('[data-f="password"]').value;
    try {
      const { user } = await auth.loginTeacher({ account, password });
      toast(`欢迎，${user.name}`);
      await goAfterLogin();
    } catch (err) {
      msg.textContent = humanError(err);
      accountInput.setAttribute('aria-invalid', 'true');
      accountInput.focus();
    }
  };

  el.querySelector('[data-login]').addEventListener('click', submit);
  el.querySelectorAll('[data-f="account"],[data-f="password"]').forEach((inp) => {
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  });

  /* ---------- 学生：班级码 → 点自己 → 进班 ---------- */
  const stuMsg = el.querySelector('[data-stu-msg]');
  const roster = el.querySelector('[data-roster]');
  const codeInput = el.querySelector('[data-f="joinCode"]');
  let current = null;

  const find = async () => {
    stuMsg.textContent = '';
    roster.innerHTML = '';
    if (!isCodeValid(codeInput.value)) {
      stuMsg.textContent = MSG.codeInvalid;
      codeInput.setAttribute('aria-invalid', 'true');
      codeInput.focus();
      return;
    }
    codeInput.removeAttribute('aria-invalid');
    const joinCode = normalizeCode(codeInput.value);
    try {
      current = await klass.resolveByCode(joinCode);
      roster.innerHTML = `
        <div style="font-size:var(--f-sm);color:var(--ink-2);margin-bottom:8px">
          ${esc(current.name)}（${current.members.length} 人）—— 点你自己的名字
        </div>
        <div class="row" style="gap:8px">
          ${current.members.map((m) => `<button class="btn" data-pick="${m.studentId}">
            ${esc(m.name)}${m.studentNo ? ` <span class="mono">（${esc(m.studentNo)}）</span>` : ''}
          </button>`).join('')}
        </div>`;
      roster.querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', async () => {
        try {
          const { user, klass: k } = await auth.loginStudent({ joinCode, studentId: b.dataset.pick });
          toast(`已进班：${k.name} · ${user.name}`);
          await goAfterLogin();
        } catch (err) { stuMsg.textContent = humanError(err); }
      }));
    } catch (err) {
      stuMsg.textContent = humanError(err);
      codeInput.focus();
    }
  };

  el.querySelector('[data-find]').addEventListener('click', find);
  codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') find(); });

  // 打开就聚焦，键盘用户不用先摸一遍页面；单机版只有学生码输入框
  el.querySelector(IS_LITE ? '[data-f="joinCode"]' : '[data-f="account"]')?.focus();
}


function renderFirstSetup(el) {
  el.innerHTML = `
    <h1 class="h1">第一次使用，先设管理员</h1>
    <p class="lede">系统里还没有账号。这个账号只在你第一次打开时创建，源码里没有任何默认密码。</p>
    <div class="card">
      <div style="display:grid;gap:10px;max-width:380px">
        <label>姓名<input data-f="name" placeholder="如：张老师" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit"></label>
        <label>手机号<input data-f="account" inputmode="numeric" placeholder="11 位手机号" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit"></label>
        <label>密码<input data-f="password" type="password" placeholder="至少 8 位，不能全是数字" style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit"></label>
        <div class="row"><button class="btn btn-primary" data-setup>创建并登录</button><span data-msg style="font-size:var(--f-sm);color:var(--bad)"></span></div>
      </div>
    </div>`;
  const v = (f) => el.querySelector('[data-f="' + f + '"]').value.trim();
  el.querySelector('[data-setup]').addEventListener('click', async () => {
    const msg = el.querySelector('[data-msg]'); msg.textContent = '';
    try {
      await auth.bootstrapAdmin({ name: v('name'), account: v('account'), password: v('password') });
      await auth.loginTeacher({ account: v('account'), password: v('password') });
      toast('管理员已创建');
      await goAfterLogin();
    } catch (e) { msg.textContent = humanError(e); }
  });
  el.querySelector('[data-f="name"]')?.focus();
}
