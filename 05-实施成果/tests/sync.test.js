"use strict";
/* D5 任务 A2 自动化验证：poll 失败降级 / 成功清零 / 兼容旧行为 / 去重运行保护；
   以及 classflow-cloud.js 对 submitAnswer / fetchAnswers 的向后兼容扩展。 */
const assert = require("assert");
const { loadInSandbox, attachFakeCloudSdk, createRunner, sleep } = require("./helpers");

(async function main(){
  const r = createRunner("sync.test.js");

  await r.test("TC-E-001", "连续 3 次失败触发降级并停止轮询", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    let calls = 0;
    const events = [];
    cloud.poll(function(){
      calls += 1;
      return Promise.reject(new Error("network down"));
    }, 15, {
      maxFails: 3,
      onError: (e, n) => events.push("err" + n),
      onDegraded: (e, n) => events.push("down" + n)
    });
    await sleep(140);
    assert.strictEqual(calls, 3, "降级后不得继续发起请求");
    assert.deepStrictEqual(events, ["err1", "err2", "err3", "down3"]);
  });

  await r.test("TC-E-001b", "成功一次即清零失败计数（必须是连续失败）", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    const seq = ["fail", "fail", "ok", "fail", "fail", "fail", "ok"];
    let idx = 0, calls = 0;
    const events = [];
    cloud.poll(function(){
      const cur = seq[idx++] || "ok";
      calls += 1;
      return cur === "ok" ? Promise.resolve("done") : Promise.reject(new Error("x"));
    }, 10, {
      maxFails: 3,
      onSuccess: () => events.push("ok"),
      onError: (e, n) => events.push("err" + n),
      onDegraded: (e, n) => events.push("down" + n)
    });
    await sleep(160);
    assert.strictEqual(calls, 6, "应在第 6 次调用后停止，实际调用 " + calls + " 次");
    assert.deepStrictEqual(events, ["err1", "err2", "ok", "err1", "err2", "err3", "down3"]);
  });

  await r.test("TC-E-001c", "缺省 opts 保持 v1.0 行为（不计数、不停止）", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    let calls = 0;
    const stop = cloud.poll(function(){
      calls += 1;
      return Promise.reject(new Error("legacy"));
    }, 12);
    await sleep(80);
    assert.ok(calls >= 4, "旧调用方式不应在 3 次后停止，实际 " + calls);
    stop();
    const frozen = calls;
    await sleep(40);
    assert.strictEqual(calls, frozen, "stop() 后不得继续调用");
  });

  await r.test("TC-F-003", "单一控制器：restart 前先 stop，且任务慢于周期时不叠加并发", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    let active = 0, maxActive = 0, calls = 0;
    const stop = cloud.poll(function(){
      calls += 1;
      active += 1;
      maxActive = Math.max(maxActive, active);
      return new Promise(res => setTimeout(() => { active -= 1; res(); }, 35));
    }, 10, {maxFails: 3});
    await sleep(95);
    stop();
    assert.strictEqual(maxActive, 1, "同一时刻只能有一个在途任务");
    assert.ok(calls >= 2 && calls <= 3, "慢任务期间不应每周期并发请求，实际 " + calls);
  });

  await r.test("FR-07/FR-11 扩展", "submitAnswer 可选 pseudoId 与 fetchAnswers 列回退", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    const state = attachFakeCloudSdk(sb);
    cloud.setIdentity("student", "ISAD", "小明");

    await cloud.submitAnswer(7, 2, "stu_abcdef12");
    assert.strictEqual(state.inserts.length, 1);
    assert.strictEqual(state.inserts[0].payload.pseudo_id, "stu_abcdef12");
    assert.strictEqual(state.inserts[0].payload.choice, 2);
    assert.strictEqual(state.inserts[0].payload.display_name, "小明");
    assert.strictEqual(state.inserts[0].payload.room, "ISAD");

    state.inserts.length = 0;
    await cloud.submitAnswer(7, 1);
    assert.strictEqual("pseudo_id" in state.inserts[0].payload, false, "缺省第 3 参数时不得写 pseudo_id（兼容旧表）");

    state.selects.length = 0;
    const rows = await cloud.fetchAnswers(7);
    assert.ok(/pseudo_id/.test(state.selects[0].cols));
    assert.strictEqual(rows[0].pseudo_id, "stu_abcdef12");

    /* 模拟线上表尚无 pseudo_id 列：自动回退旧 select，不中断统计 */
    state.failPseudoColumn = true;
    state.selects.length = 0;
    const rows2 = await cloud.fetchAnswers(7);
    assert.strictEqual(state.selects.length, 2);
    assert.ok(/pseudo_id/.test(state.selects[0].cols));
    assert.ok(!/pseudo_id/.test(state.selects[1].cols));
    assert.strictEqual(rows2.length, 1);
    state.failPseudoColumn = false;

    await assert.rejects(() => cloud.submitAnswer(0, 1), /作答无效/);
    await assert.rejects(() => cloud.submitAnswer(5, -1), /作答无效/);
    cloud.clearIdentity();
    await assert.rejects(() => cloud.sendDanmaku("hello"), /请先进入课堂/);
  });

  await r.test("兼容性", "poll 透传 onError 抛出的异常不破坏降级逻辑", async () => {
    const sb = loadInSandbox("classflow-cloud.js");
    const cloud = sb.ClassFlowCloud;
    let calls = 0, degraded = 0;
    cloud.poll(function(){ calls += 1; return Promise.reject(new Error("x")); }, 10, {
      maxFails: 2,
      onError: function(){ throw new Error("callback bug"); },
      onDegraded: function(){ degraded += 1; }
    });
    await sleep(80);
    assert.strictEqual(calls, 2);
    assert.strictEqual(degraded, 1);
  });

  process.exitCode = r.summary() ? 1 : 0;
})();
