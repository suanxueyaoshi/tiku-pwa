// GLM-OCR 的整页 Markdown 会用 ![](page=N,bbox=[x1,y1,x2,y2]) 标出它看到的图形。
// 以前 cleanMd() 把这些占位整行剥掉，于是「认出了文字、图却一张都没进题库」。
// 这个模块在清洗之前把框读出来，并按最近遇到的题号归属，导入时据此回原页裁图。
// 纯字符串处理，浏览器和 Node 都能跑，不依赖 DOM。
//
// 2026-11-27 补强（依据 2026 卷真实漏检数据）：
//   ① OCR 常把配图集中挪到页尾，并留「22题图」这类图注——只按「最近题号」会把
//      全页的图都算给最后一道题。现在图注优先归属（向后找最近图注，再向前找）。
//   ② 表格被输出成 HTML <table> 而非图片占位，但 layout 里有真实 bbox。
//      传入第二参数 layout 可把这些框补回来（找不到归属就跳过，绝不瞎编框）。
// 不传 layout 时行为兼容旧版（只多认图注），原有调用方无需改动。

const PLACEHOLDER = /!\[\]\(page=(\d+)\s*,\s*bbox=\[([^\]]+)\]\)/g;
const QUESTION_LINE = /^\s*(\d{1,3})\s*[.．、](?!\d)/;
const ANSWER_HEAD = /^\s*(?:《[^》]*》\s*)?(?:参考答案|答案与解析|答案解析|试题解析|答案及解析|答案速查)/;
// 「22题图」「第22题图」「22 题图」都认；不认裸「图22」（易与图编号混淆）
const FIGURE_CAPTION = /(?:第\s*)?(\d{1,3})\s*题\s*图/;
const LAYOUT_KINDS = new Set(['image', 'figure', 'chart', 'table']);
const CAPTION_WINDOW = 8; // 图注与图之间最多隔几行（OCR 常把多张图排在一起）
// 题干里出现这些词，说明这道题「本该有图」：用于在两题之间给无图注的图定归属。
// 例如「如图所示的圆柱形容器…函数的图象大致是」→ 这题要图；「二项展开式」→ 不要图。
const FIGURE_HINT = /(?:如|下|上|右|左)图|图中|图象|图像|图形|所示|示意图|三视图/;

function toBox(raw) {
  const bbox = String(raw ?? '').split(/[\s,，]+/).filter(Boolean).map(Number);
  if (bbox.length < 4 || !bbox.slice(0, 4).every(Number.isFinite)) return null;
  const [x1, y1, x2, y2] = bbox;
  return x2 > x1 && y2 > y1 ? [x1, y1, x2, y2] : null;
}

/** 向前找最近题号（不跨答案区） */
function noBefore(events, i) {
  for (let j = i; j >= 0; j -= 1) {
    if (events[j].inAnswer) return '';
    if (events[j].questionNo) return events[j].questionNo;
  }
  return '';
}

/**
 * 从 layout 里抽出「题号文本块」的纵向区间，供空间归属用。
 * 只认以题号开头的 text 块，避免把选项字母、页眉也算成题。
 * @returns {Array<{no:string, y1:number, y2:number, hint:boolean}>} 按 y 排序
 */
function layoutItems(layout) {
  const out = [];
  const visit = (value) => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const children = ['blocks', 'items', 'layout', 'pages', 'layout_details'].find((key) => Array.isArray(value[key]));
    if (children) { visit(value[children]); return; }
    out.push(value);
  };
  visit(layout);
  return out;
}

function layoutQuestionBands(layout) {
  const bands = [];
  for (const item of layoutItems(layout)) {
      if (!item || typeof item !== 'object') continue;
      const label = String(item.label ?? item.native_label ?? '').toLowerCase();
      if (label && label !== 'text') continue; // 只认文本块（空 label 也放行）
      const box = toBox(item.bbox_2d ?? item.bbox);
      if (!box) continue;
      const content = String(item.content ?? '').trim();
      const m = /^(\d{1,3})\s*[.．、](?!\d)/.exec(content);
      if (!m) continue;
      bands.push({ no: String(Number(m[1])), y1: box[1], y2: box[3], hint: FIGURE_HINT.test(content) });
  }
  bands.sort((a, b) => a.y1 - b.y1);
  return bands;
}

