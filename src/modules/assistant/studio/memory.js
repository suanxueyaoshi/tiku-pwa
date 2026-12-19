// AI 工作台 · 助理记忆（记住我教哪个年级、哪本教材、哪个班，以及上一份计划）
// 纯逻辑与存储分离：默认写 localStorage，测试可传内存 storage，不依赖浏览器。
const KEY = 'tiku.assistant.studio.profile';
export const EMPTY_PROFILE = {
  grade: '', textbook: '', className: '', subject: 'math',
  lastPlan: null, lastPaperId: '', lastAction: '', history: [], updatedAt: 0,
};

function storageOf(injected) {
  if (injected) return injected;
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function loadProfile(storage) {
  const s = storageOf(storage);
  if (!s) return { ...EMPTY_PROFILE };
  try {
    const raw = JSON.parse(s.getItem(KEY) || '{}');
    return { ...EMPTY_PROFILE, ...(raw && typeof raw === 'object' ? raw : {}) };
  } catch { return { ...EMPTY_PROFILE }; }
}

export function saveProfile(patch = {}, storage) {
  const s = storageOf(storage);
  const next = { ...loadProfile(storage), ...patch, updatedAt: Date.now() };
  if (s) { try { s.setItem(KEY, JSON.stringify(next)); } catch { /* 隐私模式下写不进，内存里照样用 */ } }
  return next;
}

/** 从一次成功的出卷里把长期偏好沉淀下来（纯函数） */
export function profileFromPlan(plan = {}) {
  return {
    grade: String(plan.grade ?? ''),
    textbook: String(plan.textbook ?? ''),
    className: String(plan.className ?? ''),
    subject: String(plan.subject ?? 'math'),
  };
}

/** 记住做过什么：只留最近 12 条，够追问用，不把 localStorage 撑爆（纯函数） */
export function pushHistory(profile, entry, { max = 12 } = {}) {
  const list = Array.isArray(profile?.history) ? profile.history.slice() : [];
  list.push({ at: Date.now(), action: String(entry?.action ?? ''), text: String(entry?.text ?? '').slice(0, 120) });
  return { ...profile, history: list.slice(-max), lastAction: String(entry?.action ?? '') };
}

export function clearProfile(storage) {
  const s = storageOf(storage);
  if (s) { try { s.removeItem(KEY); } catch { /* 忽略 */ } }
  return { ...EMPTY_PROFILE };
}

/** 把长期偏好填进新计划的空位：老师说过一次「高二 3 班」，以后都不用重复说。 */
export function applyProfile(plan, profile) {
  const out = { ...(plan ?? {}) };
  for (const k of ['grade', 'textbook', 'className', 'subject']) {
    if (!out[k] && profile?.[k]) out[k] = profile[k];
  }
  return out;
}

/** 记忆摘要（界面上一行小字，让老师知道助理记住了什么） */
export function profileSummary(profile) {
  const bits = [profile?.grade, profile?.textbook, profile?.className].filter(Boolean);
  return bits.length ? bits.join(' · ') : '还没记住你的年级/教材/班级，说一次就会记住';
}
