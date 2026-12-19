// 试卷微操：选一张卷子，逐题讲；答案可遮可显，能标"讲完/重点/错得多"
import * as paper from '../modules/paper/index.js';
import * as compose from '../modules/compose/index.js';
import * as renderMod from '../modules/render/index.js';
import * as auth from '../modules/auth/index.js';
import { openOnBoard } from '../modules/board/lecture.js';
import * as notes from '../modules/board/notes.js';
import { toast, goScreen } from '../modules/shell/index.js';
import { subjectOptionsHtml } from '../modules/subject/index.js';
import { esc } from '../ui/util.js';
import { confirmAction } from '../ui/action.js';
import { askPrompt } from '../ui/ask.js';
import { humanError } from '../ui/errors.js';
import { openCropImage } from '../ui/crop-image.js';
import { openCropSheet } from '../ui/crop-sheet.js';
import { openCropReview } from '../ui/crop-review.js';
import { pageCropper, cleanCrop } from '../modules/ocr/regions.js';
import * as advice from '../modules/assistant/advice.js';
import * as bank from '../modules/bank/index.js';
import * as concept from '../modules/concept/index.js';
import { createAdviceCard } from './paper/advice-card.js';
import { askStartAt, openPairCheck } from './paper/pair-dialog.js';
import { paperAiHtml, bindPaperAi } from './paper/paper-ai.js';
import { createProgress } from '../ui/progress.js';
import { ocrPage } from '../modules/ai/index.js';
import { parseQuestionBoxes, parseAnswerBoxes } from '../modules/importer/question-boxes.js';
import { suggestCrossPageCrops } from '../modules/paper/cross-page-suggest.js';
import { openSourcePage } from './proof/source-page.js';

export const meta = { id: 'paper', title: '试卷讲评', group: '上课', badge: '讲解/讲评' };


const state = { paperId: null, data: null, session: null, review: null, notes: new Map() };

/** 兼容两种进入方式：
 *  · 没带 ctx：先弹「选一张卷子」
 *  · 带了 ctx.paperId（比如「上传试卷讲评」流程）：直接开卷，默认空白卷讲解 */
/** 先缩到长边 2400，再去白边，最后统一出 JPEG 0.92；不改变题目内容。
 *  顺序很重要：trimWhiteMargins 是逐像素扫描，放在全分辨率上做会慢一个量级。 */

/**
 * 没有文字层的页图（JPG / 扫描 PDF）：借用识别服务回传的版面坐标定位题号。
 * 只拿坐标，不把 OCR 文字写进讲评卷——这仍是「按图切题」，题干留空。
 * 识别不可用/没题号时返回空数组，调用方回落到手动框选，不阻断流程。
 */
async function autoBoxesFromOcr(pages, { isAnswer = false, info = null } = {}) {
  const out = [];
  const answers = [];
  for (let pi = 0; pi < pages.length; pi += 1) {
    if (info) info.textContent = `正在定位${isAnswer ? '答案编号' : '题号'}… 第 ${pi + 1}/${pages.length} 页（只取位置，不录文字）`;
    const rec = await ocrPage(pages[pi], { feature: 'crop-auto', ref: `page-${pi + 1}` });
    // 老后端只回文字不回版面坐标：与其默默退回手动框，不如直说要重启服务端。
    if (rec?.text && !rec?.layoutDetails) throw new Error('后端版本旧，没回传版面坐标；请重启本地服务器后再自动切题');
    const boxes = parseQuestionBoxes(rec?.layoutDetails, { pageInfo: rec?.pageInfo, isAnswer });
    for (const b of boxes) out.push({ ...b, page: pi });
    // 题目卷里若自带「参考答案」区，一并定位答案框，按题号配到题目上。
    // 答案卷自身走 isAnswer 分支，不需要再找答案区。
    if (!isAnswer) {
      const key = parseAnswerBoxes(rec?.layoutDetails, { pageInfo: rec?.pageInfo });
      for (const b of key) answers.push({ ...b, page: pi });
    }
  }
  return { boxes: out, answers };
}

/**
 * 通用「文件 → 页图 → 切图 → 预览」。
 * 题目卷和答案卷共用这一条链路（按题号自动切 / 手动连续框 / 删·调序·重框·补框），
 * 避免复制第二份切图逻辑。返回 [{image, page, box, score}]；null = 老师取消或没框到东西。
 */
