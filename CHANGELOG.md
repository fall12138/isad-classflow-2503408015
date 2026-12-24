# CHANGELOG

> 项目：ClassFlow 课堂过程数据入仓与互动同步可靠性改进（`isad-classflow-2503408015`）
> 维护人：江翊宁（学号 2503408015）　记录起始：2026-12-16
> 对应阶段：Week 15 阶段五（`05-实施成果/`）；构成说明：Keep a Changelog 风格 + 每次改动的验证命令与结果

---

## [Unreleased] 2026-12-16 · 阶段五实施（A2 + A5 + B + C）

### 1. 改动文件一览

| 文件 | 改动性质 | 改动原因（对应需求 / 痛点） |
| --- | --- | --- |
| `05-实施成果/classflow-cloud.js` | 改造 | `poll(task, ms, opts)` 增加连续失败计数、降级回调与停止轮询（FR-08、P2）；`submitAnswer` 增加可选第 3 参数 `pseudoId`、`fetchAnswers` 追加读取 `pseudo_id` 并在列缺失时回退旧查询（FR-12、D4 §5.2） |
| `05-实施成果/classflow.js` | 改造 | 同步控制器重写：游标持久化 + `seenIds` 去重 + 可见性补拉 + 失败降级状态条 + 关闭面板停止轮询（FR-07–FR-11、P2）；统计改为有效作答口径、空状态与 CSV 导出、异常标记（FR-12/13、P4/P5）；新增「归档本场次 / 待提交 / 归档审计」入口与归档模块按需加载（FR-01、FR-06、FR-14）；写入目标由写死生产仓库改为可配置且只允许白名单自建仓库（FR-04、P1）；`openDb()` 升级到 v2 与归档队列共用 `isad-classflow` 数据库 |
| `05-实施成果/classflow-archive.js` | **新增** | MOD-06 入仓构建（四类 JSON + `stats.csv`、信封、幂等、409 重试 3 次、失败入队）；MOD-07 脱敏（带盐 HMAC 伪 ID、姓名遮蔽、自检）；MOD-08 白名单 fail-closed；MOD-09 审计日志与队列补交 |
| `05-实施成果/classflow-mock.js` | **新增** | MOD-10 本地 mock 验证层：内存版 GitHub Contents API + 断网 / 409 / 401 故障注入，供自动化测试与演示，避免触碰线上生产数据 |
| `05-实施成果/tests/*.js` | **新增** | 4 个测试文件（31 条断言用例）+ 辅助桩 + 演示脚本，用于实测可运行并留存运行输出 |
| `05-实施成果/关键实现说明.md` | **新增** | 任务 A/B/C 逐条对照、接口落地补充、本地验证方法、已知限制 |
| `05-实施成果/data/README.md` | **新增** | 入仓目录、字段口径、flag 规则、独立复算方法与隐私约定模板（应复制到仓库 `data/README.md`） |
| `05-实施成果/sql/schema_delta.sql` | **新增** | D4 §1.2 新表/增量列 DDL 与 RLS 留档（只设计，不执行线上 DDL） |
| `05-实施成果/运行输出/*.txt` | **新增** | 实际运行输出：`node-check.txt`、`test-run.txt`、`archive-demo.txt` |
| `03-总体设计.md`、`04-详细设计.md` | 小幅修订 | 仅同步三处接口返回类型（`desensitize`/`buildSessionFiles` 为 Promise、`commitSession` 增加 `queued/pending`）与新增辅助接口说明，不改变设计边界 |

> 上线/部署时需把 `05-实施成果/` 下 4 个 `.js` 复制到仓库根目录（与 `html教材/` 同级）；`tests/`、`运行输出/` 仅作证据无需部署。

### 2. 语义化提交拆分（建议按序执行）

```text
feat(sync): 轮询支持失败计数与连续 3 次降级停止
fix(live): 关闭互动面板停止轮询并移除可见性监听，避免定时器叠加
feat(sync): 同步游标持久化与已见 ID 去重，重进课堂不重放
feat(stats): 有效作答口径统计、异常标记与 CSV 导出
feat(archive): 新增课堂过程数据脱敏入仓模块（四类文件 + 自检 + 审计）
feat(github): 写入目标改为白名单可配置，默认只允许自建仓库
test(archive): 本地 GitHub mock 与自动化验证脚本
docs(changelog): 记录改动原因、验证命令与结果
```

