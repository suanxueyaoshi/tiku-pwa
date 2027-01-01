# 独立 PWA 体验环境管理器

## 目的与安全边界

本工具用于在 Windows 本机准备并运行指定 GitHub 分支的完整 PWA 体验版本；默认仍使用集成分支。它不覆盖当前工作目录，不复制既有 server/data，不读取真实账号、附件、AI Key 或 KEK。

- 代码按 Git commit SHA 安装到体验目录的 releases/<sha>。
- 体验数据库、JSON 状态、附件、备份和独立 AI KEK 放在体验目录的 data/。
- active.json 只切换当前代码版本；更新失败时不会切换当前版本，也不会改写体验数据。
- 仓库为私有仓库；更新通过本机 GitHub CLI 已登录账号获取集成分支，并在切换前执行 npm ci。不会把 GitHub token 写入配置或传给服务子进程。
- 获取代码时优先使用浅克隆；若 `github.com:443` 的 Git 传输失败，则通过同一 GitHub CLI 登录态访问 `api.github.com`，先解析分支对应的完整 commit SHA，再按该不可变 SHA 下载源码归档并解压。两种方式都必须通过 `npm ci`，且不会手工伪造 release 目录。
- 只使用 SQLite，明确设置 STORE=sqlite；PGlite 不作为默认体验存储。
- 子进程只继承必要的 Windows/Node 系统环境变量，不继承宿主机 AI Key、数据库连接串或其他应用配置。
- API 与页面分别使用独立端口；端口冲突即停止，不连接或终止未知进程。
- 服务就绪检查必须匹配本次启动生成的实例 ID；停止操作也必须先核对两个服务身份。
- 默认没有任何 AI Key；体验环境不会复制正式环境的 AI 配置或密钥。

## 首次使用：不改动已有项目目录

如果现有项目目录里还没有本管理器文件，不要切换原项目分支，也不要把本 PR 的文件覆盖进去。先把管理器本身单独克隆到一个临时引导目录，再由它下载集成分支：

```powershell
gh auth status
$bootstrap = Join-Path $env:LOCALAPPDATA 'TikuPwaExperienceBootstrap'
if (Test-Path $bootstrap) { throw "引导目录已存在，为保护已有文件请勿覆盖：$bootstrap" }
gh repo clone suanxueyaoshi/tiku-pwa $bootstrap -- --depth 1 --branch feat/isolated-pwa-experience-manager-2026-12
Set-Location $bootstrap
node tools/experience-manager.mjs prepare --branch=feat/isolated-pwa-experience-manager-2026-12
node tools/experience-manager.mjs start --open
```

上述引导目录只存放启动管理器的代码；真正运行的集成版本位于独立体验目录的 releases/ 下，持久数据位于 data/ 下。它们都不在原有项目目录内。

## 本机先做合成验证（不启动 PWA、不接触现有数据）

