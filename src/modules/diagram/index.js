// 一题一动图（选择性 + 随题走）：
//   ① 录题不算图，只用现成字段给题目打 diagramHint（L0 不配 / L1 清晰图 / L2 教具 / L3 3D）
//   ② 老师讲评时按需点「生成教具」才走 AI；确认后写进题目 payload，不再存 localStorage
//   ③ 只有 status=approved 的教具才用于讲题；旧 localStorage 配置一次性迁移
import { chatText } from '../ai/index.js';
import { toast } from '../shell/index.js';
import * as data from '../data/index.js';
import { esc } from '../../ui/util.js';
import { humanError } from '../../ui/errors.js';
import { createProgress } from '../../ui/progress.js';

const NS = 'http://www.w3.org/2000/svg';
const LEGACY_KEY = 'tiku.diagram.v1';

const COLORS = { axis: '#475569', grid: '#edf1f7', curve: '#2563eb', curve2: '#e0632c', fill: '#dbeafe' };
const f = (n) => String(Math.round(Number(n) * 100) / 100);
function el(tag, attrs, text) {
  const n = document.createElementNS(NS, tag);
  for (const k in attrs) n.setAttribute(k, attrs[k]);
  if (text != null) n.textContent = text;
  return n;
}
function grid(g, { sx = 40, sy = 40 } = {}) {
  const x0 = 300, y0 = 190;
  for (let i = -12; i <= 12; i++) g.appendChild(el('line', { x1: x0 + i * sx, y1: 14, x2: x0 + i * sx, y2: 346, stroke: COLORS.grid, 'stroke-width': 1 }));
  for (let j = -8; j <= 8; j++) g.appendChild(el('line', { x1: 14, y1: y0 + j * sy, x2: 586, y2: y0 + j * sy, stroke: COLORS.grid, 'stroke-width': 1 }));
  g.appendChild(el('line', { x1: 14, y1: y0, x2: 588, y2: y0, stroke: COLORS.axis, 'stroke-width': 1.5 }));
  g.appendChild(el('line', { x1: x0, y1: 12, x2: x0, y2: 350, stroke: COLORS.axis, 'stroke-width': 1.5 }));
  g.appendChild(el('path', { d: `M588 ${y0} l-8 -4 l0 8 z`, fill: COLORS.axis }));
  g.appendChild(el('path', { d: `M${x0} 12 l-4 8 l8 0 z`, fill: COLORS.axis }));
  g.appendChild(el('text', { x: 578, y: y0 - 8, 'font-size': 12, fill: COLORS.axis }, 'x'));
  g.appendChild(el('text', { x: x0 + 8, y: 22, 'font-size': 12, fill: COLORS.axis }, 'y'));
  g.appendChild(el('text', { x: x0 - 14, y: y0 + 15, 'font-size': 10, fill: '#94a3b8' }, 'O'));
  for (let i = -7; i <= 7; i++) if (i) g.appendChild(el('text', { x: x0 + i * sx - 4, y: y0 + 14, 'font-size': 9, fill: '#94a3b8' }, String(i)));
  for (let j = -4; j <= 4; j++) if (j) g.appendChild(el('text', { x: x0 - 16, y: y0 - j * sy + 3, 'font-size': 9, fill: '#94a3b8' }, String(j)));
  return { x0, y0, sx, sy };
}
function px(ax, x) { return ax.x0 + x * ax.sx; }
function py(ax, y) { return ax.y0 - y * ax.sy; }

