# 合同：`class` 班级（技术版）

> 人话版：`04-class-人话版.md`。这份给 AI。

## 1. 职责

花名册 + 班门口令：谁在哪个班、怎么进来、转班怎么记。

## 2. 谁能调它

`teacher`（自己的班）、`admin`（全部）、`student`（**只读自己的班**）、`practice`/`board`/`assignment`（读名单）。

## 3. 接口

| 函数 | 参数 | 返回 | 说明 |
|---|---|---|---|
| `list(q)` | `{teacherId?, grade?}` | `{rows}` | 老师默认只看自己的 |
| `create({name, grade})` | — | `{id, joinCode}` | 自动生成 6 位口令（去易混字符 `0O1lI`） |
| `addMembers(cid, [{name, studentNo}])` | 数组 | `{added, skipped}` | **按学号去重**；重名不拦 |
| `removeMember(cid, sid)` | — | `{ok}` | 不删作答 |
| `rotateCode(cid)` | — | `{joinCode}` | 换口令（口令泄露时用） |
| `resolveByCode(code)` | 6 位 | `{classId, name, members[]}` | **只返回名单，不返回成绩** |
| `transferStudent(sid, fromCid, toCid)` | — | `{ok}` | 历史作答保留 `classId` 原值 |
| `members(cid)` | — | `{rows}` | 含 `name`、`studentNo` 快照 |

## 4. 数据

`class = { id, v, name, grade, teacherIds[], joinCode, members[{studentId,name,studentNo}], archivedAt? }`

**`members` 里冗余存 `name`**：学生改名/转班后，历史记录仍能显示"当时那个名字"。

## 5. 不许做什么

| 不许 | 为什么 |
|---|---|
| 不存成绩、判分结果 | 那是 `practice` 的事 |
| 不做权限判定 | 口令对不对由它判，**能不能看什么**由 `auth.can` 判 |
| 不删历史作答 | 转班/毕业都要留痕 |
| 不让学生看到别班 | `resolveByCode` 只回自己那个班 |
| 不给口令做"永久有效"假设 | 支持轮换 |

## 6. 验收

| # | 场景 | 期望 |
|---|---|---|
| 1 | 错口令 | `E_AUTH`，不泄露"该班是否存在" |
| 2 | 两个同名张三 | 名单用 `studentNo` 区分，都能登录 |
| 3 | 转班后查老班 | 老班记录还在，`attempt.classId` 仍是老班 |
| 4 | `resolveByCode` | 返回名单但**无成绩字段** |
| 5 | 解散班级 | `archivedAt` 有值；历史作答仍可按人查 |
| 6 | 同一学生两个班 | 允许（数学班 + 英语班），`classIds` 是数组 |
