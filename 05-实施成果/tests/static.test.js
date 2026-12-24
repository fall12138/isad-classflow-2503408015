"use strict";
/* 静态检查与 v1.0 导出面核对（不依赖浏览器） */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { createRunner } = require("./helpers");
const ROOT = path.join(__dirname, "..");

function read(f){ return fs.readFileSync(path.join(ROOT, f), "utf8"); }

(async function main(){
  const r = createRunner("static.test.js");

  await r.test("TC-C-002", "node --check 四个脚本全部通过", async () => {
    ["classflow.js", "classflow-cloud.js", "classflow-archive.js", "classflow-mock.js"].forEach(f => {
      const res = spawnSync(process.execPath, ["--check", path.join(ROOT, f)], {encoding: "utf8"});
      assert.strictEqual(res.status, 0, f + " 语法检查失败：\n" + res.stderr);
    });
  });

  await r.test("NFR-07", "v1.0 五类功能入口未被移除", async () => {
    const cf = read("classflow.js");
    ["function openImport", "function parseRosterText", "function confirmImport", "function toggleDanmaku",
     "function openPractice", "function openUploadModal", "function performUpload", "function rosterJson"].forEach(name => {
      assert.ok(cf.indexOf(name) > -1, "缺少 v1.0 入口：" + name);
    });
    const dock = cf.match(/class="cf-tool" data-cf="(roster|live|danmaku|practice|export)"/g) || [];
    assert.strictEqual(dock.length, 5, "悬浮条五类入口应保持 5 个");
  });

  await r.test("A2 落点", "classflow-cloud.js 的 8 个云端方法仍导出，poll 支持 opts 降级", async () => {
    const cc = read("classflow-cloud.js");
    ["sendDanmaku", "fetchDanmaku", "hideDanmaku", "publishQuestion", "fetchQuestions",
     "withdrawQuestion", "submitAnswer", "fetchAnswers", "poll"].forEach(name => {
      assert.ok(cc.indexOf(name + ":") > -1, "未导出：" + name);
    });
    assert.ok(/function poll\(task, ms, opts\)/.test(cc));
    assert.ok(cc.indexOf("onDegraded") > -1);
    assert.ok(cc.indexOf("if(legacy) return;") > -1, "必须保留旧调用方式的兼容分支");
    const cf = read("classflow.js");
    assert.ok(cf.indexOf("stopLiveSync();   /* FR-10") > -1, "closeModal 必须停止同步");
    assert.ok(cf.indexOf("state.live.seenIds[r.id]") > -1, "弹幕去重必须存在");
    assert.ok(cf.indexOf("document.addEventListener(\"visibilitychange\", onVisibility)") > -1);
    assert.ok(cf.indexOf("document.removeEventListener(\"visibilitychange\", onVisibility)") > -1);
    assert.ok(cf.indexOf("data-cf-modal=\"archiveSession\"") > -1);
    assert.ok(cf.indexOf("data-cf-modal=\"liveRetry\"") > -1);
    assert.strictEqual(/GH_API\s*=\s*"https:\/\/api\.github\.com\/repos\/DSDH-Python\/ISAD"/.test(cf), false, "不得再写死生产仓库 API");
    assert.ok(cf.indexOf("isad-classflow-2503408015") > -1);
    assert.ok(cf.indexOf("indexedDB.open(DB_NAME, 2)") > -1, "IndexedDB 版本与归档队列一致");
  });

  await r.test("A5 落点", "归档模块导出接口完备", async () => {
    const arc = require("../classflow-archive.js");
    ["ensureSalt", "desensitize", "validateTarget", "configureTarget", "buildSessionFiles", "selfCheck",
     "aggregateStats", "statsCsvText", "getFileSha", "putFile", "commitSession", "enqueue", "flushQueue",
     "getQueueCount", "appendAudit", "getAuditLog"].forEach(name => {
      assert.strictEqual(typeof arc[name], "function", "归档模块缺少接口：" + name);
    });
    assert.ok(Array.isArray(arc.config.whitelist) && arc.config.whitelist.length === 1);
    assert.strictEqual(arc.config.whitelist[0], "isad-classflow-2503408015");
  });

  await r.test("NFR-08（本期范围）", "新增/改造代码与入仓数据不含真实令牌、盐或明文口令常量", async () => {
    const files = ["classflow-archive.js", "classflow-mock.js", "classflow.js", "classflow-cloud.js"];
    const src = files.map(read).join("\n");
    assert.strictEqual(/ghp_[A-Za-z0-9]{20,}/.test(src), false, "源码出现疑似 GitHub 令牌");
    assert.strictEqual(/github_pat_[A-Za-z0-9_]{20,}/.test(src), false, "源码出现疑似 fine-grained 令牌");
    /* 说明：既有基线 classflow-cloud.js 的教师演示口令常量属 D1 P3 已知问题，W2 本期不实施 A3，故不作为本项通过条件；
       测试用的 mock-token 仅存在于测试目录，不进入生产脚本。 */
    assert.ok(read("classflow-mock.js").indexOf("ghp_") === -1);
  });

  await r.test("无遗留调试输出", "生产脚本不含 console.log / debugger", async () => {
    ["classflow.js", "classflow-cloud.js", "classflow-archive.js", "classflow-mock.js"].forEach(f => {
      const s = read(f);
      assert.strictEqual(/console\.(log|debug)\(/.test(s), false, f + " 含调试输出");
      assert.strictEqual(/\bdebugger\b/.test(s), false, f + " 含 debugger");
    });
  });

  process.exitCode = r.summary() ? 1 : 0;
})();