export const TEMPLATES = {
  quadratic: {
    label: '二次函数', params: [
      { k: 'a', label: 'a', min: -2, max: 2, step: 0.1, val: 1 },
      { k: 'b', label: 'b', min: -3, max: 3, step: 0.1, val: 0 },
      { k: 'c', label: 'c', min: -3, max: 3, step: 0.5, val: 0 },
    ],
    eq: (s) => `y = ${f(s.a)}x² ${s.b < 0 ? '-' : '+'} ${f(Math.abs(s.b))}x ${s.c < 0 ? '-' : '+'} ${f(Math.abs(s.c))}`,
    draw(g, s) {
      const ax = grid(g);
      let pts = []; for (let x = -8; x <= 8; x += 0.08) pts.push(px(ax, x) + ',' + py(ax, s.a * x * x + s.b * x + s.c));
      g.appendChild(el('polyline', { points: pts.join(' '), fill: 'none', stroke: COLORS.curve, 'stroke-width': 2.5 }));
      if (Math.abs(s.a) > 0.05) {
        const vx = -s.b / (2 * s.a);
        if (Math.abs(vx) <= 8) {
          g.appendChild(el('line', { x1: px(ax, vx), y1: ax.y0, x2: px(ax, vx), y2: py(ax, s.a * vx * vx + s.b * vx + s.c), stroke: COLORS.curve2, 'stroke-width': 1, 'stroke-dasharray': '4 3' }));
          g.appendChild(el('circle', { cx: px(ax, vx), cy: py(ax, s.a * vx * vx + s.b * vx + s.c), r: 4.5, fill: COLORS.curve2 }));
          g.appendChild(el('text', { x: px(ax, vx) + 8, y: py(ax, s.a * vx * vx + s.b * vx + s.c) - 6, 'font-size': 11, fill: COLORS.curve2 }, '顶点'));
        }
      }
    },
    kpi: (s) => [['开口', s.a > 0 ? '向上' : s.a < 0 ? '向下' : '—'], ['对称轴', `x=${f(-s.b / (2 * (s.a || 0.0001)))}`]],
  },
  linear: {
    label: '一次函数', params: [
      { k: 'k', label: 'k', min: -3, max: 3, step: 0.1, val: 1 },
      { k: 'b', label: 'b', min: -4, max: 4, step: 0.5, val: 0 },
    ],
    eq: (s) => `y = ${f(s.k)}x ${s.b < 0 ? '-' : '+'} ${f(Math.abs(s.b))}`,
    draw(g, s) {
      const ax = grid(g);
      g.appendChild(el('polyline', { points: `${px(ax, -9)},${py(ax, s.k * -9 + s.b)} ${px(ax, 9)},${py(ax, s.k * 9 + s.b)}`, fill: 'none', stroke: COLORS.curve, 'stroke-width': 2.5 }));
      g.appendChild(el('circle', { cx: px(ax, 0), cy: py(ax, s.b), r: 4.5, fill: COLORS.curve2 }));
    },
    kpi: (s) => [['斜率 k', f(s.k)], ['截距 b', f(s.b)]],
  },
  lineCircle: {
    label: '直线与圆', params: [
      { k: 'r', label: '半径 r', min: 1, max: 5, step: 0.1, val: 3 },
      { k: 'k', label: '截距 k', min: -5, max: 5, step: 0.1, val: 2 },
    ],
    eq: (s) => `x²+y²=${f(s.r)}²  ·  y=x${s.k < 0 ? '-' : '+'}${f(Math.abs(s.k))}`,
    draw(g, s) {
      const ax = grid(g);
      g.appendChild(el('circle', { cx: ax.x0, cy: ax.y0, r: s.r * ax.sx, fill: COLORS.fill, 'fill-opacity': 0.4, stroke: COLORS.curve, 'stroke-width': 2.2 }));
      g.appendChild(el('polyline', { points: `${ax.x0 - 9 * ax.sx},${ax.y0 + (9 - s.k) * ax.sy} ${ax.x0 + 9 * ax.sx},${ax.y0 - (9 + s.k) * ax.sy}`, fill: 'none', stroke: COLORS.curve2, 'stroke-width': 2.2 }));
      g.appendChild(el('circle', { cx: ax.x0, cy: ax.y0, r: 3, fill: COLORS.axis }));
    },
    kpi: (s) => {
      const d = Math.abs(s.k) / Math.SQRT2;
      return [['d', f(d)], ['关系', d < s.r - 0.05 ? '相交' : Math.abs(d - s.r) <= 0.05 ? '相切' : '相离']];
    },
  },
  trig: {
    label: '三角函数', params: [
      { k: 'A', label: 'A', min: 0.5, max: 3, step: 0.1, val: 2 },
      { k: 'w', label: 'ω', min: 0.5, max: 3, step: 0.1, val: 1 },
      { k: 'p', label: 'φ', min: -3.14, max: 3.14, step: 0.1, val: 0 },
    ],
    eq: (s) => `y = ${f(s.A)} sin(${f(s.w)}x ${s.p < 0 ? '-' : '+'} ${f(Math.abs(s.p))})`,
    draw(g, s) {
      const ax = grid(g);
      let pts = []; for (let x = -9; x <= 9; x += 0.05) pts.push((ax.x0 + x * ax.sx) + ',' + (ax.y0 - s.A * Math.sin(s.w * x + s.p) * ax.sy));
      g.appendChild(el('polyline', { points: pts.join(' '), fill: 'none', stroke: COLORS.curve, 'stroke-width': 2.5 }));
    },
    kpi: (s) => [['振幅', f(s.A)], ['周期', f(2 * Math.PI / s.w)]],
  },
};

