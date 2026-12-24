# data/ 课堂过程数据入仓规范

> 本目录由 `classflow-archive.js` 在教师点击「归档本场次」时按场次生成；请勿手工改写已归档文件（`git log` 即审计时间线）。
> 字段与规则同 `04-详细设计.md` §1.3，规则变更须递增 `schema_version`。

## 1. 目录结构

```text
data/<课堂号>/<YYYY-MM-DD>/
├── attendance.json   # 考勤（必选，空场次也生成）
├── danmaku.json      # 弹幕（必选）
├── questions.json    # 随堂题（必选，不含答案列）
├── answers.json      # 答卷（必选，含 flag 标记）
└── stats.csv         # 派生统计（可由 answers.json 复算）
```

- 课堂号仅允许字母、数字、下划线、连字符（1–32 位）；日期为 Asia/Shanghai 的 `YYYY-MM-DD`。
- 文件编码 UTF-8（无 BOM），换行 LF，JSON 两空格缩进，键顺序固定，末尾保留换行。
- 空场次（0 弹幕 / 0 答卷）仍生成四个记录为 `[]` 的 JSON 与仅含表头的 `stats.csv`。

## 2. 公共信封

```json
{
  "schema_version": "1.0",
  "kind": "attendance | danmaku | questions | answers",
  "room": "ISAD",
  "session_date": "2026-12-16",
  "generated_at": "2026-12-16T10:15:03Z",
  "source": "classflow-archive.js",
  "desensitized": true,
  "records": []
}
```

## 3. 字段口径

**attendance.json**

| 字段 | 说明 |
| --- | --- |
| `pseudo_id` | `stu_` + 6 位十六进制；由教师端本机盐对学号做 HMAC-SHA256 截断，盐不入仓 |
| `seq` | 名单序号 |
| `name_mask` | 保留首字符、其余替换为 `*`（如「张三」→「张*」） |
| `major` | 专业（原样） |
| `status` / `status_code` | 考勤状态及英文码：正常/请假/缺勤/迟到/早退/其他 ↔ normal/leave/absent/late/early/other |
| `remark` | 教师备注（入仓前参与数字串自检） |

**danmaku.json**：`id`、`nickname`（学生自填，自述身份）、`content`、`visible`、`created_at`。

**questions.json**：`id`、`stem`、`options`（字符串数组）、`published`、`created_at`。**不包含 `answer_index` 与 `explanation`**（答案列受云端列级权限保护，任何归档路径都不读取）。

**answers.json**：`id`、`question_id`、`pseudo_id`、`display_name`、`choice`（0–3）、`choice_label`（A–D）、`created_at`、`flag`。

- `pseudo_id` 优先取云端记录值（学生端匿名生成，`stu_` + 8 位十六进制，存于学生浏览器 `localStorage` 键 `isad_classflow_pseudo_v1`，**不与学号绑定**）。
- 旧客户端记录缺少 `pseudo_id` 时，按 `HMAC-SHA256(盐, "nick:" + display_name)` 前 6 位回退派生（`stu_` + 6 位 hex），仅用于去重，不构成强身份。
- **两类伪 ID 不互通**：考勤伪 ID 由教师端学号派生；答卷伪 ID 由学生端随机生成。仓库内无法据此反推学号，代价是只能"同设备跨场次"弱关联到人。

**flags（仅标记，不自动处罚，最终由教师复核）**

| `flag` | 判定依据 | 动作 |
| --- | --- | --- |
| `null` | 正常 | — |
| `"duplicate"` | 同一 `question_id` + 同一 `pseudo_id` 出现 ≥2 条；仅最早一条（按 `created_at`，同时间按 `id`）有效，其余标 `duplicate` | 统计时只计最早一条 |
| `"suspect"` | 同一题下同一 `pseudo_id` 对应 ≥2 个不同 `display_name`，或同一 `display_name` 对应 ≥2 个不同 `pseudo_id` | 相关记录标 `suspect`，统计仍计入（避免误伤），界面提示人工复核 |

**stats.csv（派生文件，非权威数据）**

列：`question_id,option_index,option_label,count,ratio,effective_total,raw_total`

- `effective_total`：每个 `pseudo_id` 对同一题只保留最早一条后的有效作答人数（`suspect` 仍计入）；
- `count`：该选项的有效人数；`ratio`：`count / effective_total` 四位小数，无有效作答时留空；
- `raw_total`：该题原始记录数（含重复）。

## 4. 独立复算方法（判卷人 / 教师）

1. 打开某场次 `answers.json`，按 `question_id` 分组；
2. 组内按 `pseudo_id` 分组，取 `created_at` 最早（同时间取 `id` 最小）一条为有效；
3. 统计每个 `choice` 的有效条数，除以有效总人数，与 `stats.csv` 对应行比对；
4. `raw_total` 应等于该题全部记录数，`flag` 字段应可按上表规则复算。

## 5. 提交与隐私约定

- 提交频率：场次结束后由教师手动触发一次批量提交（5 个文件），提交说明 `data: archive <room>/<date>`；不逐条实时写入。
- 提交目标：仅允许白名单内的自建仓库 `isad-classflow-2503408015`；指向课程/生产仓库的写入一律拒绝并记审计。
- 脱敏自检：入仓文件不得出现 8–12 位连续数字串与令牌前缀；命中即阻断提交。
- **不可消除的残余风险**：已提交到 Git 历史的内容无法真正删除；若误提交真实学号/姓名，只能重写历史或重建仓库补救。
- 本目录文件不应包含令牌、脱敏盐（盐仅存教师本机 `localStorage` 键 `isad_classflow_salt_v1`）或明文教师口令。
