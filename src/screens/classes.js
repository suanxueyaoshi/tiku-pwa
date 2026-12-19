// 班级管理：建班、贴名单、发班级码（真的能让学生进来）
import * as klass from '../modules/class/index.js';
import { formatCode } from '../modules/class/code.js';
import * as account from '../modules/account/index.js';
import * as auth from '../modules/auth/index.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { esc } from '../ui/util.js';
import { confirmAction, toastError } from '../ui/action.js';
import { humanError } from '../ui/errors.js';
import { CONFIRM, TERM } from '../ui/copy.js';

export const meta = { id: 'classes', title: '班级管理', group: '账号与班级', badge: '真数据' };


export async function render(el) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }
  if (s.role === 'student') { await goScreen('student-home'); return; }

  const classes = await klass.list();
  const state = { currentId: classes[0]?.id ?? null };

  el.innerHTML = `
    <h1 class="h1">班级管理</h1>
    <p class="lede">建一个班 → 贴名单 → 把 8 位${TERM.classCode}写到黑板上（分成两段更好抄）。学生输码、从名单里点自己就能进来。</p>

    <div class="card">
      <h2>建班</h2>
      <div class="row">
        <input data-new-name placeholder="班级名，如 高二(3)班" style="width:220px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
        <input data-new-grade placeholder="年级（可空）" style="width:140px;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit">
        <button class="btn btn-primary" data-create>建班</button>
        <span class="spacer"></span>
        <span class="badge" data-count>${classes.length} 个班</span>
      </div>
    </div>

    <div data-classes></div>`;

  el.querySelector('[data-create]').addEventListener('click', async () => {
    const name = el.querySelector('[data-new-name]').value.trim();
    const grade = el.querySelector('[data-new-grade]').value.trim();
    if (!name) { toast('先填班级名'); return; }
    const { id } = await klass.create({ name, grade });
    state.currentId = id;
    await refresh();
  });

  async function refresh() {
    const list = await klass.list();
    el.querySelector('[data-count]').textContent = `${list.length} 个班`;
    const host = el.querySelector('[data-classes]');

    if (!list.length) {
      host.innerHTML = `<div class="card"><p style="color:var(--ink-3);margin:0">还没有班级。上面建一个。</p></div>`;
      return;
    }

    host.innerHTML = await Promise.all(list.map(async (c) => {
      const open = c.id === state.currentId;
      const members = c.members ?? [];
      return `
      <div class="card">
        <div class="row">
          <h2 style="margin:0">${esc(c.name)}</h2>
          ${c.grade ? `<span class="badge">${esc(c.grade)}</span>` : ''}
          <span class="badge">${members.length} 人</span>
          <span class="spacer"></span>
          <span style="font-size:var(--f-sm);color:var(--ink-2)">${TERM.classCode}</span>
          <code style="font-size:var(--f-md);letter-spacing:2px;font-weight:700;color:var(--brand-ink)">${esc(formatCode(c.joinCode))}</code>
          <button class="btn" data-rotate="${esc(c.id)}" title="${CONFIRM.rotateCode}">换发${TERM.classCode}</button>
          <button class="btn" data-open="${esc(c.id)}">${open ? '收起' : '管理名单'}</button>
        </div>
        ${open ? `
        <div style="margin-top:14px">
          <div style="font-size:var(--f-xs);color:var(--ink-3);margin-bottom:4px">
            贴名单：一行一个，「姓名」或「姓名,学号」（有学号才能区分同名）
          </div>
          <textarea data-members-input="${esc(c.id)}" rows="4"
            style="width:100%;padding:9px 11px;border:1px solid var(--line);border-radius:10px;font:inherit;resize:vertical"
            placeholder="张三,01&#10;李四,02&#10;王五"></textarea>
          <div class="row" style="margin-top:8px">
            <button class="btn btn-primary" data-add-members="${esc(c.id)}">加入名单</button>
            <span data-msg="${esc(c.id)}" style="font-size:var(--f-sm);color:var(--ink-2)"></span>
          </div>

          ${members.length ? `
          <table style="margin-top:12px">
            <thead><tr><th>姓名</th><th>学号</th><th>操作</th></tr></thead>
            <tbody>
              ${members.map((m) => `<tr>
                <td>${esc(m.name)}</td>
                <td class="mono">${esc(m.studentNo || '—')}</td>
                <td><button class="btn" data-del-member="${esc(c.id)}|${esc(m.studentId)}">移出</button></td>
              </tr>`).join('')}
            </tbody>
          </table>` : '<p style="color:var(--ink-3);font-size:var(--f-sm)">名单还是空的。</p>'}
        </div>` : ''}
      </div>`;
    })).then((xs) => xs.join(''));

    // 绑定
    host.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
      state.currentId = state.currentId === b.dataset.open ? null : b.dataset.open;
      refresh();
    }));

    host.querySelectorAll('[data-rotate]').forEach((b) => b.addEventListener('click', async () => {
      if (!(await confirmAction(CONFIRM.rotateCode, { title: `换发${TERM.classCode}`, okText: '确定换发' }))) return;
      try {
        const { joinCode } = await klass.rotateCode(b.dataset.rotate);
        toast(`新${TERM.classCode}：${formatCode(joinCode)}。旧码已失效，请通知全班重新加入`);
        refresh();
      } catch (e) { toastError(e); }
    }));

    host.querySelectorAll('[data-add-members]').forEach((b) => b.addEventListener('click', async () => {
      const cid = b.dataset.addMembers;
      const text = host.querySelector(`[data-members-input="${cid}"]`).value;
      try {
        const res = await klass.addMembersText(cid, text);
        const msg = host.querySelector(`[data-msg="${cid}"]`);
        msg.textContent = `加入 ${res.added} 人` + (res.skipped.length ? `，跳过 ${res.skipped.length} 行（重复或没写姓名）` : '');
        refresh();
      } catch (err) {
        toastError(err);
      }
    }));

    host.querySelectorAll('[data-del-member]').forEach((b) => b.addEventListener('click', async () => {
      const [cid, sid] = b.dataset.delMember.split('|');
      if (!(await confirmAction('把这个学生从这个班移除？', { title: '移除学生', okText: '移除' }))) return;
      await klass.removeMember(cid, sid);

      // 关键：移出名单 ≠ 删账号。老师以为"移除"就没了，结果账号后台还留着 —— 所以这里问一句。
      try {
        const rest = await account.classesOfStudent(sid).catch(() => []);
        if (!rest.length) {
          const yes = await confirmAction('他已经不在任何班了。\n\n要把这个账号也删掉吗？\n（删了就登录不了；不删的话，他还能用手机号登录，只是没有班。）', { title: '删除账号', okText: '删账号' });
          if (yes) {
            const r = await account.removeUser(sid, '班级管理里一并删除');
            toast(`已从名单移除，并删除了账号（${r.removedFrom} 个班）`);
          } else {
            toast('已从名单移除（账号保留）', 4000);
          }
        } else {
          toast(`已从名单移除（他还在：${rest.map((c) => c.name).join('、')}）`, 4000);
        }
      } catch { toast('已从名单移除'); }

      refresh();
    }));
  }

  await refresh();
}
