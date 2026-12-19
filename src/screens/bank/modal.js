// 题库弹窗（从 bank.js 拆出）
export function openBankModal(inner, onClose) {
  document.querySelectorAll('.modal-back').forEach((x) => x.remove());
  const back = document.createElement('div');
  back.className = 'modal-back';
  back.innerHTML = inner;
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  document.addEventListener('keydown', onKey);
  back.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { close(); onClose?.(); }));
  document.body.appendChild(back);
  return { root: back, close };
}
