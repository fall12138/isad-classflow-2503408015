"use strict";
/* 运行演示：用本地 mock GitHub 完整走一遍「脱敏 → 生成四类文件 → 提交 → 幂等跳过」，
   输出可直接贴入 D5 的“运行输出”。全程不访问网络、不写入任何线上仓库。 */
const { memoryStorage } = require("./helpers");
const archive = require("../classflow-archive.js")._create({
  crypto: globalThis.crypto,
  TextEncoder, TextDecoder,
  localStorage: memoryStorage(),
  sessionStorage: memoryStorage()
});
const { createGitHubMock } = require("../classflow-mock.js");

(async function(){
  const mock = createGitHubMock({owner: "demo-owner", repo: "isad-classflow-2503408015", token: "mock-token"});
  archive.config.fetchImpl = mock.fetch;
  archive.config.retryDelays = [0, 0, 0];
  archive.configureTarget("demo-owner", "isad-classflow-2503408015", "main");
  archive.ensureSalt();

  const session = {
    room: "ISAD",
    date: "2026-12-16",
    generatedAt: "2026-12-16T10:15:03Z",
    attendance: [
      {"序号": 1, "学号": "2503408011", "姓名": "张三", "专业": "信息资源管理", "状态": "正常", "备注": ""},
      {"序号": 2, "学号": "2503408012", "姓名": "欧阳娜娜", "专业": "图书馆学", "状态": "请假", "备注": "事假"},
      {"序号": 3, "学号": "2503408003", "姓名": "李四", "专业": "档案学", "状态": "迟到", "备注": ""}
    ],
    danmaku: [
      {id: 11, room: "ISAD", nickname: "小林", content: "老师这道题选 B 吗？", visible: true, created_at: "2026-12-16T10:01:00Z"},
      {id: 12, room: "ISAD", nickname: "阿明", content: "实验三的模板在哪？", visible: false, created_at: "2026-12-16T10:02:00Z"}
    ],
    questions: [
      {id: 7, room: "ISAD", stem: "需求分析阶段的核心产出是什么？", options: '["需求规格说明书","项目计划","测试报告","用户手册"]',
        answer_index: 0, explanation: "不应入仓的答案列", published: true, created_at: "2026-12-16T10:00:00Z"}
    ],
    answers: [
      {id: 901, question_id: 7, pseudo_id: "stu_7c1a9e81", display_name: "小林", choice: 1, created_at: "2026-12-16T10:08:41Z"},
      {id: 902, question_id: 7, pseudo_id: "stu_7c1a9e81", display_name: "小林", choice: 2, created_at: "2026-12-16T10:09:10Z"},
      {id: 903, question_id: 7, pseudo_id: "stu_12ab34cd", display_name: "小王", choice: 1, created_at: "2026-12-16T10:09:20Z"},
      {id: 904, question_id: 7, pseudo_id: "stu_12ab34cd", display_name: "小张", choice: 3, created_at: "2026-12-16T10:09:30Z"}
    ]
  };

  console.log("=== ClassFlow Archive 本地 mock 演示（不访问网络、不写线上仓库）===");
  console.log("写入目标：demo-owner/isad-classflow-2503408015 @ main");
  console.log("白名单校验：" + JSON.stringify(archive.validateTarget("demo-owner", "isad-classflow-2503408015")));
  console.log("生产仓库校验（应拒绝）：" + JSON.stringify(archive.validateTarget("DSDH-ar", "isad-classflow-2503408015")));

  const files = await archive.buildSessionFiles(session);
  console.log("\n--- 生成的入仓文件（" + files.length + " 个）---");
  files.forEach(f => console.log(f.path + "  (" + Buffer.byteLength(f.text, "utf8") + " bytes)"));
  const chk = archive.selfCheck(files);
  console.log("脱敏自检：" + JSON.stringify({ok: chk.ok, hits: chk.hits}));

  console.log("\n--- attendance.json 全文 ---");
  console.log(files[0].text);
  console.log("--- questions.json 全文（不含 answer_index / explanation）---");
  console.log(files[2].text);
  console.log("--- answers.json 全文（含 flag 标记）---");
  console.log(files[3].text);
  console.log("--- stats.csv 全文 ---");
  console.log(files[4].text.replace(/\n$/, ""));

  const res = await archive.commitSession(session, "mock-token");
  console.log("\n--- 首次提交结果 ---");
  console.log(JSON.stringify(res));
  console.log("mock 请求记录：");
  mock.requests.forEach((q, i) => console.log("  " + String(i + 1).padStart(2, "0") + " " + q.method + " " + q.path + " -> " + q.status));
  console.log("commit 记录：");
  mock.commits.forEach(c => console.log("  " + c.message + "  => " + c.path));

  mock.resetLog();
  const again = await archive.commitSession(session, "mock-token");
  console.log("\n--- 再次提交（幂等，仅 GET 比对，无 PUT）---");
  console.log(JSON.stringify(again));
  mock.requests.forEach((q, i) => console.log("  " + String(i + 1).padStart(2, "0") + " " + q.method + " " + q.path + " -> " + q.status));

  const audit = archive.getAuditLog(3);
  console.log("\n--- 最近 2 条审计记录 ---");
  audit.slice(0, 2).forEach(a => console.log("  " + JSON.stringify(a)));
})().catch(e => { console.error(e); process.exit(1); });
