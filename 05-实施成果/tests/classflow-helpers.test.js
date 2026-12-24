"use strict";
/* D5 MOD-05（统计/异常/CSV）与 v1.0 纯函数回归；用最小 DOM 桩在 Node 中加载 classflow.js。 */
const assert = require("assert");
const { loadInSandbox, createRunner } = require("./helpers");
const archiveDefault = require("../classflow-archive.js");

(async function main(){
  const r = createRunner("classflow-helpers.test.js");
  let sb, CF;
  try {
    sb = loadInSandbox("classflow.js");
    CF = sb.ClassFlow;
  } catch (e) {
    console.error("加载 classflow.js 失败：", e);
    process.exit(1);
  }

  await r.test("TC-C-001", "v1.0 名单解析与映射（回归）", async () => {
    assert.ok(CF && typeof CF.parseText === "function");
    const parsed = CF.parseText("序号\t学号\t姓名\t专业\n1\t2503408001\t张三\t信息管理与信息系统\n2\t2503408002\t李四\t");
    assert.ok(Array.isArray(parsed.rows));
    assert.strictEqual(parsed.rows.length, 2);
    const guess = CF.guessMapping(parsed);
    assert.strictEqual(guess.学号, 1);
    assert.strictEqual(guess.姓名, 2);
    const rj = JSON.parse(CF.rosterJson());
    assert.ok(Array.isArray(rj.学生));
    assert.ok("课程" in rj && "更新时间" in rj);
    assert.strictEqual(typeof CF.getPseudoId, "function");
  });

  await r.test("FR-13 / TC-F-004", "computeStats：有效作答口径、空状态", async () => {
    const rows = [
      {pseudo_id: "stu_aaa", display_name: "甲", question_id: 1, choice: 1, created_at: "2026-12-16T10:00:00Z"},
      {pseudo_id: "stu_aaa", display_name: "甲", question_id: 1, choice: 2, created_at: "2026-12-16T10:01:00Z"},
      {pseudo_id: "stu_bbb", display_name: "乙", question_id: 1, choice: 1, created_at: "2026-12-16T10:02:00Z"}
    ];
    const plain = (x) => JSON.parse(JSON.stringify(x));
    const st = CF.computeStats(rows);
    assert.strictEqual(st.total, 2);
    assert.strictEqual(st.rawTotal, 3);
    assert.deepStrictEqual(plain(st.counts), [0, 2, 0, 0]);
    assert.deepStrictEqual(plain(st.ratios), [0, 1, 0, 0]);
    assert.strictEqual(st.empty, false);

    const empty = CF.computeStats([]);
    assert.deepStrictEqual(plain(empty), {total: 0, rawTotal: 0, counts: [0, 0, 0, 0], ratios: [0, 0, 0, 0], empty: true});
    const bad = CF.computeStats(null);
    assert.strictEqual(bad.empty, true, "非数组应返回空统计而不抛错");
    const bad2 = CF.computeStats("oops");
    assert.strictEqual(bad2.empty, true);
  });

  await r.test("FR-12", "detectAnomalies：重复作答与映射冲突", async () => {
    const rows = [
      {question_id: 1, pseudo_id: "stu_a", display_name: "小林", choice: 1, created_at: "2026-12-16T10:00:00Z"},
      {question_id: 1, pseudo_id: "stu_a", display_name: "小林", choice: 2, created_at: "2026-12-16T10:01:00Z"},
      {question_id: 2, pseudo_id: "stu_b", display_name: "阿明", choice: 0, created_at: "2026-12-16T10:02:00Z"},
      {question_id: 2, pseudo_id: "stu_b", display_name: "阿亮", choice: 1, created_at: "2026-12-16T10:03:00Z"},
      {question_id: 3, pseudo_id: "stu_c", display_name: "小美", choice: 2, created_at: "2026-12-16T10:04:00Z"},
      {question_id: 3, pseudo_id: "stu_d", display_name: "小美", choice: 2, created_at: "2026-12-16T10:05:00Z"},
      {question_id: 4, display_name: "旧客户端", choice: 3, created_at: "2026-12-16T10:06:00Z"},
      {question_id: 4, display_name: "旧客户端", choice: 0, created_at: "2026-12-16T10:07:00Z"}
    ];
    const an = CF.detectAnomalies(rows);
    const dup = an.filter(x => x.type === "duplicate");
    const sus = an.filter(x => x.type === "suspect");
    assert.ok(dup.some(x => x.questionId === 1 && x.pseudoId === "stu_a" && x.count === 2));
    assert.ok(dup.some(x => x.questionId === 4 && x.count === 2), "无伪 ID 的旧记录按昵称分组");
    assert.ok(sus.some(x => x.questionId === 2));
    assert.ok(sus.some(x => x.questionId === 3));
    assert.strictEqual(CF.detectAnomalies(null).length, 0);
    assert.strictEqual(CF.detectAnomalies([]).length, 0);
  });

  await r.test("NFR-10 / TC-F-004", "exportCsv 与入仓 stats.csv 同口径", async () => {
    const rows = [
      {question_id: 2, pseudo_id: "stu_aaaaaaaa", display_name: "甲", choice: 0, created_at: "2026-12-16T10:00:00Z"},
      {question_id: 2, pseudo_id: "stu_aaaaaaaa", display_name: "甲", choice: 1, created_at: "2026-12-16T10:01:00Z"},
      {question_id: 2, pseudo_id: "stu_bbbbbbbb", display_name: "乙", choice: 0, created_at: "2026-12-16T10:02:00Z"},
      {question_id: 2, pseudo_id: "stu_cccccccc", display_name: "丙", choice: 3, created_at: "2026-12-16T10:03:00Z"},
      {question_id: 5, pseudo_id: "stu_dddddddd", display_name: "丁", choice: 2, created_at: "2026-12-16T10:04:00Z"}
    ];
    const uiCsv = CF.exportCsv(rows);
    const archiveCsv = archiveDefault.statsCsvText(rows);
    assert.strictEqual(uiCsv, archiveCsv);
    const lines = uiCsv.trim().split("\n");
    assert.strictEqual(lines.length, 1 + 8);
    assert.strictEqual(lines[0], "question_id,option_index,option_label,count,ratio,effective_total,raw_total");
    assert.ok(lines.indexOf("2,0,A,2,0.6667,3,4") > -1, uiCsv);
    assert.ok(lines.indexOf("2,1,B,0,0.0000,3,4") > -1);
    assert.ok(lines.indexOf("2,3,D,1,0.3333,3,4") > -1);
    assert.ok(lines.indexOf("5,2,C,1,1.0000,1,1") > -1);
    /* 空数组仅表头 */
    assert.strictEqual(CF.exportCsv([]), "question_id,option_index,option_label,count,ratio,effective_total,raw_total\n");
  });

  await r.test("FR-12 前置", "学生端伪 ID 持久化且格式合法", async () => {
    const p1 = CF.getPseudoId();
    const p2 = CF.getPseudoId();
    assert.ok(/^stu_[0-9a-f]{8}$/.test(p1), "伪 ID 格式错误：" + p1);
    assert.strictEqual(p1, p2);
    assert.strictEqual(sb.localStorage.getItem("isad_classflow_pseudo_v1"), p1);
  });

  await r.test("FR-10 状态", "初始同步状态为 idle（未打开互动面板不轮询）", async () => {
    const live = CF.getLiveState();
    assert.strictEqual(live.syncState, "idle");
    assert.strictEqual(live.dmStop, null);
    assert.strictEqual(live.qStop, null);
  });

  process.exitCode = r.summary() ? 1 : 0;
})();