async function cropFileToImages(file, { kind = 'questions', info = null } = {}) {
  const isAnswer = kind === 'answers';
  const word = isAnswer ? '答案' : '题目';
  const name = String(file.name || '').toLowerCase();
  if (/\.(docx?|doc)$/.test(name)) {
    toast('Word 需要先另存为 PDF；这里不做 OCR。', 7000);
    return null;
  }
  if (!/\.(pdf|png|jpg|jpeg|webp|bmp)$/.test(name)) {
    toast('支持 PDF / PNG / JPG / WEBP / BMP；Word 请先另存 PDF', 7000);
    return null;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let pages = [];
  let autoBoxes = null;
  let declinedAuto = false;
  if (name.endsWith('.pdf')) {
    if (info) info.textContent = isAnswer ? '正在把答案卷画成页图并定位编号…' : '正在把 PDF 画成页图并定位题号…';
    const { renderPdfPagesWithText } = await import('../modules/parser/pdf.js');
    const sheet = await renderPdfPagesWithText(bytes, { scale: 3, maxPages: 30 });
    pages = sheet.map((x) => x.image);
    const boxes = sheet.flatMap((pg, pi) => pg.boxes.map((b) => ({ ...b, page: pi, pageHeight: pg.height })));
    if (boxes.length) {
      const useAuto = await confirmAction(
        isAnswer ? `检测到 ${boxes.length} 处答案编号，按编号自动切图？` : `检测到 ${boxes.length} 道题，按题号自动切图？`,
        { title: '自动切图', okText: '自动切' },
      );
      if (useAuto) {
        autoBoxes = boxes;
        const nums = boxes.map((b) => Number(b.no)).filter(Number.isFinite);
        const missing = [];
        for (let n = 1; n < Math.max(...nums, 0); n += 1) if (!nums.includes(n)) missing.push(n);
        if (missing.length) toast(`编号不连续：缺 ${missing.join('、')}；确认前可在预览里删掉或补框`, 8000);
      } else {
        declinedAuto = true;   // 老师自己选了手动框，别再拿识别打断
      }
    } else {
      // 图片型 PDF 没有文字层：下面统一用识别的版面坐标定位，识不到再手动
      toast('这份 PDF 没有文字层（多半是扫描件），正在用识别定位题号', 6000);
    }
  } else {
    const mime = name.endsWith('.png') ? 'image/png' : name.endsWith('.webp') ? 'image/webp' : name.endsWith('.bmp') ? 'image/bmp' : 'image/jpeg';
    const dataUrl = await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(new Error('图片读取失败'));
      fr.readAsDataURL(file);
    });
    pages = [dataUrl];
  }
  if (!pages.length) throw new Error('没有读到页面');

  // 没有文字层的页图（JPG、扫描 PDF）：调用识别只取版面坐标，自动成框。
  // 失败一律回落手动框选，绝不让老师卡在「自动切题」这一步。
  let answerBoxes = [];
  if (!autoBoxes && !declinedAuto) {
    try {
      const { boxes: guesses, answers } = await autoBoxesFromOcr(pages, { isAnswer, info });
      if (guesses.length) {
        const extra = answers.length ? `\n同时找到 ${answers.length} 处答案，会按题号配到对应题目` : '';
        const useAuto = await confirmAction(
          `识别到 ${guesses.length} ${isAnswer ? '份答案' : '道题'}，按识别框自动切图？${extra}\n（只取位置，不录文字；之后仍可删、调序、重框、补框）`,
          { title: '自动切图', okText: '自动切' },
        );
        if (useAuto) { autoBoxes = guesses; answerBoxes = answers; }
      } else {
        toast(`没识别到${isAnswer ? '答案编号' : '题号'}，请手动框选`, 6000);
      }
    } catch (err) {
      toast(`自动定位不可用（${humanError(err, '未配置云端识别')}），已切到手动框选`, 7000);
    }
  }

  // 统一结构 { image, page, box }：box 是自然像素坐标，预览里「重新框这一题」要沿用
  const crops = [];
  if (autoBoxes) {
    const byPage = new Map();
    for (const b of autoBoxes) {
      if (!byPage.has(b.page)) byPage.set(b.page, []);
      byPage.get(b.page).push(b);
    }
    // 把答案框也按页归拢：同一页复用已解码的 Image，不重复解码
    const ansByPage = new Map();
    for (const b of answerBoxes) {
      if (!ansByPage.has(b.page)) ansByPage.set(b.page, []);
      ansByPage.get(b.page).push(b);
    }
    for (const [pi, list] of byPage) {
      const pc = await pageCropper(pages[pi]);   // 一页只解码一次，N 块复用同一张 Image
      if (!pc) continue;
      for (const b of list) {
        const box = [b.x, b.y, b.x + b.w, b.y + b.h];
        const raw = pc.crop(box, { pad: 4, mime: 'image/jpeg', quality: 0.92 });
        // no 是 pdf.js 文字层定位题号时就算出来的对齐键，透传下去（校对页按题号挂切图要用）
        if (raw) crops.push({ image: await cleanCrop(raw), page: pi, box, no: String(b.no ?? ''), pageHeight: b.pageHeight });
      }
      // 同一份卷子自带答案：按题号把答案图挂到对应题目 crop 上
      for (const b of (ansByPage.get(pi) ?? [])) {
        const box = [b.x, b.y, b.x + b.w, b.y + b.h];
        const raw = pc.crop(box, { pad: 4, mime: 'image/jpeg', quality: 0.92 });
        if (!raw) continue;
        const image = await cleanCrop(raw);
        const target = crops.find((c) => c.page === pi && c.no === String(b.no));
        if (target) target.answerImage = image;
        else crops.push({ image, page: pi, box, no: String(b.no ?? ''), isAnswer: true });
      }
    }
  } else {
    // 一页只打开一次、连续框多块，不再每块重开整页 + 弹两次确认
    for (let pi = 0; pi < pages.length; pi += 1) {
      const r = await openCropSheet(pages[pi], {
        title: `第 ${pi + 1} 页 · 连续切${word}`,
        hint: `拖框选一${isAnswer ? '份答案' : '道题'}，点「加入本题」接着框下一块；整页只打开一次。`,
        pageNo: pi + 1,
        totalPages: pages.length,
        alreadyCount: crops.length,
      });
      if (!r) break;
      for (const c of r.crops) crops.push({ image: await cleanCrop(c.image), page: pi, box: c.box });
      if (!r.nextPage) break;
    }
  }
  if (!crops.length) { toast(`没有框选任何${word}`); return null; }

  // 生成/配对前先看一眼：能删、能调顺序、能重框、能补框
  const reviewed = await openCropReview(crops, {
    title: isAnswer ? '切图预览 · 答案卷' : '切图预览 · 题目卷',
    showScore: !isAnswer,
    unit: isAnswer ? '份' : '题',
    okText: isAnswer ? '确认配对' : '生成讲评卷',
    onRecrop: async (page, box) => {
      const r = await openCropImage(pages[page] ?? pages[0], {
        title: `重新框这一${isAnswer ? '份答案' : '题'}`,
        hint: '已沿用原来的框，可重新拖一个区域。',
        initialBox: box,
        returnBox: true,
      });
      if (!r) return null;
      return { image: await cleanCrop(r.dataUrl), page, box: r.box, no: '' };
    },
    onInsert: async (index, list) => {
      const ref = list?.[index] ?? list?.[list.length - 1] ?? crops[0];
      const page = ref?.page ?? 0;
      const r = await openCropImage(pages[page] ?? pages[0], {
        title: '补一框',
        hint: `在整页图上框出漏掉的那${isAnswer ? '份答案' : '道题'}，会插到刚才那块后面。`,
        returnBox: true,
      });
      if (!r) return null;
      return { image: await cleanCrop(r.dataUrl), page, box: r.box };
    },
  });
  if (reviewed) reviewed.sourcePages = pages;
  return reviewed;
}

/** 讲评卷生成后管理：重切 / 补题 / 删除 / 排序；只改当前卷，不重做整卷。 */
async function manageReviewPaper(el, openPaper) {
  if (state.data?.paper?.origin !== 'review-images') { toast('只有按图切的讲评卷能在这里管理题目'); return; }
  const d = state.data;
  const pages = Array.isArray(d.paper?.header?.sourcePages) ? d.paper.header.sourcePages : [];
  const original = d.items ?? [];
  const crops = original.map((it, i) => ({
    questionId: it.questionId,
    image: it.question.image?.images?.[0] ?? it.question.images?.[0] ?? '',
    page: it.page ?? 0,
    box: it.box ?? null,
    score: it.score ?? 5,
    answer: it.answer ?? '',
    hint: it.hint ?? '',
    answerImage: it.answerImage ?? '',
    parts: it.parts ?? null,
    no: String(i + 1),
  }));
  const sourceAt = (page) => pages[page] || crops[page]?.image || crops[0]?.image || '';
  const pickCrop = async (page, box, title) => {
    const src = sourceAt(page);
    if (!src) return null;
    const r = await openCropImage(src, {
      title,
      hint: pages[page] ? '拖动框选题目区域；保存后只更新当前讲评卷。' : '这张旧卷没有保存原页，只能在现有题图内调整。',
      initialBox: box,
      returnBox: true,
    });
    if (!r) return null;
    return { image: await cleanCrop(r.dataUrl), page, box: r.box };
  };
  const out = await openCropReview(crops, {
    title: '管理讲评卷题目',
    showScore: true,
    unit: '题',
    okText: '保存修改',
    onRecrop: (page, box) => pickCrop(page, box, '重新框选这一题'),
    onInsert: async (index, list) => {
      const ref = list?.[index] ?? list?.[list.length - 1] ?? crops[0];
      return pickCrop(ref?.page ?? 0, null, '补切一题');
    },
  });
  if (!out) return;
  const items = out.map((c, i) => {
    const base = original.find((x) => x.questionId === c.questionId) ?? {};
    return {
      questionId: c.questionId || ('review_img_' + Date.now().toString(36) + '_' + i),
      image: c.image,
      page: c.page,
      box: c.box,
      order: i + 1,
      score: Number(c.score) || 5,
      answer: c.answer ?? base.answer ?? '',
      hint: c.hint ?? base.hint ?? '',
      answerImage: c.answerImage ?? base.answerImage ?? '',
      parts: c.parts ?? base.parts ?? null,
      group: base.group ?? '',
      partNo: base.partNo ?? null,
    };
  });
  await compose.updateItems(d.paper.id, items);
  await openPaper(d.paper.id, Math.min(state.session?.index ?? 0, items.length - 1));
  toast(`已保存讲评卷题目（${items.length} 题）`);
}

