import * as cloud from '../modules/cloud-client/index.js';
import * as cartSync from '../modules/cart-sync/index.js';
import { formatCode, normalizeCode } from '../modules/class/code.js';
import { TERM, CONFIRM } from '../ui/copy.js';
import { confirmAction, toastError } from '../ui/action.js';
import { toast } from '../modules/shell/index.js';
import { humanError } from '../ui/errors.js';
import { esc } from '../ui/util.js';
import { createProgress } from '../ui/progress.js';

export const meta = { id: 'cloud', title: '云同步', group: '设置' };
let heartbeatTimer = null;

export async function render(el) {
  const c = cloud.state();
  const deviceId = localStorage.getItem('tiku.cloud.device') || (() => { const id = Math.random().toString(36).slice(2); localStorage.setItem('tiku.cloud.device', id); return id; })();
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  el.innerHTML = `
    ${offline ? '<div class="card" style="border-color:var(--warn)"><b>云同步需要联网</b><p class="hint" style="margin:6px 0 0">当前没有网络；本机题库仍可正常使用。联网后再登录、推送或拉取。</p></div>' : ''}
    <h1 class="h1">云同步</h1>
    <p class="lede">连接云端，多台设备共用题库。先注册/登录老师，再建班级或让学生用班级码加入。</p>
    <div class="card">
      <h2>服务器</h2>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <input data-server value="${esc(c.server)}" style="flex:1;padding:8px;border:1px solid var(--line);border-radius:8px">
        <button class="btn" data-save-server>保存服务器</button>
        <button class="btn btn-xs" data-use-current>用当前站点</button>
      </div>
      <p class="hint">默认自动判断：本机预览连 http://127.0.0.1:8787，部署到域名后连当前站点（需由 Caddy 反代 /api/*）。如果之前手动填过地址，点「用当前站点」即可恢复。</p>
    </div>
    <div class="card">
      <h2>老师</h2>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <input data-name placeholder="姓名" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-user placeholder="账号" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-pass placeholder="密码" type="password" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-invite placeholder="邀请码（若部署要求）" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <button class="btn" data-reg>注册</button>
        <button class="btn" data-login>登录</button>
        <button class="btn" data-logout>退出</button>
      </div>
      <p class="hint" data-who>${c.user ? `当前：${esc(c.user.name)}（${esc(c.user.role)}）` : '未登录'}</p>
      ${c.user && ['teacher', 'admin'].includes(c.user.role) ? `<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--line-soft)">
        ${c.user.mustChangePassword ? '<p class="hint" style="color:var(--warn);margin:0 0 6px">当前使用的是临时密码，建议立即修改云端密码。</p>' : ''}
        <div class="row" style="gap:6px;flex-wrap:wrap">
          <input data-old-pass placeholder="原密码" type="password" style="padding:6px 8px;border:1px solid var(--line);border-radius:8px">
          <input data-new-pass placeholder="新密码（至少8位且非纯数字）" type="password" style="padding:6px 8px;border:1px solid var(--line);border-radius:8px">
          <button class="btn btn-xs" data-change-pass>修改云端密码</button>
        </div>
      </div>` : ''}
      <p class="hint">云端登录会话 30 天有效，到期重新登录即可；本机题库不受影响。</p>
      <div class="row" style="gap:6px;margin-top:8px">
        <input data-cname placeholder="班级名，如 高一(1)班" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <button class="btn" data-create>创建班级</button>
      </div>
      <p class="hint" data-online>在线：-</p>
      <p class="hint" data-class>${c.class ? `班级：${esc(c.class.name)} · ${TERM.classCode} ${esc(formatCode(c.class.code || ''))}` : '还没有班级'}</p>
      <p class="hint">名单：每行「姓名,学号」；有名单后学生必须带学号</p>
      <textarea data-roster rows="3" placeholder="小明,01\n小红,02" style="width:100%;padding:8px;border:1px solid var(--line);border-radius:8px;font:inherit"></textarea>
      <button class="btn btn-xs" data-save-roster>保存名单</button>
      <div data-roster-codes class="hint" style="margin-top:8px"></div>
    </div>
    <div class="card">
      <h2>学生</h2>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <input data-code placeholder="8 位${TERM.classCode}" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-sname placeholder="学生姓名" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-sno placeholder="学号" style="padding:8px;border:1px solid var(--line);border-radius:8px;width:100px">
        <input data-scode placeholder="学生加入码" style="padding:8px;border:1px solid var(--line);border-radius:8px;width:130px">
        <button class="btn" data-join>加入班级</button>
      </div>
    </div>
    <div class="card">
      <h2>备份</h2>
      ${c.user?.role === 'admin' ? `<button class="btn" data-backup>立即备份</button>
      <button class="btn" data-restore>恢复最近备份</button>
      <div data-bk class="hint"></div>` : '<p class="hint" style="margin:0">整库备份仅服务端管理员可用。老师请用本地「备份与恢复」导出自己的数据。</p>'}
    </div>
    ${c.user?.role === 'admin' ? `<details class="card" data-admin-panel>
      <summary style="cursor:pointer;font-weight:600">服务端管理：账号 / 班级 / 审计</summary>
      <div class="row" style="gap:6px;flex-wrap:wrap;margin-top:8px">
        <input data-admin-uname placeholder="新老师姓名" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-admin-uaccount placeholder="登录账号" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-admin-upass placeholder="初始密码（留空自动生成）" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <button class="btn" data-admin-create-user>建老师账号</button>
        <button class="btn btn-xs" data-admin-refresh>刷新</button>
      </div>
      <div data-admin-body class="hint" style="margin-top:10px">加载中…</div>
    </details>` : ''}
    <details class="card">
      <summary style="cursor:pointer;font-weight:600">首次初始化服务端管理员</summary>
      <p class="hint">只有部署方设置 ADMIN_BOOTSTRAP_CODE 后可用；已有管理员后自动关闭。</p>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <input data-admin-name placeholder="管理员姓名" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-admin-user placeholder="管理员账号" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-admin-pass placeholder="密码" type="password" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <input data-admin-code placeholder="引导码" style="padding:8px;border:1px solid var(--line);border-radius:8px">
        <button class="btn" data-admin-bootstrap>创建管理员</button>
      </div>
    </details>
    <div class="card">
      <h2>文件上传</h2>
      <input type="file" data-file style="font-size:var(--f-sm)">
      <button class="btn" data-upload>上传</button>
      <div data-progress class="hint"></div>
      <div data-upload-progress></div>
    </div>
    <div class="card">
      <h2>同步</h2>
      <div class="row" style="gap:6px">
        <button class="btn btn-primary" data-push>推送我的题</button>
        <button class="btn" data-pull>拉取云端</button>
        <button class="btn" data-presence>在线人数</button>
      </div>
      <p class="hint" style="margin:10px 0 4px">试题篮（攒着要组卷的题）跟着云端账号走，多设备接着攒。改动会自动上传，这里也能手动同步：</p>
      <div class="row" style="gap:6px">
        <button class="btn" data-cart-push>上传试题篮</button>
        <button class="btn" data-cart-pull>下载试题篮</button>
        <span class="hint" data-cart-state></span>
      </div>
      <div data-out style="margin-top:10px"></div>
    </div>`;

  const beat = async () => { try { const r = await cloud.presence(deviceId); const n = el.querySelector('[data-online]'); if (n) n.textContent = `在线：${r.total} 人（老师 ${r.roles.teacher} · 学生 ${r.roles.student}）`; } catch { /* 离线时保持 */ } };
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  beat(); heartbeatTimer = setInterval(() => { if (!el.isConnected) { clearInterval(heartbeatTimer); return; } beat(); }, 30000);
  const paintRoster = (r) => {
    const ta = el.querySelector('[data-roster]');
    const box = el.querySelector('[data-roster-codes]');
    if (ta) ta.value = (r.roster || []).map((x) => `${x.name},${x.studentNo || ''}`).join('\n');
    if (box) {
      box.innerHTML = !r.roster?.length ? '名单为空：学生可凭班级码加入；保存名单后会为每人生成一次性加入码。'
        : r.roster.map((x) => `<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:3px 0;border-bottom:1px solid var(--line-soft)">
            <span>${esc(x.name)}${x.studentNo ? `（${esc(x.studentNo)}）` : ''}</span>
            <code style="background:#f2f4f8;padding:1px 6px;border-radius:5px">${esc(formatCode(x.joinCode || ''))}</code>
            <span style="color:${x.usedAt ? 'var(--ok)' : 'var(--ink-3)'}">${x.usedAt ? '已使用' : '未使用'}</span>
            <button class="btn btn-xs" data-reset-student data-name="${esc(x.name)}" data-no="${esc(x.studentNo || '')}">重置凭证</button>
          </div>`).join('');
    }
  };
  if (c.class?.id) cloud.getRoster().then(paintRoster).catch(() => {});

  const paintAdmin = async () => {
    const body = el.querySelector('[data-admin-body]');
    if (!body) return;
    body.textContent = '加载中…';
    try {
      const [ov, us, cs, au] = await Promise.all([cloud.admin.overview(), cloud.admin.users(), cloud.admin.classes(), cloud.admin.audit(50)]);
      body.innerHTML = `<div class="row" style="gap:12px;flex-wrap:wrap;margin-bottom:8px">
          <b>用户 ${ov.counts.users}</b><span>老师 ${ov.counts.teachers}</span><span>学生 ${ov.counts.students}</span><span>管理员 ${ov.counts.admins}</span><span>班级 ${ov.counts.classes}</span>
        </div>
        <h3 style="font-size:14px;margin:10px 0 4px">账号</h3>
        <table style="width:100%;font-size:12px"><thead><tr><th>姓名</th><th>账号</th><th>角色</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${us.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${esc(u.username)}</td><td>${esc(u.role)}</td><td>${u.status === 'disabled' ? '停用' : '正常'}</td><td>
          <button class="btn btn-xs" data-admin-status data-id="${esc(u.id)}" data-status="${u.status === 'disabled' ? 'active' : 'disabled'}">${u.status === 'disabled' ? '启用' : '停用'}</button>
          <button class="btn btn-xs" data-admin-reset data-id="${esc(u.id)}" data-name="${esc(u.name)}">重置密码</button>
        </td></tr>`).join('')}</tbody></table>
        <h3 style="font-size:14px;margin:12px 0 4px">班级</h3>
        <table style="width:100%;font-size:12px"><thead><tr><th>班级</th><th>老师</th><th>名单/成员</th><th>操作</th></tr></thead><tbody>
        ${cs.classes.map((x) => `<tr><td>${esc(x.name)} <span class="mono">${esc(formatCode(x.code))}</span></td><td>${esc(x.teacherName)}</td><td>${x.rosterCount}/${x.memberCount}</td><td>${x.active ? `<button class="btn btn-xs" data-admin-archive data-id="${esc(x.id)}" data-name="${esc(x.name)}">归档</button>` : '已归档'}</td></tr>`).join('')}</tbody></table>
        <h3 style="font-size:14px;margin:12px 0 4px">审计（最近 50 条）</h3>
        <div style="max-height:220px;overflow:auto">${au.audit.map((a) => `<div style="padding:2px 0;border-bottom:1px solid var(--line-soft)"><span class="mono">${esc(a.at || '')}</span> ${esc(a.action || '')} <span class="mono">${esc(a.targetId || '')}</span></div>`).join('') || '暂无审计'}</div>`;
    } catch (e) {
      body.textContent = humanError(e);
    }
  };
  el.querySelector('[data-admin-refresh]')?.addEventListener('click', paintAdmin);
  el.querySelector('[data-admin-create-user]')?.addEventListener('click', async () => {
    try {
      const r = await cloud.admin.createUser({ name: val('[data-admin-uname]'), username: val('[data-admin-uaccount]'), password: val('[data-admin-upass]'), role: 'teacher' });
      toast(`老师已创建；初始密码：${r.initialPassword}`, 8000);
      await paintAdmin();
    } catch (e) { toastError(e); }
  });
  el.querySelector('[data-admin-panel]')?.addEventListener('click', async (ev) => {
    const status = ev.target.closest('[data-admin-status]');
    if (status) {
      const disable = status.dataset.status === 'disabled';
      if (!(await confirmAction(disable ? '停用这个账号？该账号会立即退出。' : '重新启用这个账号？', { title: '账号状态', okText: disable ? '停用' : '启用' }))) return;
      try { await cloud.admin.setStatus(status.dataset.id, status.dataset.status); toast('已更新'); await paintAdmin(); } catch (e) { toastError(e); }
      return;
    }
    const reset = ev.target.closest('[data-admin-reset]');
    if (reset) {
      if (!(await confirmAction(`重置 ${reset.dataset.name} 的密码？旧会话会立即失效。`, { title: '重置密码', okText: '重置' }))) return;
      try { const r = await cloud.admin.resetPassword(reset.dataset.id); toast(`新临时密码：${r.initialPassword}`, 8000); await paintAdmin(); } catch (e) { toastError(e); }
      return;
    }
    const archive = ev.target.closest('[data-admin-archive]');
    if (archive) {
      if (!(await confirmAction(`归档班级 ${archive.dataset.name}？学生将不能再用班级码进入。`, { title: '归档班级', okText: '归档' }))) return;
      try { await cloud.admin.archiveClass(archive.dataset.id); toast('已归档'); await paintAdmin(); } catch (e) { toastError(e); }
    }
  });
  if (c.user?.role === 'admin') paintAdmin();

  const val = (sel) => el.querySelector(sel)?.value?.trim() || '';
  const out = (html) => { el.querySelector('[data-out]').innerHTML = html; };
  el.querySelector('[data-save-server]').onclick = () => { try { cloud.setServer(val('[data-server]')); toast('服务器地址已保存'); } catch (e) { toast(humanError(e)); } };
  el.querySelector('[data-use-current]').onclick = async () => { cloud.setServer(cloud.defaultServer()); toast('已恢复为当前站点地址'); await render(el); };
  el.querySelector('[data-reg]').onclick = async () => {
    try { await cloud.registerTeacher(val('[data-name]'), val('[data-user]'), val('[data-pass]'), val('[data-invite]')); toast('注册成功'); await render(el); } catch (e) { toastError(e); }
  };
  el.querySelector('[data-login]').onclick = async () => {
    try { await cloud.loginTeacher(val('[data-user]'), val('[data-pass]')); toast('登录成功'); await render(el); } catch (e) { toastError(e); }
  };
  el.querySelector('[data-change-pass]')?.addEventListener('click', async () => {
    const oldPass = val('[data-old-pass]');
    const newPass = val('[data-new-pass]');
    if (!oldPass || !newPass) return toast('请填写原密码和新密码');
    try {
      await cloud.changePassword(oldPass, newPass);
      toast('云端密码已修改');
      await render(el);
    } catch (e) { toastError(e); }
  });
  el.querySelector('[data-admin-bootstrap]')?.addEventListener('click', async () => {
    try {
      await cloud.bootstrapAdmin(val('[data-admin-name]'), val('[data-admin-user]'), val('[data-admin-pass]'), val('[data-admin-code]'));
      toast('管理员已创建');
      await render(el);
    } catch (e) { toastError(e); }
  });
  el.querySelector('[data-logout]').onclick = async () => { await cloud.logout(); toast('已退出'); await render(el); };
  el.querySelector('[data-create]').onclick = async () => {
    try { await cloud.createClass(val('[data-cname]')); toast('班级已建'); await render(el); } catch (e) { toastError(e); }
  };
  el.querySelector('[data-join]').onclick = async () => {
    try { await cloud.joinStudent(normalizeCode(val('[data-code]')), val('[data-sname]'), val('[data-sno]'), val('[data-scode]')); toast('已加入'); await render(el); } catch (e) { toastError(e); }
  };
  el.querySelector('[data-roster-codes]')?.addEventListener('click', async (ev) => {
    const b = ev.target.closest('[data-reset-student]');
    if (!b) return;
    if (!(await confirmAction(`重置 ${b.dataset.name} 的学生凭证？旧设备会立刻退出，旧加入码作废。`, { title: '重置学生凭证', okText: '重置' }))) return;
    try {
      const r = await cloud.resetStudentCredential(b.dataset.name, b.dataset.no);
      toast(`已重置，新加入码：${r.joinCode}`);
      paintRoster(await cloud.getRoster());
    } catch (e) { toastError(e); }
  });
  el.querySelector('[data-backup]')?.addEventListener('click', async () => {
    try { const r = await cloud.backup(); el.querySelector('[data-bk]').textContent = `备份成功：${r.id}（${(r.size / 1024).toFixed(0)} KB）`; toast('备份成功'); } catch (e) { el.querySelector('[data-bk]').textContent = humanError(e); }
  });
  el.querySelector('[data-restore]')?.addEventListener('click', async () => {
    if (!(await confirmAction(CONFIRM.restoreBackup, { title: '恢复备份', okText: '恢复' }))) return;
    try { const list = await cloud.listBackups(); if (!list.backups?.length) return toast('没有备份'); await cloud.restore(list.backups[0].id); el.querySelector('[data-bk]').textContent = '已恢复最近备份'; toast('恢复完成'); } catch (e) { el.querySelector('[data-bk]').textContent = humanError(e); }
  });
  el.querySelector('[data-upload]').onclick = async () => {
    const f = el.querySelector('[data-file]').files?.[0]; if (!f) return toast('先选文件');
    const host = el.querySelector('[data-progress]'); const btn = el.querySelector('[data-upload]'); btn.disabled = true;
    const upP = createProgress(el.querySelector('[data-upload-progress]'));
    upP.busy('正在上传…');
    try {
      const r = await cloud.uploadFile(f, { onProgress: (done, total) => {
        host.textContent = `${(done / 1024 / 1024).toFixed(1)} / ${(total / 1024 / 1024).toFixed(1)} MB`;
        upP.step(done, total, '正在上传…');
      } });
      host.textContent = `上传完成：${r.name}（${(r.size / 1024 / 1024).toFixed(1)} MB）`;
      upP.done(`上传完成：${r.name}`);
      toast('上传完成');
    } catch (e) { host.textContent = humanError(e); upP.fail('上传失败：' + humanError(e)); } finally { btn.disabled = false; }
  };
  el.querySelector('[data-save-roster]').onclick = async () => {
    const students = val('[data-roster]').split(/\n+/).map((line) => { const [name, studentNo = ''] = line.split(/[,，]/); return { name: name.trim(), studentNo: studentNo.trim() }; }).filter((x) => x.name);
    try { const r = await cloud.setRoster(students); paintRoster(r); toast(`名单已保存：${r.count} 人`); } catch (e) { toastError(e); }
  };
  el.querySelector('[data-push]').onclick = async () => {
    try {
      const r = await cloud.pushMine();
      out(`<div class="hint">推送 ${r.pushed} 条，接受 ${r.accepted.length} 条，冲突 ${r.conflicts.length} 条，未采纳 ${(r.rejected ?? []).length} 条</div>${(r.rejected ?? []).length ? `<div class="card" style="margin-top:8px"><b>未采纳</b>${r.rejected.map((x) => `<p class="hint">第 ${esc(String(x.entityId))} 条：${x.reason === 'not_owner' ? '不是你的题' : x.reason === 'not_member' ? '不属于这个班' : x.reason === 'unsupported_entity' ? '暂不支持这类数据' : x.reason === 'missing_id' ? '缺少题号' : esc(x.reason)}</p>`).join('')}</div>` : ''}${r.conflicts.map((cf, i) => `
        <div class="card" style="margin-top:8px">
          <b>冲突 ${i + 1}</b>
          <p>本机：${esc(String(cf.local?.stem || '').slice(0, 120))}</p>
          <p>本机答案：${esc(String(cf.local?.parts?.[0]?.answer || cf.local?.answer || '').slice(0, 80))}</p>
          <p>本机时间：${esc(cf.localAt || cf.local?.updatedAt || '')}</p>
          <p>云端：${esc(String(cf.cloud?.stem || '').slice(0, 120))}</p>
          <p>云端答案：${esc(String(cf.cloud?.parts?.[0]?.answer || cf.cloud?.answer || '').slice(0, 80))}</p>
          <p>云端时间：${esc(cf.cloudAt || cf.cloud?.updatedAt || '')}</p>
          <button class="btn btn-xs" data-local="${i}">用本机</button>
          <button class="btn btn-xs" data-cloud="${i}">用云端</button>
        </div>`).join('')}`);
      el.querySelectorAll('[data-local]').forEach((b) => {
        b.onclick = async () => {
          const card = b.closest('.card');
          try {
            await cloud.resolveLocal(r.conflicts[Number(b.dataset.local)]);
            if (card) card.innerHTML = '<span class="badge ok">已保留本机版本并同步到云端</span>';
            toast('已用本机版本');
          } catch (e) { toastError(e); }
        };
      });
      el.querySelectorAll('[data-cloud]').forEach((b) => {
        b.onclick = async () => {
          const card = b.closest('.card');
          try {
            await cloud.resolveCloud(r.conflicts[Number(b.dataset.cloud)]);
            if (card) card.innerHTML = '<span class="badge ok">已采用云端版本覆盖本机</span>';
            toast('已用云端版本');
          } catch (e) { toastError(e); }
        };
      });
    } catch (e) { out(`<span class="badge bad">${esc(humanError(e))}</span>`); }
  };
  el.querySelector('[data-pull]').onclick = async () => {
    try { const r = await cloud.pull(); out(`<div class="hint">拉取 ${r.changes.length} 条${r.failed?.length ? `，${r.failed.length} 条失败，游标停在失败前` : ''}</div>`); } catch (e) { out(`<span class="badge bad">${esc(humanError(e))}</span>`); }
  };
  el.querySelector('[data-presence]').onclick = async () => {
    try { const r = await cloud.presence(); out(`<div class="hint">在线 ${r.total} 人（老师 ${r.roles.teacher} · 学生 ${r.roles.student}）</div>`); } catch (e) { out(`<span class="badge bad">${esc(humanError(e))}</span>`); }
  };
  const cartState = el.querySelector('[data-cart-state]');
  const paintCartState = () => {
    if (!cartState) return;
    const st = cartSync.state();
    cartState.textContent = st.loggedIn ? (st.pending ? '有改动待上传…' : '已登录 · 自动同步中') : '未登录云端账号（仅本机）';
  };
  paintCartState();
  el.querySelector('[data-cart-push]').onclick = async () => {
    if (!cloud.state().token) return out('<span class="badge warn">先登录云端账号</span>');
    try {
      const r = await cartSync.push();
      out(r.ok ? `<div class="hint">试题篮已上传：${r.count} 题（版本 ${r.rev}）</div>` : `<span class="badge warn">${esc(r.reason || '上传失败')}</span>`);
      paintCartState();
    } catch (e) { out(`<span class="badge bad">${esc(humanError(e))}</span>`); }
  };
  el.querySelector('[data-cart-pull]').onclick = async () => {
    if (!cloud.state().token) return out('<span class="badge warn">先登录云端账号</span>');
    try {
      const r = await cartSync.pull();
      out(r.applied
        ? `<div class="hint">已下载云端试题篮：${r.ids.length} 题</div>`
        : `<div class="hint">${r.reason === 'local_newer' ? '本机版本更新，已保留本机并上传云端' : esc(r.reason || '已是最新')}</div>`);
      paintCartState();
    } catch (e) { out(`<span class="badge bad">${esc(humanError(e))}</span>`); }
  };
}
