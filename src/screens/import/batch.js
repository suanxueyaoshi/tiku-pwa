// 多文件批量导入：顺序跑、失败清单、暂停/继续、重选同一批时跳过已完成。
// 断点续跑：文件字节 + 每行状态存独立小库，刷新后恢复队列；已完成/失败的不会重跑。
import { saveBatchJob, loadBatchJob, clearBatchJob } from '../../modules/importer/batch-store.js';
import { toast } from '../../modules/shell/index.js';
import { confirmAction } from '../../ui/action.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { subjectOptions } from '../../modules/subject/index.js';
import { createProgress } from '../../ui/progress.js';

const DONE = 'tiku.import.batch.done';
const FAIL = 'tiku.import.batch.fail';

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key) ?? JSON.stringify(fallback)); } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 空间不足就算了 */ }
}
function fingerprint(f) { return `${f.name}|${f.size}|${f.lastModified}`; }

/** 每个文件单独选学科；'auto' = 跟随页面上的学科卡片 */
function rowSubjectHtml(cur = 'auto') {
  const opts = [{ id: 'auto', name: '跟随页面' }, ...subjectOptions({ includeUnclassified: true })];
  return opts.map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${x.name}</option>`).join('');
}

export function mountBatchImport({ el, importer, onDone }) {
  const root = el.querySelector('[data-batch]');
  if (!root) return;
  const input = root.querySelector('[data-batch-files]');
  const listHost = root.querySelector('[data-batch-list]');
  const summary = root.querySelector('[data-batch-summary]');
  // 批量进度条：动态挂到汇总文字后面，不改外部 HTML 模板
  let batchHost = summary?.nextElementSibling;
  if (summary && (!batchHost || batchHost.getAttribute('data-uiprogress-host') !== '1')) {
    batchHost = document.createElement('div');
    batchHost.setAttribute('data-uiprogress-host', '1');
    summary.insertAdjacentElement('afterend', batchHost);
  }
  const batchP = batchHost ? createProgress(batchHost) : null;
  const startBtn = root.querySelector('[data-batch-start]');
  const pauseBtn = root.querySelector('[data-batch-pause]');
  const retryBtn = root.querySelector('[data-batch-retry]');
  const clearBtn = root.querySelector('[data-batch-clear]');
  const cancelBtn = root.querySelector('[data-batch-cancel]');
  const budgetInput = root.querySelector('[data-batch-budget]');
  let files = [];
  let rows = [];
  let bytesCache = new Map();
  let persistEnabled = false;
  let restored = false;
  let paused = false;
  let cancelled = false;
  let running = false;

  const doneMap = () => read(DONE, {});
  const failMap = () => read(FAIL, {});
  const saveDone = (key, r) => {
    const all = doneMap();
    all[key] = { at: Date.now(), questions: r?.questions ?? r?.drafts?.length ?? 0, kind: r?.kind ?? '' };
    write(DONE, all);
  };
  const saveFail = (key, name, error) => {
    const all = failMap();
    all[key] = { name, error, at: Date.now() };
    write(FAIL, all);
  };
  const clearFail = (key) => {
    const all = failMap();
    delete all[key];
    write(FAIL, all);
  };
  // 字节只在选文件/恢复时读一次；后面每行状态变化都复用同一份缓存写回小库
  const persist = () => {
    if (!persistEnabled) return Promise.resolve({ ok: false });
    return saveBatchJob(files.map((file, i) => ({
      name: file.name, size: file.size, lastModified: file.lastModified,
      type: file.type, bytes: bytesCache.get(rows[i]?.key ?? fingerprint(file)),
    })), rows);
  };

  function render() {
    const done = doneMap();
    const fail = failMap();
    const finished = rows.filter((r) => r.status === 'done').length;
    const failed = rows.filter((r) => r.status === 'fail').length;
    summary.innerHTML = rows.length
      ? `共 ${rows.length} 个 · 完成 ${finished} · 失败 ${failed} · 待处理 ${rows.length - finished - failed}`
      : (Object.keys(fail).length ? `上次失败 ${Object.keys(fail).length} 个，重新选文件可重试` : '还没选文件');
    if (batchP) {
      if (rows.length && running) batchP.step(finished + failed, rows.length, `已完成 ${finished + failed}/${rows.length} 个文件`);
      else if (rows.length) batchP.done(`共 ${rows.length} 个 · 完成 ${finished} · 失败 ${failed}`);
      else batchP.hide();
    }
    listHost.innerHTML = rows.length ? `<div class="batch-list">${rows.map((r, i) => `
      <div class="batch-row">
        <span class="batch-name" title="${esc(r.file.name)}">${esc(r.file.name)}</span>
        <select data-row-subject="${i}" title="这个文件的学科" style="max-width:120px;padding:4px 6px;border:1px solid var(--line);border-radius:8px;font:inherit;background:#fff">${rowSubjectHtml(r.subject || 'auto')}</select>
        <span class="badge ${r.status === 'done' ? 'ok' : r.status === 'fail' ? 'bad' : r.status === 'skip' ? '' : 'warn'}">${r.status === 'done' ? '完成' : r.status === 'fail' ? '失败' : r.status === 'skip' ? '已做过' : r.status === 'running' ? '处理中' : '等待'}</span>
        <span class="batch-note">${esc(r.note || '')}</span>
      </div>`).join('')}</div>` : '';
    // P0：逐文件学科选择；写回 rows，进度重绘也不会丢
    root.querySelectorAll('[data-row-subject]').forEach((sel) => sel.addEventListener('change', () => {
      const r = rows[Number(sel.dataset.rowSubject)];
      if (!r) return;
      r.subject = sel.value === 'auto' ? '' : sel.value;
    }));
    const knownFail = Object.entries(fail).filter(([k]) => !rows.some((r) => fingerprint(r.file) === k));
    if (knownFail.length) {
      summary.innerHTML += `<div class="hint" style="margin-top:4px">上次失败：${knownFail.slice(0, 5).map(([, v]) => esc(v.name)).join('、')}${knownFail.length > 5 ? '…' : ''}</div>`;
    }
    if (restored) {
      summary.innerHTML += '<div class="hint" style="margin-top:4px">上次未跑完的队列已恢复，点「开始队列」接着跑；已完成的不会重跑</div>';
    }
    startBtn.disabled = running || !files.length;
    pauseBtn.disabled = !running;
    if (cancelBtn) cancelBtn.disabled = !running;
    retryBtn.disabled = running || !rows.some((r) => r.status === 'fail');
    clearBtn.disabled = running;
    pauseBtn.textContent = paused ? '继续' : '暂停';
    if (onDone) onDone({ rows, done, fail });
  }

  async function choose(list) {
    files = [...list].filter((f) => /\.(docx|doc|pdf|md|markdown|png|jpg|jpeg|webp|bmp)$/.test(String(f.name).toLowerCase()));
    const done = doneMap();
    rows = files.map((file) => ({ file, key: fingerprint(file), subject: '', status: done[fingerprint(file)] ? 'skip' : 'pending', note: done[fingerprint(file)] ? '同一文件已导入过，跳过' : '' }));
    paused = false;
    restored = false;
    persistEnabled = false;
    bytesCache = new Map();
    if (files.length) {
      const loaded = await Promise.all(files.map(async (file) => {
        try { return new Uint8Array(await file.arrayBuffer()); } catch { return null; }
      }));
      if (loaded.every(Boolean)) {
        rows.forEach((r, i) => bytesCache.set(r.key, loaded[i]));
        persistEnabled = true;
        const saved = await persist();
        if (!saved.ok) {
          persistEnabled = false;
          toast(saved.reason === 'too-large' ? '这批超过 200 MB，刷新后要重新选文件' : '本地断点不可用，刷新后要重新选文件', 5000);
        }
      } else {
        toast('有文件读不出来，这批没存断点；刷新后要重新选', 5000);
      }
    }
    render();
    if (!files.length) toast('没有可导入的文件');
  }

  async function run(onlyFailed = false) {
    if (running) return;
    running = true;
    paused = false;
    cancelled = false;
    render();
    const targets = rows.filter((r) => (onlyFailed ? r.status === 'fail' : r.status === 'pending'));
    const budget = Math.max(0, Number(budgetInput?.value) || 0);
    let started = 0;
    for (const r of targets) {
      if (paused || cancelled) break;
      if (budget && started >= budget) { toast(`本批预算 ${budget} 个文件，已停`, 5000); break; }
      started += 1;
      r.status = 'running';
      r.note = '';
      render();
      try {
        const bytes = bytesCache.get(r.key) ?? new Uint8Array(await r.file.arrayBuffer());
        const baseOpts = {
          // A2：批量入口以前不传学科，语文/英语卷会被按文件名瞎猜
          subject: el.querySelector('[data-import-subject]')?.value || 'auto',
        };
        const out = await importer.importFile(r.file.name, bytes, {
          ...baseOpts,
          // P0：这个文件单独选的学科优先于页面设置
          ...(r.subject ? { subject: r.subject } : {}),
          onProgress: (m) => { r.note = String(m).slice(0, 80); render(); },
        });
        r.status = 'done';
        if (out.manual) {
          const proof = await import('../../modules/proof/index.js');
          await proof.addDrafts([{
            stem: '（图片题，待手动录入）', images: out.image ? [out.image] : [],
            source: `手动补录 · ${r.file.name}`, sourceText: '批量导入时自动识别失败，保留原图。',
          }]).catch(() => {});
          r.note = '需手动补录（已存草稿）';
        } else {
          r.note = `${out.questions ?? out.drafts?.length ?? 0} 题`;
        }
        saveDone(r.key, out);
        clearFail(r.key);
      } catch (e) {
        r.status = 'fail';
        r.note = humanError(e).slice(0, 120);
        saveFail(r.key, r.file.name, r.note);
      }
      render();
      await persist();
    }
    running = false;
    render();
    const unfinished = rows.some((r) => r.status === 'pending' || r.status === 'running' || r.status === 'fail');
    if (!unfinished) await clearBatchJob();
    if (targets.length) toast(cancelled ? '已取消，当前文件已处理完' : paused ? '已暂停，可点继续' : '这一轮跑完了，失败的看清单', 5000);
  }

  input.addEventListener('change', () => choose(input.files ?? []));
  startBtn.addEventListener('click', () => run(false));
  pauseBtn.addEventListener('click', () => {
    paused = !paused;
    render();
    if (!paused) run(false);
  });
  cancelBtn?.addEventListener('click', () => { cancelled = true; paused = true; toast('已取消：当前文件处理完就停', 5000); });
  retryBtn.addEventListener('click', () => run(true));
  clearBtn.addEventListener('click', async () => {
    if (!(await confirmAction('清空“已完成/失败”记录和本地断点？文件本身不会被删。', { title: '清空记录', okText: '清空' }))) return;
    write(DONE, {}); write(FAIL, {});
    await clearBatchJob();
    persistEnabled = false;
    bytesCache = new Map();
    restored = false;
    rows = rows.map((r) => ({ ...r, status: 'pending', note: '' }));
    render();
  });
  render();

  // 进页面就找回上次没跑完的那一批；不自动开跑，免得刷新后偷偷调 AI
  async function restore() {
    if (files.length) return;
    const job = await loadBatchJob();
    if (!job || files.length) return;
    try {
      files = job.files.map((f) => new File([f.bytes], f.name, { type: f.type, lastModified: f.lastModified }));
    } catch {
      await clearBatchJob();
      return;
    }
    rows = job.rows.map((r, i) => ({ file: files[i], key: r.key, subject: r.subject || '', status: r.status, note: r.note || '' }));
    bytesCache = new Map(job.files.map((f, i) => [job.rows[i].key, new Uint8Array(f.bytes)]));
    persistEnabled = true;
    restored = true;
    render();
    toast(`已恢复上次未跑完的 ${files.length} 个文件，点「开始队列」继续`, 6000);
  }
  restore();
}
