// ZoomIt 式讲课工具（浏览器能做到的一块）
// ---------------------------------------------------------------------------
// ZoomIt 的招牌是「在任意软件画面上画」——那是 Windows 全局画笔，浏览器沙箱做不到。
// 能做到的等价链路是：把用户选中的窗口/屏幕抓一帧 → 铺成黑板底图 → 在黑板上圈画 →
// 共享黑板窗口给学生。这样 Word/PDF/网页里的内容照样能讲，只是"画"发生在 PWA 里。
//
// 不联网、不上传：抓到的帧只留在本机浏览器里。
import { MIN_SCALE, MAX_SCALE, clampScale } from './index.js';

export const LECTURE_ZOOM_FACTOR = 2;

/** 局部放大：按倍数算目标缩放；已经顶到上限就保持不动（免得白切一次）。 */
export function zoomTarget(scale, factor = LECTURE_ZOOM_FACTOR) {
  const cur = clampScale(scale);
  const next = clampScale(cur * factor);
  return next === cur ? cur : next;
}

/**
 * 抓一帧屏幕/窗口，返回可直接当底图的 { dataUrl, width, height }。
 * 必须由用户手势触发（点击按钮），浏览器会弹选择器；取消就返回 null，不当成错误。
 * 受保护的窗口（部分会议/DRM 画面）可能抓成黑帧——调用方给出提示，不静默接受。
 */
export async function grabScreenFrame() {
  const md = globalThis.navigator?.mediaDevices;
  if (!md?.getDisplayMedia) {
    const e = new Error('这个浏览器不支持抓屏幕，请用 Ctrl+V 贴截图');
    e.code = 'E_NO_CAPTURE';
    throw e;
  }
  const stream = await md.getDisplayMedia({ video: { frameRate: 1 }, audio: false });
  let video = null;
  try {
    video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    const width = Number(video.videoWidth) || 0;
    const height = Number(video.videoHeight) || 0;
    if (!width || !height) {
      const e = new Error('没拿到画面，换一个窗口再试');
      e.code = 'E_EMPTY_FRAME';
      throw e;
    }
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    c.getContext('2d').drawImage(video, 0, 0, width, height);
    const dataUrl = c.toDataURL('image/jpeg', 0.9);
    return { dataUrl, width, height, name: '屏幕截图' };
  } finally {
    stream.getTracks().forEach((t) => t.stop());
    if (video) video.srcObject = null;
  }
}

export function describe() {
  return { lectureZoomFactor: LECTURE_ZOOM_FACTOR, minScale: MIN_SCALE, maxScale: MAX_SCALE };
}
