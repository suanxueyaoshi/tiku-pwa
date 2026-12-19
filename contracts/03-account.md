# 合同：`account` 账号后台（技术版）

> 人话版：`03-account-人话版.md`。这份给 AI。

## 1. 职责

管"人"：建号、停用、改角色、重置口令、配额、审计、系统设置。**不碰任何教学内容。**

## 2. 谁能调它

**只有 `admin` 会话。** 老师/学生调用一律 `E_FORBIDDEN`（不是隐藏按钮，是接口直接拒）。

## 3. 接口

| 函数 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `listUsers(q)` | `{role?, status?, keyword?}` | `{rows, total}` | 返回 `account`（明文）与 `accountMasked`（打码）；**只有 admin 能调**（D58） |
| `createUser(p)` | `{role, name, phone?, studentNo?}` | `{id, initialCode?}` | 建老师→生成登录码；建学生→由 `class` 挂班 |
| `setRole(uid, role)` | — | `{ok, auditId}` | 写审计（旧角色→新角色） |
| `disable(uid, reason)` | — | `{ok, auditId}` | 立即踢掉在线会话（调 `auth` 的失效通知） |
| `enable(uid)` | — | `{ok}` | — |
| `resetCode(uid)` | — | `{code}` | 生成一次性登录码，24 小时有效 |
| `setAiBudget(uid, amountCNY)` | 金额（元） | `{ok}` | AI 月预算；只提醒不硬停；`0` = 不限制 |
| `audit(q)` | `{from?, to?, actor?, action?, limit?}` | `{rows}` | 只读，不可改不可删 |
| `transfer(fromUid, toUid, scope)` | `scope: 'bank'\|'class'\|'all'` | `{moved, auditId}` | 离职移交，**不复制**，只改 `ownerId` |
| `settings()` / `patchSettings(p)` | — | `{...}` | `adminVisibility`、`deployMode`、`license` 默认值等 |

## 4. 数据

`user`、`audit`、`settings.quota`、`settings.system`。

审计记录字段：`{id, at, actorId, action, targetType, targetId, before, after, reason, ip?}`。
**只增不改不删**（D34）。

## 5. 不许做什么

| 不许 | 为什么 |
|---|---|
| 不改老师题目/讲义正文 | 只能 `transfer` 改归属（D34） |
| 不物理删除账号 | 历史数据里会出现空白姓名 |
| 不让老师调 `setRole` | 自升权 = 门卫失效 |
| 不把手机号交给非管理员模块 | 明文只在 admin 的这一条路径上出现 |
| 不自己去查题目表 | 移交只改 `ownerId`，内容由 `data` 处理 |

## 6. 验收

| # | 场景 | 期望 |
|---|---|---|
| 1 | 老师调 `listUsers` | `E_FORBIDDEN` |
| 2 | 停用某老师 | 审计一条；他的在线会话 5 秒内失效 |
| 3 | 改角色 | 审计记录 before/after 两个角色 |
| 4 | 移交 `scope:'bank'` | 题目 `ownerId` 变了，`id` 不变；引用它的卷子仍指向同一题 |
| 5 | `listUsers` 返回 | 手机号显示为 `138****1234` |
| 6 | AI 月预算 100 元的老师用到 101 元 | 只提醒、不拦截；`account` 只负责存预算 |