在引导目录打开 PowerShell，先运行：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\verify-experience-manager.ps1
```

脚本只执行 Node 语法检查和合成隔离测试，使用临时测试目录；不会启动 PWA、不会读取正式数据。它会在引导目录根部生成唯一报告文件：`experience-manager-validation-report.txt`。请只回传这一个报告文件。

## Windows 使用方式

在已下载的项目代码目录中打开 PowerShell。首次使用前，本机 GitHub CLI 必须登录并有权读取该私有仓库（`gh auth status` 可检查）；未登录时先执行 `gh auth login`。然后执行（默认下载集成分支）：

```powershell
node tools/experience-manager.mjs prepare
node tools/experience-manager.mjs start --open
```

固定访问地址：http://127.0.0.1:15177/

停止体验服务：

```powershell
node tools/experience-manager.mjs stop
```

获取集成分支最新代码（默认行为）：

```powershell
node tools/experience-manager.mjs update
node tools/experience-manager.mjs stop
node tools/experience-manager.mjs start --open
```

如需验收某个 PR 的候选代码，可在准备时明确指定分支，例如 PR #71：

```powershell
node tools/experience-manager.mjs prepare --branch=feat/isolated-pwa-experience-manager-2026-12
node tools/experience-manager.mjs stop
node tools/experience-manager.mjs start --open
```

`--branch` 只影响本次下载的代码版本；默认不传参数时仍使用集成分支。准备新代码不会自动启动服务，切换前应先停止正在运行的体验服务。

如新版本体验异常，可执行 `node tools/experience-manager.mjs stop`，再执行 `node tools/experience-manager.mjs rollback`，最后重新 start。回滚只切换代码版本，不重建体验数据。

首次准备时，体验目录必须是空目录；如果目录已经存在其他文件且没有本管理器所有权标记，程序会拒绝使用，不会接管或清理。请不要把原项目目录或正式数据目录指定为体验目录。标记文件为 `.tiku-experience-manager.json`，不要手动删除或修改。

默认体验目录为 %LOCALAPPDATA%\TikuPwaExperience。可通过 --home=绝对路径 或 TIKU_EXPERIENCE_HOME 指定其他位置。该目录必须与当前项目目录完全分离。

## 当前实现边界

- prepare/update 下载并安装代码，但不自动启动服务。
- 新版本安装成功后才更新 active.json；安装中断或依赖安装失败，旧版本仍为 active。
- 已运行的旧进程不会被 update 自动关闭；应先 stop，再 start，避免代码版本与正在运行的进程不一致。
- 代码版本目录保留，尚未实现自动清理旧版本。
- 初始体验数据库只创建空状态，不预置真实教师账号或密码；后续首次登录/初始化流程应由 PWA 自身提供。
- Node 合成测试覆盖目录隔离、SQLite 初始化、重复初始化不覆盖体验数据、正式目录诱饵保护。Windows 真实浏览器流程仍需 CI/WorkBuddy 实际执行，不能把脚本存在视为通过。

GitHub CLI 版本兼容性：归档下载通过 `gh api` 的标准输出捕获二进制内容并写入本轮唯一临时归档文件，不依赖并非所有 `gh` 版本都支持的 `--output` 参数。写入前检查归档大小及 gzip 文件头；下载失败、归档无效或后续解压失败均停止安装并清理临时文件。

## Windows UTF-8 归档解压与失败清理
- Windows 下 API 源码归档优先定位并验证 Git for Windows 自带的 GNU tar，使用 `--force-local` 解压，避免系统 bsdtar 在非 UTF-8 系统区域设置下错误处理仓库中的中文文件名；找不到 GNU tar 时 fail closed，不回退到已知不兼容的系统 bsdtar。
- staging 和 archive 只允许清理位于本体验目录 `releases/` 直接子项、且符合本管理器本轮临时命名规则的路径。目录清理采用逐项检查、逐文件 unlink、逐目录 rmdir，不发起一次性递归批量删除；遇到符号链接只删除链接本身，不跟随链接。
- 合成测试覆盖超过 50 个文件的临时 staging 清理，以及拒绝清理非管理器命名目录并验证其中受保护文件仍存在。
- 这些是远端代码修复；必须在 Windows 本机重新运行四项代码测试和 prepare，确认 GNU tar 中文文件名完整解压、npm ci 成功、active 指针正确更新后，才可进入 start/Edge 验收。


## Windows GNU tar 的 gzip 子程序环境
- Git for Windows 的 GNU tar 在使用 `-z` 时还需要同目录的 `gzip.exe`。Windows PowerShell 启动的管理器进程可能只有 `Git\cmd` 在 PATH 中，因此即使正确找到 GNU tar，也可能因找不到 gzip 而无法解压。
- 归档解压现在为 GNU tar 子进程构造最小环境：只把 GNU tar 所在的 `Git\usr\bin` 目录追加到继承的系统 PATH，其余仍遵守原有环境变量白名单；不会把 GitHub token、AI Key 或其他宿主机密钥传给解压进程。
- 合成测试检查该 PATH 注入同时保留原系统 PATH，且敏感变量仍被排除。Windows 本机仍需真实复验中文归档解压和后续 prepare。

## Windows GNU tar 路径参数规范化
- Git for Windows GNU tar 在 Windows 下通过 `spawnSync` 接收路径参数时，`--force-local` 不能解决反斜杠被 GNU tar 当作转义字符的问题。归档文件路径和 `-C` staging 路径在传给 GNU tar 前统一转换为 `C:/...` 前向斜杠形式。
- 仅规范化传给 tar 的两个路径参数；Node 文件系统仍使用原生 Windows 路径。保留 `--force-local`、GNU tar 选择逻辑、gzip 子进程 PATH 白名单和逐项安全清理。
- 合成测试覆盖 Windows 反斜杠路径转换及已规范化路径保持不变。仍需 Windows 本机从全新目录复验完整中文归档解压与 prepare。

### stop 进程身份二次核验
- 停止前除核对 API/Web 健康探针的 instanceId 外，还必须核对 runtime.json 中的 PID。
- Windows 通过进程信息确认 PID 对应 Node.js、命令行包含本次 release 的预期入口脚本，并确认该 PID 正在监听 runtime.json 记录的 127.0.0.1 端口；任一项不匹配或系统查询不可用均拒绝停止。
- 非 Windows 平台通过进程命令行和 lsof 监听 PID 双重核验；缺少可用证据时 fail closed。
- API 与 Web 两个进程均完成核验后才开始终止；避免只验证一个进程就先停止另一个。
- 合成测试在 Windows 上启动独立临时 Node HTTP 服务，验证正确 PID/端口/脚本匹配，并验证错误端口或错误脚本被拒绝。


### Windows stop PID 探针插值修复（2026-12-24）
- 最新 Windows 本机复验发现，正确 PID/端口/脚本组合被拒绝：PowerShell 探针中的 PID、端口和 Base64 脚本值曾使用普通 JavaScript 双引号字符串，导致 `\u0024{...}` 未插值并被原样传给 PowerShell。
- 已改为 JavaScript 模板字符串，将三个受控数值/编码值在构造探针时明确插入；PowerShell 仍只接收 Base64 编码的预期脚本路径，且必须同时验证 node.exe、命令行脚本路径及 127.0.0.1 监听 PID。
- 修复提交：`790bcdafe3f80ccecb4da2eba8517c22ffc9aa99`。新增代码尚未获得 Windows 本机复验；必须重新运行完整合成测试，确认正确组合通过、错误端口和错误脚本拒绝后，才可继续 prepare/API 回退实测。


## 跨进程操作串行锁（2026-12-24）
- 同一体验目录的 `prepare/update`、`start`、`stop` 和 `rollback` 现在共用原子创建的目录锁 `.experience-manager.lock/`；锁在数据目录初始化、版本指针或运行记录修改之前取得，操作完成或抛错后在 `finally` 中释放。
- 锁所有者记录包含 PID、随机 UUID token、操作名称和进程启动身份。判断陈旧锁时不能只看 PID：Windows 使用系统进程创建时间，Linux 使用 `/proc/<pid>/stat` 的 starttime，其他 Unix 使用 `ps` 的启动时间；只有进程已不存在，或同 PID 的启动身份明确不同，才允许回收。
- 陈旧锁回收另有一个短时恢复门 `.experience-manager.lock.recovery/`，用于串行化多个回收者；取得恢复门后会重新读取并核对锁 token、进程存活状态和进程启动身份，再原子改名到唯一隔离名。这样较慢的回收者不会把另一个新操作刚创建的有效锁搬走。
- 隔离目录只允许删除其中唯一的 `owner.json` 并移除空目录；不对锁目录做递归删除。若进程在持有恢复门时崩溃，恢复门会保留并导致后续操作 fail closed，需人工核查；不会猜测回收。
- 如果锁目录存在但 owner.json 尚未写入、内容损坏、链接异常或无法可靠读取进程身份，程序 fail closed，不猜测、不自动删除。半初始化锁需要人工检查；这是为避免误删仍在创建锁的进程。
- 锁释放时再次核对 token、PID 和进程启动身份，且目录只能包含 owner.json；所有权变化或出现额外内容时拒绝删除。
- 当前管理器进程的启动身份在进程生命周期内只读取一次并缓存（当前进程不可能在自身仍运行时发生 PID 重用）；其他 PID 的启动身份不缓存，每次仍实时核验，避免把 PID 重用误判为活锁。
- Windows 跨进程互斥测试不再依赖固定 700ms 持锁窗口；持锁子进程通过标准输入保持存活，争锁断言完成后才由测试显式结束。争锁等待窗口延长为 3 秒，避免 PowerShell/CIM 启动开销造成测试时序误判。
- 合成测试覆盖跨进程争锁、持锁期间第二操作超时拒绝、持锁进程退出后的陈旧锁回收、同 PID 不同启动身份（PID 重用）回收，以及半初始化锁拒绝自动回收。仍需 Windows 本机实际复验；远端代码与合成测试通过前，不执行体验环境 start/stop 或发布操作。


## 防止重复启动覆盖运行记录（2026-12-24）
- 静态安全复核发现：`start` 原先只检查本次请求的端口是否空闲；如果已有体验实例正在运行，用户改用另一组端口再次启动，可能创建第二套服务并覆盖唯一的 `runtime.json`，使第一套服务失去管理记录。
- 已在启动前增加运行记录门禁：只要 `runtime.json` 已存在，就拒绝启动第二个实例；若运行记录路径是链接或非普通文件，也拒绝启动。用户必须先执行 stop 并完成进程/端口身份核验。
- 新增合成回归测试：预置已有运行记录后，使用另一组空闲端口再次 start 必须拒绝，且原运行记录逐字段保持不变。
- 代码提交：`e36a47dee63019d88179b42c94dabfb28b82e0b2`；测试提交：`fc0012d9ee27bd76fe5f01f08efe89ef34d49055`。尚未获得 Actions 或 Windows 本机实际测试证据，不能记为通过。
