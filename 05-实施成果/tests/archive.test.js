"use strict";
/* D5 实施成果自动化验证：MOD-06/07/08/09 + MOD-10 本地 mock（不触碰任何线上数据） */
const assert = require("assert");
const { memoryStorage, createRunner, sleep } = require("./helpers");
const archiveFactory = require("../classflow-archive.js")._create;
const { createGitHubMock } = require("../classflow-mock.js");

function freshRoot(){
  return {
    crypto: globalThis.crypto,
    TextEncoder, TextDecoder,
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    atob: (s) => Buffer.from(String(s), "base64").toString("binary")
  };
}
function freshEnv(opts){
  opts = opts || {};
  const root = freshRoot();
  const archive = archiveFactory(root);
  archive.config.retryDelays = [0, 0, 0];
  const mock = createGitHubMock({
    owner: opts.owner || "demo-owner",
    repo: opts.repo || "isad-classflow-2503408015",
    token: opts.token || "mock-token"
  });
  archive.config.fetchImpl = mock.fetch;
  archive.configureTarget(opts.owner || "demo-owner", opts.repo || "isad-classflow-2503408015", "main");
  return {archive, mock, root};
}
function byPath(files, suffix){
  const f = files.filter(x => x.path.endsWith(suffix))[0];
  assert.ok(f, "缺少文件：" + suffix);
  return f;
}
function parseJson(f){ return JSON.parse(f.text); }

const ROSTER = [
  {"序号": 1, "学号": "2503408011", "姓名": "张三", "专业": "信息资源管理", "状态": "正常", "备注": ""},
  {"序号": 2, "学号": "2503408012", "姓名": "欧阳娜娜", "专业": "图书馆学", "状态": "请假", "备注": "事假"},
  {"序号": 3, "学号": "25034081", "姓名": "李四", "专业": "", "状态": "迟到", "备注": ""},
  {"序号": 4, "学号": "250340801234", "姓名": "王五", "专业": "档案学", "状态": "未知状态", "备注": ""}
];

function sampleSession(over){
  return Object.assign({
    room: "ISAD",
    date: "2026-12-16",
    generatedAt: "2026-12-16T10:15:03Z",
    attendance: ROSTER.slice(0, 2),
    danmaku: [
      {id: 11, room: "ISAD", nickname: "小林", content: "老师这道题选 B 吗", visible: true, created_at: "2026-12-16T10:01:00Z"},
      {id: 12, room: "ISAD", nickname: "阿明", content: "已隐藏弹幕", visible: false, created_at: "2026-12-16T10:02:00Z"}
    ],
    questions: [
      {id: 7, room: "ISAD", stem: "需求分析的核心产出是什么？", options: '["需求规格说明书","项目计划","测试报告","用户手册"]',
        answer_index: 0, explanation: "内部答案解析", published: true, created_at: "2026-12-16T10:00:00Z"}
    ],
    answers: [
      {id: 901, question_id: 7, pseudo_id: "stu_7c1a9e81", display_name: "小林", choice: 1, created_at: "2026-12-16T10:08:41Z"},
      {id: 902, question_id: 7, pseudo_id: "stu_7c1a9e81", display_name: "小林", choice: 2, created_at: "2026-12-16T10:09:10Z"},
      {id: 903, question_id: 7, pseudo_id: "stu_12ab34cd", display_name: "小王", choice: 1, created_at: "2026-12-16T10:09:20Z"},
      {id: 904, question_id: 7, pseudo_id: "stu_12ab34cd", display_name: "小张", choice: 3, created_at: "2026-12-16T10:09:30Z"}
    ]
  }, over || {});
}

