// 题库收藏/最近使用：存本机浏览器，不上云，不接模型。
const FAV = 'tiku.bank.favs';
const RECENT = 'tiku.bank.recent';

function read(key) {
  try { return JSON.parse(localStorage.getItem(key) ?? '[]').filter(Boolean); } catch { return []; }
}
function write(key, ids) {
  try { localStorage.setItem(key, JSON.stringify([...new Set(ids)].slice(0, 200))); } catch { /* 存不下就算了 */ }
}
export function favIds() { return read(FAV); }
export function isFav(id) { return favIds().includes(id); }
export function toggleFav(id) {
  const ids = favIds();
  const at = ids.indexOf(id);
  if (at >= 0) ids.splice(at, 1); else ids.unshift(id);
  write(FAV, ids);
  return at < 0;
}
export function recentIds() { return read(RECENT); }
export function touchRecent(id) {
  const ids = [id, ...recentIds().filter((x) => x !== id)];
  write(RECENT, ids);
}
