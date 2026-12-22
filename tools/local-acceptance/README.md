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

## 尚未实现

本阶段**不是**浏览器 E2E 测试，也不会声称真实样本已验收。下一阶段需先把实际 manifest 字段映射核对准确，再实现隔离浏览器工作流、测试账户/临时数据目录、导入与审批断言及离线恢复。不得把真实样本、答案真值或敏感内容上传 GitHub。