(async function main(){
  const r = createRunner("archive.test.js");

  await r.test("TC-F-001", "场次归档四类文件写入并核对字段", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    const session = sampleSession();
    const files = await archive.buildSessionFiles(session);
    assert.strictEqual(files.length, 5);
    assert.deepStrictEqual(files.map(f => f.path), [
      "data/ISAD/2026-12-16/attendance.json",
      "data/ISAD/2026-12-16/danmaku.json",
      "data/ISAD/2026-12-16/questions.json",
      "data/ISAD/2026-12-16/answers.json",
      "data/ISAD/2026-12-16/stats.csv"
    ]);

    const att = parseJson(byPath(files, "attendance.json"));
    assert.strictEqual(att.schema_version, "1.0");
    assert.strictEqual(att.kind, "attendance");
    assert.strictEqual(att.room, "ISAD");
    assert.strictEqual(att.session_date, "2026-12-16");
    assert.strictEqual(att.generated_at, "2026-12-16T10:15:03Z");
    assert.strictEqual(att.source, "classflow-archive.js");
    assert.strictEqual(att.desensitized, true);
    assert.strictEqual(att.records.length, 2);
    assert.deepStrictEqual(Object.keys(att.records[0]), ["pseudo_id", "seq", "name_mask", "major", "status", "status_code", "remark"]);
    assert.ok(/^stu_[0-9a-f]{6}$/.test(att.records[0].pseudo_id));
    assert.ok(/^stu_[0-9a-f]{6}$/.test(att.records[1].pseudo_id));
    assert.notStrictEqual(att.records[0].pseudo_id, att.records[1].pseudo_id);
    assert.strictEqual(att.records[0].name_mask, "张*");
    assert.strictEqual(att.records[1].name_mask, "欧***");
    assert.strictEqual(att.records[1].status, "请假");
    assert.strictEqual(att.records[1].status_code, "leave");

    const dm = parseJson(byPath(files, "danmaku.json"));
    assert.strictEqual(dm.records.length, 2);
    assert.deepStrictEqual(Object.keys(dm.records[0]), ["id", "nickname", "content", "visible", "created_at"]);
    assert.strictEqual(dm.records[1].visible, false);

    const q = parseJson(byPath(files, "questions.json"));
    assert.strictEqual(q.records.length, 1);
    assert.deepStrictEqual(Object.keys(q.records[0]), ["id", "stem", "options", "published", "created_at"]);
    assert.deepStrictEqual(q.records[0].options, ["需求规格说明书", "项目计划", "测试报告", "用户手册"]);
    const qText = byPath(files, "questions.json").text;
    assert.strictEqual(qText.indexOf("answer_index"), -1);
    assert.strictEqual(qText.indexOf("explanation"), -1);
    assert.strictEqual(qText.indexOf("内部答案解析"), -1);

    const ans = parseJson(byPath(files, "answers.json"));
    assert.strictEqual(ans.records.length, 4);
    const byId = {};
    ans.records.forEach(x => { byId[x.id] = x; });
    assert.strictEqual(byId[901].flag, null);
    assert.strictEqual(byId[901].choice_label, "B");
    assert.strictEqual(byId[902].flag, "duplicate");
    assert.strictEqual(byId[903].flag, "suspect");
    assert.strictEqual(byId[904].flag, "suspect");

    const csv = byPath(files, "stats.csv").text;
    assert.strictEqual(csv.split("\n")[0], "question_id,option_index,option_label,count,ratio,effective_total,raw_total");
    assert.ok(csv.indexOf("7,1,B,2,1.0000,2,4") > -1, "stats.csv 口径错误: " + csv);

    const res = await archive.commitSession(session, "mock-token");
    assert.strictEqual(res.queued, false);
    assert.strictEqual(res.committed.length, 5);
    assert.strictEqual(res.skipped.length, 0);
    assert.strictEqual(mock.requests.length, 10, "首次提交 5 文件应产生 10 次请求（GET+PUT）");
    assert.ok(mock.requests.length <= 20, "NFR-02 单场次请求 ≤20");
    assert.strictEqual(mock.commits.length, 5);
    assert.ok(mock.commits.every(c => c.message === "data: archive ISAD/2026-12-16"));
    assert.ok(mock.files["data/ISAD/2026-12-16/attendance.json"].text === files[0].text);
    assert.strictEqual(archive.getAuditLog(1)[0].result, "ok");

    /* 幂等：generated_at 变化但内容一致 → 全部 skipped，不产生 PUT */
    mock.resetLog();
    const again = await archive.commitSession(sampleSession({generatedAt: "2026-12-16T10:20:00Z"}), "mock-token");
    assert.strictEqual(again.committed.length, 0);
    assert.strictEqual(again.skipped.length, 5);
    assert.ok(mock.requests.every(x => x.method === "GET"), "幂等提交不应产生写请求");
  });

  await r.test("TC-B-001", "空场次（0 弹幕 / 0 答卷）归档", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    const session = sampleSession({attendance: [], danmaku: [], questions: [], answers: []});
    const files = await archive.buildSessionFiles(session);
    assert.strictEqual(files.length, 5);
    ["attendance.json", "danmaku.json", "questions.json", "answers.json"].forEach(name => {
      const j = parseJson(byPath(files, name));
      assert.deepStrictEqual(j.records, []);
    });
    assert.strictEqual(byPath(files, "stats.csv").text, "question_id,option_index,option_label,count,ratio,effective_total,raw_total\n");
    const res = await archive.commitSession(session, "mock-token");
    assert.strictEqual(res.committed.length, 5);
    assert.strictEqual(mock.commits.length, 5);
  });

  await r.test("TC-B-003", "学号 8 位与 12 位边界脱敏", async () => {
    const {archive} = freshEnv();
    await assert.rejects(() => archive.desensitize("2503408011", "studentId"), /脱敏盐未初始化/);
    const salt1 = archive.ensureSalt();
    const salt2 = archive.ensureSalt();
    assert.strictEqual(salt1, salt2);
    assert.strictEqual(salt1.length, 32);
    const files = await archive.buildSessionFiles(sampleSession({attendance: ROSTER}));
    const att = parseJson(byPath(files, "attendance.json"));
    assert.strictEqual(att.records.length, 4);
    const pseuds = att.records.map(x => x.pseudo_id);
    pseuds.forEach(p => assert.ok(/^stu_[0-9a-f]{6}$/.test(p)));
    assert.strictEqual(new Set(pseuds).size, 4);
    const text = files.map(f => f.text).join("\n");
    ["2503408011", "2503408012", "25034081", "250340801234"].forEach(sid => {
      assert.strictEqual(text.indexOf(sid), -1, "明文学号泄露：" + sid);
    });
    assert.strictEqual(att.records[0].name_mask, "张*");
    assert.strictEqual(att.records[1].name_mask, "欧***");
    assert.strictEqual(att.records[3].status, "正常"); /* 未知状态回落白名单默认值 */
    assert.strictEqual(archive.selfCheck(files).ok, true);
    const p1 = await archive.desensitize("2503408011", "studentId");
    const p2 = await archive.desensitize("2503408011", "studentId");
    assert.strictEqual(p1, p2, "同一学号同一盐必须稳定映射");
  });

  await r.test("TC-S-002", "脱敏自检发现明文学号时阻断提交", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    const session = sampleSession({
      danmaku: [{id: 21, room: "ISAD", nickname: "某人", content: "我的学号是250340801234", visible: true, created_at: "2026-12-16T10:05:00Z"}]
    });
    const files = await archive.buildSessionFiles(session);
    const chk = archive.selfCheck(files);
    assert.strictEqual(chk.ok, false);
    assert.strictEqual(chk.hits[0].rule, "digits-8-12");
    assert.strictEqual(chk.hits[0].path, "data/ISAD/2026-12-16/danmaku.json");
    await assert.rejects(() => archive.commitSession(session, "mock-token"), err => err.code === "SELFCHECK_FAILED");
    assert.strictEqual(mock.requests.length, 0, "自检失败必须在任何网络请求之前阻断");
    const audit = archive.getAuditLog(1)[0];
    assert.strictEqual(audit.result, "rejected");
    assert.ok(audit.reason.indexOf("脱敏自检失败") > -1);
    /* 备注含 8 位数字同样阻断 */
    const s2 = sampleSession({attendance: [{"序号": 1, "学号": "2503408011", "姓名": "张三", "专业": "信管", "状态": "正常", "备注": "电话12345678"}]});
    await assert.rejects(() => archive.commitSession(s2, "mock-token"), err => err.code === "SELFCHECK_FAILED");
  });

  await r.test("TC-S-001", "写入目标为生产仓库时被拒绝并记入审计", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    assert.strictEqual(archive.validateTarget("demo-owner", "isad-classflow-2503408015").ok, true);
    [["DSDH-ar", "isad-classflow-2503408015"], ["DSDH-Python", "isad-classflow-2503408015"],
     ["demo-owner", "ISAD"], ["demo-owner", "random-repo"], ["", "isad-classflow-2503408015"],
     ["demo-owner", ""]].forEach(([o, rp]) => {
      assert.strictEqual(archive.validateTarget(o, rp).ok, false, "应拒绝：" + o + "/" + rp);
    });
    const oldWait = archive.config.whitelist;
    archive.config.whitelist = [];
    const fc = archive.validateTarget("demo-owner", "isad-classflow-2503408015");
    assert.strictEqual(fc.ok, false);
    assert.ok(fc.reason.indexOf("fail-closed") > -1);
    archive.config.whitelist = oldWait;
    archive.ensureSalt();
    archive.configureTarget("DSDH-ar", "isad-classflow-2503408015", "main");
    await assert.rejects(() => archive.commitSession(sampleSession(), "mock-token"), err => err.code === "TARGET_REJECTED");
    assert.strictEqual(mock.requests.length, 0, "白名单拒绝不得发出任何请求");
    const a = archive.getAuditLog(1)[0];
    assert.strictEqual(a.result, "rejected");
    assert.strictEqual(a.target, "DSDH-ar/isad-classflow-2503408015");
    assert.ok(a.reason.indexOf("禁止写入课程/生产组织仓库") > -1);
    assert.ok(a.at && a.room === "ISAD");
  });

  await r.test("TC-E-002", "写入冲突 409 后重试成功", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    mock.seedFile("data/ISAD/2026-12-16/answers.json", "{\"old\":true}\n");
    mock.fail409("answers.json", 2);
    const res = await archive.commitSession(sampleSession(), "mock-token");
    assert.strictEqual(res.committed.length, 5);
    assert.strictEqual(res.queued, false);
    const ansReq = mock.requests.filter(x => x.path === "data/ISAD/2026-12-16/answers.json");
    assert.deepStrictEqual(ansReq.map(x => x.status), [200, 409, 200, 409, 200, 200]);
    assert.ok(mock.requests.length <= 20, "含重试仍应 ≤20 次，实际 " + mock.requests.length);
    assert.strictEqual(mock.requests.filter(x => x.path === "data/ISAD/2026-12-16/answers.json" && x.method === "PUT" && x.status === 200).length, 1);
  });

  await r.test("TC-E-002b", "409 重试 3 次耗尽后入队不丢数据", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    mock.fail409("stats.csv", 10);
    const res = await archive.commitSession(sampleSession(), "mock-token");
    assert.strictEqual(res.queued, true);
    assert.strictEqual(res.committed.length, 4);
    assert.strictEqual(res.pending, 1);
    const puts = mock.requests.filter(x => x.path === "data/ISAD/2026-12-16/stats.csv" && x.method === "PUT");
    assert.strictEqual(puts.length, 4, "首次 + 3 次重试 = 4 次 PUT");
    assert.strictEqual(await archive.getQueueCount(), 1);
    const audit = archive.getAuditLog(1)[0];
    assert.strictEqual(audit.result, "queued");
    assert.strictEqual(audit.pending, 1);
  });

  await r.test("TC-E-003", "断网期间事件入队、恢复后补交", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    mock.setNetworkDown(true);
    const res = await archive.commitSession(sampleSession(), "mock-token");
    assert.strictEqual(res.queued, true);
    assert.strictEqual(res.committed.length, 0);
    assert.strictEqual(res.pending, 5);
    assert.strictEqual(await archive.getQueueCount(), 5);
    mock.setNetworkDown(false);
    const f1 = await archive.flushQueue("mock-token");
    assert.strictEqual(f1.flushed, 5);
    assert.strictEqual(f1.pending, 0);
    assert.strictEqual(await archive.getQueueCount(), 0);
    Object.keys(mock.files).forEach(k => assert.ok(k.indexOf("data/ISAD/2026-12-16/") === 0));
    assert.strictEqual(Object.keys(mock.files).length, 5);
    const f2 = await archive.flushQueue("mock-token");
    assert.strictEqual(f2.flushed, 0);
    assert.strictEqual(f2.pending, 0);
    const okAudit = archive.getAuditLog(10).filter(x => x.action === "flush" && x.result === "ok");
    assert.strictEqual(okAudit.length, 5);
    const queuedAudit = archive.getAuditLog(20).filter(x => x.action === "archive" && x.result === "queued");
    assert.strictEqual(queuedAudit.length, 1);
  });

  await r.test("TC-E-003b", "401 不重试、不入队，提示令牌问题", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    await assert.rejects(() => archive.commitSession(sampleSession(), "wrong-token"), /令牌无效或已过期/);
    assert.strictEqual(mock.requests.length, 1);
    assert.strictEqual(await archive.getQueueCount(), 0);
    assert.strictEqual(archive.getAuditLog(1)[0].result, "failed");
    await assert.rejects(() => archive.commitSession(sampleSession(), ""), err => err.code === "NO_TOKEN");
  });

  await r.test("TC-F-005", "重复作答与疑似代答标记（规则可由六字段复算）", async () => {
    const {archive} = freshEnv();
    archive.ensureSalt();
    const answers = [
      {id: 1, question_id: 1, pseudo_id: "stu_aaaaaaaa", display_name: "小林", choice: 1, created_at: "2026-12-16T10:00:00Z"},
      {id: 2, question_id: 1, pseudo_id: "stu_aaaaaaaa", display_name: "小林", choice: 2, created_at: "2026-12-16T10:01:00Z"},
      {id: 3, question_id: 2, pseudo_id: "stu_bbbbbbbb", display_name: "阿明", choice: 0, created_at: "2026-12-16T10:02:00Z"},
      {id: 4, question_id: 2, pseudo_id: "stu_bbbbbbbb", display_name: "阿亮", choice: 1, created_at: "2026-12-16T10:03:00Z"},
      {id: 5, question_id: 3, pseudo_id: "stu_cccccccc", display_name: "小美", choice: 2, created_at: "2026-12-16T10:04:00Z"},
      {id: 6, question_id: 3, pseudo_id: "stu_dddddddd", display_name: "小美", choice: 2, created_at: "2026-12-16T10:05:00Z"},
      /* 缺失 pseudo_id 的旧客户端记录：按昵称回退派生（同昵称同伪 ID） */
      {id: 7, question_id: 4, display_name: "阿强", choice: 3, created_at: "2026-12-16T10:06:00Z"},
      {id: 8, question_id: 4, display_name: "阿强", choice: 0, created_at: "2026-12-16T10:07:00Z"},
      {id: 9, question_id: 4, display_name: "阿强", choice: 1, created_at: "2026-12-16T10:08:00Z"}
    ];
    const files = await archive.buildSessionFiles(sampleSession({answers}));
    const ans = parseJson(byPath(files, "answers.json"));
    const byId = {};
    ans.records.forEach(x => { byId[x.id] = x; });
    assert.strictEqual(byId[1].flag, null);
    assert.strictEqual(byId[2].flag, "duplicate");
    assert.strictEqual(byId[3].flag, "suspect");
    assert.strictEqual(byId[4].flag, "suspect");
    assert.strictEqual(byId[5].flag, "suspect");
    assert.strictEqual(byId[6].flag, "suspect");
    assert.strictEqual(byId[7].flag, null);
    assert.ok(/^stu_[0-9a-f]{6}$/.test(byId[8].pseudo_id));
    assert.strictEqual(byId[8].pseudo_id, byId[7].pseudo_id, "同一昵称回退派生应得到同一伪 ID");
    assert.strictEqual(byId[9].flag, "duplicate");
    /* 有效作答：每题每伪 ID 只计最早一条；suspect 仍计入 */
    const csv = byPath(files, "stats.csv").text.split("\n");
    assert.ok(csv.indexOf("1,1,B,1,1.0000,1,2") > -1, csv.join("\n"));
    assert.ok(csv.indexOf("1,2,C,0,0.0000,1,2") > -1);
    assert.ok(csv.indexOf("2,0,A,1,1.0000,1,2") > -1, "suspect 记录仍计入有效统计");
    assert.ok(csv.indexOf("4,3,D,1,1.0000,1,3") > -1, "旧客户端昵称回退派生的重复应被去重");
    assert.ok(csv.indexOf("4,1,B,0,0.0000,1,3") > -1);
  });

  await r.test("TC-B-002 / NFR-06", "500 条弹幕单场次序列化与提交（耗时 ≤500ms）", async () => {
    const {archive, mock} = freshEnv();
    archive.ensureSalt();
    const danmaku = [];
    for(let i = 1; i <= 500; i++){
      danmaku.push({id: 1000 + i, room: "ISAD", nickname: "学生" + (i % 30), content: "第 " + i + " 条弹幕内容", visible: true, created_at: "2026-12-16T10:00:00Z"});
    }
    const attendance = ROSTER.concat([]);
    const session = sampleSession({attendance, danmaku, questions: [], answers: []});
    const t0 = Date.now();
    const files = await archive.buildSessionFiles(session);
    const cost = Date.now() - t0;
    assert.strictEqual(parseJson(byPath(files, "danmaku.json")).records.length, 500);
    assert.ok(cost <= 500, "序列化耗时 " + cost + "ms 超过 500ms");
    console.log("      · 500 条弹幕 + 4 条考勤 序列化耗时 " + cost + "ms");
    const res = await archive.commitSession(session, "mock-token");
    assert.strictEqual(res.committed.length, 5);
    assert.ok(mock.requests.length <= 20);
  });

  await r.test("NFR-03 / NFR-08", "入仓文件无明文学号、无盐、无凭据前缀", async () => {
    const {archive} = freshEnv();
    const salt = archive.ensureSalt();
    const files = await archive.buildSessionFiles(sampleSession());
    const all = files.map(f => f.text).join("\n");
    assert.ok(!/\d{8,12}/.test(all), "入仓内容出现 8–12 位连续数字");
    assert.strictEqual(all.indexOf(salt), -1, "盐不得出现在入仓文件中");
    assert.ok(!/ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/.test(all));
    assert.strictEqual(all.indexOf("mock-token"), -1);
    assert.strictEqual(archive.selfCheck(files).ok, true);
  });

  await r.test("输入校验", "非法路径 / 日期 / 数据源 / choice 应拒绝", async () => {
    const {archive} = freshEnv();
    archive.ensureSalt();
    await assert.rejects(() => archive.buildSessionFiles(sampleSession({room: "../evil"})), /课堂号不合法/);
    await assert.rejects(() => archive.buildSessionFiles(sampleSession({date: "2026/12/16"})), /场次日期不合法/);
    await assert.rejects(() => archive.buildSessionFiles(sampleSession({answers: null})), /数据源必须为数组/);
    await assert.rejects(() => archive.buildSessionFiles(sampleSession({answers: [{id: 1, question_id: 1, pseudo_id: "stu_aaaaaaaa", display_name: "甲", choice: 9, created_at: "x"}]})), /choice 不合法/);
    await assert.rejects(() => archive.buildSessionFiles(sampleSession({attendance: [{"序号": 1, "学号": "", "姓名": "无学号"}]})), /缺少学号/);
  });

  process.exitCode = r.summary() ? 1 : 0;
})();
