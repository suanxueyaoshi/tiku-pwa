# 本机样本库验收执行器

这个目录分成两层：安全预检，以及隔离浏览器验收。真实样本始终留在用户电脑上。

## 1. 样本库安全预检

先用 schema-only 模式确认真实 manifest 结构（只输出字段名和汇总数，不输出样本 ID、路径、哈希值或正文）：

~~~powershell
node tools/local-acceptance/runner.mjs --root="D:\提库PWA-标准测试样本库" --inspect-schema
~~~

确认字段结构后，再执行文件存在性和 SHA-256 预检：

~~~powershell
node tools/local-acceptance/runner.mjs --root="D:\提库PWA-标准测试样本库"
~~~

可选参数：--manifest=、--report-dir=、--help。

- 读取 manifest 中的样本元数据。
- 支持常见样本数组、ID、相对路径和 SHA-256 字段别名。
- 拒绝绝对路径、目录穿越、越界符号链接、重复样本 ID。
- 只检查文件存在性并计算 SHA-256；不解析、不输出样本正文。
- 报告只包含样本 ID、状态和固定原因码，默认写到系统临时目录。
- ready 才表示路径和 SHA-256 都核对通过；缺哈希为 unverified，不能算通过。

当前尚未取得用户本机 manifest 的完整实际结构，因此不能把字段兼容性说成已对86个真实样本完成验证。

## 2. 隔离浏览器验收（合成数据）

环境：Windows、Microsoft Edge、Node.js 22 或更新版本。

~~~powershell
node tools/local-acceptance/browser-runner.mjs
~~~

也可通过测试入口运行：

~~~powershell
node tools/test-local-acceptance-browser.mjs
~~~

执行器会在系统临时目录生成一个新的 Edge 用户目录和两份最小合成 Office 文件，然后启动只监听 127.0.0.1 的临时 PWA 静态服务。验收覆盖：

1. 创建一次性测试账号，账号只存在于临时浏览器 IndexedDB。
2. 通过真实文件选择入口导入合成 DOCX，检查本机解析并生成带原件引用的待校对草稿。
3. 打开真实 Excel 导入对话框，导入合成 XLSX，检查工作表解析、列识别和待校对草稿。
4. 向真实草稿构建流程传入合成的“图形归属不唯一”版面证据，检查候选题号、歧义原因能进入草稿。
5. 点击校对页“确认并下一题”，验证系统弹出图形归属风险提示；取消后草稿仍留在待校对队列，不会自动入库。
6. 刷新浏览器，验证 DOCX、XLSX 和歧义图片相关草稿仍保存在 IndexedDB。
7. 等待 Service Worker 接管并完成一次在线缓存刷新，再模拟断网重载，验证 PWA 页面可恢复且草稿仍在。

执行结束会关闭 Edge、临时服务并删除临时目录。

### 安全边界与测试边界

- 不读取 D:\提库PWA-标准测试样本库。
- 不上传任何文件，不调用 OCR、AI 或云端识别，不使用真实试卷和答案。
- DOCX / XLSX 使用运行时生成的合成文件，不把 Office 文件样本提交到仓库。
- 图片歧义测试通过合成版面归属元数据验证“未归属 → 草稿风险标记 → 人工二次确认”链路；它不冒充真实图片 OCR 准确率测试。
- 浏览器使用全新临时 Edge profile，不碰日常浏览器数据。
- 临时 HTTP 服务只绑定 127.0.0.1，不开放公网入口。
- 只有测试输出显示 offlineReloadVerified: true 才算离线恢复检查通过。

## 3. 目前仍未完成的工作

- 用真实合成图片文件跑完整 OCR/图像识别链路；这需要明确的本机 OCR 测试替身，不能调用真实付费识别。
- 对 DOCX 断链图片、XLSX 边界数据和更复杂版面增加更多合成场景。
- 把执行器接入用户本机86个样本库：先确认完整 manifest schema，再在本机逐项执行并只回传脱敏结果。
- 建立从本机失败报告到 OpenHands 自动修复、再回到本机复测的调度通道。当前 ChatGPT 还不能直接唤醒用户电脑上的进程。

真实试卷、OCR 缓存、答案真值、个人数据、密钥和本机配置不得上传 GitHub 或第三方云端。


## 3. 私有 GitHub 分支上的真实样本解析验收

用户已明确授权将本机样本库放入私有仓库专用分支 `test/local-sample-corpus`。该分支包含 86 份样本及脱敏 manifest。工作流 `.github/workflows/local-sample-acceptance.yml` 在相关文件更新时运行真实解析器，并生成脱敏逐样本报告。

- DOCX / PDF / DOC / Markdown / TXT / XLSX / CSV / TSV / JSON：调用项目现有本地解析模块或切题逻辑。
- 图片与无文字层 PDF：标记 `BLOCKED_NEEDS_OCR`，本轮不调用云端 OCR，不将其误记为通过。
- 不支持格式及隔离数据包：按 manifest 的支持范围分类。
- 每份样本先核对 SHA-256；报告只记录样本 ID、格式、状态、题数和解析统计，不写出正文、答案、图片内容或文件路径。
- S59 额外走真实 `createDrafts → proof queue → evaluateApproval` 链路，检查歧义图未归属、两个候选题均触发 `IMAGE_CONFLICT` 人工确认。
- 报告通过 GitHub Actions Artifact 提供，不回写样本目录，不修改 main。

本工作流是代码解析/导入逻辑的真实文件验收，不等同于人工逐题校对正确率，也不等同于图片 OCR 准确率验收。
