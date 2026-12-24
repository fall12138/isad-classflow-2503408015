# isad-classflow-2503408015

《信息系统分析与设计》期末上机成果仓库（江翊宁，学号 2503408015）。
选题：**ClassFlow 课堂过程数据入仓与互动同步可靠性改进**（任务 A2 云端互动可靠性 + A5 课堂过程数据入仓）。

## 怎么打开

本仓库自带一份数字教材与 ClassFlow 悬浮条，可独立运行。

**在线**：仓库已启用 GitHub Pages 时，打开

```text
https://fall12138.github.io/isad-classflow-2503408015/html教材/ch01.html
```

**本地**：

```bash
git clone https://github.com/fall12138/isad-classflow-2503408015.git
cd isad-classflow-2503408015
python -m http.server 8080
```

浏览器访问 `http://localhost:8080/html教材/ch01.html`（不要用 `file://` 直接打开）。
页面右下角出现「名 / 互 / 弹 / 练 / 云」悬浮条即加载成功。

## 目录

| 路径 | 内容 |
| --- | --- |
| `html教材/` | 数字教材章节页 ch01–ch09、首页与实验页（页尾引入 ClassFlow 两个脚本） |
| `classflow.js` / `classflow-cloud.js` | 改造后的运行脚本（与 `05-实施成果/` 同名文件内容一致） |
| `classflow-archive.js` | 过程数据脱敏入仓模块（按需加载） |
| `classflow-mock.js` | 本地 mock 验证层（测试/演示用，页面不加载） |
| `data/README.md` | 入仓规范：路径、字段、信封、脱敏与复核口径 |
| `05-实施成果/` | 实施自测：`tests/`、`运行输出/`、`sql/`、`关键实现说明.md` |
| `01`–`08` 八份 Markdown | 按阶段完成的交付文档（规划 → 需求 → 总体设计 → 详细设计 → 实施 → 测试 → 部署交付 → AI 交互证明） |
| `08-AI交互过程证明/` | AI 交互逐轮原始导出、索引与 SHA-256 校验 |
| `CHANGELOG.md` | 改动原因、语义化提交拆分、验证命令与结果 |

## 验证命令

```bash
node --check classflow.js && node --check classflow-cloud.js
node --check classflow-archive.js && node --check classflow-mock.js
cd 05-实施成果 && node tests/run-all.js      # 31/31 PASS
node tests/demo-archive.js                   # 本地 mock 入仓演示
```

## 说明

- 仓库内只有构造的演示数据，不含真实学生名单、学号、脱敏盐或任何访问令牌。
- 互动功能依赖课程既有云端配置（见 `classflow-cloud.js` 顶部公开配置）；归档入仓时由教师在页面里临时填入 GitHub 用户名与有 `Contents: write` 权限的令牌，令牌不落盘、不入仓。
