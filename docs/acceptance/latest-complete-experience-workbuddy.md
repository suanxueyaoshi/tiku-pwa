# 最新完整体验版接入任务

目标：使用桌面上**现有的提库快捷方式**打开完整集成产品，不新增快捷方式，不只安装 PR #74 的局部功能。本任务仅涉及本机体验版，不发布正式产品。

## 固定代码基线
- 仓库：suanxueyaoshi/tiku-pwa
- 分支：integration/product-release-2026-12
- PR #74 已 squash 合并：0c09f0ae24a4e552208b8aee2543612ed0d2c7b6
- 当前集成分支至少包含：a17f51d3f326c5b212cef873413a816b6428876e
- 构建号：202612252223-280
- SW 版本：tiku-202612252223-280
- 只使用完整集成分支，不得切换/修改/合并 main。

## 不可违反的安全要求
1. 正式工程、正式数据和正式服务完全不动；端口 5177/8787 严禁停止、重启、占用或修改。
2. 旧体验版目录 D:\提库PWA-完整体验版\ 必须保留原样，不覆盖、不删除、不重命名。
3. 新体验目录优先使用 D:\提库PWA-最新完整体验版\；若已存在则不得覆盖，改用新的空目录并记录。
4. 先检查桌面现有快捷方式的 .lnk 目标、参数、工作目录、图标和实际网址/端口。不要新建入口；只有新版本验收成功后，才修改原快捷方式目标，并先保存原设置供回退。
5. 体验版端口通常为 5277/5288，但必须以本机实际情况为准。不得按端口批量结束进程；只有确认 PID 属于旧体验版且确需释放同一网址端口，才允许结束该确切 PID，并记录 PID、路径、命令行及原因。
6. 尽量保持原体验网址/端口不变，以保留浏览器已安装 PWA、IndexedDB 和本地数据。不得清缓存、注销 Service Worker、清空浏览器数据或擅自换端口。
7. 复用任何本机数据目录前，必须确认归属、格式和版本兼容性并制作可验证备份；不能确认时停止切换，不得自行迁移、覆盖或删除数据。
8. 所有测试使用合成数据；不上传真实题目、私人文件或密钥。
9. 不部署、不发布、不推送 main，不运行会按固定端口清理进程的脚本。

## 执行步骤
### A. 获取完整产品
在独立临时目录克隆仓库并检出 integration/product-release-2026-12。确认 HEAD 包含上述提交，且 build-info.js 的 build ID 与 sw.js 的 VERSION 匹配。确认取得的是完整产品源代码（全部页面、模块、服务端和既有功能），不是局部演示或仅 dist。记录 Windows、Node、Edge 版本和 SHA。

### B. 完成独立验收后再切换
在临时克隆运行并记录每条退出码：
- node tools/lint.mjs
- node tools/test-source-mapping.mjs
- node tools/test-sw-version.mjs
- node tools/test-pdf-bytes.mjs
- node tools/test-security-baseline.mjs
- node tools/test-proof-unified-crop.mjs
- node tools/test-local-acceptance.mjs
- node tools/build-dist.mjs --no-bump
- node tools/check.mjs --layer=cloud
- powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/vendor-docx-preview.ps1
- node tools/local-acceptance/browser-runner.mjs

失败必须记录原文，不能跳过、伪造通过或改测试。GitHub Actions 曾出现无 runner steps 的失败，不能记为通过；必须实际执行本机检查。用随机临时端口、临时数据目录和合成样本验收完整产品启动、主要页面、导入校对、PDF/图片/DOCX 双栏原件、离线预览、刷新重开、原件只读。只清理本任务自己启动的进程。

### C. 准备并接入
在新空目录准备完整集成分支源代码；先用临时端口和合成数据启动验证。检查旧体验版、新目录和数据目录的归属。旧体验版目录前后指纹必须一致。真实体验数据只有在已备份且兼容性确认后才可复用；不确定则停止，不得强行切换。
验收成功后，只修改用户现有快捷方式，使其启动新体验目录，保持原快捷方式名称、图标、体验网址/端口及浏览器数据。若必须释放端口，只能停止确认归属旧体验版的确切 PID；绝不碰正式服务。通过原快捷方式启动后，核实页面、构建号 202612252223-280、SW 版本及核心功能。确认 sw.js 和 version.json 能提供新版本，按页面“立即更新”提示完成升级；不得清缓存或清空 IndexedDB。任何失败都恢复原快捷方式设置并停止切换。

## 最终只交一个文件
在桌面生成自包含报告：提库PWA-完整最新版接入验收报告.html。包含实际 SHA/build/SW 版本、各检查退出码、功能验收、旧体验目录指纹、正式目录和端口前后核验、原快捷方式修改前后设置、新目录路径和网址、数据备份/兼容性核验、错误和未验证项，并嵌入一张启动截图。不得包含题目正文、私人数据或密钥。只交这个 HTML 文件，不得声称未完成步骤已成功。