/**
 * 无图注时，用 layout 空间关系纠正「向前最近题号」的误判。
 * 典型场景：题图排在下一题题干的上方（2022 卷 Q13 圆柱图夹在 Q12、Q13 之间），
 * 纯文本流会把它归给 Q12；这里看到 Q13 题干「如图所示…图象」要图、Q12 不要图，
 * 且图确实落在两题 band 之间，就归 Q13。
 * 判断不了就返回 ''，由调用方回退到原文本流行为——绝不瞎归。
 * @returns {string} 题号，或 '' 表示无法可靠判断
 */
function ownerByLayout(bbox, bands) {
  if (!bbox || !bands.length) return '';
  const cy = (bbox[1] + bbox[3]) / 2;

  // 并排题图：图框可能纵向压在相邻题号文本 band 上，中心甚至落在下一题 band 内。
  // 只考虑有实质纵向重叠的 band（至少 20px，且至少占该 band 高度 30%）；
  // 候选中恰好只有一道题带有图指示词时，才把图归给它。多题都提示/都不提示
  // 都视为歧义，继续走原文本流，不猜题号。
  const overlapping = bands.filter((band) => {
    const height = Math.max(0, band.y2 - band.y1);
    const overlap = Math.max(0, Math.min(bbox[3], band.y2) - Math.max(bbox[1], band.y1));
    return height > 0 && overlap >= 20 && overlap >= height * 0.3;
  });
  const hinted = overlapping.filter((band) => band.hint);
  if (hinted.length === 1) return hinted[0].no;
  // 图框压住题号 band，但提示词不足以唯一归属：明确标记未归属，
  // 调用方不得再退回 OCR 文本流最近题号，否则会复现本次修复要消除的错挂图。
  if (overlapping.length) return '__UNASSIGNED__';

  // 原有「图在两题之间的空隙」规则保持不变。
  for (const band of bands) {
    if (cy >= band.y1 - 6 && cy <= band.y2 + 6) return '';
  }
  for (let i = 0; i < bands.length - 1; i += 1) {
    const upper = bands[i];
    const lower = bands[i + 1];
    if (cy > upper.y2 + 6 && cy < lower.y1 - 6) {
      if (lower.hint && !upper.hint) return lower.no;
      if (upper.hint && !lower.hint) return upper.no;
      return '__UNASSIGNED__';
    }
    if (cy <= upper.y2 + 6) break;
  }
  return '';
}

/**
 * 从整页 Markdown 里读出图形框。
 * @param {string} markdown 整页 OCR 原文
 * @param {Array} [layout] 可选：OCR 返回的 layout（含 bbox_2d / label / content）
 * @returns {Array<{no:string,page:number,bbox:[number,number,number,number],source?:string}>}
 */
