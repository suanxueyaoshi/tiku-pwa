/** Normalize failed-page retry inputs without losing their original document page numbers. */
export function normalizeRetryPages(items = []) {
  return (Array.isArray(items) ? items : [])
    .map((item, i) => typeof item === 'string'
      ? { image: item, page: i + 1 }
      : { image: item?.image, page: Number(item?.page) || i + 1 })
    .filter((item) => typeof item.image === 'string' && item.image.startsWith('data:image/'));
}

export function pageTextMarker(page, text) {
  const n = Number(page);
  return `[[PAGE:${Number.isInteger(n) && n > 0 ? n : 1}]]\n${String(text ?? '')}`;
}
