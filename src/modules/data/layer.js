// 数据层内核：每个 createDataLayer() 拥有独立适配器、身份与内部授权端口。
// 默认单例由 data/index.js 创建；隔离实例只服务测试与受控初始化原子性验证。
import { createMemoryAdapter } from './adapters/memory.js';
import { createIdbAdapter } from './adapters/idb.js';
import { humanError } from '../../ui/errors.js';

export const STORES = [
  'question', 'material', 'paper', 'template', 'lecture', 'board',
  'practice', 'attempt', 'assignment', 'user', 'class', 'audit',
  'ledger', 'concept', 'conceptEdge', 'settings', 'shareToken', 'boardSession', 'draft', 'sourceDoc', 'textbook',
  'chapter', 'assignmentSubmission', 'paperVersion', 'backup', 'questionFeedback', 'boardNote',
  // 试卷档案（2026-11-20）：只存索引（卷名/题号列表/A3 版式），不复制任何一道题。
  // 和组卷的 paper 表分开：paper 是"我出的卷"，paperArchive 是"录进来的整卷"。
  'paperArchive',
  // 检索索引表（docs/检索方案.md）：每题一条轻量元数据，倒排靠 searchDoc.terms 的 multiEntry 索引
  'searchDoc',
];
/** 谁引用谁（软删时用来提示"被 3 张卷子用着"） */
const REFERENCES = {
  question: [
    { table: 'paper', list: 'items', key: 'questionId' },
    { table: 'lecture', list: 'blocks', key: 'refId' },
  ],
};
const OWNED = new Set(['question', 'material', 'paper', 'paperArchive', 'paperVersion', 'template', 'lecture', 'board', 'boardNote', 'practice', 'concept', 'conceptEdge', 'chapter', 'draft', 'sourceDoc', 'textbook', 'attempt', 'assignment', 'assignmentSubmission', 'searchDoc']);
const SYNC_TABLES = new Set(['assignment', 'attempt', 'assignmentSubmission']);

