// 讲评卷切图的跨页建议：只提示，不自动合并；老师确认后才走「与上一题合并」。
// 证据：上一题框贴到本页底部、下一题框从下一页顶部开始；没有 pageHeight 就不猜。
export function suggestCrossPageCrops(crops = []) {
  const list = Array.isArray(crops) ? crops : [];
  const out = [];
  for (let i = 0; i < list.length - 1; i += 1) {
    const a = list[i];
    const b = list[i + 1];
    if (!a || !b) continue;
    const pa = Number(a.page), pb = Number(b.page);
    if (!Number.isFinite(pa) || !Number.isFinite(pb) || pb !== pa + 1) continue;
    const ha = Number(a.pageHeight), hb = Number(b.pageHeight);
    const ba = Array.isArray(a.box) ? a.box.map(Number) : [];
    const bb = Array.isArray(b.box) ? b.box.map(Number) : [];
    if (!(ha > 0) || !(hb > 0) || ba.length < 4 || bb.length < 4) continue;
    if (ba[3] < ha * 0.88) continue;       // 上一题没贴到底
    if (bb[1] > hb * 0.12) continue;       // 下一题没从页顶开始
    out.push({ index: i, next: i + 1, reason: '上一题贴页底、下一题接页顶，可能跨页' });
  }
  return out;
}
