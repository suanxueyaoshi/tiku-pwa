// 桥：把「按图切题」切出来的题图，回挂进题库成为带图题。
// 背景：docx/PDF 自动识别都拿不到题图（docx 图没人认领，OCR 只转文字不产图），
// 而按图切题能从页面图上物理裁出题、图 100% 保真，却只进讲评卷不进题库。
// 这座桥把切图接到题库的 images/stemImages，图就不用再手动补。
// 一份数据：这里只新建「带图题」，不复制讲评卷，不改动原切图。
import * as bank from '../bank/index.js';
import { createProgress } from '../../ui/progress.js';
import { humanError } from '../../ui/errors.js';

/** 切图题的默认占位题干（没有 OCR，题干待老师补；图才是这批题的主体） */
export const IMAGE_ONLY_STEM = '（按图切题，待补题干）';

/**
 * 把按图切题的 crops 存成题库题。
 * @param {Array<{image:string,no?:string,page?:number,score?:number}>} crops openCropReview 返回的题图
 * @param {{title?:string, subject?:string, progressHost?:Element, onProgress?:Function}} opt
 * @returns {Promise<{added:number, ids:string[], firstId:string|null}>}
 */
export async function attachCropsToBank(crops = [], opt = {}) {
  const rows = (crops ?? []).filter((c) => c?.image && String(c.image).startsWith('data:image/'));
  if (!rows.length) return { added: 0, ids: [], firstId: null };

  const title = String(opt.title || '按图切卷').trim();
  const subject = opt.subject || 'math';
  const total = rows.length;
  const p = opt.progressHost ? createProgress(opt.progressHost) : null;
  p?.busy(`正在把 ${total} 道带图题存进题库…`);

  const ids = [];
  for (let i = 0; i < rows.length; i += 1) {
    const c = rows[i];
    try {
      p?.step(i + 1, total, `正在存第 ${i + 1}/${total} 题…`);
      opt.onProgress?.(`正在存第 ${i + 1}/${total} 题…`);
      const no = String(c.no ?? '').trim() || String(i + 1);
      const res = await bank.save({
        type: 'solve',
        subject,
        stem: IMAGE_ONLY_STEM,
        parts: [{ no: '', stem: '', answer: '', solution: '', score: Number(c.score) || 5 }],
        // 图同时进 images 与 stemImages：列表缩略图走 images，题干配图走 stemImages，
        // 与 importer 落库口径一致（importer/index.js:592-594）。
        images: [c.image],
        stemImages: [c.image],
        optionImages: [],
        difficulty: 'medium',
        tags: [],
        source: title,
        group: title,          // 试卷归档按 group 聚合，同一次切题归一份卷
        source_file: `${title}.pdf`,
        no,
        page: c.page ?? null,
        visibility: 'private',
      }, {
        // 这批题的题干是统一占位文本，查重键只看题干不看图；
        // 若老师开了「精确重复拦截」，第 2 道起会被误判为重复。
        // 图各不相同就是不同的题，所以这里显式放行查重。
        force: true,
      });
      if (res?.id) ids.push(res.id);
    } catch (e) {
      // 单题失败不拖垮整批：查重拦截等交给老师到题库里单独处理，
      // 这里只记数，最后报「实际存进几道」。
      opt.onProgress?.(`第 ${i + 1} 题没存进去：${humanError(e, '未知原因')}`);
    }
  }

  if (p) {
    if (ids.length) p.done(`已存 ${ids.length}/${total} 道带图题`);
    else p.fail('一道都没存进去，请到题库手动录入');
  }
  return { added: ids.length, ids, firstId: ids[0] ?? null };
}
