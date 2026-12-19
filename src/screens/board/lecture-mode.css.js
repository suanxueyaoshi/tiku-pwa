// 讲课模式样式：随黑板页注入，不改全局 app.css（免受 SW 缓存版本影响）。
// 作用域全部限定在 [data-lecture-mode="on"]，退出讲课立刻还原，不污染别的页面。
export const LECTURE_MODE_CSS = `
[data-lecture-mode="on"] .board-head-row { display: none !important; }
[data-lecture-mode="on"] .board-tools-row { display: none !important; }
[data-lecture-mode="on"] [data-canvas] {
  height: calc(100vh - 150px) !important;
  min-height: 480px !important;
}
[data-lecture-mode="on"] .board-lecture {
  font-size: 19px !important;
  padding: 12px 18px !important;
}
[data-lecture-mode="on"] .board-lecture .btn {
  font-size: 17px !important;
  padding: 8px 16px !important;
}
[data-lecture-mode="on"] .board-lecture-panel { bottom: 88px !important; }
/* 题卡里的题号放大：讲课时学生一眼看清讲到第几题 */
[data-lecture-mode="on"] .q-no { font-size: 26px !important; font-weight: 700 !important; color: #1d4ed8 !important; }
[data-lecture-mode="on"] canvas[data-canvas][data-laser="on"] { cursor: none !important; }

.lecture-fab {
  position: fixed; left: 50%; bottom: 14px; transform: translateX(-50%);
  z-index: 9998; display: flex; align-items: center; gap: 6px; flex-wrap: wrap;
  justify-content: center; max-width: calc(100vw - 24px);
  background: rgba(15, 23, 42, .94); color: #fff;
  border: 1px solid rgba(255,255,255,.18); border-radius: 14px;
  padding: 8px 12px; box-shadow: 0 12px 36px rgba(0,0,0,.35);
}
.lecture-fab[hidden] { display: none !important; }
.lecture-fab .fab-no {
  font-weight: 700; font-size: 15px; color: #bfdbfe; white-space: nowrap;
  padding: 0 6px;
}
.lecture-fab button {
  background: rgba(255,255,255,.12); color: #fff; border: 1px solid rgba(255,255,255,.24);
  border-radius: 9px; padding: 7px 11px; font: 600 14px/1.2 system-ui,"Microsoft YaHei",sans-serif;
  cursor: pointer; white-space: nowrap;
}
.lecture-fab button:hover { background: rgba(255,255,255,.24); }
.lecture-fab button.on { background: #2563eb; border-color: #60a5fa; }
.lecture-fab button.exit { background: #b91c1c; border-color: #f87171; }
.lecture-fab .sep { width: 1px; height: 24px; background: rgba(255,255,255,.25); margin: 0 2px; }

.laser-dot {
  position: absolute; width: 20px; height: 20px; border-radius: 50%;
  pointer-events: none; z-index: 5; transform: translate(-50%, -50%);
  background: radial-gradient(circle, #ff3b3b 0%, rgba(255,59,59,.9) 32%, rgba(255,0,0,0) 72%);
  box-shadow: 0 0 18px 6px rgba(255,0,0,.42);
}
.laser-dot[hidden] { display: none; }
`;
