// 首次使用引导：把空题库变成「三步上手」。
// 进度存本地；跳过不再打扰，设置页可随时重新打开。
import { goScreen, toast } from '../modules/shell/index.js';
import { esc } from './util.js';
import { TERM } from './copy.js';

const KEY = 'tiku.onboarding.v1';

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; }
}
function write(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* 隐私模式不影响使用 */ }
}

export function reopenOnboarding() {
  const s = read();
  write({ ...s, dismissed: false });
}

function dismiss() {
  write({ ...read(), dismissed: true });
}

function mark(step) {
  write({ ...read(), [step]: true });
}

/** 步骤完成状态优先看真实数据，其次看「去过这一步」 */
async function realProgress() {
  let hasQuestions = false;
  let pending = 0;
  try {
    const data = await import('../modules/data/index.js');
    const { rows } = await data.list('question', { limit: 1 }).catch(() => ({ rows: [] }));
    hasQuestions = (rows ?? []).length > 0;
    const proof = await import('../modules/proof/index.js');
    pending = Number((await proof.stats().catch(() => ({ pending: 0 }))).pending ?? 0);
  } catch { /* 查不到就只按访问记录判断 */ }
  return { hasQuestions, pending };
}

const STEPS = [
  { key: 's1', label: '导入一份试卷', screen: 'import' },
  { key: 's2', label: '校对草稿', screen: 'proof' },
  { key: 's3', label: `生成第一份${TERM.compose}卷子`, screen: 'compose' },
];

export async function mountOnboarding(host) {
  if (!host) return;
  const saved = read();
  if (saved.dismissed) { host.innerHTML = ''; return; }

  const { hasQuestions, pending } = await realProgress();
  const done = {
    s1: hasQuestions || Boolean(saved.s1),
    s2: (hasQuestions && pending === 0) || Boolean(saved.s2),
    s3: Boolean(saved.s3),
  };
  const left = STEPS.filter((x) => !done[x.key]).length;

  host.innerHTML = `
    <div class="card" style="background:var(--brand-soft);border-color:#bfdbfe">
      <div class="row" style="gap:8px">
        <h2 style="margin:0">三步上手</h2>
        <span class="spacer"></span>
        <span class="badge">${left ? `还剩 ${left} 步` : '全部完成'}</span>
        <button class="btn btn-xs" data-skip>跳过</button>
      </div>
      <p class="hint" style="margin:6px 0 10px">
        第一次用？按顺序走一遍，就能从一份试卷做出第一份卷子。随时可以跳过，之后在「设置 → 新手引导」重新打开。
      </p>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        ${STEPS.map((x, i) => `<button class="btn ${done[x.key] ? '' : 'btn-primary'}" data-step="${x.key}" data-go="${x.screen}">
          ${done[x.key] ? '已完成' : `第 ${i + 1} 步`} · ${esc(x.label)}
        </button>`).join('')}
      </div>
    </div>`;

  host.querySelector('[data-skip]')?.addEventListener('click', () => {
    dismiss();
    host.innerHTML = '';
    toast('已跳过引导，需要时可在设置里重新打开');
  });
  host.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => {
    mark(b.dataset.step);
    goScreen(b.dataset.go);
  }));
}
