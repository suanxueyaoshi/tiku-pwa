// P1-⑦ · 英语听力音频（让 supportsAudio:true 不再是「声明了没做」）
// ---------------------------------------------------------------------------
// subject/index.js 里英语一直写着 supportsAudio:true，但全库没有任何实现。
// 这里补一个**最小但真实可用**的版本：题目可以挂一个音频链接，校对页/预览
// 直接播放，听力题没挂音频会被体检提示。
//
// 为什么不顺手做「上传音频文件」：本项目是本机离线 PWA，音频 dataURL 动辄几 MB，
// 塞进 IndexedDB 会把整题库撑爆，也没有对象存储可放。老师手里通常已有音频链接
// （网盘直链 / 校内资源站 / 本地 audio/ 目录），挂链接是成本最低且真能用的路径。
// 真要传文件，应另起附件存储模块，别混在题目记录里。
//
// 安全：URL 白名单，拒绝 javascript:/vbscript:/file: 等，输出统一转义。
// 规矩：只提示，不拦截入库；没音频的听力题照样能入库。
// ---------------------------------------------------------------------------
import { SUBJECTS } from '../subject/index.js';

export const AUDIO_FIELD_VERSION = 1;
// 允许：http(s) 外链、data:audio 内联（小文件）、项目内相对音频目录
const SAFE_URL = /^(?:https?:\/\/|data:audio\/[a-z0-9+.-]+;base64,|\.?\/?(?:audio|media|assets)\/)/i;

const str = (v) => String(v ?? '').trim();

/** 这门学科声明支持音频吗（把 subject/index.js 的声明真正读起来） */
export function isAudioSupported(subject) {
  return !!SUBJECTS[str(subject)]?.supportsAudio;
}

/** 规范化音频字段；不合法/空一律 null，绝不把脏 URL 写进题目 */
export function normalizeAudio(v) {
  if (!v) return null;
  const raw = typeof v === 'string' ? { url: v } : (v && typeof v === 'object' ? v : null);
  if (!raw) return null;
  const url = str(raw.url ?? raw.src ?? raw.dataUrl);
  if (!url || !SAFE_URL.test(url)) return null;
  const file = url.split(/[?#]/)[0].split('/').pop() || '';
  let name = str(raw.name);
  if (!name && file && !file.startsWith('base64')) name = file.slice(0, 80);
  const duration = Number(raw.duration);
  return {
    version: AUDIO_FIELD_VERSION,
    url,
    name: name || '听力音频',
    duration: Number.isFinite(duration) && duration > 0 ? duration : 0,
    source: str(raw.source) || 'link',
  };
}

/** 从题卡/草稿里取音频（兼容旧的 audioUrl 字段） */
export function audioOf(q = {}) {
  return normalizeAudio(q.audio ?? q.audioUrl ?? null);
}

/** 播放器 HTML；没有音频就返回空串 */
export function audioHtml(audio) {
  const a = normalizeAudio(audio);
  if (!a) return '';
  const safeUrl = str(a.url).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeName = str(a.name).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<div style="margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:8px;background:var(--bg-2,#f8fafc)">`
    + `<div style="font-size:var(--f-sm);color:var(--ink-2);margin-bottom:6px">听力音频：${safeName}</div>`
    + `<audio controls preload="none" style="width:100%;height:34px" src="${safeUrl}"></audio>`
    + `</div>`;
}

/** 题卡/校对体检提示（只提示，不拦截） */
export function audioWarnings(q = {}) {
  const out = [];
  if (!isAudioSupported(q.subject)) return out;
  const a = audioOf(q);
  if (q.type === 'listening' && !a) out.push('听力题没挂音频，讲评时无法播放');
  const raw = q.audio ?? q.audioUrl;
  if (raw && !a) out.push('音频链接不是允许的 http(s)/data:audio/项目内相对路径，已忽略');
  return out;
}
