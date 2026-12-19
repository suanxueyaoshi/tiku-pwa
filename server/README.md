# 提库云同步后端

## 当前进度

- [x] 服务端骨架
- [x] 本地 SQLite 持久化（正式版切 PostgreSQL）
- [x] JSON 兼容快照
- [x] 老师注册/登录
- [x] 创建班级 + 8 位班级码
- [x] 学生用班级码加入（服务端同构校验，允许带横杠粘贴）
- [x] 题目 push/pull（含 rev）
- [x] 冲突返回“本机/云端”两版
- [x] 在线人数心跳（5 分钟）
- [x] PWA 接登录/同步
- [x] PWA 文件分片上传
- [ ] 冲突弹窗页面
- [x] 文件分片上传（8MB/片，300MB 上限）
- [x] 备份 / 备份列表 / 恢复
- [x] 3 客户端联调（老师+学生A+学生B）
- [x] 3 个 Edge 浏览器配置联调（在线=3）
- [x] CORS（PWA 5177 → API 8787）

## 本地 Edge 按钮流程

```bash
node server/test-ui-flow-edge.mjs
```

覆盖：

```
保存服务器 → 注册老师 → 建班 → 保存名单 → 退出 → 学生用口令+姓名+学号加入
```

## 本地 Edge 3 配置 E2E

```bash
node server/test-e2e-edge.mjs
```

会启动 8804 测试后端，用 3 个独立 Edge 配置跑：

```
push → update → conflict
```

实测：

```json
{"ok":true,"push":1,"update":1,"conflict":true}
```

## 3 浏览器联调

`server/browser-test.html` 会被 PWA 静态服务托管：

```
http://127.0.0.1:5177/server/browser-test.html?role=teacher&u=...&p=...
http://127.0.0.1:5177/server/browser-test.html?role=student&code=...&name=...
```

用 3 个 Edge `--user-data-dir` 独立配置打开，实测：

```
client0 OK  { role: teacher, action: push, accepted:[rev=1] }
client1 OK  { role: student, action: update, rev:1, accepted:[rev=2] }
client2 OK  { role: student, action: conflict, rev:1, conflicts:[1] }
online=3 teacher=1 student=2
```

## 一键测试

```bash
cd server
npm run test:all
```

包含：

```
schema        8 张表
3-clients     老师+学生A+学生B，在线 3，冲突/选本机
300mb         314572800 字节
```

## PostgreSQL schema 验证（不需要云）

```bash
cd server
npm run test:schema
```

用 PGlite（PostgreSQL WASM）执行 `schema.sql`，验证 8 张表能建出来。

## 300MB 上传实测

```bash
node server/test-file-300mb.mjs
```

结果：

```
sizeMB: 300
received: 314572800
disk: 314572800
```

## 冒烟测试

```bash
node server/test-smoke.mjs
```

会启动独立端口、创建老师/班级/两个学生，验证：

```
两个学生不同账号
老师推题
两个学生都能拉取
学生A改题
学生B改同一题 → 冲突
冲突返回本机版 + 云端版
在线人数 = 3（老师 + 学生A + 学生B）
冲突后选本机 → 接受成功
```

## 启动

```bash
node server/src/app.js
```

默认：

```
http://127.0.0.1:8787
```

## 可选：PGlite（PostgreSQL WASM）运行时

```bash
STORE=pglite PGLITE_DIR=server/data/pglite node src/app.js
```

PGlite 是 PostgreSQL WASM，用来在没有云数据库时先验证 PostgreSQL 运行时。

数据文件：

```
server/data/state.db    SQLite 主存储
server/data/state.json  兼容快照
```

## 已验证

```
老师注册/登录
创建班级 → 获得 6 位口令
学生用口令加入
老师 push 题目
学生 pull 到题目
学生改同一题 → 返回 conflicts（本机版 + 云端版）
在线心跳 → total=1
1MB 分片上传 → received=1048576
备份 → 列表 1 条 → 恢复成功
```

## API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/health` | 健康检查 |
| POST | `/api/teacher/register` | 老师注册 |
| POST | `/api/teacher/login` | 老师登录 |
| POST | `/api/classes` | 创建班级 |
| GET | `/api/classes` | 我的班级 |
| POST | `/api/student/join` | 学生口令加入 |
| GET | `/api/me` | 当前用户 |
| POST | `/api/sync/push` | 推送题目变更 |
| GET | `/api/sync/pull?cursor=` | 拉取变更 |
| POST | `/api/files/init` | 申请上传 |
| PUT | `/api/files/:id/chunk?offset=` | 上传分片 |
| POST | `/api/files/:id/complete` | 完成上传 |
| GET | `/api/files/:id` | 下载 |
| POST | `/api/backup` | 创建备份 |
| GET | `/api/backups` | 备份列表 |
| POST | `/api/restore/:id` | 恢复备份 |
| POST | `/api/presence` | 心跳 |
| GET | `/api/presence` | 在线人数 |

## 正式数据库

```bash
psql "$DATABASE_URL" -f server/schema.sql
```

当前服务默认用 JSON 存储，方便先联调；PostgreSQL 适配在下一阶段。