export function createDataLayer({ initialAdapter = null, authPort = null, mappingPort = null, accountPort = null } = {}) {
  let adapter = initialAdapter;
  let opened = false;
  let actor = { id: null, role: 'guest', name: '未登录' };
  let adminOverride = false;
  const PORTS = { auth: authPort, mapping: mappingPort, account: accountPort };

function fail(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
  }
  
  function uid(prefix) {
    const t = Date.now().toString(36);
    const r = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${t}${r}`;
  }
  
  /* ---------------- 身份（临时由外壳注入；批 1 后期交给 auth） ---------------- */
  
  const ACTOR_ROLES = new Set(['guest', 'student', 'teacher', 'admin']);
  const AUTH_SCOPES = new Set(['auth', 'mapping', 'account']);
  function requireInternal(scope, capability) {
    if (!AUTH_SCOPES.has(scope)) throw fail('E_FORBIDDEN', '未知的内部授权范围');
    const bound = PORTS[scope];
    if (!bound || capability !== bound) throw fail('E_FORBIDDEN', '仅限受控内部入口调用');
  }
  /** 身份只能由 auth 凭内部端口设置；不接受任意模块伪造 id/role。 */
  function setActor(capability, next) {
    requireInternal('auth', capability);
    if (!next || typeof next !== 'object') throw fail('E_VALIDATION', '身份参数无效');
    const role = String(next.role ?? '');
    if (!ACTOR_ROLES.has(role)) throw fail('E_VALIDATION', '身份角色无效');
    const id = next.id == null || next.id === '' ? null : String(next.id);
    if (role === 'guest') {
      if (id !== null) throw fail('E_VALIDATION', '访客身份不能携带用户 ID');
      actor = { id: null, role: 'guest', name: String(next.name ?? '未登录') };
    } else {
      if (!id) throw fail('E_VALIDATION', '已登录身份缺少用户 ID');
      actor = { id, role, name: String(next.name ?? '') };
    }
    return { ...actor };
  }
  function getActor() {
    return { ...actor };
  }
  
  /* ---------------- 打开仓库 ---------------- */
  
  async function open(opts = {}) {
    if (opened) return;
    if (!adapter) {
      adapter = opts.adapter ?? initialAdapter
        ?? (typeof indexedDB !== 'undefined' ? createIdbAdapter() : createMemoryAdapter());
    }
    await adapter.init(STORES);
    opened = true;
  }
  
  function need() {
    if (!adapter) throw fail('E_NOT_OPEN', 'data 还没打开，先 await open()');
    return adapter;
  }
  
  /* ---------------- 可见性 ---------------- */
  
  /** 系统表：没有"归谁"，由地基服务读写（登录前也要能查 user/class） */
  const SYSTEM_TABLES = new Set([
    'user', 'class', 'settings', 'audit', 'ledger', 'shareToken', 'questionFeedback', 'searchDoc'
  ]);
  const ADMIN_ONLY_TABLES = new Set(['ledger', 'shareToken']);
  
  /** 管理员「全库视图」：打开后能看所有老师的私有内容。开关动作由 account 写审计（D58）。 */
  function setAdminOverride(capability, on) {
    requireInternal('account', capability);
    adminOverride = Boolean(on);
    return adminOverride;
  }
  function getAdminOverride(capability) {
    requireInternal('account', capability);
    return adminOverride;
  }
  /** 关闭全库视图是 fail-closed 操作，普通模块调用也不会放大权限。 */
  function clearAdminOverride() {
    adminOverride = false;
    return false;
  }
  
  /* ---------------- 系统设置 key 策略 ---------------- */
  
  /** settings 的 key 级策略：session/classIdMap 为受控内部状态，adminView 仅管理员可读写，
   * 其余已知本地设置（试题篮、查重开关、OCR 配置、修正资产、复习记录、讲评进度、备份时间）
   * 属于设备本地状态，不承载账号权限；未知 key 不视为授权来源。 */
  const RESTRICTED_SETTINGS = new Set(['session', 'classIdMap']);
  const ADMIN_SETTINGS = new Set(['adminView']);
  const LOCAL_SETTINGS = new Set([
    'cart', 'dedupe', 'ocr', 'correctionAsset', 'autoBackupAt', 'backup:lastExport',
  ]);
  const LOCAL_SETTING_PREFIXES = ['paperSession:', 'drill-review:'];
  
  function settingsKey(id_) {
    return String(id_ ?? '');
  }
  function settingsPolicy(id_) {
    const key = settingsKey(id_);
    if (RESTRICTED_SETTINGS.has(key)) return { mode: 'internal' };
    if (ADMIN_SETTINGS.has(key)) return { mode: 'admin' };
    if (LOCAL_SETTINGS.has(key) || LOCAL_SETTING_PREFIXES.some((p) => key.startsWith(p))) return { mode: 'local' };
    return { mode: 'unknown' };
  }
  function assertSettingsRead(table, id_) {
    if (table !== 'settings') return;
    const p = settingsPolicy(id_);
    if (p.mode === 'internal') throw fail('E_FORBIDDEN', '系统受控设置不允许通过通用接口读取');
    if (p.mode === 'admin' && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能读取该设置');
  }
  function assertSettingsWrite(table, id_) {
    if (table !== 'settings') return;
    const p = settingsPolicy(id_);
    if (p.mode === 'internal') throw fail('E_FORBIDDEN', '系统受控设置不允许通过通用接口修改');
    if (p.mode === 'admin' && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能修改该设置');
    // 未登记 key 只作为设备本地状态（不参与任何授权判断），允许常规写入。
  }
  function settingsVisible(row) {
    if (!row) return false;
    if (settingsPolicy(row.id).mode === 'internal') return false;
    if (settingsPolicy(row.id).mode === 'admin' && actor.role !== 'admin') return false;
    return true;
  }
  
  function normalizeLocalClassIds(ids) {
    return [...new Set((Array.isArray(ids) ? ids : []).map((x) => String(x || '')).filter(Boolean))].sort();
  }
  
  /* user / class 属于认证与班级系统表。通用读写必须收口：
   * - user 只能本人或管理员读，且永远不返回密码哈希、盐、失败计数等认证字段；
   * - class 邀请码与花名册只给管理员和本班教师，学生只拿班级身份。
   * 这不是同源脚本沙箱（PWA 前端模块共享执行环境），跨账号边界由云端服务端负责；
   * 目的是防止普通业务模块误读敏感字段或误改他人归属。 */
  const AUTH_SECRET_FIELDS = new Set(['salt', 'passwordHash', 'iterations', 'failedCount', 'lockedUntil', 'studentKeyHash', 'keyHash']);
  const ADMIN_USER_FIELDS = ['id', 'role', 'name', 'account', 'studentNo', 'classIds', 'status', 'quota', 'mustChangePassword', 'createdAt', 'updatedAt'];
  const SELF_USER_FIELDS = ['id', 'role', 'name', 'account', 'studentNo', 'classIds', 'status', 'mustChangePassword', 'createdAt', 'updatedAt'];
  const MIN_USER_FIELDS = ['id', 'name', 'role'];
  const ADMIN_WRITABLE_USER_FIELDS = new Set(['quota', 'name', 'classIds', 'studentNo']);
  
  function pickFields(row, fields) {
    const out = {};
    for (const f of fields) if (f in row) out[f] = row[f];
    return out;
  }
  
  function maskUserAccount(account) {
    const raw = String(account ?? '');
    if (/^1\d{10}$/.test(raw)) return raw.slice(0, 3) + '****' + raw.slice(7);
    return raw;
  }
  
  function projectUser(row) {
    if (!row) return null;
    if (actor.role === 'admin') {
      const out = pickFields(row, ADMIN_USER_FIELDS);
      if ('account' in out) out.account = maskUserAccount(out.account);
      return out;
    }
    if (row.id === actor.id) return pickFields(row, SELF_USER_FIELDS);
    return pickFields(row, MIN_USER_FIELDS);
  }
  
  function projectClass(row) {
    if (!row) return null;
    if (actor.role === 'admin') return row;
    if ((row.teacherIds ?? []).includes(actor.id)) return row;
    // 学生（及其他非本班教师）：只给班级身份，不给邀请码、花名册、教师归属。
    return pickFields(row, ['id', 'name', 'grade', 'archivedAt']);
  }
  
  function projectRow(table, row) {
    if (!row) return null;
    if (table === 'user') return projectUser(row);
    if (table === 'class') return projectClass(row);
    return row;
  }
  
  function canSee(row, table) {
    if (!row) return false;
    if (table === 'user') return actor.role === 'admin' || row.id === actor.id;
    if (table === 'class') {
      if (actor.role === 'admin') return true;
      if ((row.teacherIds ?? []).includes(actor.id)) return true;
      return actor.role === 'student' && (row.members ?? []).some((m) => m.studentId === actor.id);
    }
    // 审计记录不是公开系统资料：管理员可查全量，普通账号只能查自己产生的记录。
    if (table === 'audit') return actor.role === 'admin' || Boolean(actor.id && row.actorId === actor.id);
    // 反馈只对反馈发起人、题目所有者和管理员可见。
    if (table === 'questionFeedback') return actor.role === 'admin' || Boolean(actor.id && (row.fromUserId === actor.id || row.toUserId === actor.id));
    // 账目和分享凭据属于管理数据，不通过通用接口向普通账号开放。
    if (ADMIN_ONLY_TABLES.has(table)) return actor.role === 'admin';
    // 主管理员可为平台治理、内容审核和故障排查查看教师私有题及其检索索引。
    // 普通教师仍只能看自己的题或校本共享题；学生仍不能借索引读取教师私有内容。
    if (table === 'searchDoc') {
      return actor.role === 'admin' || Boolean(actor.id && row.ownerId === actor.id) || row.visibility === 'school';
    }
    if (table === 'question' && actor.role === 'admin') return true;
    if (table && SYSTEM_TABLES.has(table)) return true;
    if (adminOverride && actor.role === 'admin') return true;   // D58：全库视图（临时、留痕）
    if (row.ownerId === actor.id) return true;        // 自己的
    // attempt 的可见性必须由 visibleRow() 按当前班级任课关系异步核验；
    // 不在通用同步权限判断中按教师身份直接放行。
    // 学生只能读取自己的作业提交；校本可见不能让学生互相查看成绩。
    if (table === 'assignmentSubmission' && actor.role === 'student') return row.ownerId === actor.id;
    if (row.visibility === 'school') return true;      // 公共题库
    return false;                                      // 私有池：普通教师/学生默认看不到他人私有题
  }
  
  // attempt 是学生个人作答记录：教师只能看自己当前管理班级中的历史作答。
  // 这里异步核对本地班级归属，不能仅凭 teacher 身份放行整张作答表。
  async function canSeeStudentRecord(row) {
    if (!row || !actor.id) return false;
    if (row.ownerId === actor.id || row.studentId === actor.id) return true;
    if (actor.role !== 'teacher') return false;
    // 不能仅因自己曾布置过作业就读取学生历史作答；
    // 必须仍是该作答所属班级的当前任课教师（下方按当前班级名单核验）。
    const ids = normalizeLocalClassIds(row.classIds ?? (row.classId ? [row.classId] : []));
    if (!ids.length) return false;
    const studentId = String(row.studentId ?? row.ownerId ?? '');
    if (!studentId) return false;
    for (const id of ids) {
      const cls = await need().get('class', id).catch(() => null);
      // 教师和学生都必须仍属于这条历史作答对应的班级。
      // 学生转班/退班/被移出后，旧班教师不能继续查看其个人成绩。
      const teacherStillAssigned = cls && !cls.deleted && (cls.teacherIds ?? []).includes(actor.id);
      const studentStillEnrolled = cls && (cls.members ?? []).some((m) => String(m.studentId) === studentId);
      if (teacherStillAssigned && studentStillEnrolled) return true;
    }
    return false;
  }

  async function visibleRow(row, table) {
    if (table === 'attempt' || table === 'assignmentSubmission') return canSeeStudentRecord(row);
    return canSee(row, table);
  }

  function matches(row, where = {}) {
    for (const [k, v] of Object.entries(where)) {
      if (Array.isArray(v)) { if (!v.includes(row[k])) return false; }
      else if (v && typeof v === 'object' && 'in' in v) { if (!v.in.includes(row[k])) return false; }
      else if (row[k] !== v) return false;
    }
    return true;
  }
  
  /* ---------------- 读 ---------------- */
  
  async function get(table, id_) {
    assertSettingsRead(table, id_);
    const row = await need().get(table, id_);
    if (!row || row.deleted) return null;
    if (table === 'settings' && !settingsVisible(row)) throw fail('E_FORBIDDEN', '该设置项不可读取');
    if (!(await visibleRow(row, table))) throw fail('E_NOT_FOUND', '没有这条数据');  // 不是"拒绝"，是"没有"
    return projectRow(table, row);
  }
  
  async function list(table, q = {}) {
    const { where = {}, order = 'updatedAt', desc = true, limit = 500, offset = 0, includeDeleted = false } = q;
    const all = await need().all(table);
    let rows = all.filter((r) => (includeDeleted ? true : !r.deleted))
      .filter((r) => (table === 'settings' ? settingsVisible(r) : true))
      .filter((r) => matches(r, where));
    const visibility = await Promise.all(rows.map((r) => visibleRow(r, table)));
    rows = rows.filter((r, i) => visibility[i]);
    rows.sort((a, b) => {
      const av = a[order] ?? 0, bv = b[order] ?? 0;
      return (av > bv ? 1 : av < bv ? -1 : 0) * (desc ? -1 : 1);
    });
    return { rows: rows.slice(offset, offset + limit).map((r) => projectRow(table, r)), total: rows.length };
  }
  
  async function count(table, q = {}) {
    return (await list(table, { ...q, limit: 0 })).total;
  }
  
  /* ---------------- 大题库读取：按索引 / 游标 / 批量取（docs/检索方案.md） ----------------
   * 老代码 list() 为拿 20 条会把整表 getAll() 进内存。下面四个只读通道让检索层
   * 做到「先拿题号，再按题号取这一屏」，浏览器走 IndexedDB 原生索引/游标，
   * 内存适配器（Node 测试）给出等价实现，行为一致。
   */
  
  async function countRows(table) {
    const a = need();
    if (typeof a.count === 'function') return a.count(table);
    return null;
  }
  
  async function getMany(table, ids = []) {
    const a = need();
    const out = [];
    for (const id of ids) {
      if (table === 'settings') assertSettingsRead(table, id);
      const row = await a.get(table, id);
      // 保持与 get() 一致的可见性规则，不能因为走批量就绕开权限
      if (row && !row.deleted && (table !== 'settings' || settingsVisible(row)) && await visibleRow(row, table)) {
        out.push(projectRow(table, row));
      }
    }
    return out;
  }
  
  async function byIndex(table, name, value, limit = 10000) {
    const a = need();
    const visible = (row) => Boolean(row && !row.deleted && canSee(row, table) && (table !== 'settings' || settingsVisible(row)));
    if (table !== 'attempt' && typeof a.byIndex === 'function') {
      // 适配器先按索引定位，再在权限过滤后应用 limit，避免私有记录占满结果页。
      const r = await a.byIndex(table, name, value, limit, visible);
      if (r !== null) return r.map((row) => projectRow(table, row));
    }
    const all = await a.all(table);
    const matched = all.filter((row) => !row.deleted && (table !== 'settings' || settingsVisible(row))
      && (Array.isArray(row[name]) ? row[name].includes(value) : row[name] === value));
    const checks = await Promise.all(matched.map((row) => visibleRow(row, table)));
    return matched.filter((row, i) => checks[i]).slice(0, limit).map((row) => projectRow(table, row));
  }
  
  async function scan(table, { index = null, desc = true, offset = 0, limit = 100 } = {}) {
    const a = need();
    const visible = (row) => Boolean(row && !row.deleted && canSee(row, table) && (table !== 'settings' || settingsVisible(row)));
    if (table !== 'attempt' && typeof a.scan === 'function') {
      const r = await a.scan(table, { index, desc, offset, limit, filter: visible });
      if (r !== null) return r.map((row) => projectRow(table, row));
    }
    const candidates = (await a.all(table)).filter((row) => row && !row.deleted && (table !== 'settings' || settingsVisible(row)));
    const checks = await Promise.all(candidates.map((row) => visibleRow(row, table)));
    const all = candidates.filter((row, i) => checks[i]);
    const key = index || 'updatedAt';
    all.sort((x, y) => ((x[key] ?? 0) > (y[key] ?? 0) ? 1 : (x[key] ?? 0) < (y[key] ?? 0) ? -1 : 0) * (desc ? -1 : 1));
    return all.slice(offset, offset + limit).map((row) => projectRow(table, row));
  }
  
  /* ---------------- 写 ---------------- */
  
  async function accountUpdateUser(capability, id_, patch) {
    requireInternal('account', capability);
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能修改账号');
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw fail('E_VALIDATION', '账号修改内容无效');
    const allowed = new Set(['role', 'status', 'quota', 'name', 'classIds', 'studentNo']);
    if (Object.keys(patch).some((key) => !allowed.has(key))) throw fail('E_FORBIDDEN', '账号字段不允许通过此入口修改');
    if (patch.role !== undefined && !['admin', 'teacher', 'student'].includes(patch.role)) throw fail('E_VALIDATION', '账号角色无效');
    if (patch.status !== undefined && !['active', 'disabled'].includes(patch.status)) throw fail('E_VALIDATION', '账号状态无效');
    const a = need();
    const current = await a.get('user', id_);
    if (!current || current.deleted) throw fail('E_NOT_FOUND', '没有这个账号');
    const removesAdmin = current.role === 'admin' && current.status !== 'disabled'
      && ((patch.role !== undefined && patch.role !== 'admin') || patch.status === 'disabled');
    if (removesAdmin) {
      const admins = (await a.all('user')).filter((u) => !u.deleted && u.role === 'admin' && u.status !== 'disabled');
      if (admins.length <= 1) throw fail('E_FORBIDDEN', '这是最后一个管理员，不能降级或停用');
    }
    const next = { ...current, ...patch, id: current.id, updatedAt: Date.now(), rev: (current.rev ?? 0) + 1 };
    await a.put('user', next);
    return { id: next.id, role: next.role, status: next.status };
  }

  async function put(table, obj) {
    const a = need();
    const now = Date.now();
    const base = await (obj.id ? a.get(table, obj.id) : null);
    assertSettingsWrite(table, obj.id ?? base?.id);
  
    if (table === 'user') {
      if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能修改账号数据');
      for (const k of Object.keys(obj)) {
        if (k === 'id') continue;
        if (AUTH_SECRET_FIELDS.has(k) || !ADMIN_WRITABLE_USER_FIELDS.has(k)) {
          throw fail('E_FORBIDDEN', `账号字段 ${k} 只能通过 auth/account 的专用接口修改`);
        }
      }
    }
  
    if (table === 'audit') {
      if (!actor.id) throw fail('E_AUTH', '请先登录再写审计记录');
      if (obj.actorId && obj.actorId !== actor.id) throw fail('E_FORBIDDEN', '不能冒用其他账号写审计记录');
      if (base) throw fail('E_FORBIDDEN', '审计记录只能追加，不能覆盖');
    }
    if (ADMIN_ONLY_TABLES.has(table) && actor.role !== 'admin') {
      throw fail('E_FORBIDDEN', '只有管理员能修改此类系统数据');
    }
    if (table === 'questionFeedback') {
      if (!actor.id) throw fail('E_AUTH', '请先登录再提交反馈');
      if (!base) {
        if (obj.fromUserId !== actor.id || !obj.questionId || !obj.toUserId) throw fail('E_FORBIDDEN', '反馈发起人或目标题目无效');
        const question = await a.get('question', obj.questionId);
        if (!question || question.deleted || question.visibility !== 'school' || question.ownerId !== obj.toUserId || question.ownerId === actor.id) {
          throw fail('E_FORBIDDEN', '只能对其他教师拥有的可见题目提交反馈');
        }
      } else {
        const participant = actor.role === 'admin' || actor.id === base.fromUserId || actor.id === base.toUserId;
        if (!participant) throw fail('E_FORBIDDEN', '不能修改他人的反馈');
        const allowed = new Set(['id', 'status', 'resolvedAt']);
        if (Object.keys(obj).some((k) => !allowed.has(k))) throw fail('E_FORBIDDEN', '反馈内容与归属不能修改');
        if (actor.role !== 'admin' && obj.status !== 'ignored') throw fail('E_FORBIDDEN', '只有管理员能处理反馈状态');
      }
    }

    const row = {
      ...base,
      ...obj,
      id: obj.id ?? uid(table.slice(0, 1)),
      v: obj.v ?? base?.v ?? 1,
      rev: (base?.rev ?? 0) + 1,
      createdAt: base?.createdAt ?? now,
      updatedAt: now,
      deleted: obj.deleted ?? base?.deleted ?? false,
      deletedAt: obj.deletedAt ?? base?.deletedAt ?? null,
    };
    if (table === 'audit') row.actorId = actor.id;
  
    // 作业三表的本地班级一旦由调用方显式改动，从云端拉取留下的旧 cloudClassIds
    // 与 pending 标记立即失效：push 必须按当前本地 classIds 重新映射，不能把新数据
    // 继续发给旧云端班（历史 attempt/submission 的 classIds 不改写即保持原归属）。
    if (SYNC_TABLES.has(table) && (Array.isArray(obj.classIds) || obj.classId !== undefined)) {
      const nextIds = normalizeLocalClassIds(obj.classIds ?? (obj.classId ? [obj.classId] : []));
      const baseIds = normalizeLocalClassIds(base?.classIds ?? (base?.classId ? [base.classId] : []));
      if (nextIds.length !== baseIds.length || nextIds.some((x, i) => x !== baseIds[i])) {
        delete row.cloudClassIds;
        if ('classMappingPending' in row) delete row.classMappingPending;
      }
    }
  
    if (table === 'class') {
      if (!actor.id) throw fail('E_AUTH', '请先登录再管理班级');
      if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能管理班级');
      if (base && actor.role !== 'admin' && !(base.teacherIds ?? []).includes(actor.id)) {
        throw fail('E_FORBIDDEN', '只能修改自己管理的班级');
      }
      if (!base && actor.role !== 'admin') row.teacherIds = [actor.id];
      else if (base && actor.role !== 'admin') row.teacherIds = [...(base.teacherIds ?? [])];
    }
  
    if (OWNED.has(table)) {
      if (!actor.id) throw fail('E_AUTH', '请先登录再写数据');
      // 共享可见只代表可读取，不代表可修改。已有记录只能由原所有者更新；
      // 管理员的全库查看权限也不自动授予编辑权。跨用户的受控同步/恢复
      // 必须走独立的内部入口，不能借普通 put() 冒充所有者。
      if (base && base.ownerId !== actor.id) {
        throw fail('E_FORBIDDEN', '只能修改自己拥有的数据');
      }
      // 服务端/地基服务写死归属：调用方传什么都不算
      row.ownerId = base?.ownerId ?? actor.id;
      if (!row.visibility) row.visibility = 'private';
      if (!row.license) row.license = 'private';
    }
  
    await a.put(table, row);
    return { id: row.id, rev: row.rev };
  }
  
  /**
   * 写入题目的派生检索索引。管理员可为其获准查看的教师私有题重建索引，
   * 但索引归属始终从真实题目记录读取，不能由调用方伪造。
   */
  async function removeSearchIndex(questionId) {
    if (!actor.id) throw fail('E_AUTH', '请先登录');
    const a = need();
    const question = await a.get('question', String(questionId));
    const doc = await a.get('searchDoc', String(questionId));
    if (!question || !doc) return false;
    if (!question.ownerId || doc.ownerId !== question.ownerId) throw fail('E_FORBIDDEN', '检索索引与题目真实归属不一致');
    if (actor.role !== 'admin' && question.ownerId !== actor.id) throw fail('E_FORBIDDEN', '只能删除自己题目的检索索引');
    await a.put('searchDoc', { ...doc, deleted: true, deletedAt: Date.now(), updatedAt: Date.now(), rev: (doc.rev ?? 0) + 1 });
    return true;
  }

  async function indexSearchDoc(doc) {
    if (!doc?.id) throw fail('E_VALIDATION', '检索索引缺少题目 ID');
    if (!actor.id) throw fail('E_AUTH', '请先登录');
    const question = await need().get('question', doc.id);
    if (!question || question.deleted || !question.ownerId) {
      throw fail('E_NOT_FOUND', '检索索引对应的有效题目不存在');
    }
    if (actor.role === 'admin' || (actor.role === 'teacher' && (question.ownerId === actor.id || question.visibility === 'school'))) {
      const row = {
        ...doc,
        ownerId: question.ownerId,
        visibility: question.visibility ?? 'private',
        license: question.license ?? 'private',
      };
      await need().put('searchDoc', row);
      return { id: row.id };
    }
    return put('searchDoc', doc);
  }

  /** 软删；被引用时返回 references（不拦，只提示） */
  async function remove(table, id_) {
    assertSettingsWrite(table, id_);
    const row = await need().get(table, id_);
    if (!row || !(await visibleRow(row, table))) throw fail('E_NOT_FOUND', '没有这条数据');
    if (ADMIN_ONLY_TABLES.has(table) && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能删除此类系统数据');
    if (table === 'questionFeedback' && actor.role !== 'admin' && actor.id !== row.fromUserId && actor.id !== row.toUserId) throw fail('E_FORBIDDEN', '不能删除他人的反馈');
    if (table === 'user') throw fail('E_FORBIDDEN', '账号删除必须走管理员受控流程');
    if (table === 'class' && actor.role !== 'admin' && !(row.teacherIds ?? []).includes(actor.id)) {
      throw fail('E_FORBIDDEN', '只能删除自己管理的班级');
    }
    if (OWNED.has(table) && row.ownerId !== actor.id) throw fail('E_FORBIDDEN', '只能删除自己拥有的数据');
    const refs = [];
    for (const rule of REFERENCES[table] ?? []) {
      const all = await need().all(rule.table);
      for (const other of all) {
        if (other.deleted) continue;
        const list_ = other[rule.list] ?? [];
        const hit = list_.filter((x) => x?.[rule.key] === id_);
        if (hit.length) refs.push({ table: rule.table, id: other.id, count: hit.length });
      }
    }
    const next = { ...row, deleted: true, deletedAt: Date.now(), rev: (row.rev ?? 0) + 1, updatedAt: Date.now() };
    await need().put(table, next);
    return { ok: true, references: refs };
  }
  
  async function restore(table, id_) {
    assertSettingsWrite(table, id_);
    const raw = await need().get(table, id_);
    if (!raw || !(await visibleRow(raw, table))) throw fail('E_NOT_FOUND', '没有这条数据');
    if (ADMIN_ONLY_TABLES.has(table) && actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复此类系统数据');
    if (table === 'questionFeedback' && actor.role !== 'admin' && actor.id !== raw.fromUserId && actor.id !== raw.toUserId) throw fail('E_FORBIDDEN', '不能恢复他人的反馈');
    if (table === 'user') throw fail('E_FORBIDDEN', '账号恢复必须走受控备份恢复流程');
    if (table === 'class' && actor.role !== 'admin' && !(raw.teacherIds ?? []).includes(actor.id)) {
      throw fail('E_FORBIDDEN', '只能恢复自己管理的班级');
    }
    if (OWNED.has(table) && raw.ownerId !== actor.id) throw fail('E_FORBIDDEN', '只能恢复自己拥有的数据');
    const next = { ...raw, deleted: false, deletedAt: null, updatedAt: Date.now(), rev: (raw.rev ?? 0) + 1 };
    await need().put(table, next);
    return { ok: true };
  }
  
  /** 回收站（含已删） */
  async function trash(table) {
    const all = await need().all(table);
    const candidates = all.filter((r) => r.deleted && (table !== 'settings' || settingsVisible(r)));
    const checks = await Promise.all(candidates.map((r) => visibleRow(r, table)));
    return candidates.filter((r, i) => checks[i])
      .sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)).map((r) => projectRow(table, r));
  }
  
  /**
   * 移交归属：只改 ownerId，**不把内容交出来**。
   * 这样管理员能"移交"别人离职后的题库，但仍然看不到内容（D34 / D52）。
   */
  async function transferOwner(table, fromId, toId) {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能移交数据归属');
    if (!fromId || !toId || fromId === toId) throw fail('E_VALIDATION', '移交双方身份无效');
    if (!OWNED.has(table)) throw fail('E_FORBIDDEN', '该系统数据不支持内容移交');
    const [fromUser, toUser] = await Promise.all([need().get('user', fromId), need().get('user', toId)]);
    if (!fromUser || fromUser.deleted || fromUser.role !== 'teacher') throw fail('E_FORBIDDEN', '移交来源必须是有效教师账号');
    if (!toUser || toUser.deleted || toUser.role !== 'teacher' || toUser.status === 'disabled') throw fail('E_FORBIDDEN', '接收人必须是正常启用的教师账号');
    const all = await need().all(table);
    const targets = all.filter((r) => r.ownerId === fromId);
    for (const r of targets) {
      await need().put(table, { ...r, ownerId: toId, updatedAt: Date.now(), rev: (r.rev ?? 0) + 1 });
    }
    return { table, moved: targets.length };
  }
  
  /* ---------------- 事务 ---------------- */
  
  /** 事务：一期实现为"串行 + 失败即整体回滚（内存快照）"。够用，且不会半途而废。 */
  let txChain = Promise.resolve();
  function tx(fn) {
    const run = async () => {
      const a = need();
      if (a.kind !== 'memory') throw fail('E_TX_UNSUPPORTED', 'IndexedDB 暂不支持事务回滚，请用 adapter 原生事务');
      const snapshot = await snapshotMemory();
      try {
        return await fn({ get, put, remove });
      } catch (e) {
        if (snapshot) await restoreMemory(snapshot);
        throw e;
      }
    };
    txChain = txChain.then(run, run);
    return txChain;
  }
  
  async function snapshotMemory() {
    const snap = {};
    for (const s of STORES) snap[s] = (await need().all(s)).map((r) => ({ ...r }));
    return snap;
  }
  async function restoreMemory(snap) {
    const a = need();
    for (const [table, rows] of Object.entries(snap)) {
      for (const r of await a.all(table)) await a.hardDelete(table, r.id);
      for (const r of rows) await a.put(table, r);
    }
  }
  
  /** 申请浏览器持久化存储：题库不能被当成可随手清掉的缓存。 */
  async function requestPersistence() {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      return { ok: false, reason: 'unsupported' };
    }
    try {
      const already = await navigator.storage.persisted?.().catch(() => false);
      if (already) return { ok: true, persisted: true, already: true };
      const persisted = await navigator.storage.persist();
      return { ok: Boolean(persisted), persisted: Boolean(persisted), already: false };
    } catch (e) {
      return { ok: false, reason: humanError(e, '保存失败') };
    }
  }
  
  async function persistenceStatus() {
    if (typeof navigator === 'undefined' || !navigator.storage?.persisted) return { supported: false, persisted: false };
    try { return { supported: true, persisted: Boolean(await navigator.storage.persisted()) }; } catch { return { supported: true, persisted: false }; }
  }
  
  /* ---------------- 运维 ---------------- */
  
  async function storageInfo() {
    const a = need();
    const est = await a.estimate();
    const byTable = {};
    const broken = [];
    for (const s of STORES) {
      try {
        const rows = await a.all(s);
        if (rows.length) byTable[s] = rows.length;
      } catch (e) {
        broken.push(s);   // 缺表不该让整页崩，只记下来
      }
    }
    return { ...est, byTable, broken, kind: a.kind };
  }
  
  function describe() {
    return { id: 'data', label: '数据仓库', batch: 1, implemented: true, adapter: adapter?.kind ?? 'closed' };
  }
  
  /** 同步专用：把服务端权威 rev 原样落库，不触发本地 rev+1。 */
  async function setSyncedRev(table, id_, rev) {
    if (table === 'settings') throw fail('E_FORBIDDEN', '系统设置不允许通过同步入口改写');
    const a = need();
    const base = await a.get(table, id_);
    if (!base) return false;
    await a.put(table, { ...base, rev: Number(rev) || base.rev });
    return true;
  }
  
  /* ---------------- 受控"硬操作"（绕过软删与可见性） ----------------
   * source 参数不再是授权凭证：普通调用方无法通过传入 source 绕过检查。
   * 备份恢复、云同步回放、文件版班级同步各有明确命名的专用入口。 */
  
  /** 所有者/管理员直接原样写入内容行（不含跨用户同步与备份）。 */
  async function hardPut(table, row) {
    if (!row?.id) throw fail('E_VALIDATION', '硬写入缺少记录 ID');
    if (table === 'user') throw fail('E_FORBIDDEN', '账号记录只能走认证受控入口或管理员备份恢复');
    if (table === 'settings') assertSettingsWrite(table, row.id);
    if (!SYSTEM_TABLES.has(table) && !row?.ownerId) {
      throw fail('E_VALIDATION', `硬写入 ${table} 时缺少 ownerId`);
    }
    if (SYSTEM_TABLES.has(table)) {
      if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能硬写系统数据');
    } else if (OWNED.has(table)) {
      if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能使用通用硬写入入口');
      if (actor.role !== 'admin' && row.ownerId !== actor.id) throw fail('E_FORBIDDEN', '不能硬写入他人拥有的数据');
    } else if (actor.role !== 'admin') {
      throw fail('E_FORBIDDEN', '只有管理员能硬写入此类数据');
    }
    return need().put(table, row);
  }
  
  /** 账号删除专用：同时清理班级名单、撤销学生班级关系与凭据，并原子提交。 */
  async function accountRemoveUser(capability, id_) {
    requireInternal('account', capability);
    if (actor.role !== 'admin' || !actor.id) throw fail('E_FORBIDDEN', '只有管理员能删除账号');
    if (String(id_) === String(actor.id)) throw fail('E_FORBIDDEN', '不能删自己');
    const a = need();
    if (typeof a.replaceTablesAtomic !== 'function') throw fail('E_UNSUPPORTED', '当前存储不支持安全的账号删除，已停止操作');
    const [users, classes] = await Promise.all([a.all('user'), a.all('class')]);
    const user = users.find((x) => x.id === id_ && !x.deleted);
    if (!user) throw fail('E_NOT_FOUND', '没有这个账号');
    if (user.role === 'admin' && user.status !== 'disabled') {
      const admins = users.filter((x) => !x.deleted && x.role === 'admin' && x.status !== 'disabled');
      if (admins.length <= 1) throw fail('E_FORBIDDEN', '这是最后一个管理员，不能删除');
    }
    const hit = (m) => m.studentId === id_
      || (user.studentNo && m.studentNo && m.studentNo === user.studentNo)
      || (!user.studentNo && m.name === user.name && !m.studentNo);
    let removedFrom = 0;
    const nextClasses = classes.map((cls) => {
      const members = cls.members ?? [];
      if (!members.some(hit)) return cls;
      removedFrom++;
      return { ...cls, members: members.filter((m) => !hit(m)), updatedAt: Date.now(), rev: (cls.rev ?? 0) + 1 };
    });
    const nextUser = {
      ...user, status: 'disabled', deleted: true, deletedAt: Date.now(),
      classIds: [], studentKeyHash: null, keyHash: null,
      updatedAt: Date.now(), rev: (user.rev ?? 0) + 1,
    };
    const nextUsers = users.map((x) => x.id === id_ ? nextUser : x);
    await a.replaceTablesAtomic({ class: nextClasses, user: nextUsers });
    return { ok: true, removedFrom };
  }

  /** 管理员内容移交专用：多表归属与班级教师名单一次原子提交，避免只转移一半。 */
  async function accountTransferOwner(capability, fromId, toId, tables = [], includeClasses = false) {
    requireInternal('account', capability);
    if (actor.role !== 'admin' || !actor.id) throw fail('E_FORBIDDEN', '只有管理员能移交内容');
    if (!fromId || !toId || fromId === toId) throw fail('E_VALIDATION', '移交双方身份无效');
    const a = need();
    if (typeof a.replaceTablesAtomic !== 'function') throw fail('E_UNSUPPORTED', '当前存储不支持安全的整批移交，已停止操作');
    const [users] = await Promise.all([a.all('user')]);
    const from = users.find((u) => u.id === fromId && !u.deleted);
    const to = users.find((u) => u.id === toId && !u.deleted);
    if (!from || from.role !== 'teacher') throw fail('E_FORBIDDEN', '移交来源必须是教师账号');
    if (!to || to.role !== 'teacher' || to.status === 'disabled') throw fail('E_FORBIDDEN', '接收人必须是正常启用的教师账号');
    const names = [...new Set(tables.map(String))];
    if (names.some((table) => !OWNED.has(table))) throw fail('E_FORBIDDEN', '移交清单包含不允许移交的数据表');
    const replacements = {};
    const result = [];
    for (const table of names) {
      const rows = await a.all(table);
      let moved = 0;
      replacements[table] = rows.map((row) => {
        if (row.ownerId !== fromId) return row;
        moved++;
        return { ...row, ownerId: toId, updatedAt: Date.now(), rev: (row.rev ?? 0) + 1 };
      });
      if (moved) result.push({ table, moved });
    }
    if (includeClasses) {
      const rows = await a.all('class');
      let moved = 0;
      replacements.class = rows.map((row) => {
        const teachers = (row.teacherIds ?? []).map(String);
        if (!teachers.includes(String(fromId))) return row;
        moved++;
        return {
          ...row,
          teacherIds: [...new Set(teachers.map((id) => id === String(fromId) ? String(toId) : id))],
          updatedAt: Date.now(), rev: (row.rev ?? 0) + 1,
        };
      });
      if (moved) result.push({ table: 'class', moved });
    }
    if (Object.keys(replacements).length) await a.replaceTablesAtomic(replacements);
    return { result };
  }

  /** 备份恢复专用：整批多表原子替换，避免逐表清空/逐条写入造成半恢复。 */
  async function restoreTablesAtomic(tables) {
    if (actor.role !== 'admin' || !actor.id) throw fail('E_FORBIDDEN', '只有管理员能恢复备份');
    if (!tables || typeof tables !== 'object' || Array.isArray(tables)) throw fail('E_VALIDATION', '恢复数据格式无效');
    const allowed = new Set(['question', 'material', 'paper', 'template', 'lecture', 'board', 'practice', 'class', 'user', 'attempt', 'assignment', 'assignmentSubmission', 'ledger', 'audit', 'concept', 'conceptEdge', 'chapter', 'draft', 'sourceDoc', 'textbook', 'paperVersion', 'boardNote', 'paperArchive', 'questionFeedback', 'settings']);
    for (const [table, rows] of Object.entries(tables)) {
      if (!allowed.has(table) || !Array.isArray(rows)) throw fail('E_VALIDATION', `不允许恢复数据表：${table}`);
      const ids = new Set();
      for (const row of rows) {
        if (!row || typeof row !== 'object' || Array.isArray(row) || typeof row.id !== 'string' || !row.id.trim()) {
          throw fail('E_VALIDATION', `恢复数据表 ${table} 存在无效记录`);
        }
        if (ids.has(row.id)) throw fail('E_VALIDATION', `恢复数据表 ${table} 存在重复 ID`);
        ids.add(row.id);
      }
    }
    const a = need();
    if (Object.prototype.hasOwnProperty.call(tables, 'user')) {
      const currentAdmins = (await a.all('user')).filter((u) => u.role === 'admin');
      const currentAdminIds = new Set(currentAdmins.map((u) => u.id));
      for (const row of tables.user) {
        if (currentAdminIds.has(row.id) && row.role !== 'admin') throw fail('E_FORBIDDEN', '备份不能降级或删除现有管理员');
        if (row.role === 'admin' && !currentAdminIds.has(row.id)) throw fail('E_FORBIDDEN', '备份不能新增管理员');
      }
      // 不论备份是否缺少管理员行，都以当前正在运行的管理员记录为准。
      tables.user = [...tables.user.filter((u) => !currentAdminIds.has(u.id)), ...currentAdmins];
    }
    if (typeof a.replaceTablesAtomic !== 'function') throw fail('E_UNSUPPORTED', '当前存储不支持安全的整批恢复，已停止操作');
    await a.replaceTablesAtomic(tables);
    return Object.fromEntries(Object.entries(tables).map(([table, rows]) => [table, rows.length]));
  }

  /** 兼容旧的单条恢复入口；新备份恢复流程必须使用 restoreTablesAtomic。 */
  async function restorePut(table, row) {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能恢复备份');
    if (!row?.id) throw fail('E_VALIDATION', `恢复 ${table} 时缺少记录 ID`);
    if (table === 'settings') assertSettingsWrite(table, row.id);
    if (table === 'user') {
      if (!['admin', 'teacher', 'student'].includes(row.role)) throw fail('E_VALIDATION', '备份中的账号角色无效');
      const current = await need().get('user', row.id);
      if (row.role === 'admin' || current?.role === 'admin') {
        if (!current || current.role !== 'admin' || row.role !== 'admin') throw fail('E_FORBIDDEN', '备份不能新增、降级或删除管理员');
        // 管理员账号的角色、状态和认证凭据永远以当前系统为准。
        return current.id;
      }
    }
    return need().put(table, row);
  }
  
  /** 云端题目回放：保留服务端记录的原作者，不经过普通 put() 改写 ownerId。 */
  async function syncApplyQuestion(row) {
    if (!row?.id || !row.ownerId) throw fail('E_VALIDATION', '题目同步回放缺少题目 ID 或所有者');
    if (!actor.id || !['teacher', 'admin'].includes(actor.role)) throw fail('E_FORBIDDEN', '当前身份不能回放云端题目');
    if (!['private', 'school'].includes(row.visibility ?? 'private')) throw fail('E_VALIDATION', '题目可见范围无效');
    const owner = await need().get('user', row.ownerId).catch(() => null);
    if (!owner || owner.deleted || owner.role !== 'teacher') throw fail('E_FORBIDDEN', '同步题目必须属于有效教师账号');
    if (actor.role === 'admin') {
      // 管理员可同步教师私有题；该权限不延伸到学生或管理员名下的数据。
    } else if (row.ownerId !== actor.id && row.visibility !== 'school') {
      throw fail('E_FORBIDDEN', '教师只能同步自己的题目或校本共享题');
    }
    const existing = await need().get('question', row.id).catch(() => null);
    if (existing && existing.ownerId !== row.ownerId) {
      throw fail('E_FORBIDDEN', '同步题目与本地已有记录的所有者不一致');
    }
    const saved = {
      ...row,
      ownerId: row.ownerId,
      visibility: row.visibility ?? 'private',
      license: row.license ?? 'private',
    };
    await need().put('question', saved);
    return { id: saved.id, ownerId: saved.ownerId, rev: saved.rev ?? 0 };
  }

  /** 题目删除回放专用：题目不属于通用作业同步白名单，必须单独校验所有者。 */
  async function syncApplyQuestionDelete(row) {
    if (!row?.id || !row.ownerId) throw fail('E_VALIDATION', '题目删除回放缺少题目 ID 或所有者');
    if (!actor.id || !['teacher', 'admin'].includes(actor.role)) throw fail('E_FORBIDDEN', '当前身份不能回放题目删除');
    const existing = await need().get('question', row.id).catch(() => null);
    if (!existing) return false;
    if (existing.ownerId !== row.ownerId) throw fail('E_FORBIDDEN', '题目删除回放的所有者与本地记录不一致');
    if (actor.role === 'teacher' && existing.ownerId !== actor.id && existing.visibility !== 'school') throw fail('E_FORBIDDEN', '教师只能回放自己题目或校本共享题的删除');
    if (actor.role === 'admin') {
      const owner = await need().get('user', existing.ownerId).catch(() => null);
      if (owner?.role !== 'teacher') throw fail('E_FORBIDDEN', '管理员只能回放教师题目的删除');
    }
    if (existing.deleted && Number(existing.rev || 0) >= Number(row.rev || 0)) return true;
    await need().put('question', {
      ...existing, deleted: true, deletedAt: Number(row.deletedAt) || Date.now(),
      rev: Number(row.rev) || ((existing.rev || 0) + 1), updatedAt: Date.now(),
    });
    return true;
  }

  async function teacherSeesRecord(row) {
    return canSeeStudentRecord(row);
  }
  
  /** 云同步回放专用：只接受同步实体，并按角色/归属/班级重新校验，不能凭 source 冒充。 */
  async function syncApplyEntity(table, row) {
    if (!row?.id) throw fail('E_VALIDATION', '云同步回放缺少记录 ID');
    if (!SYNC_TABLES.has(table)) throw fail('E_FORBIDDEN', '云同步回放不允许写入此类数据');
    if (!actor.id) throw fail('E_AUTH', '云同步回放前必须登录');
    // 管理员获准查看教师私有题目，不代表可以通过同步回放写入学生作答、
    // 提交或教师作业。服务端 pull 也不向管理员下发这三类实体。
    if (actor.role === 'admin') throw fail('E_FORBIDDEN', '管理员不能通过作业同步回放读取或改写作业及学生学情数据');
    if (!row.ownerId) throw fail('E_VALIDATION', `回放 ${table} 时缺少 ownerId`);
  
    const existing = await need().get(table, row.id).catch(() => null);
    const owner = existing?.ownerId ?? row.ownerId;
    if (actor.role !== 'admin' && existing?.ownerId && row.ownerId !== existing.ownerId) {
      throw fail('E_FORBIDDEN', '回放不能改写已有记录的归属');
    }
    if (!existing && (table === 'attempt' || table === 'assignmentSubmission')) {
      const assignment = row.assignmentId ? await need().get('assignment', row.assignmentId).catch(() => null) : null;
      if (!assignment) throw fail('E_FORBIDDEN', '作答/提交必须挂在已存在的作业上');
    }
  
    if (actor.role === 'student') {
      if (row.ownerId !== actor.id && table !== 'assignment') throw fail('E_FORBIDDEN', '学生只能回放自己的作答/提交');
      if (table === 'assignment') {
        // 学生可以接收服务端下发的作业，但只能落到自己确实在的本地班；
        // 未完成映射的作业先以待绑定状态保存，界面上不可见。
        if (!row.classMappingPending) {
          const ids = (row.classIds ?? []).map(String);
          let member = false;
          for (const cid of ids) {
            const cls = await need().get('class', cid).catch(() => null);
            if (cls && (cls.members ?? []).some((m) => m.studentId === actor.id)) { member = true; break; }
          }
          if (!member) throw fail('E_FORBIDDEN', '学生只能接收自己班级的作业');
        }
      }
    } else if (actor.role === 'teacher') {
      if (table === 'assignment' && owner !== actor.id) throw fail('E_FORBIDDEN', '不能回放他人布置的作业');
      if ((table === 'attempt' || table === 'assignmentSubmission') && owner !== actor.id && !(await teacherSeesRecord(row))) {
        throw fail('E_FORBIDDEN', '不能回放不属于自己班级/作业的学情数据');
      }
    } else if (actor.role !== 'admin') {
      throw fail('E_FORBIDDEN', '没有权限回放云同步数据');
    }
    return need().put(table, row);
  }
  
  function mergeClassMembers(base = [], incoming = []) {
    const map = new Map();
    for (const m of base) if (m?.studentId) map.set(m.studentId, m);
    for (const m of incoming) if (m?.studentId) map.set(m.studentId, m);  // 同一学生以后到的为准
    return [...map.values()];
  }
  
  /**
   * 文件版班级同步专用：教师只能新增/更新自己管理的班级，不能伪造 teacherIds；
   * 成员按 studentId 并集合并（跨设备加人不会互相抹掉），邀请码冲突时保留本地码。
   */
  async function applyClassSync(row) {
    if (!row?.id) throw fail('E_VALIDATION', '班级同步缺少记录 ID');
    if (!actor.id) throw fail('E_AUTH', '请先登录再同步班级');
    const a = need();
    const existing = await a.get('class', row.id);
    if (actor.role === 'admin') return a.put('class', row);
    if (actor.role !== 'teacher') throw fail('E_FORBIDDEN', '只有老师/管理员能同步班级');
    if (!existing) {
      const incomingOwners = (row.teacherIds ?? []).map(String);
      if (incomingOwners.length && !incomingOwners.includes(actor.id)) {
        throw fail('E_FORBIDDEN', '不能导入其他老师的班级');
      }
      return a.put('class', { ...row, teacherIds: [actor.id] });
    }
    if (!(existing.teacherIds ?? []).includes(actor.id)) throw fail('E_FORBIDDEN', '不能同步其他老师的班级');
    const teacherIds = [...new Set([...(existing.teacherIds ?? []), actor.id])];
    let joinCode = row.joinCode ?? existing.joinCode;
    if (joinCode && joinCode !== existing.joinCode) {
      const all = await a.all('class');
      const clash = all.some((c) => c.id !== row.id && !c.deleted
        && String(c.joinCode ?? '').toUpperCase() === String(joinCode).toUpperCase());
      if (clash) joinCode = existing.joinCode;
    }
    const members = mergeClassMembers(existing.members ?? [], row.members ?? []);
    return a.put('class', { ...existing, ...row, teacherIds, joinCode, members });
  }
  
  /** 文件版同步统一入口：班级走专用归属合并，作业三表走云同步校验，其余按所有者硬写。 */
  async function applySyncRow(table, row) {
    if (table === 'class') return applyClassSync(row);
    if (SYNC_TABLES.has(table)) return syncApplyEntity(table, row);
    return hardPut(table, row);
  }
  
  /** 登录前按班级码解析班级：只给 auth/class 的登录流程使用，返回完整行但不外泄给通用读取。 */
  async function resolveClassByJoinCode(code, capability) {
    requireInternal('auth', capability);
    const target = String(code ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (!target) return null;
    const a = need();
    let rows = null;
    if (typeof a.byIndex === 'function') rows = await a.byIndex('class', 'joinCode', target, 4);
    if (!rows || !rows.length) rows = await a.all('class');
    const row = rows.find((r) => !r.deleted && !r.archivedAt
      && String(r.joinCode ?? '').toUpperCase().replace(/[^0-9A-F]/g, '') === target) ?? null;
    if (!row) return null;
    // 登录前只回进班必需的字段，不把邀请码/教师归属等原始行交给调用方。
    return {
      id: row.id,
      name: row.name,
      grade: row.grade ?? '',
      members: (row.members ?? []).map((m) => ({ studentId: m.studentId, name: m.name, studentNo: m.studentNo ?? '' })),
    };
  }
  
  /* ---------------- 系统受控设置（session / classIdMap） ---------------- */
  
  /** 会话设置：仅 auth 模块凭内部能力读写，通用 settings 接口不能读取或篡改。 */
  async function getSessionSetting(capability) {
    requireInternal('auth', capability);
    return need().get('settings', 'session');
  }
  async function saveSessionSetting(capability, session) {
    requireInternal('auth', capability);
    return need().put('settings', { ...session, id: 'session' });
  }
  async function clearSessionSetting(capability) {
    requireInternal('auth', capability);
    const row = await need().get('settings', 'session').catch(() => null);
    const now = Date.now();
    await need().put('settings', row
      ? { ...row, userId: null, expiresAt: 0, updatedAt: now }
      : { id: 'session', v: 1, userId: null, expiresAt: 0, createdAt: now, updatedAt: now });
  }
  
  /** 班级映射设置：只由 class/mapping.js 凭内部能力读写，通用 settings 接口全部拒绝。 */
  async function readClassIdMapSetting(capability) {
    requireInternal('mapping', capability);
    return need().get('settings', 'classIdMap');
  }
  async function writeClassIdMapSetting(map, capability) {
    requireInternal('mapping', capability);
    const dataRow = {
      id: 'classIdMap',
      cloudToLocal: { ...(map?.cloudToLocal ?? {}) },
      localToCloud: { ...(map?.localToCloud ?? {}) },
      updatedAt: Date.now(),
    };
    return need().put('settings', dataRow);
  }
  
  /* ---------------- user 专用窄接口（仅 auth 内部使用） ----------------
   * 所有原始凭据读写/更新入口都必须携带 auth 模块私有的内部能力对象；普通业务模块
   * 直接调用一律 E_FORBIDDEN。公开建号、进班、改密、管理员重置各有独立受控入口，
   * 不再接受 mode/source 之类的可伪造字符串开关。 */
  
  async function countUsers() {
    const all = await need().all('user');
    return all.filter((r) => !r.deleted).length;
  }
  
  async function getUserAuth(id, capability) {
    requireInternal('auth', capability);
    const row = await need().get('user', id);
    return row && !row.deleted ? row : null;
  }
  
  async function findUserAuthByAccount(account, capability) {
    requireInternal('auth', capability);
    if (!account) return null;
    const all = await need().all('user');
    return all.find((r) => !r.deleted && r.account === account) ?? null;
  }
  
  const CREDENTIAL_PATCH_FIELDS = new Set(['salt', 'iterations', 'passwordHash', 'mustChangePassword', 'failedCount', 'lockedUntil', 'status']);
  
  async function updateUserCredentials(id, patch = {}, capability) {
    requireInternal('auth', capability);
    for (const k of Object.keys(patch)) {
      if (k !== 'id' && !CREDENTIAL_PATCH_FIELDS.has(k)) throw fail('E_FORBIDDEN', `凭据字段 ${k} 不允许在这里修改`);
    }
    const base = await need().get('user', id);
    if (!base) throw fail('E_NOT_FOUND', '没有这个账号');
    const credentialChanged = Object.prototype.hasOwnProperty.call(patch, 'passwordHash');
    await need().put('user', {
      ...base, ...patch, id,
      credentialEpoch: (Number(base.credentialEpoch) || 0) + (credentialChanged ? 1 : 0),
      updatedAt: Date.now(),
    });
    return true;
  }
  
  async function resetUserLoginState(id, capability) {
    requireInternal('auth', capability);
    const base = await need().get('user', id);
    if (!base) throw fail('E_NOT_FOUND', '没有这个账号');
    await need().put('user', { ...base, failedCount: 0, lockedUntil: 0, id });
    return true;
  }
  
  /** 旧的可伪造 mode 入口已关闭；普通模块调用直接拒绝。 */
  async function createUserRow() {
    throw fail('E_FORBIDDEN', '建号入口已收口：不允许凭 mode 字符串直接创建账号');
  }
  
  function cleanUserInsertRow(row) {
    const now = Date.now();
    const id = String(row.id ?? '');
    if (!id) throw fail('E_VALIDATION', '账号缺少 ID');
    if (!['admin', 'teacher', 'student'].includes(row.role)) throw fail('E_VALIDATION', '账号角色无效');
    return {
      id, role: row.role, name: row.name ?? '', account: row.account ?? null,
      salt: row.salt ?? null, iterations: row.iterations ?? 0, passwordHash: row.passwordHash ?? null,
      mustChangePassword: Boolean(row.mustChangePassword),
      failedCount: 0, lockedUntil: 0, status: row.status ?? 'active',
      studentNo: row.studentNo ?? '', classIds: [...new Set((row.classIds ?? []).map(String))],
      v: 1, rev: 1, createdAt: now, updatedAt: now, deleted: false, deletedAt: null,
    };
  }
  
  /** 仅 auth 内部在已确认管理员会话后调用；非管理员或伪造能力一律拒绝。 */
  async function createAdminUserRecord(capability, row) {
    requireInternal('auth', capability);
    if (actor.role !== 'admin' || !actor.id) throw fail('E_FORBIDDEN', '只有管理员能创建账号');
    const insert = cleanUserInsertRow({ ...row, id: row.id ?? uid('u') });
    const a = need();
    if (await a.get('user', insert.id).catch(() => null)) throw fail('E_CONFLICT', '账号 ID 已存在');
    if (insert.account) {
      const all = await a.all('user');
      if (all.some((r) => !r.deleted && r.account === insert.account)) throw fail('E_CONFLICT', '这个手机号已经建过账号了');
    }
    await a.put('user', insert);
    return insert.id;
  }
  
  /** 存储层原子首位初始化：适配器在单个事务/同步临界区内检查"没有有效账号"并写入。 */
  async function initializeFirstAdminAtomic(row) {
    if (!row || typeof row !== 'object' || row.role !== 'admin') {
      throw fail('E_FORBIDDEN', '首位初始化只能创建管理员');
    }
    const insert = cleanUserInsertRow({ ...row, role: 'admin', id: row.id ?? uid('u') });
    const a = need();
    if (typeof a.createFirstActiveUser !== 'function') {
      throw fail('E_FORBIDDEN', '存储适配器不支持原子首位初始化');
    }
    const created = await a.createFirstActiveUser(insert);
    if (!created) throw fail('E_CONFLICT', '已经初始化过了');
    return created;
  }
  
  /** 受控入口：仍要求 auth 内部端口，实际原子性由存储层保证（跨实例/连接一致）。 */
  async function bootstrapFirstAdminRecord(capability, row) {
    requireInternal('auth', capability);
    return initializeFirstAdminAtomic(row);
  }
  
  /**
   * 学生凭班级码进班（仅 auth 登录流程凭内部能力调用）：
   * 数据层再次校验班级码、班级状态与名单成员，不能只信上层传 className/studentId。
   * 账号不存在则按名单资料原子建档（强制 student）；已存在则只加入本人 classIds。
   */
  async function joinStudentByCode(capability, { joinCode, classId, studentId }) {
    requireInternal('auth', capability);
    const code = String(joinCode ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
    const sid = String(studentId ?? '');
    if (!code || !sid || !classId) throw fail('E_AUTH', '班级码或学生身份无效');
    const a = need();
    const cls = await a.get('class', classId);
    const clsCode = String(cls?.joinCode ?? '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (!cls || cls.deleted || cls.archivedAt || !clsCode || clsCode !== code) {
      throw fail('E_AUTH', '班级码不对或已失效');
    }
    const member = (cls.members ?? []).find((m) => String(m.studentId) === sid);
    if (!member) throw fail('E_FORBIDDEN', '名单里没有这个学生');
    const existing = await a.get('user', sid);
    if (existing) {
      if (existing.deleted || existing.role !== 'student') throw fail('E_FORBIDDEN', '名单里的账号不是学生');
      if (existing.status !== 'active') throw fail('E_DISABLED', '账号已停用');
      const classIds = [...new Set([...(existing.classIds ?? []).map(String), String(cls.id)])];
      if (classIds.length !== (existing.classIds ?? []).length || !(existing.classIds ?? []).map(String).includes(String(cls.id))) {
        await a.put('user', { ...existing, classIds, updatedAt: Date.now(), rev: (existing.rev ?? 0) + 1 });
      }
      return { id: sid, created: false };
    }
    const now = Date.now();
    const row = {
      id: sid, role: 'student', name: member.name ?? '', account: 'stu:' + sid,
      salt: null, iterations: 0, passwordHash: null,
      mustChangePassword: false, failedCount: 0, lockedUntil: 0, status: 'active',
      studentNo: member.studentNo ?? '', classIds: [String(cls.id)],
      v: 1, rev: 1, createdAt: now, updatedAt: now, deleted: false, deletedAt: null,
    };
    await a.put('user', row);
    return { id: sid, created: true };
  }
  
  function requireLoggedActor() {
    if (!actor?.id) throw fail('E_AUTH', '请先登录再操作班级成员关系');
  }
  
  function canManageClass(cls) {
    return actor.role === 'admin' || (cls?.teacherIds ?? []).map(String).includes(String(actor.id));
  }
  
  function assertStudentManager() {
    if (actor.role === 'student') throw fail('E_FORBIDDEN', '学生不能直接操作班级成员关系');
  }
  
  async function updateStudentClass(studentId, classId) {
    requireLoggedActor();
    assertStudentManager();
    const a = need();
    const cls = await a.get('class', classId);
    if (!cls || cls.deleted) throw fail('E_NOT_FOUND', '没有这个班');
    if (!canManageClass(cls)) throw fail('E_FORBIDDEN', '只能操作自己管理的班级');
    if (!(cls.members ?? []).some((m) => String(m.studentId) === String(studentId))) {
      throw fail('E_FORBIDDEN', '学生不在班级名单里');
    }
    const base = await a.get('user', studentId);
    if (!base || base.deleted) throw fail('E_NOT_FOUND', '没有这个学生账号');
    if (base.role !== 'student') throw fail('E_FORBIDDEN', '只能把学生账号加入班级');
    const classIds = [...new Set([...(base.classIds ?? []).map(String), String(classId)])];
    await a.put('user', { ...base, classIds, updatedAt: Date.now(), rev: (base.rev ?? 0) + 1 });
    return true;
  }
  
  async function removeStudentClass(studentId, classId) {
    requireLoggedActor();
    assertStudentManager();
    const a = need();
    const cls = await a.get('class', classId);
    if (!cls || cls.deleted) throw fail('E_NOT_FOUND', '没有这个班');
    if (!canManageClass(cls)) throw fail('E_FORBIDDEN', '只能操作自己管理的班级');
    const base = await a.get('user', studentId).catch(() => null);
    if (!base || base.deleted) return false;
    if (base.role !== 'student') throw fail('E_FORBIDDEN', '只能移除学生账号的班级关系');
    const inRoster = (cls.members ?? []).some((m) => String(m.studentId) === String(studentId));
    const inClassIds = (base.classIds ?? []).map(String).includes(String(classId));
    if (!inRoster && !inClassIds) throw fail('E_FORBIDDEN', '学生不在该班名单或班级关系中');
    const classIds = (base.classIds ?? []).map(String).filter((x) => x !== String(classId));
    await a.put('user', { ...base, classIds, updatedAt: Date.now(), rev: (base.rev ?? 0) + 1 });
    return true;
  }
  
  async function moveStudentClass(studentId, fromClassId, toClassId) {
    requireLoggedActor();
    assertStudentManager();
    const a = need();
    const [from, to] = await Promise.all([a.get('class', fromClassId), a.get('class', toClassId)]);
    if (!from || from.deleted || !to || to.deleted) throw fail('E_NOT_FOUND', '原班或目标班不存在');
    if (!canManageClass(from) || !canManageClass(to)) throw fail('E_FORBIDDEN', '必须同时管理原班与目标班');
    const base = await a.get('user', studentId).catch(() => null);
    if (!base || base.deleted) return false;
    if (base.role !== 'student') throw fail('E_FORBIDDEN', '只能转出学生账号');
    const oldIds = (base.classIds ?? []).map(String);
    if (!oldIds.includes(String(fromClassId))) throw fail('E_FORBIDDEN', '学生当前不在原班关系里');
    if (!(to.members ?? []).some((m) => String(m.studentId) === String(studentId))) {
      throw fail('E_FORBIDDEN', '目标班名单里没有这个学生');
    }
    const classIds = [...new Set([...oldIds.filter((x) => x !== String(fromClassId)), String(toClassId)])];
    await a.put('user', { ...base, classIds, updatedAt: Date.now(), rev: (base.rev ?? 0) + 1 });
    return true;
  }
  
  /** 备份导出：仅管理员，返回包含认证字段的原始行。 */
  async function exportRowsRaw(table, { includeDeleted = true } = {}) {
    if (actor.role !== 'admin') throw fail('E_FORBIDDEN', '只有管理员能导出原始数据');
    let all = await need().all(table);
    if (table === 'settings') {
      all = all.filter((r) => settingsPolicy(r.id).mode !== 'internal');
    }
    return includeDeleted ? all : all.filter((r) => !r.deleted);
  }
  
  /** 只读用户姓名表：公共题库显示共享人用，不含账号等敏感字段。 */
  async function userNames() {
    if (!actor.id) throw fail('E_AUTH', '请先登录再读取教师名称');
    const [all, questions] = await Promise.all([need().all('user'), need().all('question')]);
    // 只公开实际共享过题目的教师名称；不把所有账号名单开放给普通业务模块。
    const publicOwners = new Set(questions.filter((q) => !q.deleted && q.visibility === 'school').map((q) => q.ownerId));
    publicOwners.add(actor.id);
    const out = new Map();
    for (const r of all) if (!r.deleted && publicOwners.has(r.id)) out.set(r.id, r.name || '老师');
    return out;
  }
  
  /** 物理删除：管理员可管理全库；普通用户仅能彻底删除自己拥有的记录。 */
  async function hardDelete(table, id_) {
    if (!OWNED.has(table)) throw fail('E_FORBIDDEN', '通用物理删除只允许用于业务内容，系统数据必须走专用流程');
    if (table === 'settings' && settingsPolicy(id_).mode === 'internal') {
      throw fail('E_FORBIDDEN', '系统受控设置不允许通过通用接口物理删除');
    }
    const a = need();
    const row = await a.get(table, id_);
    if (!row) return false;
    if (actor.role !== 'admin') {
      if (actor.role === 'student' || !OWNED.has(table) || row.ownerId !== actor.id) {
        throw fail('E_FORBIDDEN', '不能彻底删除他人或系统数据');
      }
    }
    // 题目可能仍被试卷或讲义引用。物理删除前检查所有引用（包括已软删除的历史文档），
    // 防止用户以后恢复旧卷/讲义时出现断题。只有先解除引用，才能彻底删除题目。
    if (table === 'question') {
      const references = [];
      for (const rule of REFERENCES.question ?? []) {
        const linkedRows = await a.all(rule.table);
        for (const linked of linkedRows) {
          const list = Array.isArray(linked?.[rule.list]) ? linked[rule.list] : [];
          const count = list.filter((item) => item?.[rule.key] === id_).length;
          if (count) references.push({ table: rule.table, id: linked.id, count, deleted: Boolean(linked.deleted) });
        }
      }
      if (references.length) {
        const error = fail('E_REFERENCED', '这道题仍被试卷或讲义引用，请先从相关内容中移除引用，再彻底删除');
        error.references = references;
        throw error;
      }
    }
    await a.hardDelete(table, id_);
    return true;
  }

  return {
    setActor,
    getActor,
    open,
    need,
    setAdminOverride,
    getAdminOverride,
    clearAdminOverride,
    get,
    list,
    count,
    countRows,
    getMany,
    byIndex,
    scan,
    put,
    indexSearchDoc,
    removeSearchIndex,
    remove,
    restore,
    trash,
    transferOwner,
    accountUpdateUser,
    accountRemoveUser,
    accountTransferOwner,
    tx,
    requestPersistence,
    persistenceStatus,
    storageInfo,
    describe,
    setSyncedRev,
    hardPut,
    restorePut,
    restoreTablesAtomic,
    syncApplyEntity,
    syncApplyQuestion,
    syncApplyQuestionDelete,
    applyClassSync,
    applySyncRow,
    resolveClassByJoinCode,
    getSessionSetting,
    saveSessionSetting,
    clearSessionSetting,
    readClassIdMapSetting,
    writeClassIdMapSetting,
    countUsers,
    getUserAuth,
    findUserAuthByAccount,
    updateUserCredentials,
    resetUserLoginState,
    createUserRow,
    createAdminUserRecord,
    initializeFirstAdminAtomic,
    bootstrapFirstAdminRecord,
    joinStudentByCode,
    updateStudentClass,
    removeStudentClass,
    moveStudentClass,
    exportRowsRaw,
    userNames,
    hardDelete,
  };
}
