# 上线部署（最小版）

## 前提

```
Ubuntu 22.04/24.04
Node.js 22
Caddy
域名解析到服务器
```

PWA 必须部署在域名根目录 `/`，不能放 `/tiku/`。

## 两种构建产物（同一份源码）

```bash
npm run build        # → dist/       线上版：云同步、班级/作业/学情、云端 AI 全都在
npm run build:lite   # → dist-lite/  单机离线版：打开即用、不登录、不联网
```

单机版会裁掉登录页、云同步、账号/点数、班级/作业/学情、云端 AI 配置等屏幕（连深链也进不去），
只保留题库、录题、校对、组卷、讲义、数据包导入；启动时用内置「本机老师」身份，不弹登录。
两个产物共用同一个版本号（`build:lite` 不自增版本，只改产物里 `src/edition.js` 的一行常量）。

**单机版怎么发给用户**：把 `dist-lite/` 整个目录交给对方即可（静态托管、U 盘、或者压成 zip），
不需要服务器、不需要 Key、不需要域名。老师打开后从「设置 → 导入题目 / 讲义数据包」拿到内容。
线上版仍需按下面的步骤部署 `dist/` + `server/`。

## 用户侧零配置（重要）

老师打开线上版后，**只需要「粘贴一把自己的 API Key」**：模式、接口地址、
模型名、协议全部自动识别配好，不用懂厂商和模型名。费用走老师自己的账号，
**平台不代付、只记账**（token / 金额记在 `server/data/ai-usage.jsonl`，不记 prompt、图片、Key）。
没贴 Key 时 AI 功能明确报错，不会偷偷花平台的钱。

部署者**不需要**在 `/etc/tiku.env` 里填 `AI_API_KEY`——默认 BYOK，平台不代付。
只需确保 `server/` 与 `dist/` 一起部署、域名和 CORS 配好即可。
本地开发调试才需要 `start-app.cmd` / `AI_LOCAL_OPEN=1`（免登录），这些都不属于用户操作。

## 上线前先跑预检

```bash
npm run deploy:preflight
```

自动做：Node 版本校验 → 构建 dist/ → dist 产物与版本一致性 → 后端语法 → **真实启动后端探活 `/health`**，
最后打印「运维还需要你提供什么」。代码侧全绿再上服务器。

## 目录

```bash
sudo useradd -r -m -d /opt/tiku-pwa tiku
sudo mkdir -p /opt/tiku-pwa
sudo chown -R tiku:tiku /opt/tiku-pwa
```

把 `dist/`、`server/`、`package.json` 等放到 `/opt/tiku-pwa`。

## 环境变量

```bash
sudo cp deploy/tiku.env.example /etc/tiku.env
sudo nano /etc/tiku.env          # 改域名；需要 AI 拆题/公式 OCR 再填 key
sudo chmod 600 /etc/tiku.env
```

模板见 `deploy/tiku.env.example`（含全部可选项与注释）。等价的最小内容：

```bash
PORT=8787
NODE_ENV=production
STORE=sqlite
STATE_FILE=/opt/tiku-pwa/server/data/state.json
DATA_DIR=/opt/tiku-pwa/server/data
CORS_ORIGIN=https://tiku.example.com
```

## AI Key 加密 KEK（生产必填）

`NODE_ENV=production` 时还必须设置 `AI_SETUP_KEK`，否则后端拒绝启动：

```bash
openssl rand -base64 32
# 把输出填到 /etc/tiku.env 的 AI_SETUP_KEK=
sudo chmod 600 /etc/tiku.env
sudo systemctl restart tiku
```

- KEK 只放 `/etc/tiku.env`，不要放 `server/data`，不要进安装包/镜像；
- KEK 丢失 = 所有用户 AI Key 解不开，只能让用户重新填，请备份到密码管理器/离线介质；
- 旧 `ai-setup.json` 明文会在启动时自动迁移成密文，用户不用重填；
- 本地开发不设 `NODE_ENV` 时，会在 `DATA_DIR` 生成 `.ai-kek` 作为开发兜底；生产不要依赖它。

## 老师注册邀请码

生产环境默认只允许**第一个老师**完成初始化，之后 `/api/teacher/register` 关闭。  
需要继续加老师时，设置邀请码：

```bash
# /etc/tiku.env
TEACHER_INVITE_CODE=换成一串随机值
sudo systemctl restart tiku
```

注册页会多一个「邀请码」输入框；填错返回 `invalid_invite`，未设置且已有老师返回 `registration_closed`。

## 服务端管理员与整库备份

整库备份/恢复现在只允许服务端 `admin`，老师只能备份自己的本地数据。

首次创建管理员：

```bash
# /etc/tiku.env
ADMIN_BOOTSTRAP_CODE=换成一串随机值
sudo systemctl restart tiku
```

然后在「云同步」页展开「首次初始化服务端管理员」，填姓名/账号/密码/引导码。创建成功后：
- 该接口自动关闭；
- admin 登录后能看到「立即备份 / 恢复最近备份」；
- teacher 只看到“整库备份仅管理员可用”。

`NODE_ENV=production` 时后端会强制校验 `CORS_ORIGIN`：漏配则拒绝启动，不会退回通配 `*`。
本机开发不设 `NODE_ENV` 时，默认只放行 `http://127.0.0.1:5177` 与 `http://localhost:5177`；
需要其它来源用 `CORS_ORIGIN=http://a.example,http://b.example`（逗号分隔），调试要通配必须显式写 `CORS_ORIGIN=*`。

## 后端服务

```bash
sudo cp deploy/tiku.service /etc/systemd/system/tiku.service
sudo systemctl daemon-reload
sudo systemctl enable --now tiku
sudo systemctl status tiku
```

## Caddy HTTPS

```bash
sudo cp deploy/Caddyfile.example /etc/caddy/Caddyfile
# 改域名
sudo systemctl reload caddy
```

## 验证

```bash
curl -I https://tiku.example.com/
curl -I https://tiku.example.com/src/main.js
curl -s https://tiku.example.com/version.json
curl -fsS https://tiku.example.com/health | grep -q '"service":"tiku-sync"' && echo health-OK
```

## 客户端配置（上线验收项）

前端会按宿主自动选择后端地址，**不需要每台设备手工填写**：

- 本地预览（`127.0.0.1` / `localhost`）→ `http://127.0.0.1:8787`
- 公网域名 → 当前站点同源 `https://tiku.example.com`，由 Caddy 的 `handle /api/*` 与 `handle /health` 反代到 8787

如果某台设备以前在「设置 → 云同步」里手工填过 `http://127.0.0.1:8787`，这个值会存在浏览器
本地存储里并覆盖自动判断，需要点页面上的「用当前站点」按钮恢复。

前端探活打的是**需要鉴权**的 `/api/me`（不是免鉴权的 `/health`），所以还要确认反代没把它兜成首页：

```bash
curl -s https://tiku.example.com/api/me
# 未带 token 应返回 401 {"error":"login_required"}，返回 index.html 说明 Caddy 规则没生效
curl -s -I -H "Origin: https://evil.example.com" https://tiku.example.com/health | grep -i access-control-allow-origin
# 应只回显 https://tiku.example.com，绝不能是 *
```

## 每日备份

后端启动后每 24 小时写：

```
server/data/auto-backups/state-YYYYMMDD-HHMM.json
```

保留最近 14 份。建议再用云盘/另一块盘同步这个目录。