// ── 播放动画：让"最值得连续变化的那个参数"动起来 ────────────────────
// 讲题价值在"看着系数变、图象跟着变"，不做一个花哨播放器。
// 每个模板只挑一个主参数：二次函数 a（开口翻转）、一次函数 k（斜率）、
// 直线与圆 k（相交→相切→相离）、三角函数 φ（波形平移）。
export const ANIM_KEY = Object.freeze({ quadratic: 'a', linear: 'k', lineCircle: 'k', trig: 'p' });
export const ANIM_PERIOD_MS = 6000;

/** 三角波相位：0 → 1 → 0 平滑往复，t 单位毫秒。纯函数，可单测。 */
export function animPhase(t, periodMs = ANIM_PERIOD_MS) {
  const p = Math.max(1, Number(periodMs) || ANIM_PERIOD_MS);
  const u = (((Number(t) || 0) % p) + p) % p / p;
  return (1 - Math.cos(u * 2 * Math.PI)) / 2;
}

/** 按相位把参数从 min 扫到 max 再扫回来，永远落在模板声明的取值域内。 */
export function animValue(param, t, periodMs = ANIM_PERIOD_MS) {
  if (!param) return 0;
  return param.min + (param.max - param.min) * animPhase(t, periodMs);
}

/** 从当前参数值反推相位（三角波 0→1→0 的逆），让播放从老师看到的那一帧接续，不跳回起点。 */
export function animPhaseInverse(param, value, periodMs = ANIM_PERIOD_MS) {
  if (!param || param.max === param.min) return 0;
  const ratio = Math.max(0, Math.min(1, (Number(value) - param.min) / (param.max - param.min)));
  return Math.acos(1 - 2 * ratio) / (2 * Math.PI) * periodMs;
}

// ── 选择性配图：录题时只打标，不生成 ────────────────────────────────
// 判断依据全用题目已有字段，零 AI、零网络。分数 0–12 → 四级深度。
export const HINT_WEIGHTS = Object.freeze({ img: 3, kind: 3, hard: 2, need: 2, space: 2 });

const KIND_RE = /几何|函数|图像|图形|圆|三角形|四边形|棱|抛物|双曲|椭圆|向量|轨迹|区间|区域|坐标|统计图|概率分布|示意图|如图/;
const HARD_RE = /重点|难点|易错|常考|高频|压轴|易混|典型|中档|培优/;
const NEED_RE = /如图|图像|图象|画图|作图|坐标系|旋转|平移|翻折|运动|变化|位置关系|求角|面积|体积|距离|证明|探究/;
const SPACE_RE = /棱锥|棱柱|正方体|长方体|四面体|球体|圆柱|圆锥|空间|二面角|异面|线面|面面|立体几何|截面/;

/** 给题目算配图价值层级。纯函数，可单测；无副作用。 */
export function scoreDiagramHint(q = {}) {
  const tags = Array.isArray(q.tags) ? q.tags.join(' ') : String(q.tags ?? '');
  const text = `${q.stem ?? ''} ${tags} ${q.type ?? ''}`;
  const hasImg = (Array.isArray(q.images) && q.images.length > 0) || !!q.image;
  const signals = {
    img: hasImg,
    kind: KIND_RE.test(text),
    hard: HARD_RE.test(tags),
    need: NEED_RE.test(text),
    space: SPACE_RE.test(text),
  };
  const score = Object.keys(HINT_WEIGHTS).reduce((n, k) => n + (signals[k] ? HINT_WEIGHTS[k] : 0), 0);
  // L3 必须真的涉及空间关系——光靠"带图+几何+难"凑够分也不上 3D，
  // 平面几何题做 3D 是白花钱（行为回归抓到过这个误判）。
  let level = 'L0';
  if (signals.space && score >= 8) level = 'L3';
  else if (score >= 6) level = 'L2';
  else if (score >= 3) level = 'L1';
  return { v: 1, score, level, signals };
}