export async function render(el, ctx = {}) {
  const s = await auth.session();
  if (!s) { await goScreen('login'); return; }

  el.innerHTML = `
    <div class="row" style="margin-bottom:10px;flex-wrap:wrap;gap:6px">
      <h1 class="h1" style="margin:0">试卷讲评</h1>
      <span class="badge" data-info>选一张卷子</span>
      <span class="spacer"></span>
      <button class="btn" data-mode="blank" title="只讲题，答案遮着">空白卷讲解</button>
      <button class="btn" data-mode="review" title="带学生作答数据讲">已做卷讲评</button>
      <button class="btn" data-pick>换一张卷子</button>
      <button class="btn" data-board>打开黑板</button>
      <span style="width:1px;height:24px;background:var(--line);margin:0 2px"></span>
      <select class="sel" data-upload-subject title="切题按哪个科目分（语文/英语对科目敏感）">
        <option value="auto">自动判定科目</option>
        ${subjectOptionsHtml('auto', { includeUnclassified: false, includeAll: false })}
      </select>
      <button class="btn btn-primary" data-upload title="PDF 按文字层自动切、图片按识别坐标自动切，也可手动框选；Word 按题号切题（题干/公式/图都能讲，只出草稿不写正式题库）">按图切题</button>
      <input type="file" data-file hidden accept=".pdf,.docx,.doc,.png,.jpg,.jpeg,.webp,.bmp">
    </div>
    <!-- 按图切的讲评卷才有：再传一份答案卷，按顺序整卷配对 -->
    <div class="row" data-image-tools style="margin:-4px 0 10px;gap:6px;flex-wrap:wrap;display:none">
      <span class="badge">按图讲评卷</span>
      <span class="hint" data-answer-count></span>
      <span class="spacer"></span>
      <button class="btn btn-xs" data-answer-upload title="再传一份答案卷，同样框切，按顺序自动配到各题">导入答案卷（整卷配对）</button>
      <button class="btn btn-xs" data-answer-clear title="只清答案图，手写的答案 / 提示 / 分值都保留">撤销答案配对</button>
      <button class="btn btn-xs" data-manage title="重新框选、补题、删除、排序；保存后当前讲评卷立即更新">管理题目（重切 / 补题 / 排序）</button>
      <input type="file" data-answer-sheet hidden accept=".pdf,.png,.jpg,.jpeg,.webp,.bmp">
    </div>
    ${paperAiHtml()}
    <div class="card" data-main><p style="color:var(--ink-3);margin:0">从上到下逐题讲，答案先遮住，讲到再点开；或者点右上角「上传试卷讲评」直接拿一份卷子来讲。</p></div>`;

  el.querySelector('[data-board]').addEventListener('click', () => goScreen('board'));
  el.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', async () => {
    if (!state.session) { toast('先选一张卷子'); return; }
    state.session = { ...state.session, mode: b.dataset.mode };
    await paper.saveSession(state.paperId, state.session).catch(() => {});
    state.review = b.dataset.mode === 'review'
      ? await paper.attemptStats(state.paperId).catch(() => null)
      : null;
    paint();
  }));
  el.querySelector('[data-pick]').addEventListener('click', () => pickPaper());

  // 「按图切题」：PDF 用文字层 / 图片用识别版面坐标自动成框，识不到才手动框。
  // 只存题图，不录题干文字；原卷顺序 = 框选顺序，不按题型重排。
  const fileInput = el.querySelector('[data-file]');
  el.querySelector('[data-upload]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const info = el.querySelector('[data-info]');
    const prev = info?.textContent;
    try {
      // Word 没有页图，走「按题号切题」：草稿进校对队列、讲评卷自带题干/公式/图，不写正式题库。
      if (/\.(docx?|doc)$/i.test(String(file.name || ''))) {
        if (info) info.textContent = 'Word 正在按题号切题…';
        const pickedSubject = el.querySelector('[data-upload-subject]')?.value;
        const { wordToReviewItems } = await import('../modules/paper/word-review.js');
        const cut = await wordToReviewItems(new Uint8Array(await file.arrayBuffer()), {
          fileName: file.name,
          subject: pickedSubject && pickedSubject !== 'auto' ? pickedSubject : 'auto',
        });
        const base = cut.title || String(file.name || '').replace(/\.[^.]+$/, '') || 'Word 讲评卷';
        const { id: pid } = await compose.create({
          title: `${base} · 按题号切题`,
          items: cut.items,
          origin: 'review-word',
        });
        await openPaper(pid);
        if (info) info.textContent = `${base} · 按题号切出 ${cut.parsed} 题`;
        toast(`Word 已按题号切出 ${cut.parsed} 题，逐题讲评；草稿留在校对队列，正式题库没动`, 7000);
        return;
      }
      // 页图 → 框切 → 预览，题目卷和答案卷共用同一条链路
      const reviewed = await cropFileToImages(file, { kind: 'questions', info });
      if (!reviewed) { if (info) info.textContent = prev || '选一张卷子'; return; }
      const crossPages = suggestCrossPageCrops(reviewed);
      if (crossPages.length) toast(`检测到 ${crossPages.length} 处可能跨页；生成后可用「与上一题合并（跨页）」确认`, 8000);
      if (info) info.textContent = '正在生成讲评卷…';
      const base = String(file.name || '').replace(/\.[^.]+$/, '') || '讲评卷';
      const items = reviewed.map((crop, i) => ({
        questionId: 'review_img_' + Date.now().toString(36) + '_' + i,
        image: crop.image,
        page: crop.page,
        box: crop.box,
        pageHeight: crop.pageHeight,
        order: i + 1,
        score: Number(crop.score) || 5,          // 分值在切图预览里可逐题改，不再写死 5 分
        answer: '', hint: '', answerImage: crop.answerImage || '',   // 自带答案区已按题号配上；没有的仍可在讲评页补
        group: '',
        partNo: null,
      }));
      const { id: pid } = await compose.create({
        title: `${base} · 讲评卷`,
        items,
        header: { sourcePages: reviewed.sourcePages || [] },
        origin: 'review-images',
      });
      await openPaper(pid);

      // 桥：切图是唯一 100% 保图的链路，但原来只进讲评卷、不进题库（图丢的根因）。
      // 这里问一句，老师要就把同一批题图按题号回挂成题库带图题；不要则维持原样。
      const alsoBank = await confirmAction(
        `已切出 ${reviewed.length} 道带图题。要同时把这批题存进题库吗？\n（图会随题一起存；题干留空待补，不 OCR）`,
        { title: '同时存入题库', okText: '存进题库' },
      );
      if (alsoBank) {
        try {
          const { attachCropsToBank } = await import('../modules/importer/crops-to-bank.js');
          const pickedSubject = el.querySelector('[data-upload-subject]')?.value;
          const r = await attachCropsToBank(reviewed, {
            title: base,
            // 下拉里的 auto 只是"自动判定"哨兵，题库不认这个值；
            // 没有真正的自动判定函数前，落默认数学，老师可在题库里改科目。
            subject: pickedSubject && pickedSubject !== 'auto' ? pickedSubject : 'math',
            progressHost: el.querySelector('[data-info]'),
          });
          toast(r.added
            ? `已把 ${r.added}/${reviewed.length} 道带图题存进题库；题干待补，图已随题保留`
            : '这次一道都没存进题库（可能被查重拦下），可到题库手动录入', 7000);
        } catch (err) {
          toast('存入题库失败：' + humanError(err, '请重试'), 7000);
        }
      } else {
        toast(`已按图切出 ${reviewed.length} 道题；原顺序讲评，未做 OCR`, 6000);
      }
    } catch (err) {
      if (info) info.textContent = prev || '选一张卷子';
      toast(humanError(err, '按图切题失败'), 6000);
    } finally {
      e.target.value = '';
    }
  });

  // ---------- 答案卷整卷配对 ----------

  const answerFile = el.querySelector('[data-answer-sheet]');
  el.querySelector('[data-answer-upload]').addEventListener('click', () => {
    if (state.data?.paper?.origin !== 'review-images') { toast('先打开一张按图切的讲评卷'); return; }
    answerFile.click();
  });
  answerFile.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      await importAnswers(file);
    } catch (err) {
      toast(humanError(err, '答案卷配对失败'), 6000);
    } finally {
      e.target.value = '';
    }
  });

  el.querySelector('[data-answer-clear]').addEventListener('click', async () => {
    if (state.data?.paper?.origin !== 'review-images') return;
    const ok = await confirmAction('清掉这张卷所有「答案图」？手写的答案、提示、分值都会保留。', {
      title: '撤销答案配对', okText: '清掉答案图',
    });
    if (!ok) return;
    try {
      const r = await paper.clearAnswerImages(state.paperId);
      await openPaper(state.paperId, state.session?.index ?? 0);
      toast(r.cleared ? `已清掉 ${r.cleared} 份答案图，手写内容还在` : '这张卷本来就没有答案图');
    } catch (err) { toast(humanError(err, '撤销失败'), 5000); }
  });

  el.querySelector('[data-manage]')?.addEventListener('click', () => manageReviewPaper(el, openPaper).catch((err) => toast(humanError(err, '管理题目失败'), 6000)));

  /** 再传一份答案卷：同样框切 → 定起始题 → 按顺序整卷配对 → 核对/重配/撤销 */
  async function importAnswers(file) {
    const pid = state.paperId;
    const d = state.data;
    if (!pid || d?.paper?.origin !== 'review-images') { toast('答案卷配对只用于按图切的讲评卷'); return; }
    const total = d.items.length;
    const info = el.querySelector('[data-info]');
    const prev = info?.textContent;
    let crops = null;
    try {
      crops = await cropFileToImages(file, { kind: 'answers', info });
    } finally {
      if (info) info.textContent = prev || '选一张卷子';
    }
    if (!crops?.length) return;

    const images = crops.map((c) => c.image);
    // 答案卷一般覆盖全卷；答案份数比题少时，多半只含后半部分，先把起始题号猜出来
    const guess = images.length >= total ? 1 : Math.max(1, total - images.length + 1);
    let startAt = await askStartAt({ answers: images.length, questions: total, suggest: guess });

    // 重配可能要来回几次，但别让老师困在循环里
    for (let round = 0; startAt && round < 6; round += 1) {
      const r = await paper.applyAnswerImages(pid, images, { startAt });
      await openPaper(pid, state.session?.index ?? 0);
      const pick = await openPairCheck({
        items: state.data.items, from: r.from, paired: r.paired, extra: r.extra, total: r.total,
      });
      if (pick === 'undo') {
        const c = await paper.clearAnswerImages(pid);
        await openPaper(pid, state.session?.index ?? 0);
        toast(`已撤销这次配对（清掉 ${c.cleared} 份答案图）`);
        return;
      }
      if (pick === 'retry') {
        startAt = await askStartAt({ answers: images.length, questions: total, suggest: r.from });
        continue;
      }
      if (r.extra) toast(`多出 ${r.extra} 份答案没配上：起始题号改小一点再配一次，或在预览里删掉多余的切图`, 9000);
      else toast(`已把 ${r.paired} 份答案按顺序配到第 ${r.from}–${r.from + r.paired - 1} 题`, 7000);
      return;
    }
  }

  /** 小弹窗：答案卷从第几题开始配（1-based） */
  function askStartAt({ answers, questions, suggest = 1 }) {
    return new Promise((resolve) => {
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(440px,94vw)">
        <div class="row" style="margin-bottom:10px"><b>答案从第几题开始配？</b><span class="spacer"></span><button class="btn" data-cancel>取消</button></div>
        <p class="hint" style="margin:0 0 10px">答案卷切出 <b>${answers}</b> 份答案，这张卷子共 <b>${questions}</b> 题。按框选顺序一题一题往下配，不识别文字。</p>
        <label class="hint" style="display:flex;align-items:center;gap:8px">起始题号
          <input data-start type="number" min="1" max="${questions}" step="1" value="${suggest}" style="width:84px;padding:6px 8px">
        </label>
        <p class="hint" data-tip style="margin:10px 0 0"></p>
        <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn" data-cancel>取消</button><button class="btn btn-primary" data-ok>开始配对</button></div>
      </div>`;
      document.body.appendChild(back);
      const input = back.querySelector('[data-start]');
      const tip = back.querySelector('[data-tip]');
      const refresh = () => {
        const v = Math.max(1, Math.min(questions, Number(input.value) || 1));
        const to = v + answers - 1;
        tip.textContent = to <= questions
          ? `将配到：第 ${v} 题 ↔ 答案 1，……，第 ${to} 题 ↔ 答案 ${answers}`
          : `将配到：第 ${v} 题 ↔ 答案 1，……，第 ${questions} 题 ↔ 答案 ${questions - v + 1}；后面 ${to - questions} 份答案会剩下`;
      };
      input.addEventListener('input', refresh);
      refresh();
      const close = (val) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(val); };
      const onKey = (e) => { if (e.key === 'Escape') close(null); };
      document.addEventListener('keydown', onKey);
      back.addEventListener('click', (e) => { if (e.target === back) close(null); });
      back.querySelectorAll('[data-cancel]').forEach((x) => x.addEventListener('click', () => close(null)));
      back.querySelector('[data-ok]').addEventListener('click', () => {
        close(Math.max(1, Math.min(questions, Number(input.value) || 1)));
      });
      setTimeout(() => { input.focus(); input.select?.(); }, 30);
    });
  }

  /** 配对核对：看清哪几题配上了、哪几题还空着，再决定保留 / 重配 / 撤销 */
  function openPairCheck({ items = [], from = 1, paired = 0, extra = 0, total = items.length }) {
    return new Promise((resolve) => {
      const chips = items.map((it, i) => {
        const has = !!it.answerImage;
        return `<span class="badge ${has ? 'ok' : 'warn'}" title="${has ? '已配答案图' : '还没有答案图'}">${i + 1}${has ? '✓' : '·'}</span>`;
      }).join('');
      const first = items[from - 1];
      const last = items[from - 1 + paired - 1];
      const sample = (it, label) => (it ? `<div style="flex:1;min-width:0">
          <div class="hint" style="margin-bottom:4px">${label}</div>
          <div class="row" style="gap:6px;align-items:center">
            <img src="${esc(String(it.image ?? ''))}" alt="题目" style="width:44%;height:78px;object-fit:contain;background:#f8fafc;border:1px solid var(--line-soft);border-radius:6px">
            <span style="color:var(--ink-3)">→</span>
            <img src="${esc(String(it.answerImage ?? ''))}" alt="答案" style="width:44%;height:78px;object-fit:contain;background:#f8fafc;border:1px solid var(--line-soft);border-radius:6px">
          </div>
        </div>` : '');
      const back = document.createElement('div');
      back.className = 'modal-back';
      back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(620px,94vw);max-height:90vh">
        <div class="row" style="margin-bottom:10px"><b>配对核对</b><span class="spacer"></span><button class="btn" data-cancel>关闭</button></div>
        <div style="overflow:auto">
          <p class="hint" style="margin:0 0 8px">共 ${total} 题 ｜ 配上 <b>${paired}</b> 题（第 ${from}–${from + paired - 1} 题）${extra ? ` ｜ <b style="color:#b42318">多出 ${extra} 份没配上</b>` : ''}</p>
          <div class="row" style="gap:4px;flex-wrap:wrap;margin-bottom:10px">${chips}</div>
          <div class="row" style="gap:10px;align-items:flex-start;flex-wrap:wrap">
            ${sample(first, `第 ${from} 题`)}
            ${sample(last, `第 ${from + paired - 1} 题`)}
          </div>
          <p class="hint" style="margin:10px 0 0">按顺序配的，图上对不上就是起始题号不对——点「换个起始题重配」。</p>
        </div>
        <div class="row" style="gap:6px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
          <button class="btn" data-retry>换个起始题重配</button>
          <button class="btn btn-danger" data-undo>撤销这次配对</button>
          <button class="btn btn-primary" data-keep>就这样</button>
        </div>
      </div>`;
      document.body.appendChild(back);
      const close = (val) => { document.removeEventListener('keydown', onKey); back.remove(); resolve(val); };
      const onKey = (e) => { if (e.key === 'Escape') close('keep'); };
      document.addEventListener('keydown', onKey);
      back.addEventListener('click', (e) => { if (e.target === back) close('keep'); });
      back.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => close('keep')));
      back.querySelector('[data-keep]').addEventListener('click', () => close('keep'));
      back.querySelector('[data-retry]').addEventListener('click', () => close('retry'));
      back.querySelector('[data-undo]').addEventListener('click', () => close('undo'));
    });
  }

  /* ---------- 💡 讲评建议卡（智能助理第 1 张卡） ----------
   * 3 个易错点 + 2 个课堂提问 + 1 道同考点变式。
   * 铁律：模型给的答案绝不采信 —— 变式题答案留空、入库走「待校对」。
   * 没连 AI 不报错：退回本地规则版演示卡。
   */
  const AI_TIPS = {
    login_required: '云端 AI 要先登录：在「多设备同步」登录学校账号；本地调试请双击 start-app.cmd。',
    ai_not_configured: '服务器还没配 AI Key；按 deploy/README.md 配好即可，前端不用改。',
    need_vendor_key: '这个模型需要对应厂商的 Key：去设置里换一个模型，或补上那家的 Key。',
    ai_rate_limited: 'AI 调用太频繁，歇几秒再点一次。',
    E_TIMEOUT: '等太久了（超 2 分钟）。稍后再试，或检查网络。',
    E_NO_AI: '连不上服务端：本地调试请双击 start-app.cmd。',
    E_BAD_JSON: '模型这次返回的格式不合规，再点一次通常就好；反复出现就先看演示卡。',
  };

  async function openAdviceCard(cur) {
    const q = cur.question;
    let nodes = [];
    try { nodes = await concept.list(); } catch { /* 没建知识点也能出卡 */ }
    const ctx = advice.buildAdviceContext({
      question: q,
      item: cur,
      concepts: (q.conceptIds ?? []).map((id) => nodes.find((n) => n.id === id)?.name ?? '').filter(Boolean),
    });

    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(680px,94vw);max-height:90vh">
      <div class="row" style="margin-bottom:10px">
        <b>💡 讲评建议</b><span class="badge">第 ${state.session.index + 1} 题</span><span class="spacer"></span>
        <button class="btn" data-cancel>关闭</button>
      </div>
      <div data-body style="overflow:auto">
        <p class="hint" style="margin:0">正在生成建议（连了 AI 首次约 10~30 秒）…</p>
      </div>
    </div>`;
    document.body.appendChild(back);
    const close = () => { document.removeEventListener('keydown', onKey); back.remove(); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    back.querySelector('[data-cancel]').addEventListener('click', close);

    let card;
    try {
      card = await advice.getAdvice(ctx);
    } catch (err) {
      const tip = AI_TIPS[err.code] || '稍后重试；反复失败请到「设置 → 备课工具 → AI 助理」查看接入状态。';
      const body = back.querySelector('[data-body]');
      body.innerHTML = `
        <div style="padding:10px 12px;background:#fef3f2;border-radius:10px;color:#b42318;margin-bottom:10px"><b>这一步没成功：</b>${esc(humanError(err))}</div>
        <p class="hint" style="margin:0 0 10px">${esc(tip)}</p>
        <div class="row" style="gap:6px;justify-content:flex-end">
          <button class="btn" data-demo>看本地演示卡</button>
          <button class="btn btn-primary" data-retry>再试一次</button>
        </div>`;
      body.querySelector('[data-demo]').addEventListener('click', () => renderAdviceInto(back, advice.localAdvice(ctx), ctx, cur, close));
      body.querySelector('[data-retry]').addEventListener('click', () => { close(); openAdviceCard(cur); });
      return;
    }
    renderAdviceInto(back, card, ctx, cur, close);
  }

  function renderAdviceInto(back, card, ctx, cur, close) {
    const isImagePaper = state.data?.paper?.origin === 'review-images';
    const row = (key, i, html) => `<label class="row" style="gap:8px;padding:6px 10px;border:1px solid var(--line-soft,#e4e7ec);border-radius:8px;margin-bottom:4px;cursor:pointer;align-items:flex-start;background:#fff">
      <input type="checkbox" data-adv="${key}" data-i="${i}" checked style="margin-top:5px">
      <span style="flex:1;line-height:1.8">${html}</span></label>`;
    const section = (title, list, key) => (list?.length ? `
      <div style="margin-bottom:12px">
        <div style="font-weight:700;margin-bottom:6px">${title}</div>
        ${list.map((t, i) => row(key, i, renderMod.mathStr(t))).join('')}
      </div>` : '');
    const variantBlock = card.variant ? `
      <div style="margin-bottom:12px">
        <div style="font-weight:700;margin-bottom:6px">变式题（同考点，换了数字/情境）</div>
        ${row('variant', 0, renderMod.mathStr(card.variant))}
        <p class="hint" style="margin:4px 0 0">答案<b>不自动生成</b>：送进题库「待校对」，你补上答案后才能组卷 —— 模型给的数不能直接信。</p>
      </div>` : '';

    back.querySelector('[data-body]').innerHTML = `
      ${card.demo ? `<div style="padding:8px 12px;background:#fffaeb;border-radius:10px;color:#92400e;margin-bottom:10px;font-size:var(--f-sm)">${esc(card.demoNote || '')}</div>` : (card.model ? `<p class="hint" style="margin:0 0 10px">由 ${esc(card.model)} 生成；勾选要用的条目再带走。</p>` : '')}
      ${section('学生最容易错的 3 个点', card.pitfalls, 'pitfalls')}
      ${section('课堂上抛给学生的 2 个问题', card.questions, 'questions')}
      ${variantBlock}
      <div class="row" style="gap:6px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap">
        ${isImagePaper ? '<button class="btn" data-adv-hint>写进本题「提示 / 解析」</button>' : ''}
        <button class="btn" data-adv-copy>复制选中内容</button>
        ${card.variant ? '<button class="btn btn-primary" data-adv-variant>变式题送题库校对</button>' : ''}
        ${card.demo ? '<button class="btn btn-primary" data-adv-retry>连接 AI 后重新生成</button>' : ''}
      </div>`;

    const pickedOf = () => {
      const pick = { pitfalls: false, questions: false, variant: false };
      back.querySelectorAll('input[data-adv]').forEach((cb) => { if (cb.checked) pick[cb.dataset.adv] = true; });
      return pick;
    };

    back.querySelector('[data-adv-hint]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      const text = advice.adviceCardText(card, pickedOf());
      if (!text) { toast('先勾选要写进去的条目'); return; }
      btn.disabled = true;
      try {
        const old = String(cur.hint ?? '');
        await paper.setItemNotes(state.paperId, cur.questionId, {
          answer: cur.answer ?? '',
          hint: old ? old + '\n' + text : text,
          score: cur.score,
          answerImage: cur.answerImage ?? '',
        });
        toast('已写进这一题的「提示 / 解析」，下次讲还在', 5000);
        close();
        await openPaper(state.paperId, state.session.index);
      } catch (err) {
        toast(humanError(err, '写入失败'), 5000);
        btn.disabled = false;
      }
    });

    back.querySelector('[data-adv-copy]')?.addEventListener('click', async () => {
      const text = advice.adviceCardText(card, pickedOf());
      if (!text) { toast('先勾选要复制的条目'); return; }
      try {
        await navigator.clipboard.writeText(text);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('已复制，可贴到讲义 / 教案 / 聊天里');
    });

    back.querySelector('[data-adv-variant]')?.addEventListener('click', async (ev) => {
      const btn = ev.currentTarget;
      if (btn.disabled) return;
      btn.disabled = true;
      const draft = {
        stem: String(card.variant),
        type: ctx.type || 'solve',
        parts: [{ answer: '', solution: '' }],
        subject: ctx.subject || 'math',
        conceptIds: ctx.conceptIds ?? [],
        stage: 'pending',
        source: '讲评建议卡（AI 生成，答案待人工补）',
      };
      try {
        await bank.save(draft);
        toast('变式题已送入题库「待校对」；在题库里补上答案就能组卷', 7000);
        close();
      } catch (err) {
        if (err.code === 'E_DUPLICATE') {
          const ok = await confirmAction('题库里已有几乎一样的题，还要再存一份？', { title: '疑似重复', okText: '仍要存' });
          if (ok) {
            try { await bank.save(draft, { force: true }); toast('已存为待校对题（重复）', 5000); close(); return; }
            catch (e2) { toast(humanError(e2, '入库失败'), 5000); }
          }
          btn.disabled = false;
        } else {
          toast(humanError(err, '入库失败'), 5000);
          btn.disabled = false;
        }
      }
    });

    back.querySelector('[data-adv-retry]')?.addEventListener('click', () => {
      close();
      openAdviceCard(cur);
    });
  }

  async function pickPaper() {
    const papers = await compose.list();
    if (!papers.length) {
      el.querySelector('[data-main]').innerHTML =
        `<p style="color:var(--ink-3);margin:0">还没有卷子。先去「组卷」做一张。</p>`;
      return;
    }
    const back = document.createElement('div');
    back.className = 'modal-back';
    back.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:min(520px,94vw)">
      <div class="row" style="margin-bottom:10px"><b>选一张试卷</b><span class="badge">${papers.length} 张</span><span class="spacer"></span><button class="btn" data-close>关闭</button></div>
      <div style="display:flex;flex-direction:column;gap:6px;max-height:60vh;overflow:auto">
        ${papers.map((p) => `<div class="row" style="gap:6px;align-items:stretch">
          <button class="btn" data-paper-pick="${esc(p.id)}" style="flex:1;display:flex;justify-content:space-between;align-items:center;text-align:left;padding:11px 13px">
            <span>${esc(p.title || '未命名试卷')}</span>
            <span class="badge">${(p.items ?? []).length} 题</span>
          </button>
          <button class="btn btn-danger" data-paper-del="${esc(p.id)}" title="删除这张试卷" style="min-width:56px">删除</button>
        </div>`).join('')}
      </div>
    </div>`;
    const close = () => back.remove();
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    back.querySelector('[data-close]').addEventListener('click', close);
    back.querySelectorAll('[data-paper-pick]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.paperPick;
      close();
      await openPaper(id);
    }));
    back.querySelectorAll('[data-paper-del]').forEach((b) => b.addEventListener('click', async () => {
      const id = b.dataset.paperDel;
      const p = papers.find((x) => x.id === id);
      if (!(await confirmAction(`删除「${p?.title || '未命名试卷'}」？删除后可在回收站恢复。`, { title: '删除试卷', okText: '删除' }))) return;
      try {
        await compose.remove(id);
        close();
        toast('已删除，可在回收站恢复');
        await pickPaper();
      } catch (err) { toast(humanError(err, '删除失败'), 5000); }
    }));
    document.body.appendChild(back);
  }

  async function openPaper(paperId, jumpIndex = null) {
    const d = await paper.open(paperId);
    const saved = await paper.loadSession(paperId).catch(() => null);
    state.paperId = paperId;
    state.data = d;
    state.session = saved && saved.total === d.items.length ? saved : paper.createSession(d.items);
    // 从黑板「回讲评」时，直接回到刚才讲的那题
    const i = Number(jumpIndex);
    if (Number.isFinite(i) && i >= 0 && i < d.items.length) {
      state.session = paper.goto(state.session, i);
      await paper.saveSession(paperId, state.session).catch(() => {});
    }
    // 哪些题存过板书：用来显示「已存板书」和「接着上次的板书讲」
    state.notes = await notes.listForPaper(paperId).catch(() => new Map());
    state.review = null;
    if (state.session.mode === 'review') state.review = await paper.attemptStats(paperId).catch(() => null);
    paint();
  }

  /** 讲评模式：这道题全班做得怎么样 */
  function reviewBlock(questionId) {
    if (state.session?.mode !== 'review') return '';
    const rv = state.review;
    if (!rv) return '<div style="padding:8px 10px;background:#fff7ed;border-radius:8px;margin-bottom:10px;font-size:var(--f-sm);color:#9a3412">读不到作答记录（还没有学生做过这张卷子）</div>';
    const rec = rv.questions.get(questionId);
    if (!rec) return '<div style="padding:8px 10px;background:#f8fafc;border-radius:8px;margin-bottom:10px;font-size:var(--f-sm);color:var(--ink-3)">这道题还没有人作答</div>';

    const gradable = rec.answered - rec.manual;
    const wrongRate = gradable ? Math.round((rec.wrong / gradable) * 100) : 0;
    const tone = wrongRate >= 50 ? 'bad' : wrongRate >= 25 ? 'warn' : 'ok';
    const opts = Object.entries(rec.options).sort((a, b) => b[1] - a[1]);
    const maxN = Math.max(1, ...opts.map((o) => o[1]));

    return `
      <div style="padding:10px 12px;background:var(--line-soft);border-radius:10px;margin-bottom:12px">
        <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:6px">
          <span class="badge ${tone}">错误率 ${wrongRate}%</span>
          <span style="font-size:var(--f-sm)">做了 ${rec.answered} 次 ｜ <b style="color:#067647">对 ${rec.right}</b> ｜ <b style="color:#b42318">错 ${rec.wrong}</b>${rec.manual ? ` ｜ 待判 ${rec.manual}` : ''}</span>
          <span style="color:var(--ink-3);font-size:var(--f-xs)">（${rv.students} 名学生，共 ${rv.attempts} 次作答）</span>
        </div>
        ${opts.length ? `<div style="margin-top:4px">${opts.map(([L, n]) => `
          <div class="row" style="gap:8px;align-items:center;margin:3px 0">
            <span class="mono" style="width:18px">${esc(L)}</span>
            <span style="flex:1;height:10px;background:#e5e7eb;border-radius:5px;overflow:hidden">
              <span style="display:block;height:100%;width:${Math.round((n / maxN) * 100)}%;background:#dc2626"></span>
            </span>
            <span style="width:44px;text-align:right;font-size:var(--f-xs)">${n} 人</span>
          </div>`).join('')}
          <div style="color:var(--ink-3);font-size:var(--f-xs);margin-top:4px">上面是<b>选错</b>的选项分布</div>
        </div>` : ''}
      </div>`;
  }
  function paint() {
    const main = el.querySelector('[data-main]');
    const d = state.data;
    if (!d) return;

    const st = paper.stats(state.session);
    const cur = paper.current(state.session, d.items);
    const isImagePaper = d.paper?.origin === 'review-images';
    el.querySelector('[data-info]').textContent =
      `${d.paper.title} · 第 ${state.session.index + 1}/${d.items.length} 题 · 已标 ${st.done} · 板书 ${state.notes.size} 题`;

    // 只有按图切的讲评卷才给「导入答案卷 / 撤销配对」；普通卷的答案在题库里
    const tools = el.querySelector('[data-image-tools]');
    if (tools) {
      tools.style.display = isImagePaper ? '' : 'none';
      const withAnswer = (d.items ?? []).filter((it) => it.answerImage).length;
      const cnt = tools.querySelector('[data-answer-count]');
      if (cnt) cnt.textContent = withAnswer ? `答案图 ${withAnswer}/${d.items.length} 题` : '还没有配答案图';
      const clearBtn = tools.querySelector('[data-answer-clear]');
      if (clearBtn) clearBtn.disabled = !withAnswer;
    }

    if (!cur) {

    main.innerHTML = `<p style="color:var(--ink-3);margin:0">这张卷子是空的。</p>`;
      return;
    }
    if (cur.missing) {

    main.innerHTML = `<p style="color:var(--bad);margin:0">第 ${state.session.index + 1} 题的题目已被删除。</p>`;
      return;
    }

    const q = cur.question;
    const mat = cur.material;
    const noteCount = state.notes.get(cur.questionId) ?? 0;

    // 讲评模式：顶部给一张"全卷最难的题"，点一下跳过去
    const hardestPanel = (() => {
      if (state.session?.mode !== 'review' || !state.review) return '';
      const top = state.review.ranking.filter((r) => r.answered - r.manual >= 1).slice(0, 3);
      if (!top.length) return '';
      const rows = top.map((r) => {
        const idx = d.items.findIndex((it) => it.questionId === r.questionId);
        const q2 = d.items[idx]?.question;
        const tone = r.rightRate < 50 ? 'bad' : 'warn';
        return `<div class="row" style="gap:8px;padding:4px 0;cursor:pointer" data-jump="${idx}">`
          + `<span class="badge ${tone}">答对 ${r.rightRate}%</span>`
          + `<span style="flex:1;font-size:var(--f-sm)">第 ${idx + 1} 题 · ${esc(String(q2?.stem ?? '').slice(0, 40))}</span>`
          + `<span style="color:var(--ink-3);font-size:var(--f-xs)">对 ${r.right}/${r.answered - r.manual}</span>`
          + `</div>`;
      }).join('');
      return `<div class="card" style="margin-bottom:10px">
        <div class="row" style="margin-bottom:6px"><b>全卷最难的 ${top.length} 道题</b>
          <span style="color:var(--ink-3);font-size:var(--f-xs)">按答对率从低到高；点一下跳过去讲</span></div>
        ${rows}
      </div>`;
    })();

    main.innerHTML = hardestPanel + `
      <div class="row" style="margin-bottom:10px">
        <span class="badge">第 ${state.session.index + 1} 题</span>
        <span class="badge">${cur.score ?? 5} 分</span>
        ${noteCount ? `<span class="badge ok" title="这题的板书已存在本机，点下面按钮能接着讲">已存板书 ${noteCount} 笔</span>` : ''}
        ${cur.mark === 'right' ? '<span class="badge ok">讲完了</span>' : ''}
        ${cur.mark === 'wrong' ? '<span class="badge bad">错得多</span>' : ''}
        ${cur.mark === 'key' ? '<span class="badge warn">重点</span>' : ''}
        <span class="spacer"></span>
        ${q.sourceCrop ? '<button class="btn btn-xs" data-source-page title="打开这道题的原卷页核对">看原卷这块</button>' : ''}
        <button class="btn" data-prev ${state.session.index === 0 ? 'disabled' : ''}>上一题</button>
        <button class="btn" data-next>下一题</button>
      </div>

      ${mat?.body ? `<div style="padding:12px;background:var(--line-soft);border-radius:10px;margin-bottom:12px;line-height:1.9">
        <div style="color:var(--ink-3);font-size:var(--f-xs);margin-bottom:4px">${esc(mat.title || '阅读材料')}</div>
        ${renderMod.mathStr(mat.body)}
      </div>` : ''}

      ${reviewBlock(cur.questionId)}
      ${q.sourceCrop ? `<img class="q-img source-crop" src="${esc(q.sourceCrop)}" alt="原卷切图" style="display:block;max-width:100%;max-height:52vh;margin:0 auto 10px;border:1px solid var(--line);border-radius:8px;background:#fff">` : ''}
      <div style="font-size:${q.sourceCrop ? 'var(--f-xs);color:var(--ink-3)' : 'var(--f-md)'};line-height:2">${q.kind === 'image' || q.sourceCrop ? '' : renderMod.mathStr(q.stem)}</div>
      ${q.sourceCrop ? `<div style="font-size:var(--f-xs);color:var(--ink-3);margin-top:-8px;margin-bottom:8px">文字轨（搜索 / 组卷 / 判分用）：${renderMod.mathStr(q.stem)}</div>` : ''}
      ${(q.tables ?? []).map((tb) => renderMod.tableHtml(tb.rows, { spans: tb.spans, cellImages: tb.cellImages, cellLatex: tb.cellLatex, headerRows: tb.headerRows })).join('')}
      ${(q.options ?? []).length ? `<div style="margin-top:10px">${q.options.map((o) => `<div style="line-height:1.9">${renderMod.mathStr(o)}</div>`).join('')}</div>` : ''}
      ${(q.images ?? []).map((src) => `<img class="q-img" src="${esc(src)}" alt="题图" loading="lazy">`).join('')}
      ${isImagePaper && (cur.parts ?? []).length > 1 ? `<div class="row" style="gap:8px;flex-wrap:wrap;margin:8px 0 0;padding:8px 10px;background:var(--line-soft);border-radius:8px">
        <span class="hint" style="margin:0">跨页题 · ${cur.parts.length} 段</span>
        <button class="btn btn-xs" data-split-parts>拆回 ${cur.parts.length} 题</button>
        <button class="btn btn-xs" data-recrop-parts>重切某一段</button>
        <span class="hint" style="margin:0">拆开后按原顺序排</span>
      </div>` : ''}

      <div data-answer style="margin-top:14px">
        ${cur.revealed
          ? `<div style="padding:10px 12px;background:#ecfdf3;border-radius:10px;color:#067647">
               <b>答案：</b>${q.parts?.[0]?.answer
                 ? renderMod.mathStr(q.parts[0].answer)
                 : (cur.answerImage ? '<span>（答案见下图）</span>' : '<span>（还没填答案，展开下面「补答案 / 提示」就能补）</span>')}
             </div>
             ${cur.answerImage ? `<img class="q-img" src="${esc(cur.answerImage)}" alt="答案图" style="margin-top:8px">` : ''}
             ${q.parts?.[0]?.solution ? `<div style="margin-top:8px;color:var(--ink-2);font-size:var(--f-sm)"><b>解析：</b>${renderMod.mathStr(q.parts[0].solution)}</div>` : ''}`
          : `<button class="btn btn-primary" data-reveal>显示答案</button>`}
      </div>

      ${isImagePaper ? `<details style="margin-top:12px;border-top:1px solid var(--line,#e4e7ec);padding-top:10px">
        <summary style="cursor:pointer;font-size:var(--f-sm);font-weight:700">补答案 / 提示（讲完留下来，下次讲还能看到）</summary>
        <div style="padding:10px 0">
          <p class="hint" style="margin:0 0 10px">按图切的题没识别文字，答案写在这里会跟着这张讲评卷一起存本机；不会进题库。</p>
          <label class="hint" style="display:block;margin-bottom:8px">答案（可写公式 $…$）<br>
            <textarea data-answer-input rows="2" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc(cur.answer ?? '')}</textarea></label>
          <label class="hint" style="display:block;margin-bottom:8px">提示 / 解析<br>
            <textarea data-hint-input rows="3" style="width:100%;padding:8px 10px;border:1px solid var(--line);border-radius:8px;font:inherit">${esc(cur.hint ?? '')}</textarea></label>
          <label class="hint" style="display:flex;align-items:center;gap:6px;margin-bottom:8px">分值
            <input data-score-input type="number" min="0" max="100" step="0.5" value="${cur.score ?? 5}" style="width:70px;padding:4px 6px"><span>分</span></label>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            <button class="btn btn-xs" data-add-answer-image>+ 选一张答案图（可框选）</button>
            <button class="btn btn-xs" data-clear-answer-image>移除答案图</button>
            <span class="hint" data-answer-image-state>${cur.answerImage ? '已有答案图' : '还没有答案图'}</span>
          </div>
          <input data-answer-file type="file" accept="image/*" style="display:none">
          <img data-answer-preview class="q-img" src="${esc(cur.answerImage ?? '')}" alt="答案图预览" style="display:${cur.answerImage ? 'block' : 'none'};margin-top:8px">
          <div class="row" style="gap:8px;margin-top:10px">
            <button class="btn btn-primary" data-save-notes>保存这一题的答案</button>
            <span class="hint" data-notes-msg></span>
          </div>
        </div>
      </details>` : ''}

      <div class="row" style="margin-top:14px;gap:8px">
        <button class="btn" data-mark="right">✓ 讲完了</button>
        <button class="btn" data-mark="wrong">✗ 错得多</button>
        <button class="btn" data-mark="key">★ 重点</button>
        <button class="btn" data-mark="">清除标记</button>
        <span class="spacer"></span>
        ${isImagePaper && state.session.index > 0 ? '<button class="btn" data-merge-prev title="把上一题和这道题合并成一道跨页题">与上一题合并（跨页）</button>' : ''}
        <button class="btn" data-hide>把答案都藏起来</button>
        <button class="btn" data-advice title="AI 生成 3 个易错点 + 2 个课堂提问 + 1 道同考点变式；没连 AI 也能看演示卡">💡 讲评建议</button>
        <button class="btn btn-primary" data-toboard>${noteCount ? '接着上次的板书讲' : '在黑板上讲这题'}</button>
      </div>`;

    const save = async (session) => {
      state.session = session;
      await paper.saveSession(state.paperId, session).catch(() => {});
      paint();
    };

    main.querySelectorAll('[data-jump]').forEach((row) => row.addEventListener('click', () => {
      const i = Number(row.dataset.jump);
      if (!Number.isFinite(i) || i < 0) return;
      save(paper.goto(state.session, i));
    }));
    main.querySelector('[data-source-page]')?.addEventListener('click', async () => {
      const ok = await openSourcePage(q);
      if (!ok) toast('没有可用的原卷页：Word 导入没有页面图，PDF/图片导入才有');
    });
    main.querySelector('[data-prev]').addEventListener('click', () => save(paper.prev(state.session)));
    main.querySelector('[data-next]').addEventListener('click', () => save(paper.next(state.session)));
    main.querySelector('[data-reveal]')?.addEventListener('click', () => save(paper.reveal(state.session)));
    main.querySelector('[data-hide]').addEventListener('click', () => save(paper.hideAll(state.session)));
    main.querySelector('[data-advice]').addEventListener('click', () => openAdviceCard(cur));
    main.querySelectorAll('[data-mark]').forEach((b) => b.addEventListener('click', () => {
      save(paper.mark(state.session, b.dataset.mark || null));
    }));

    // 纯图卷：答案 / 提示 / 分值 / 答案图存在卷子这一题上。
    // 用局部草稿变量，避免选完答案图重绘把老师刚敲的文字冲掉。
    if (isImagePaper) {
      let draftImage = String(cur.answerImage ?? '');
      const stateLabel = main.querySelector('[data-answer-image-state]');
      const preview = main.querySelector('[data-answer-preview]');
      const showImage = () => {
        if (preview) { preview.src = draftImage; preview.style.display = draftImage ? 'block' : 'none'; }
        if (stateLabel) stateLabel.textContent = draftImage ? '答案图已就绪，保存后生效' : '还没有答案图';
      };
      const fileInput = main.querySelector('[data-answer-file]');
      main.querySelector('[data-add-answer-image]')?.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', async () => {
        const f = fileInput.files?.[0];
        if (!f) return;
        try {
          const raw = await new Promise((resolve, reject) => {
            const fr = new FileReader();
            fr.onload = () => resolve(String(fr.result));
            fr.onerror = reject;
            fr.readAsDataURL(f);
          });
          const cropped = await openCropImage(raw, {
            title: '框出答案部分',
            hint: '拖框选出答案区域；不想裁就直接点「使用选区」，会用整张图。',
          });
          if (!cropped) return;
          draftImage = await cleanCrop(cropped);
          showImage();
        } catch { toast('答案图没读进来', 4000); }
        finally { fileInput.value = ''; }
      });
      main.querySelector('[data-clear-answer-image]')?.addEventListener('click', () => {
        draftImage = '';
        showImage();
      });
      main.querySelector('[data-save-notes]')?.addEventListener('click', async (ev) => {
        const btn = ev.currentTarget;
        const msg = main.querySelector('[data-notes-msg]');
        btn.disabled = true;
        if (msg) msg.textContent = '正在保存…';
        if (msg) createProgress(msg).busy('正在保存笔记…');
        try {
          await paper.setItemNotes(state.paperId, cur.questionId, {
            answer: main.querySelector('[data-answer-input]')?.value ?? '',
            hint: main.querySelector('[data-hint-input]')?.value ?? '',
            score: main.querySelector('[data-score-input]')?.value ?? cur.score,
            answerImage: draftImage,
          });
          toast('这一题的答案已存下来，下次讲还在', 4000);
          await openPaper(state.paperId, state.session.index);   // 重读，停在刚才那题
        } catch (err) {
          if (msg) msg.textContent = '保存失败：' + humanError(err);
          btn.disabled = false;
        }
      });
    }

    // 把这道题送到黑板当底图，直接在题上圈画
    const partsOf = (it) => (Array.isArray(it.parts) && it.parts.length ? it.parts : [{ image: it.image, page: it.page, box: it.box }]);
    const stripItem = (it, index) => ({
      questionId: it.questionId, image: it.image, page: it.page, box: it.box, order: index + 1,
      score: it.score ?? 5, answer: it.answer ?? '', hint: it.hint ?? '', answerImage: it.answerImage ?? '',
      group: it.group ?? '', partNo: it.partNo ?? null, parts: partsOf(it),
    });
    main.querySelector('[data-split-parts]')?.addEventListener('click', async () => {
      const idx = state.session.index;
      const d = state.data;
      const cur = d?.items?.[idx];
      if (!cur) return;
      const parts = partsOf(cur);
      if (parts.length < 2) return;
      const ok = await confirmAction(`把这道跨页题拆回 ${parts.length} 道独立题？答案/提示留在第一段。`, { title: '拆开跨页题', okText: '拆开' });
      if (!ok) return;
      const split = parts.map((p, j) => ({
        questionId: `review_img_${Date.now().toString(36)}_${j}`,
        image: p.image, page: p.page, box: p.box, parts: [p], order: idx + j + 1,
        score: cur.score ?? 5, answer: j === 0 ? (cur.answer ?? '') : '', hint: j === 0 ? (cur.hint ?? '') : '',
        answerImage: j === 0 ? (cur.answerImage ?? '') : '', group: cur.group ?? '', partNo: cur.partNo ?? null,
      }));
      const items = d.items.flatMap((it, i) => (i === idx ? split : [stripItem(it, i)]));
      try {
        await compose.updateItems(state.paperId, items.map((it, i) => ({ ...it, order: i + 1 })));
        await openPaper(state.paperId, idx);
        toast(`已拆回 ${parts.length} 道题`);
      } catch (err) { toast(humanError(err, '拆开失败'), 5000); }
    });
    main.querySelector('[data-recrop-parts]')?.addEventListener('click', async () => {
      const idx = state.session.index;
      const d = state.data;
      const cur = d?.items?.[idx];
      if (!cur) return;
      const parts = partsOf(cur);
      if (parts.length < 2) return;
      const which = Number(await askPrompt(`重切第几段？1～${parts.length}`, '1'));
      const pi = which - 1;
      if (!Number.isInteger(pi) || pi < 0 || pi >= parts.length) return;
      const p = parts[pi];
      const source = d.paper?.header?.sourcePages?.[p.page] || p.image;
      const r = await openCropImage(source, {
        title: `重切第 ${pi + 1} 段`,
        hint: '拖动框选这一段；保存后只更新这道跨页题',
        initialBox: p.box,
        returnBox: true,
      });
      if (!r) return;
      const cropped = await cleanCrop(r.dataUrl);
      const nextParts = parts.map((x, j) => (j === pi ? { ...x, image: cropped, box: r.box } : x));
      const items = d.items.map((it, i) => (i === idx ? { ...stripItem(it, i), image: nextParts[0].image, parts: nextParts } : stripItem(it, i)));
      try {
        await compose.updateItems(state.paperId, items.map((it, i) => ({ ...it, order: i + 1 })));
        await openPaper(state.paperId, idx);
        toast(`已重切第 ${pi + 1} 段`);
      } catch (err) { toast(humanError(err, '重切失败'), 5000); }
    });

    main.querySelector('[data-merge-prev]')?.addEventListener('click', async () => {
      const idx = state.session.index;
      const d = state.data;
      if (!d || idx <= 0) return;
      const prev = d.items[idx - 1];
      const cur = d.items[idx];
      if (!prev || !cur) return;
      const partsOf = (it) => (Array.isArray(it.parts) && it.parts.length ? it.parts : [{ image: it.image, page: it.page, box: it.box }]);
      const strip = (it, index) => ({
        questionId: it.questionId, image: it.image, page: it.page, box: it.box, order: index + 1,
        score: it.score ?? 5, answer: it.answer ?? '', hint: it.hint ?? '', answerImage: it.answerImage ?? '',
        group: it.group ?? '', partNo: it.partNo ?? null, parts: partsOf(it),
      });
      const mergedParts = [...partsOf(prev), ...partsOf(cur)].filter((x) => x?.image);
      const merged = { ...strip(prev, idx - 1), image: mergedParts[0]?.image ?? prev.image, parts: mergedParts };
      const items = d.items.map((it, i) => (i === idx - 1 ? merged : i === idx ? null : strip(it, i))).filter(Boolean).map((it, i) => ({ ...it, order: i + 1 }));
      try {
        await compose.updateItems(state.paperId, items);
        await openPaper(state.paperId, idx - 1);
        toast(`已合并为一道跨页题（${mergedParts.length} 段）；可在「管理题目」里再拆/重切`);
      } catch (err) { toast(humanError(err, '合并失败'), 5000); }
    });

    main.querySelector('[data-toboard]').addEventListener('click', async () => {
      try {
        const r = await openOnBoard({
          question: q,
          material: mat,
          context: {
            source: 'paper',
            paperId: state.paperId,
            index: state.session.index,
            title: `第 ${state.session.index + 1} 题`,
          },
        });
        if (r?.boardId) await goScreen('board');
      } catch (err) { toast(humanError(err, '上黑板失败'), 5000); }
    });
  }

  if (ctx?.paperId) {
    await openPaper(ctx.paperId, ctx.index ?? null);
  } else {
    await pickPaper();
  }

  // 完整讲评包就地台：从 AI 助理搬来，生成后在本页展开、投屏、下载，不再"去 XX 页看"。
  const pai = bindPaperAi(el, { toast });
  try {
    if (sessionStorage.getItem('tiku.paper.pending') === '1') {
      sessionStorage.removeItem('tiku.paper.pending');
      await pai?.makePack();
      el.querySelector('[data-paper-ai]')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    }
  } catch { /* 无痕模式忽略 */ }
}