export function parseFigureBoxes(markdown, layout = null) {
  const md = String(markdown ?? '');
  const events = [];
  let inAnswer = false;
  for (const line of md.split(/\r?\n/)) {
    if (ANSWER_HEAD.test(line.trim())) inAnswer = true;
    const q = QUESTION_LINE.exec(line);
    const questionNo = q && !inAnswer ? String(Number(q[1])) : '';
    const cap = FIGURE_CAPTION.exec(line);
    const captionNo = cap && !inAnswer ? String(Number(cap[1])) : '';
    const boxes = [];
    if (!inAnswer) {
      for (const m of line.matchAll(PLACEHOLDER)) {
        const bbox = toBox(m[2]);
        if (bbox) boxes.push({ page: Math.max(0, Number(m[1]) || 0), bbox });
      }
    }
    events.push({ questionNo, captionNo, boxes, inAnswer });
  }

  // 题号 band 只在有 layout 时构建；无 layout 行为与旧版完全一致。
  const bands = layout ? layoutQuestionBands(layout) : [];

  const out = [];
  const seen = new Set();
  const keyOf = (no, bbox) => `${no}|${bbox.join(',')}`;
  const pushUnassigned = (page, bbox, source, reason, candidateNos = []) => {
    if (!bbox) return;
    const k = `unassigned|${bbox.join(',')}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ no: '', page, bbox, source, unassigned: true, reason, candidateNos: [...new Set(candidateNos.map(String).filter(Boolean))] });
  };
  const push = (no, page, bbox, source) => {
    if (!no || !bbox) return;
    const k = keyOf(no, bbox);
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ no, page, bbox, source });
  };

  // ① 图占位符：图注优先（先向后、再向前，限窗口内），否则回退到最近题号
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.inAnswer) continue;
    for (const b of ev.boxes) {
      let no = '';
      for (let j = i + 1; j < events.length && j <= i + CAPTION_WINDOW; j += 1) {
        if (events[j].captionNo) { no = events[j].captionNo; break; }
      }
      if (!no) {
        for (let j = i - 1; j >= 0 && j >= i - CAPTION_WINDOW; j -= 1) {
          if (events[j].captionNo) { no = events[j].captionNo; break; }
        }
      }
      // 图注没命中时：先用 layout 空间关系纠正「图夹在两题之间被归给上一题」的误判，
      // 判断不了再回退原文本流 nearest。无 layout 时 ownerByLayout 返回 ''，行为不变。
      const spaceOwner = no ? '' : ownerByLayout(b.bbox, bands);
      if (spaceOwner === '__UNASSIGNED__') {
        let candidates = bands.filter((band) => {
          const height = Math.max(0, band.y2 - band.y1);
          const overlap = Math.max(0, Math.min(b.bbox[3], band.y2) - Math.max(b.bbox[1], band.y1));
          return height > 0 && overlap >= 20 && overlap >= height * 0.3;
        });
        if (!candidates.length) {
          const cy = (b.bbox[1] + b.bbox[3]) / 2;
          for (let j = 0; j < bands.length - 1; j += 1) {
            if (cy > bands[j].y2 + 6 && cy < bands[j + 1].y1 - 6) {
              candidates = [bands[j], bands[j + 1]];
              break;
            }
          }
        }
        pushUnassigned(b.page, b.bbox, 'placeholder', 'ambiguous-layout-owner', candidates.map((band) => band.no));
        continue;
      }
      push(no || spaceOwner || noBefore(events, i), b.page, b.bbox, 'placeholder');
    }
  }

  // ② layout 补框：表格/图片若没有占位符，用版面里的真实 bbox；
  //    归属靠 content 片段在原文中的位置（就近题号），找不到就跳过——不猜。
  if (layout) {
    const defaultPage = Number(layout?.page ?? layout?.page_no ?? 1) || 1;
    for (const item of layoutItems(layout)) {
      if (!item || typeof item !== 'object') continue;
      const label = String(item.label ?? item.native_label ?? '').toLowerCase();
      if (!LAYOUT_KINDS.has(label)) continue;
      const bbox = toBox(item.bbox_2d ?? item.bbox);
      if (!bbox) continue;
      const content = String(item.content ?? '').trim();
      let no = '';
      if (content) {
        const probe = content.slice(0, Math.min(48, content.length));
        const idx = md.indexOf(probe);
        if (idx >= 0) {
          const lineIdx = md.slice(0, idx).split(/\r?\n/).length - 1;
          no = lineIdx < events.length ? noBefore(events, lineIdx) : '';
        }
      }
      if (no) {
        push(no, defaultPage, bbox, 'layout');
        continue;
      }
      const spaceOwner = ownerByLayout(bbox, bands);
      if (spaceOwner && spaceOwner !== '__UNASSIGNED__') {
        push(spaceOwner, defaultPage, bbox, 'layout');
        continue;
      }
      const cy = (bbox[1] + bbox[3]) / 2;
      let candidates = bands.filter((band) => {
        const height = Math.max(0, band.y2 - band.y1);
        const overlap = Math.max(0, Math.min(bbox[3], band.y2) - Math.max(bbox[1], band.y1));
        return height > 0 && overlap >= 20 && overlap >= height * 0.3;
      });
      if (!candidates.length) {
        for (let i = 0; i < bands.length - 1; i += 1) {
          if (cy > bands[i].y2 + 6 && cy < bands[i + 1].y1 - 6) {
            candidates = [bands[i], bands[i + 1]];
            break;
          }
        }
      }
      if (candidates.length) {
        pushUnassigned(defaultPage, bbox, 'layout', 'ambiguous-layout-owner', candidates.map((band) => band.no));
      }
    }
  }
  return out;
}
