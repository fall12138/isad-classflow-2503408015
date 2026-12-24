"use strict";
/* 顺序执行全部测试并汇总；任一子进程非 0 退出则整体失败。 */
const { spawnSync } = require("child_process");
const path = require("path");

const files = ["archive.test.js", "sync.test.js", "classflow-helpers.test.js", "static.test.js"];
let failed = 0;
files.forEach(function(f){
  console.log("========== " + f + " ==========");
  const res = spawnSync(process.execPath, [path.join(__dirname, f)], {stdio: "inherit"});
  if(res.status !== 0) failed += 1;
});
console.log("========== SUMMARY ==========");
console.log("test files: " + files.length + " | failed files: " + failed);
process.exit(failed ? 1 : 0);
