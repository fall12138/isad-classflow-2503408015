"use strict";
/* 测试辅助：最小 DOM/存储桩 + 以 vm 方式加载浏览器 IIFE，使脚本无需真实浏览器即可验证。 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.join(__dirname, "..");

function memoryStorage(seed){
  const mem = Object.assign({}, seed || {});
  return {
    getItem(k){ return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null; },
    setItem(k, v){ mem[k] = String(v); },
    removeItem(k){ delete mem[k]; },
    key(i){ return Object.keys(mem)[i] != null ? Object.keys(mem)[i] : null; },
    get length(){ return Object.keys(mem).length; },
    _dump(){ return Object.assign({}, mem); }
  };
}

function createDocumentStub(){
  const listeners = {};
  function makeEl(tag){
    return {
      tagName: String(tag || "div").toUpperCase(),
      style: {},
      dataset: {},
      hidden: false,
      innerHTML: "",
      textContent: "",
      value: "",
      className: "",
      setAttribute(){}, getAttribute(){ return null; },
      addEventListener(){}, removeEventListener(){},
      appendChild(){}, remove(){}, removeChild(){}, click(){},
      querySelector(){ return null; }, querySelectorAll(){ return []; },
      classList: {add(){}, remove(){}, toggle(){}, contains(){ return false; }},
      focus(){}, cloneNode(){ return makeEl(tag); }
    };
  }
  return {
    visibilityState: "visible",
    addEventListener(type, fn){ (listeners[type] = listeners[type] || []).push(fn); },
    removeEventListener(type, fn){
      const a = listeners[type] || [];
      const i = a.indexOf(fn);
      if(i > -1) a.splice(i, 1);
    },
    getElementById(){ return null; },
    querySelector(){ return null; },
    querySelectorAll(){ return []; },
    createElement(tag){ return makeEl(tag); },
    head: {appendChild(){}},
    body: {appendChild(){}, removeChild(){}, classList: {add(){}, remove(){}, toggle(){}}},
    _listeners: listeners
  };
}

function makeBaseSandbox(extra){
  const sandbox = Object.assign({
    console,
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, TextEncoder, TextDecoder,
    crypto: globalThis.crypto,
    btoa: (s) => Buffer.from(String(s), "binary").toString("base64"),
    atob: (s) => Buffer.from(String(s), "base64").toString("binary"),
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    location: {pathname: "/html教材/ch01.html"},
    document: createDocumentStub(),
    Blob: function Blob(parts, opts){ this.parts = parts; this.type = opts && opts.type; },
    URL: {createObjectURL(){ return "blob:test"; }, revokeObjectURL(){}}
  }, extra || {});
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  return sandbox;
}

function loadInSandbox(relFile, extra){
  const code = fs.readFileSync(path.join(ROOT, relFile), "utf8");
  const sandbox = makeBaseSandbox(extra);
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, {filename: relFile});
  return sandbox;
}

/* classflow-cloud.js 的本地 SDK 桩：支持 insert / select(eq/gt/order/limit) 链式调用，
   failPseudoColumn=true 时模拟 cf_answers 表尚无 pseudo_id 列的报错。 */
function attachFakeCloudSdk(sandbox){
  const state = {inserts: [], selects: [], failPseudoColumn: false, rows: [
    {id: 1, question_id: 7, display_name: "甲", choice: 1, created_at: "2026-12-16T10:00:00Z", pseudo_id: "stu_abcdef12"}
  ]};
  function makeBuilder(table){
    let inserted = null, cols = "";
    const filters = {};
    const api = {
      insert(payload){ inserted = payload; return api; },
      select(c){ cols = String(c || ""); return api; },
      eq(k, v){ filters[k] = v; return api; },
      gt(){ return api; },
      order(){ return api; },
      limit(){ return api; },
      then(resolve, reject){
        let result;
        if(inserted){
          state.inserts.push({table, payload: inserted, select: cols});
          result = {data: [Object.assign({id: 101}, inserted)]};
        } else {
          state.selects.push({table, cols});
          if(state.failPseudoColumn && table === "cf_answers" && /pseudo_id/.test(cols)){
            result = {error: {message: "column cf_answers.pseudo_id does not exist"}};
          } else {
            result = {data: state.rows.slice()};
          }
        }
        return Promise.resolve(result).then(resolve, reject);
      }
    };
    return api;
  }
  sandbox.WorkBuddyCloud = {
    createWorkBuddyCloud(){
      return {database: {from(table){ return makeBuilder(table); }}};
    }
  };
  return state;
}

function createRunner(title){
  const results = [];
  return {
    results,
    async test(id, name, fn){
      try {
        await fn();
        results.push({id, name, ok: true});
        console.log("PASS  " + id + "  " + name);
      } catch (e) {
        results.push({id, name, ok: false, error: e});
        console.log("FAIL  " + id + "  " + name);
        console.log("      " + String((e && e.stack) || e).split("\n").slice(0, 4).join("\n      "));
      }
    },
    summary(){
      const failed = results.filter(r => !r.ok);
      console.log("");
      console.log("[" + title + "] total=" + results.length + " passed=" + (results.length - failed.length) + " failed=" + failed.length);
      return failed.length;
    }
  };
}

function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }

module.exports = {
  ROOT, memoryStorage, createDocumentStub, makeBaseSandbox, loadInSandbox,
  attachFakeCloudSdk, createRunner, sleep
};
