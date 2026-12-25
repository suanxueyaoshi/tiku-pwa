# PR #74 原件—入库结果双栏校对：WorkBuddy 本机验收任务

## 目标

只在 Windows 临时工作区验收 PR #74 的最新代码，不部署、不合并、不改正式环境。最终只生成一个验收报告文件，报告中写清楚实际通过/失败项目、关键日志和必要截图。

## 代码来源

- 仓库：`suanxueyaoshi/tiku-pwa`
- 分支：`feat/original-source-dual-pane-2026-12`
- PR：`https://github.com/suanxueyaoshi/tiku-pwa/pull/74`
- 开始前先读取 PR 当前 HEAD SHA，并把该 SHA 写进报告；不要使用旧的本机体验版代码代替。

## 安全边界（必须遵守）

1. 在系统临时目录中新建独立克隆/工作区。不要在 `D:\提库PWA-完整体验版`、正式服务目录或任何现有项目目录内直接改代码。
2. 不切换或修改 `main`，不执行合并、发布、推送、覆盖、`git reset`、`git clean`。
3. 不停止、不重启、不结束任何现有进程；尤其不能触碰正式服务端口 `5177/8787`，也不能触碰旧体验版端口 `5277/5288`。
4. 不运行 `server\npm run test:ui-flow` 或工作流里的端口清理步骤。该流程的清理脚本会按端口结束 5177/8787 的进程，不适合在用户电脑上运行。
5. 只使用项目自动生成的合成 DOCX/PDF/图片和临时 Edge 用户配置。不要读取真实题库、教师私人资料或个人文档；如确实需要补充真实 Word 样本，只能使用用户明确提供的非敏感副本，并且只在临时工作区读取，不得修改原件。
6. 不调用云端 OCR、AI 或外部文档转换服务。验收过程中所有文档应留在本机。
7. 只允许结束本任务自己启动的 Edge 和本地静态服务器进程；不得用按端口批量结束进程的方式清理。

## 执行步骤

在临时克隆中检出 PR 分支最新代码，记录 HEAD SHA。使用 Node.js 22 或更新版本、Windows Edge。

### A. 基础检查

依次运行并记录完整退出码：

```powershell
node --check src/modules/parser/pdf.js
node --check src/modules/proof/source-mapping.js
node --check src/modules/proof/index.js
node --check src/screens/proof/source-page.js
node --check src/screens/proof.js
node --check tools/local-acceptance/fixtures.mjs
node --check tools/local-acceptance/browser-runner.mjs
node tools/test-source-mapping.mjs
node tools/test-pdf-vector-boxes.mjs
node tools/test-sw-version.mjs
node tools/lint.mjs
node tools/build-dist.mjs --no-bump
node tools/check.mjs --layer=cloud
```

如果某一步失败，保留错误原文并继续执行不依赖该步骤的其他检查；不要自行修改代码掩盖问题。

### B. 本地 Word 预览组件核对

运行：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/vendor-docx-preview.ps1
```

确认并记录：
- `src/vendor/docx-preview.js` 和许可证文件存在；
- `src/vendor/jszip.min.js` 和许可证文件存在；
- 版本清单显示 docx-preview 0.4.1、JSZip 3.10.1；
- 输出所有文件 SHA256；
- 运行时不依赖 CDN 或外部下载。

### C. 隔离 Edge 自动验收

运行：

```powershell
node tools/local-acceptance/browser-runner.mjs
```

这个脚本只使用临时合成数据、临时 Edge 配置和随机空闲端口；不要改成使用固定端口，不要额外执行端口清理。

必须记录它实际验证的结果：
- DOCX 文件导入后，原件预览是否出现两页；
- 公式、表格、图片是否实际显示；
- 两页是否都能标记为同一道题的原件页；
- 重新打开后，页码和“老师已确认”状态是否仍然存在；
- PDF 页码选择器能否切换到整份 PDF 的第 2 页；
- 第 2 页是否能标记为本题原页，重新打开后是否仍显示第 2 页；
- 离线重载后，DOCX 原件预览是否仍能从本地缓存正常显示；
- 未确认的页码候选是否没有被错误显示成“老师已确认”。

### D. 补充人工检查

在临时测试数据中检查：
1. 左栏原件内容只读；修改右栏题干后，重新读取 sourceDoc 的原始 dataUrl，确认前后完全一致。
2. 原始 DOCX 下载入口仍可用。
3. PDF 页码选择、跨页多选、Word 多页标记保存后，重新打开仍一致。
4. 同一来源合并时页码能保留；不同来源合并时不混合页码、裁切图和坐标，并显示待定位。
5. 拆题后不再冒充原定位已确认。
6. 入库数据保留 sourcePage、sourcePages、sourceMappingStatus；有裁切图时也保留 sourceCrop、sourceCropPage、bbox 和 sourceCropVersion。
7. Word 页面必须明确标注为“根据 DOCX 排版信息生成的浏览器预览”，不能说成 Word 软件截图或像素级原图。

如果某项无法安全验证，标注“未验证”和原因，不要猜测通过。

## 最终只交付一个文件

在当前 Windows 用户桌面生成：

`提库PWA-原件双栏验收报告.html`

报告必须自包含，包含：
- 仓库、PR、实际 HEAD SHA、Windows/Node/Edge 版本；
- 每条命令的退出码和通过/失败/未验证结果；
- 关键错误日志摘要；
- DOCX/PDF 原件对照页面截图（如能安全截取，嵌入同一个 HTML，不要另交图片文件）；
- 离线预览、保存后重开、原件未被修改的证据；
- 是否触碰任何既有服务/端口的明确说明（必须为否）。

不要提交或推送任何本机改动，不要生成多个零散报告。完成后只回传这一个 HTML 报告文件。