> 当前工作区未初始化 Git 仓库，以上尚未实际 commit；整理仓库时按此拆分，保证每次提交单一职责、`git log` 可按场次与功能追溯。

### 3. 验证命令与结果

环境：Windows 11 + Node.js v22.23.4；所有网络交互均指向 `classflow-mock.js` 的内存 mock，**未访问任何线上生产数据**。

| 命令 | 结果 |
| --- | --- |
| `node --check classflow.js` | 通过（exit 0） |
| `node --check classflow-cloud.js` | 通过（exit 0） |
| `node --check classflow-archive.js` | 通过（exit 0） |
| `node --check classflow-mock.js` | 通过（exit 0） |
| `node tests/run-all.js` | 4 个测试文件、31 条用例全部 PASS（exit 0） |
| `node tests/demo-archive.js` | 本地 mock 演示通过：首次提交 5 文件 / 10 次请求 / 5 个 commit；重复提交 5 个全部 skipped、仅 5 次 GET（exit 0） |

实际输出已保存：`05-实施成果/运行输出/node-check.txt`、`test-run.txt`、`archive-demo.txt`。

关键实测数值：

- 500 条弹幕 + 4 条考勤的场次构建耗时 **1–2 ms**（NFR-06 阈值 ≤500 ms）；
- 首次提交单场次 **10 次** GitHub API 请求（NFR-02 阈值 ≤20 次），幂等重复提交 **5 次 GET、0 次 PUT**；
- 连续 3 次 `poll` 失败后停止调用（实测停止后再等待无新增调用），成功一次即清零失败计数；
- 409 冲突按 `重试 3 次` 退避后成功；连续 4 次 PUT 均 409 时当前及剩余文件入队（实测 1 项入队）；断网时 5 项全部入队、恢复后补交 5 项且队列清空；
- 写入目标为课程/生产仓库（`DSDH-ar`、`DSDH-Python`、`ISAD` 等）时拒绝，请求数 = 0，并写入审计；
- 入仓文件出现明文学号（8–12 位连续数字）时在发请求前阻断（`SELFCHECK_FAILED`，网络请求数 = 0）；
- `exportCsv(rows)` 与入仓 `stats.csv` 对同一数据集输出逐字节一致。

### 4. 过程化课堂数据如何纳入仓库管理（任务 C 摘要）

| 项 | 规定 |
| --- | --- |
| 路径 | `data/<课堂号>/<YYYY-MM-DD>/{attendance.json,danmaku.json,questions.json,answers.json,stats.csv}` |
| 字段与格式 | 公共信封 `schema_version=1.0` / `kind` / `room` / `session_date` / `generated_at` / `source` / `desensitized=true` / `records`；UTF-8 无 BOM、LF、2 空格缩进、末尾换行；详见 `05-实施成果/data/README.md` 与 `04-详细设计.md` §1.3 |
| 提交频率 | 教师点击「归档本场次」时按场次批量提交（5 文件/场次）；不逐条实时写；单场次 ≤10 次请求，含重试 ≤20 次 |
| 提交说明 | `data: archive <room>/<date>` |
| 幂等与恢复 | 内容一致（忽略 `generated_at`）跳过不产生空提交；409 重取 SHA 重试 ≤3 次；网络失败入本地队列（IndexedDB `isad-classflow.queue`，回退 `localStorage`），恢复或「立即补交」时 `flushQueue()` |
| 隐私处理 | 学号→带盐 HMAC 伪 ID；姓名→首字+`*`；答卷伪 ID 学生端匿名生成且与学号伪 ID 不互通；盐仅存本机不入仓；入仓前自检 8–12 位连续数字与令牌前缀；答案列不入仓 |

### 5. 已知限制（转入 D6 / D7）

- 界面交互尚未在真实浏览器手工走查，须在 Week 16 现场演示补齐（D5 以运行输出为证据，未伪造截图）。
- 既有基线 `classflow-cloud.js:17` 的公开演示口令常量保留（A3 未选，D1 W2），NFR-08 中「明文教师口令 0 处」本期未完全满足，记入 D6 缺陷报告。
- 正确率因 `answer_index` 列级权限未打通而不实施（D1 P5 / C-04）。
- 详见 `05-实施成果/关键实现说明.md` 第 7 节。
