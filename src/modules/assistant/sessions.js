// AI 助理 · 本地会话存储：按登录用户隔离，切屏/关页重开还能接着聊。
// 只存文本与出处的题号+题 id+题干摘要，不落题目全文；点出处时再按 id 现取，
// 这样题库里改了题，会话里看到的仍是最新版本。
// 无痕模式 / localStorage 不可用 → 降级到进程内 Map，功能不报错。

const KEY = 'tiku.assistant.sessions.v1';
export const MAX_SESSIONS = 30;
export const MAX_MSGS = 60;

const memory = new Map();

function store() {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

/** 存储键按用户分段：A 老师的会话永远不会出现在 B 老师那里。 */
export function scopeKey(userId) {
  const safeId = String(userId || 'local-teacher').replace(/[^\w.-]/g, '_');
  return `${KEY}::${safeId}`;
}

export function titleOf(text = '') {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return '新会话';
  return t.length > 24 ? `${t.slice(0, 24)}…` : t;
}

function normalize(list) {
  if (!Array.isArray(list)) return [];
  return list.filter((s) => s && typeof s === 'object' && (s.id || s.sessionId))
    .map((s) => ({
      id: String(s.id || s.sessionId),
      title: String(s.title || '新会话'),
      createdAt: Number(s.createdAt) || Date.now(),
      updatedAt: Number(s.updatedAt) || Date.now(),
      messages: Array.isArray(s.messages) ? s.messages
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string')
        .slice(-MAX_MSGS)
        .map((m) => ({
          role: m.role,
          text: m.text,
          at: Number(m.at) || 0,
          ...(Array.isArray(m.refs)
            ? { refs: m.refs.filter((r) => r && r.id).slice(0, 10).map((r) => ({
                n: Number(r.n) || 0, id: String(r.id), stem: String(r.stem || ''),
              })) }
            : {}),
          ...(m.model ? { model: String(m.model) } : {}),
          ...(m.demo ? { demo: true } : {}),
          ...(m.error ? { error: String(m.error) } : {}),
        })) : [],
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_SESSIONS);
}

export function load(userId) {
  const key = scopeKey(userId);
  const ls = store();
  if (!ls) return normalize(memory.get(key));
  try {
    const raw = ls.getItem(key);
    return normalize(raw ? JSON.parse(raw) : memory.get(key));
  } catch {
    return normalize(memory.get(key));
  }
}

function persist(userId, list) {
  const next = normalize(list);
  const key = scopeKey(userId);
  memory.set(key, next);
  const ls = store();
  if (!ls) return next;
  try { ls.setItem(key, JSON.stringify(next)); } catch { /* 配额满/无痕：内存仍可用 */ }
  return next;
}

function uid() {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** 新建会话并立刻落盘，返回会话对象（界面可直接切过去）。 */
export function create(userId, title = '新会话') {
  const list = load(userId);
  const now = Date.now();
  const sess = { id: uid(), title: String(title || '新会话'), createdAt: now, updatedAt: now, messages: [] };
  persist(userId, [sess, ...list]);
  return sess;
}

export function get(userId, id) {
  return load(userId).find((s) => s.id === id) ?? null;
}

/** 追加一条消息；首条用户消息会自动给会话命名。返回更新后的整份列表。 */
export function append(userId, sessionId, msg) {
  const list = load(userId);
  const sess = list.find((s) => s.id === sessionId);
  if (!sess) return list;
  const clean = {
    role: msg.role === 'assistant' ? 'assistant' : 'user',
    text: String(msg.text ?? ''),
    at: Number(msg.at) || Date.now(),
  };
  if (Array.isArray(msg.refs)) clean.refs = msg.refs;
  if (msg.model) clean.model = String(msg.model);
  if (msg.demo) clean.demo = true;
  if (msg.error) clean.error = String(msg.error);
  sess.messages.push(clean);
  if (sess.messages.length > MAX_MSGS) sess.messages.splice(0, sess.messages.length - MAX_MSGS);
  if (sess.title === '新会话' && clean.role === 'user') sess.title = titleOf(clean.text);
  sess.updatedAt = Date.now();
  return persist(userId, [sess, ...list.filter((s) => s.id !== sessionId)]);
}

export function rename(userId, sessionId, title) {
  const list = load(userId);
  const sess = list.find((s) => s.id === sessionId);
  if (!sess) return list;
  sess.title = titleOf(title);
  sess.updatedAt = Date.now();
  return persist(userId, list);
}

export function remove(userId, sessionId) {
  return persist(userId, load(userId).filter((s) => s.id !== sessionId));
}

export function clear(userId) {
  memory.delete(scopeKey(userId));
  const ls = store();
  if (ls) { try { ls.removeItem(scopeKey(userId)); } catch { /* 忽略 */ } }
}

/** 取给模型的多轮上下文：只留最近 4 轮、每轮裁短，避免上下文无限涨。 */
export function historyOf(messages = [], rounds = 4) {
  if (!Array.isArray(messages)) return [];
  return messages.slice(-(rounds * 2))
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && m.text)
    .map((m) => ({ role: m.role, content: String(m.text).slice(0, 300) }));
}

export function describe() {
  return { id: 'assistant-sessions', key: KEY, maxSessions: MAX_SESSIONS, maxMessages: MAX_MSGS, scopedByUser: true };
}
