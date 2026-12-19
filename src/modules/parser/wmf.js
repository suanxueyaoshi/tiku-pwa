// Word 里的 WMF/EMF 浏览器不能直接显示。
// 这些图在原卷里通常只有 15pt×34pt（≈20×45px）的小公式对象，
// 占位图必须同样小：以前固定 320×120，放在题面上就被撑成一大块灰卡片
//（老师原话「图片怎么了这是」「图片这么大呢」）。
function placeholder(text) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="48"><rect width="100%" height="100%" rx="6" fill="#f8fafc" stroke="#cbd5e1"/><text x="50%" y="43%" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="12" fill="#64748b">${text}</text><text x="50%" y="75%" text-anchor="middle" font-family="Microsoft YaHei,sans-serif" font-size="9" fill="#94a3b8">Word 另存为 PNG 后可替换</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + globalThis.encodeURIComponent(svg);
}

export function vectorPlaceholder(ext) {
  return placeholder(ext === 'emf' ? 'EMF 图暂不能显示' : 'WMF 图暂不能转换');
}