/** 该层级是否需要给用户显示"生成教具"入口。L0 完全不打扰。 */
export function hintAllowsDiagram(hint) {
  const lv = typeof hint === 'string' ? hint : hint?.level;
  return lv === 'L2' || lv === 'L3';
}

const TYPE_LABEL = { quadratic: '二次函数', linear: '一次函数', lineCircle: '直线与圆', trig: '三角函数' };

function normalizeParams(type, raw = {}) {
  const t = TEMPLATES[type];
  if (!t) return null;
  const params = {};
  for (const p of t.params) {
    let v = Number(raw[p.k]);
    if (!Number.isFinite(v)) v = p.val;
    params[p.k] = Math.min(p.max, Math.max(p.min, v));
  }
  return params;
}

function parseJson(text) {
  const raw = String(text || '').replace(/```json/gi, '').replace(/```/g, '');
  const m = raw.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

export async function aiParseQuestion(q) {
  const prompt = `你是数学题的动态图参数解析器。只返回一个 JSON 对象，不要 Markdown、不要解释。
允许的 type：
- quadratic 二次函数 y=ax²+bx+c，params: {a,b,c}
- linear 一次函数 y=kx+b，params: {k,b}
- lineCircle 圆 x²+y²=r² 与直线 y=x+k，params: {r,k}
- trig 三角函数 y=A·sin(ωx+φ)，params: {A,w,p}
- unsupported 无法可靠参数化时
输出：{"type":"quadratic","params":{"a":1,"b":0,"c":0},"confidence":0-100,"reason":"一句话"}
数值必须落在模板范围内；题目信息不足就 type=unsupported，不要猜。`;
  const content = `${q.stem || ''}\n${(q.options || []).join('\n')}\n答案：${q.parts?.[0]?.answer || q.answer || ''}`;
  const res = await chatText([
    { role: 'system', content: prompt },
    { role: 'user', content: content },
  ], { task: 'assistant', timeoutMs: 60000, feature: 'diagram', ref: `diagram:${q.id || ''}` });
  const obj = parseJson(res.content);
  if (!obj) throw new Error('AI 返回的不是 JSON');
  if (obj.type === 'unsupported' || !TEMPLATES[obj.type]) return { type: 'unsupported', reason: obj.reason || 'AI 判断这题不适合自动出图', confidence: Number(obj.confidence) || 0 };
  const params = normalizeParams(obj.type, obj.params || {});
  if (!params) return { type: 'unsupported', reason: '没有匹配到模板' };
  return { type: obj.type, params, confidence: Math.max(0, Math.min(100, Number(obj.confidence) || 0)), reason: String(obj.reason || '') };
}

/** 只有审核通过的教具才算数——看题页、黑板都只认 status=approved */
export function approvedDiagram(q) {
  const d = q?.diagram;
  return d && d.status === 'approved' && TEMPLATES[d.type] ? d : null;
}

/** 旧版 localStorage 配置迁移：只在题目 payload 还没有 diagram 时读一次，读完即删。 */
export function takeLegacyDiagram(id) {
  let raw = null;
  try { raw = localStorage.getItem(LEGACY_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const cfg = JSON.parse(raw)[id];
    if (!cfg || !TEMPLATES[cfg.type]) return null;
    // 迁移后从本机删除，避免下次又把旧图当新图看
    try {
      const map = JSON.parse(raw);
      delete map[id];
      localStorage.setItem(LEGACY_KEY, JSON.stringify(map));
    } catch { /* 删不掉不影响迁移 */ }
    return { ...cfg, status: 'approved', source: 'legacy', reviewedAt: cfg.at || Date.now() };
  } catch { return null; }
}

/** 确认用于讲题：写进题目 payload，跟 applyAnswer 同一套路（只传 id + 局部字段，避开循环依赖） */
export async function saveDiagramToQuestion(q, config) {
  const diagram = {
    v: 2,
    type: config.type,
    params: { ...config.params },
    status: 'approved',
    source: config.source ?? 'ai',
    confidence: Number(config.confidence) || 0,
    reason: String(config.reason ?? ''),
    reviewedAt: Date.now(),
  };
  await data.put('question', { id: q.id, diagram });
  return diagram;
}

const LEVEL_NOTE = {
  L1: '这题自带图，按需清晰化即可；要动手演示可点下面。',
  L2: '图能帮着讲，值得做成图层教具。老师确认后随题保存。',
  L3: '空间关系题，适合可旋转的 3D 教具；当前先用函数模板演示。',
};

function cardHtml(hint) {
  const lv = hint?.level ?? 'L0';
  // L0 不该出现在这张卡里（看题页会整卡隐藏）；这里仍兜底，防止被别的入口误调。
  return `<div class="diagram-card">
    <div class="diagram-head"><b>动态演示</b><span class="badge">${esc(lv)} · 配图价值 ${Number(hint?.score ?? 0)}</span><span class="spacer"></span><span class="hint" data-diagram-state style="margin:0"></span></div>
    <div data-diagram-body><p class="hint" style="margin:6px 0 8px">${esc(LEVEL_NOTE[lv] || LEVEL_NOTE.L1)}</p>
      <div class="row" style="gap:6px;flex-wrap:wrap"><button class="btn btn-primary btn-xs" data-ai>生成教具</button><select class="btn btn-xs" data-manual><option value="">手动选模板…</option>${Object.entries(TEMPLATES).map(([k,v])=>`<option value="${k}">${v.label}</option>`).join('')}</select></div>
      <div class="hint" data-msg style="margin-top:6px"></div></div>
  </div>`;
}

export function mountDiagramCard(host, q) {
  if (!host) return;
  let animTimer = null; // 当前播放中的定时器；重新解析/切换/卸载时一律清掉
  const stopAnim = (playBtn) => {
    if (animTimer) { clearInterval(animTimer); animTimer = null; }
    if (playBtn) playBtn.textContent = '▶ 播放动画';
  };
  const hint = q.diagramHint ?? scoreDiagramHint(q);
  if (hint?.level === 'L0' && !approvedDiagram(q)) { host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  host.innerHTML = cardHtml(hint);
  const body = host.querySelector('[data-diagram-body]');
  const stateEl = host.querySelector('[data-diagram-state]');
  const msg = host.querySelector('[data-msg]');
  const saved = approvedDiagram(q) ?? takeLegacyDiagram(q.id);
  if (saved) {
    if (!approvedDiagram(q)) {
      // 旧配置迁移：静默写回 payload，不让老师再确认一遍（老数据本来就是确认过的）
      saveDiagramToQuestion(q, saved).then(() => toast('旧动态图已随题保存')).catch(() => {});
    }
    renderResult(saved, '已确认 · 随题');
  } else {
    body.querySelector('[data-ai]')?.addEventListener('click', runAI);
    body.querySelector('[data-manual]')?.addEventListener('change', (e) => {
      const type = e.target.value; if (!type) return;
      const params = {}; for (const p of TEMPLATES[type].params) params[p.k] = p.val;
      renderResult({ type, params, confidence: 100, reason: '手动选择模板' }, '手动模板');
    });
  }

  async function runAI() {
    const btn = body.querySelector('[data-ai]');
    if (btn) { btn.disabled = true; btn.textContent = 'AI 解析中…'; }
    msg.textContent = '正在读题干、抽参数…';
    createProgress(msg).busy('AI 正在读题干、抽参数…');
    try {
      const r = await aiParseQuestion(q);
      if (r.type === 'unsupported') {
        msg.innerHTML = `AI 判断暂不支持自动出图：${esc(r.reason || '')}。可以手动选模板。`;
        return;
      }
      renderResult(r, 'AI 生成');
    } catch (e) {
      msg.innerHTML = `AI 解析失败：${esc(humanError(e, '请检查 AI 配置'))}。仍可手动选模板。`;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'AI 重新生成'; }
    }
  }

  function renderResult(config, source) {
    const t = TEMPLATES[config.type];
    if (!t) return;
    stopAnim(null); // 换模板/重新解析时先停旧帧，避免定时器操作已卸载的 DOM
    stateEl.textContent = source;
    const animKey = ANIM_KEY[config.type];
    const animParam = animKey ? t.params.find((p) => p.k === animKey) : null;
    const playBtnHtml = animParam
      ? '<button class="btn btn-xs" data-play>▶ 播放动画</button><button class="btn btn-xs" data-reset>↺ 重置</button>'
      : '';
    body.innerHTML = `<div class="diagram-result">
      <div class="row" style="gap:5px;flex-wrap:wrap"><span class="tag b">${t.label}</span><span class="tag">${source}</span>${config.confidence ? `<span class="tag">置信 ${Math.round(config.confidence)}%</span>` : ''}<span class="spacer"></span><button class="btn btn-xs" data-ai>重新解析</button></div>
      <div class="diagram-stage"><svg viewBox="0 0 600 360" preserveAspectRatio="xMidYMid meet"></svg></div>
      <div class="diagram-eq">${esc(t.eq(config.params))}</div>
      <div class="diagram-controls">${t.params.map(p=>`<label>${p.label}<span data-v="${p.k}">${f(config.params[p.k])}</span><input type="range" min="${p.min}" max="${p.max}" step="${p.step}" value="${config.params[p.k]}" data-k="${p.k}"></label>`).join('')}</div>
      <div class="row" style="gap:6px;margin-top:7px;flex-wrap:wrap"><button class="btn btn-primary btn-xs" data-confirm>✓ 确认用于讲题</button>${playBtnHtml}<span class="hint" style="margin:0" data-kpis>${t.kpi(config.params).map(x=>`${x[0]} ${x[1]}`).join(' · ')}</span></div>
    </div>`;
    const svg = body.querySelector('.diagram-stage svg');
    const draw = () => {
      svg.innerHTML = '';
      t.draw(svg, config.params);
      body.querySelector('[data-kpis]').textContent = t.kpi(config.params).map(x => `${x[0]} ${x[1]}`).join(' · ');
      body.querySelector('.diagram-eq').textContent = t.eq(config.params);
    };
    draw();
    body.querySelectorAll('[data-k]').forEach(inp => inp.addEventListener('input', () => {
      stopAnim(body.querySelector('[data-play]')); // 手动拖动即暂停，避免抢滑块
      config.params[inp.dataset.k] = Number(inp.value);
      body.querySelector(`[data-v="${inp.dataset.k}"]`).textContent = f(inp.value);
      draw();
    }));
    // 播放：只改内存参数 + 重绘，绝不写库；确认按钮仍是唯一入库口
    const playBtn = body.querySelector('[data-play]');
    if (playBtn && animParam) {
      playBtn.addEventListener('click', () => {
        if (animTimer) { stopAnim(playBtn); return; }
        const input = body.querySelector(`[data-k="${animKey}"]`);
        const label = body.querySelector(`[data-v="${animKey}"]`);
        let elapsed = animPhaseInverse(config.params[animKey], animParam) * ANIM_PERIOD_MS;
        playBtn.textContent = '⏸ 暂停';
        animTimer = setInterval(() => {
          elapsed += 40;
          const v = animValue(animParam, elapsed);
          config.params[animKey] = Math.round(v / animParam.step) * animParam.step;
          if (input) input.value = String(config.params[animKey]);
          if (label) label.textContent = f(config.params[animKey]);
          draw();
        }, 40);
      });
      body.querySelector('[data-reset]')?.addEventListener('click', () => {
        stopAnim(playBtn);
        for (const p of t.params) {
          config.params[p.k] = p.val;
          const inp = body.querySelector(`[data-k="${p.k}"]`);
          const label = body.querySelector(`[data-v="${p.k}"]`);
          if (inp) inp.value = String(p.val);
          if (label) label.textContent = f(p.val);
        }
        draw();
      });
    }
    body.querySelector('[data-confirm]')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      stopAnim(playBtn); // 确认时定格在当前帧，"看见的=存下的"
      try {
        await saveDiagramToQuestion(q, config);
        q.diagram = { ...config, status: 'approved' };
        stateEl.textContent = '已确认 · 随题';
        toast('已确认用于讲题，图表已随题保存，离线可用');
      } catch (err) {
        toast('保存失败：' + humanError(err, '请稍后重试'), 5000);
        btn.disabled = false;
      }
    });
    body.querySelector('[data-ai]')?.addEventListener('click', runAI);
  }
}
