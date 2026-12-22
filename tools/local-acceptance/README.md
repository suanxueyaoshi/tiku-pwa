# 本机样本库验收执行器（第一阶段）

本目录提供**本机预检**，为后续浏览器端到端执行建立安全入口。

## 当前能力

- 从用户指定的样本库根目录读取 manifest。
- 支持 manifest 中的 `samples`、`items`、`files` 或 `records` 数组。
- 支持样本路径字段 `path`、`file`、`relative_path`、`relativePath`、`filename`。
- 支持 SHA-256 字段 `sha256`、`sha256sum`、`hash`。
- 拒绝绝对路径、目录穿越和逃逸到样本库外的符号链接。
- 只计算哈希，不解析、不输出样本正文。
- 报告仅包含样本 ID、状态和固定原因码。

## 运行

```powershell
node tools/local-acceptance/runner.mjs --root="D:\提库PWA-标准测试样本库"
```

可选参数：`--manifest=`、`--report-dir=`、`--help`。

默认仅执行 dry-run 预检。不会启动浏览器、访问网络、导入文件或修改 PWA 数据。

## 状态

- `ready`：文件存在且 SHA-256 一致。
- `mismatch`：哈希不一致。
- `missing`：文件缺失或不可读。
- `unverified`：manifest 未提供 SHA-256；不会猜测通过。
- `invalid`：路径或哈希格式不安全/无效。

## 隔离浏览器验收（合成数据）

Windows + Microsoft Edge 环境可运行：

```powershell
node tools/local-acceptance/browser-runner.mjs
```

该流程会启动临时静态服务和全新的 Edge 用户目录，自动创建仅存在于临时浏览器 IndexedDB 的测试账号，并通过真实「录题 → 粘贴切题 → 待校对」界面生成一条合成草稿，再刷新页面检查草稿是否保留。结束后会关闭浏览器/服务并删除临时目录。

- 不读取 D 盘样本库，不上传文件，不调用 OCR/AI。
- 不连接真实题库，不复用日常 Edge 用户目录。
- 这是第一条真实浏览器交互验收链，不等于 DOCX/XLSX/图片文件导入、图片歧义审批或离线断网验收已经完成。

## 尚未实现

实际 manifest 字段映射仍需与用户本机完整文件核对；后续还需增加合成 DOCX/XLSX/图片文件导入、歧义图人工审批、断链图片提示、保存重开和离线恢复断言。不得把真实样本、答案真值或敏感内容上传 GitHub。
