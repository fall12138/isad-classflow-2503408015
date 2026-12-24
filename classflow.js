/* ===========================================================
   ClassFlow · 《信息系统分析与设计》课堂悬浮条
   功能：名单导入 / 考勤状态标记 / 选课名单.json 生成 · 弹幕 · 练习入口
   依赖：无（原生 JS）；样式见 style.css 末尾 ClassFlow 段
   =========================================================== */
(function(){
  "use strict";

  var STORE_KEY  = "isad_classflow_roster_v1";
  var SESSION_KEY = "isad_classflow_prompted_v1";
  var ROSTER_URL = "../%E9%80%89%E8%AF%BE%E5%90%8D%E5%8D%95.json";
  var REPO_FILE = "选课名单.json";
  var XLSX_LIB = "../vendor/xlsx.full.min.js";
  var DB_NAME = "isad-classflow";
  /* 写入目标改为可配置（D3 §4.5 / FR-04）：默认自建仓库，白名单由 classflow-archive.js 强制 */
  var GH_REPO = "isad-classflow-2503408015";
  var GH_BRANCH = "main";
  var GH_CONFIG_KEY = "isad_classflow_gh_v1";
  var PSEUDO_KEY = "isad_classflow_pseudo_v1";
  var CURSOR_KEY = "isad_classflow_cursor_v1";
  var ARCHIVE_SRC = "../classflow-archive.js";
  var GH_TOKEN_KEY = "isad_classflow_github_token_v1";
  var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
  var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
  var SEEDS = [
    "欢迎来到《信息系统分析与设计》课堂",
    "ClassFlow 弹幕已开启，请文明发言",
    "有疑问可以课后在课程仓库提 Issue",
    "第 1—9 章实验共用同一项目主线",
    "记得保存学习进度与练习证据"
  ];

  var state = {
    roster: {课程:"信息系统分析与设计", 更新时间:"", 学生:[]},
    modal: null,
    lastFocus: null,
    toastTimer: null,
    danmakuOn: false,
    danmakuTimer: null,
    rosterView: {filter:"全部", keyword:""},
    xlsxPromise: null,
    githubToken: "",
    archivePromise: null,
    live: {
      dmStop:null, qStop:null, lastDm:0, lastQ:0, currentQ:0, dmList:[],
      seenIds:{}, seenOrder:[], failDm:0, failQ:0, syncState:"idle",
      statsRows:[], statsQid:0, cursorRoom:""
    }
  };

  function cloud(){ return window.ClassFlowCloud || null; }

  /* ---------------- 通用工具 ---------------- */
  function esc(v){
    return String(v == null ? "" : v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function byId(id){ return document.getElementById(id); }
  function baseHref(){
    try { return decodeURIComponent(location.pathname).indexOf("html教材") > -1 ? "" : "../html教材/"; }
    catch(e){ return ""; }
  }
  function isHomepage(){
    return /index\.html$/.test(location.pathname) && decodeURIComponentSafe(location.pathname).indexOf("html教材") > -1;
  }
  function decodeURIComponentSafe(s){
    try { return decodeURIComponent(s); } catch(e){ return s; }
  }
  function toast(msg, type){
    var t = byId("cfToast");
    if(!t){
      t = document.createElement("div");
      t.id = "cfToast";
      t.className = "cf-toast";
      t.setAttribute("role", "status");
      t.setAttribute("aria-live", "polite");
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = "cf-toast show" + (type ? " " + type : "");
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(function(){ t.className = "cf-toast"; }, 3200);
  }

  /* ---------------- 名单解析 ---------------- */
  function detectDelimiter(line){
    var s = String(line || "");
    var tabs = (s.match(/\t/g) || []).length;
    var commas = (s.match(/,/g) || []).length;
    var cn = (s.match(/，/g) || []).length;
    var semi = (s.match(/;/g) || []).length;
    var best = null, max = 0;
    if(tabs > max){ best = "\t"; max = tabs; }
    if(commas > max){ best = ","; max = commas; }
    if(cn > max){ best = "，"; max = cn; }
    if(semi > max){ best = ";"; max = semi; }
    return best;
  }
  function parseCsvLine(line){
    var out = [], cur = "", quoted = false;
    for(var i = 0; i < line.length; i++){
      var c = line.charAt(i);
      if(c === '"'){
        if(quoted && line.charAt(i + 1) === '"'){ cur += '"'; i++; }
        else quoted = !quoted;
      }else if(c === "," && !quoted){
        out.push(cur.trim()); cur = "";
      }else cur += c;
    }
    out.push(cur.trim());
    return out;
  }
  function splitLine(line, delim){
    if(delim === null) return line.trim().split(/\s{2,}/).map(trim);
    if(delim === ",") return parseCsvLine(line);
    return line.split(delim).map(trim);
  }
  function pick(o, keys){
    for(var i = 0; i < keys.length; i++){
      var v = o[keys[i]];
      if(v !== undefined && v !== null && v !== "") return v;
    }
    return "";
  }
  function normalizeData(data){
    var arr = Array.isArray(data) ? data : ((data && (data.学生 || data.students || data.data)) || []);
    if(!Array.isArray(arr)) return [];
    return arr.map(function(o){
      return {
        序号: pick(o, ["序号", "no", "NO", "index", "order"]),
        学号: pick(o, ["学号", "studentId", "student_id", "sid", "id", "ID"]),
        姓名: pick(o, ["姓名", "name", "Name"]),
        专业: pick(o, ["专业", "major", "Major", "院系"]),
        状态: pick(o, ["状态", "status", "statusText"]),
        备注: pick(o, ["备注", "note", "remark"])
      };
    });
  }
  function parseRosterText(text){
    var t = String(text || "").trim();
    if(!t) return {header:[], rows:[], hasHeader:false};
    if(t.charAt(0) === "[" || t.charAt(0) === "{"){
      var data;
      try { data = JSON.parse(t); }
      catch(e){ throw new Error("JSON 解析失败：" + e.message); }
      var arr = normalizeData(data);
      if(!arr.length) throw new Error("JSON 中没有读到学生记录");
      var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
      return {
        header: keys,
        rows: arr.map(function(s){ return keys.map(function(k){ return s[k] || ""; }); }),
        hasHeader: true,
        json: true
      };
    }
    var lines = t.split(/\r?\n/).filter(function(l){ return l.trim(); });
    var delim = detectDelimiter(lines[0]);
    var matrix = lines.map(function(l){ return splitLine(l, delim); });
    var width = 0;
    matrix.forEach(function(r){ if(r.length > width) width = r.length; });
    if(width > 12) width = 12;
    matrix.forEach(function(r){ while(r.length < width) r.push(""); });
    var hasHeader = matrix[0].some(function(c){
      return /学号|姓名|专业|序号|student|name|major|^id$|^no\.?$/i.test(trim(c));
    });
    var header = hasHeader ? matrix[0].slice(0, width) : [];
    if(!hasHeader){ for(var i = 0; i < width; i++) header.push("第" + (i + 1) + "列"); }
    var rows = hasHeader ? matrix.slice(1) : matrix;
    return {header:header, rows:rows, hasHeader:hasHeader, delimiter:delim};
  }
  function guessMapping(parsed){
    var g = {};
    var patterns = {
      学号: /学号|student\s*id|^id$|^sno$|^no\./i,
      姓名: /姓名|名字|^name$/i,
      专业: /专业|major|院系/i,
      状态: /状态|考勤|status/i,
      备注: /备注|说明|note|remark/i,
      序号: /序号|^no\.?$|编号|index|序/i
    };
    ["学号", "姓名", "专业", "状态", "备注", "序号"].forEach(function(k){
      for(var i = 0; i < parsed.header.length; i++){
        if(g[k] === undefined && patterns[k].test(trim(parsed.header[i]))) g[k] = i;
      }
    });
    if(!parsed.hasHeader){
      if(parsed.header.length >= 4){ g.序号 = 0; g.学号 = 1; g.姓名 = 2; g.专业 = 3; }
      else if(parsed.header.length === 3){ g.学号 = 0; g.姓名 = 1; g.专业 = 2; }
      else if(parsed.header.length === 2){ g.学号 = 0; g.姓名 = 1; }
    }
    return g;
  }

  /* ---------------- 存取与 JSON ---------------- */
  function loadLocal(){
    try {
      var raw = localStorage.getItem(STORE_KEY);
      var data = raw ? JSON.parse(raw) : null;
      return data && Array.isArray(data.学生) ? data : null;
    } catch(e){ return null; }
  }
  function saveLocal(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(state.roster));
      return true;
    } catch(e){
      toast("本机存储不可用，状态可能无法保留", "warn");
      return false;
    }
  }
  function hasRoster(){ return state.roster.学生.length > 0; }
  function rosterJson(){
    return JSON.stringify({
      课程: state.roster.课程 || "信息系统分析与设计",
      更新时间: state.roster.更新时间 || "",
      学生: state.roster.学生.map(function(s){
        return {
          序号: Number(s.序号) || 0,
          学号: String(s.学号 || ""),
          姓名: String(s.姓名 || ""),
          专业: String(s.专业 || ""),
          状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
          备注: String(s.备注 || "")
        };
      })
    }, null, 2);
  }
  function downloadJson(text){
    try {
      var blob = new Blob([text], {type:"application/json;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = "选课名单.json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch(e){ return false; }
  }
  /* ---- 导出到仓库：绑定目录后可一键写入 ---- */
  function openDb(){
    return new Promise(function(resolve, reject){
      if(!window.indexedDB){ reject(new Error("浏览器不支持目录记忆")); return; }
      var req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = function(){
        var db = req.result;
        if(!db.objectStoreNames.contains("settings")) db.createObjectStore("settings");
        if(!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", {keyPath:"id"});
      };
      req.onsuccess = function(){ resolve(req.result); };
      req.onerror = function(){ reject(req.error || new Error("数据库打开失败")); };
    });
  }
  function getRepoHandle(){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var req = db.transaction("settings", "readonly").objectStore("settings").get("repoDir");
        req.onsuccess = function(){ resolve(req.result || null); };
        req.onerror = function(){ reject(req.error); };
      });
    }).catch(function(){ return null; });
  }
  function setRepoHandle(handle){
    return openDb().then(function(db){
      return new Promise(function(resolve, reject){
        var tx = db.transaction("settings", "readwrite");
        tx.objectStore("settings").put(handle, "repoDir");
        tx.oncomplete = function(){ resolve(true); };
        tx.onerror = function(){ reject(tx.error); };
      });
    }).catch(function(){ return false; });
  }
  function canWrite(handle){
    if(!handle || !handle.queryPermission) return Promise.resolve(false);
    return handle.queryPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function askWrite(handle){
    if(!handle || !handle.requestPermission) return Promise.resolve(false);
    return handle.requestPermission({mode:"readwrite"}).then(function(p){ return p === "granted"; }).catch(function(){ return false; });
  }
  function writeToDir(handle, text){
    return handle.getFileHandle(REPO_FILE, {create:true})
      .then(function(fh){ return fh.createWritable(); })
      .then(function(w){ return w.write(text).then(function(){ return w.close(); }); });
  }
  function updateRepoState(){
    var el = byId("cfRepoState");
    if(!el) return;
    if(!window.showDirectoryPicker){ el.textContent = "本地目录：当前浏览器不支持直接写入，可使用下载方式。"; return; }
    getRepoHandle().then(function(h){
      if(!h){ el.textContent = "本地目录：尚未绑定，点「写入本地目录」时选择 ISAD 仓库根目录。"; return; }
      canWrite(h).then(function(ok){
        el.textContent = ok ? "本地目录：已绑定，可一键写入 " + REPO_FILE + "。" : "本地目录：已绑定，写入时会请求重新授权。";
      });
    });
  }
  function saveToRepo(forcePick){
    var text = rosterJson();
    if(!hasRoster()){ openImport(); return; }
    if(!window.showDirectoryPicker){
      downloadJson(text);
      toast("当前浏览器不支持直接写入目录，已下载 " + REPO_FILE);
      return;
    }
    getRepoHandle().then(function(handle){
      if(forcePick || !handle) return null;
      return canWrite(handle).then(function(ok){
        if(ok) return handle;
        return askWrite(handle).then(function(ok2){ return ok2 ? handle : null; });
      });
    }).then(function(handle){
      if(handle) return handle;
      return window.showDirectoryPicker({id:"isad-repo", mode:"readwrite"}).then(function(picked){
        return setRepoHandle(picked).then(function(){ return picked; });
      });
    }).then(function(handle){
      if(!handle) return;
      return writeToDir(handle, text).then(function(){
        toast("已写入仓库目录：" + REPO_FILE);
        updateRepoState();
      });
    }).catch(function(e){
      if(e && e.name === "AbortError"){ toast("已取消导出", "warn"); return; }
      downloadJson(text);
      toast("直接写入失败，已改为下载 JSON", "warn");
    });
  }
  function loadXlsxLib(){
    if(window.XLSX) return Promise.resolve(window.XLSX);
    if(state.xlsxPromise) return state.xlsxPromise;
    state.xlsxPromise = new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = XLSX_LIB;
      s.onload = function(){ window.XLSX ? resolve(window.XLSX) : reject(new Error("解析库未就绪")); };
      s.onerror = function(){ state.xlsxPromise = null; reject(new Error("解析库加载失败")); };
      document.head.appendChild(s);
    });
    return state.xlsxPromise;
  }
  function loadFromRepo(silent){
    return fetch(ROSTER_URL + "?t=" + Date.now(), {cache:"no-store"})
      .then(function(r){ if(!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function(data){
        var arr = normalizeData(data);
        if(!arr.length) throw new Error("仓库名单为空");
        state.roster.学生 = arr.map(function(s, i){
          return {
            序号: s.序号 || (i + 1),
            学号: trim(s.学号),
            姓名: trim(s.姓名),
            专业: trim(s.专业),
            状态: STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常",
            备注: trim(s.备注)
          };
        });
        state.roster.更新时间 = (data && data.更新时间) || new Date().toLocaleString("zh-CN");
        saveLocal();
        refreshRosterRows();
        if(!silent) toast("已从仓库载入 " + arr.length + " 人");
        return arr.length;
      })
      .catch(function(e){
        if(!silent) toast("读取仓库名单失败：" + e.message, "warn");
        throw e;
      });
  }

  /* ---------------- 上传到线上仓库（GitHub Contents API） ---------------- */
  function toBase64(str){
    if(window.TextEncoder){
      var bytes = new TextEncoder().encode(str), bin = "";
      for(var i = 0; i < bytes.length; i += 0x8000){
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      }
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }
  function ghHeaders(token){
    return {
      "Authorization": "Bearer " + token,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json"
    };
  }
  function ghTarget(){
    var t = {owner:"", repo:GH_REPO, branch:GH_BRANCH};
    try {
      var raw = localStorage.getItem(GH_CONFIG_KEY);
      if(raw){
        var o = JSON.parse(raw) || {};
        if(o.owner) t.owner = trim(o.owner);
        if(o.repo) t.repo = trim(o.repo);
        if(o.branch) t.branch = trim(o.branch);
      }
    } catch(e){}
    return t;
  }
  function saveGhTarget(t){
    try { localStorage.setItem(GH_CONFIG_KEY, JSON.stringify({owner:t.owner, repo:t.repo, branch:t.branch})); } catch(e){}
  }
  function ghApi(t){ return "https://api.github.com/repos/" + encodeURIComponent(t.owner) + "/" + encodeURIComponent(t.repo); }
  function ghPath(file){ return String(file || REPO_FILE).split("/").map(encodeURIComponent).join("/"); }
  function validateGhTarget(t){
    if(window.ClassFlowArchive && typeof window.ClassFlowArchive.validateTarget === "function"){
      return window.ClassFlowArchive.validateTarget(t.owner, t.repo);
    }
    if(t.repo !== GH_REPO || !t.owner || /^DSDH-/i.test(t.owner)){
      return {ok:false, reason:"目标仓库不在白名单内：" + (t.owner ? t.owner + "/" : "") + t.repo};
    }
    return {ok:true, reason:"ok"};
  }
  function getOnlineSha(token){
    var t = ghTarget();
    return fetch(ghApi(t) + "/contents/" + ghPath(REPO_FILE) + "?ref=" + encodeURIComponent(t.branch), {headers:ghHeaders(token)})
      .then(function(r){
        if(r.status === 200) return r.json().then(function(j){ return j.sha || null; });
        if(r.status === 404) return null;
        if(r.status === 401) throw new Error("令牌无效或已过期");
        if(r.status === 403) throw new Error("没有访问权限或请求过于频繁");
        throw new Error("HTTP " + r.status);
      });
  }
  function putOnline(token, text, sha){
    var t = ghTarget();
    var payload = {message:"ClassFlow: 更新选课名单", content:toBase64(text), branch:t.branch};
    if(sha) payload.sha = sha;
    return fetch(ghApi(t) + "/contents/" + ghPath(REPO_FILE), {
      method:"PUT", headers:ghHeaders(token), body:JSON.stringify(payload)
    }).then(function(r){
      return r.json().then(function(j){
        var failed = (typeof r.status === "number") ? (r.status >= 400) : !r.ok;
        if(failed) throw new Error(j.message || ("HTTP " + (r.status || "")));
        return j;
      });
    });
  }
  function getToken(){
    if(state.githubToken) return state.githubToken;
    try { return sessionStorage.getItem(GH_TOKEN_KEY) || ""; } catch(e){ return ""; }
  }
  function openUploadModal(){
    var token = getToken();
    var t = ghTarget();
    var body =
      '<p class="cf-sub">写入目标受白名单约束：仅允许 <code>' + esc(GH_REPO) + '</code>（<code>' + esc(GH_BRANCH) + '</code> 分支），写入课程/生产仓库会被拒绝。以下是名单上传（<code>' + esc(REPO_FILE) + '</code>），<b>不会脱敏</b>，真实名单请勿上传。</p>' +
      '<label class="cf-field"><span>GitHub 用户名（仓库 owner）</span>' +
        '<input type="text" id="cfGhOwner" autocomplete="off" spellcheck="false" placeholder="your-github-name" value="' + esc(t.owner) + '">' +
      '</label>' +
      '<label class="cf-field"><span>GitHub Personal Access Token</span>' +
        '<input type="password" id="cfToken" autocomplete="off" spellcheck="false" placeholder="ghp_… 或 github_pat_…" value="' + esc(token) + '">' +
      '</label>' +
      '<label class="cf-check"><input type="checkbox" id="cfRememberToken"' + (token ? " checked" : "") + '> 本次会话记住令牌（只存于浏览器会话，不写入本地文件）</label>' +
      '<p class="cf-sub">令牌需对该仓库有 Contents 写权限：经典 token 勾选 <code>repo</code>；fine-grained token 授予该仓库 <code>Contents: write</code>。' +
        '<a href="https://github.com/settings/tokens/new?scopes=repo&description=ISAD%20ClassFlow" target="_blank" rel="noopener noreferrer">创建令牌 →</a></p>' +
      '<p class="cf-sub" id="cfUploadStatus">令牌只用于调用 GitHub API，不会随名单内容上传。</p>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="doUpload">上传并提交</button>';
    openModal("上传到线上仓库", body, foot);
  }
  function performUpload(){
    var input = byId("cfToken");
    var token = input ? input.value.trim() : "";
    if(!token){ toast("请输入 GitHub 令牌", "warn"); return; }
    var ownerEl = byId("cfGhOwner");
    var owner = ownerEl ? ownerEl.value.trim() : "";
    if(!owner || /[^A-Za-z0-9-]/.test(owner)){ toast("请填写正确的 GitHub 用户名（仓库 owner）", "warn"); return; }
    var target = {owner:owner, repo:GH_REPO, branch:GH_BRANCH};
    var check = validateGhTarget(target);
    if(!check.ok){
      var st0 = byId("cfUploadStatus");
      if(st0) st0.textContent = "写入被拒绝：" + check.reason;
      toast("写入被拒绝：" + check.reason, "warn");
      return;
    }
    saveGhTarget(target);
    state.githubToken = token;
    try {
      if(byId("cfRememberToken").checked) sessionStorage.setItem(GH_TOKEN_KEY, token);
      else sessionStorage.removeItem(GH_TOKEN_KEY);
    } catch(e){}
    var status = byId("cfUploadStatus");
    status.textContent = "正在检查线上文件…";
    var text = rosterJson();
    getOnlineSha(token).then(function(sha){
      status.textContent = "正在提交到 GitHub…";
      return putOnline(token, text, sha);
    }).then(function(res){
      var url = res.html_url || ("https://github.com/" + target.owner + "/" + target.repo + "/blob/" + target.branch + "/" + ghPath(REPO_FILE));
      status.innerHTML = '✓ 已上传并提交 · <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">查看线上文件 →</a>';
      status.className = "cf-sub cf-ok-inline";
      toast("已上传到线上仓库");
    }).catch(function(e){
      var msg = (e && e.message) || "未知错误";
      if(msg.indexOf("fetch") > -1 || msg.indexOf("Failed") > -1) msg = "网络请求失败，请检查网络后重试";
      status.textContent = "上传失败：" + msg;
      status.className = "cf-sub";
      toast("上传失败：" + msg, "warn");
    });
  }

  /* ---------------- 悬浮条 ---------------- */
  function initDock(){
    if(byId("cfDock")) return;
    var dock = document.createElement("aside");
    dock.id = "cfDock";
    dock.className = "cf-dock";
    dock.setAttribute("aria-label", "ClassFlow 课堂工具");
    dock.innerHTML =
      '<div class="cf-tools" id="cfTools" hidden>' +
        '<button type="button" class="cf-tool" data-cf="roster"><span class="cf-ico">名</span><span>名单</span></button>' +
        '<button type="button" class="cf-tool" data-cf="live"><span class="cf-ico">互</span><span>互动</span></button>' +
        '<button type="button" class="cf-tool" data-cf="danmaku" aria-pressed="false"><span class="cf-ico">弹</span><span>弹幕</span></button>' +
        '<button type="button" class="cf-tool" data-cf="practice"><span class="cf-ico">练</span><span>练习</span></button>' +
        '<button type="button" class="cf-tool" data-cf="export" title="上传到线上仓库（GitHub）"><span class="cf-ico">云</span><span>上传</span></button>' +
      '</div>' +
      '<button type="button" class="cf-toggle" id="cfToggle" aria-expanded="false" aria-controls="cfTools" aria-label="展开 ClassFlow 课堂工具">' +
        '<span class="cf-mark">CF</span><span class="cf-name">ClassFlow</span><span class="cf-arrow" aria-hidden="true">›</span>' +
      '</button>';
    document.body.appendChild(dock);

    byId("cfToggle").addEventListener("click", function(){
      var tools = byId("cfTools");
      var open = tools.hidden;
      tools.hidden = !open;
      dock.classList.toggle("open", open);
      this.setAttribute("aria-expanded", String(open));
      this.setAttribute("aria-label", (open ? "收起" : "展开") + " ClassFlow 课堂工具");
      if(open && !hasRoster() && isHomepage()){
        var prompted = false;
        try { prompted = sessionStorage.getItem(SESSION_KEY) === "1"; } catch(e){}
        if(!prompted){
          try { sessionStorage.setItem(SESSION_KEY, "1"); } catch(e){}
          openImport();
        }
      }
    });

    dock.addEventListener("click", function(e){
      var btn = e.target.closest ? e.target.closest(".cf-tool") : null;
      if(!btn) return;
      var action = btn.getAttribute("data-cf");
      if(action === "roster"){ hasRoster() ? openRoster() : openImport(); }
      else if(action === "live") openLiveEntry();
      else if(action === "danmaku") toggleDanmaku(btn);
      else if(action === "practice") openPractice();
      else if(action === "export") openUploadModal();
    });
  }

  /* ---------------- 弹窗 ---------------- */
  function ensureModal(){
    if(state.modal) return state.modal;
    var m = document.createElement("div");
    m.className = "cf-modal";
    m.id = "cfModal";
    m.hidden = true;
    m.setAttribute("role", "dialog");
    m.setAttribute("aria-modal", "true");
    m.setAttribute("aria-labelledby", "cfModalTitle");
    m.innerHTML =
      '<div class="cf-modal-card">' +
        '<header class="cf-modal-head"><h3 class="cf-modal-title" id="cfModalTitle"></h3>' +
        '<button type="button" class="cf-modal-close" data-cf-modal="close" aria-label="关闭弹窗">×</button></header>' +
        '<div class="cf-modal-body"></div><footer class="cf-modal-foot"></footer>' +
      '</div>';
    document.body.appendChild(m);
    state.modal = m;
    m.addEventListener("click", function(e){
      if(e.target === m) closeModal();
    });
    m.querySelector(".cf-modal-close").addEventListener("click", closeModal);
    document.addEventListener("keydown", function(e){
      if(!state.modal || state.modal.hidden) return;
      if(e.key === "Escape"){ closeModal(); return; }
      if(e.key !== "Tab") return;
      var f = state.modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]');
      if(!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if(e.shiftKey && document.activeElement === first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    });
    return m;
  }
  function wireFoot(){
    var foot = state.modal.querySelector(".cf-modal-foot");
    function handle(e){
      var b = e.target.closest ? e.target.closest("[data-cf-modal]") : null;
      if(!b) return;
      var a = b.getAttribute("data-cf-modal");
      if(a === "close") closeModal();
      else if(a === "liveEnter") enterLive();
      else if(a === "liveSwitch"){ cloud().clearIdentity(); stopLiveSync(); closeModal(); openLiveEntry(); }
      else if(a === "livePublish"){
        var stem = byId("cfQStem"), opts = byId("cfQOpts"), ans = byId("cfQAnswer");
        if(!stem || !stem.value.trim()){ toast("请输入题干", "warn"); return; }
        var list = opts.value.split(/\r?\n/).map(function(x){ return x.trim(); }).filter(Boolean);
        if(list.length < 2){ toast("至少填写两个选项", "warn"); return; }
        cloud().publishQuestion({stem:stem.value, options:list, answer_index:ans.value}).then(function(){
          toast("题目已发布给学生端"); stem.value = ""; opts.value = ""; refreshTeacherList();
        }).catch(function(err){ toast(err.message, "warn"); });
      }
      else if(a === "liveSend") sendLive();
      else if(a === "liveBack") openTeacherPanel(liveIdentity());
      else if(a === "liveRetry"){ toast("正在重试同步…"); startLiveSync(); }
      else if(a === "archiveSession") archiveSession();
      else if(a === "flushQueue") flushQueueAction();
      else if(a === "viewAudit") openAuditModal();
      else if(a === "statsCsv") exportStatsCsv();
      else if(a === "save") openUploadModal();
      else if(a === "doUpload") performUpload();
      else if(a === "localSave") saveToRepo();
      else if(a === "download"){ downloadJson(rosterJson()); toast("已下载 选课名单.json"); }
      else if(a === "roster") openRoster();
      else if(a === "import") openImport();
      else if(a === "reload") loadFromRepo(false).catch(function(){});
      else if(a === "rebind") saveToRepo(true);  /* 本地目录备用路径 */
      else if(a === "send"){
        var input = byId("cfDanmakuText");
        if(input && input.value.trim()){ shoot(input.value.trim()); input.value = ""; input.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
      else if(a === "stop"){
        var dockBtn = document.querySelector('#cfDock [data-cf="danmaku"]');
        closeModal();
        toggleDanmaku(dockBtn);
      }
      else if(a === "clear"){
        if(confirm("确定清空本机名单吗？仓库中的 JSON 文件不会被删除。")){
          state.roster.学生 = [];
          state.roster.更新时间 = "";
          saveLocal();
          closeModal();
          toast("名单已清空");
        }
      }
    }
    foot.onclick = handle;
    var mb = state.modal.querySelector(".cf-modal-body");
    if(mb) mb.addEventListener("click", handle);
  }
  function openModal(title, bodyHtml, footHtml){
    var m = ensureModal();
    state.lastFocus = document.activeElement;
    m.querySelector(".cf-modal-title").textContent = title;
    var oldBody = m.querySelector(".cf-modal-body");
    var freshBody = oldBody.cloneNode(false);
    oldBody.parentNode.replaceChild(freshBody, oldBody);
    freshBody.innerHTML = bodyHtml;
    m.querySelector(".cf-modal-foot").innerHTML = footHtml || "";
    m.hidden = false;
    document.body.classList.add("cf-lock");
    wireFoot();
    var f = m.querySelector(".cf-modal-body button, .cf-modal-body input, .cf-modal-body textarea, .cf-modal-body select");
    if(f) f.focus();
    return m;
  }
  function closeModal(){
    if(!state.modal || state.modal.hidden) return;
    state.modal.hidden = true;
    document.body.classList.remove("cf-lock");
    stopLiveSync();   /* FR-10：关闭互动面板即停止轮询与可见性监听，避免定时器空转叠加 */
    if(state.lastFocus && typeof state.lastFocus.focus === "function") state.lastFocus.focus();
    state.lastFocus = null;
  }

  /* ---------------- 导入名单 ---------------- */
  function openImport(){
    var body =
      '<p class="cf-sub">支持 Excel 复制粘贴（制表符分隔）、<b>.xls / .xlsx</b> 工作簿、CSV / TSV / TXT / JSON 文件；首行可以是表头。导入后生成 <code>选课名单.json</code>。</p>' +
      '<label class="cf-field"><span>粘贴名单</span><textarea id="cfInput" rows="8" spellcheck="false" placeholder="序号,学号,姓名,专业&#10;1,2503408001,张三,信息资源管理&#10;2,2503408002,李四,图书馆学"></textarea></label>' +
      '<label class="cf-field"><span>或选择文件（.xls / .xlsx / .csv / .tsv / .txt / .json）</span><input type="file" id="cfFile" accept=".xls,.xlsx,.csv,.tsv,.txt,.json,text/csv,application/json,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"></label>' +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<div id="cfPreview" class="cf-preview" hidden></div>';
    var foot =
      '<label class="cf-check"><input type="radio" name="cfMode" value="replace" checked> 替换现有名单</label>' +
      '<label class="cf-check"><input type="radio" name="cfMode" value="append"' + (hasRoster() ? "" : " disabled") + '> 追加到现有名单</label>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" id="cfParse">解析并预览</button>';
    var m = openModal("导入选课名单", body, foot);
    updateRepoState();

    byId("cfFile").addEventListener("change", function(e){
      var file = e.target.files && e.target.files[0];
      if(!file) return;
      var name = file.name.toLowerCase();
      var reader = new FileReader();
      if(/\.(xls|xlsx)$/.test(name)){
        reader.onload = function(){
          loadXlsxLib().then(function(XLSX){
            var wb = XLSX.read(new Uint8Array(reader.result), {type:"array"});
            var sheet = wb.SheetNames[0];
            if(!sheet) throw new Error("工作簿中没有工作表");
            var csv = XLSX.utils.sheet_to_csv(wb.Sheets[sheet], {blankrows:false});
            byId("cfInput").value = csv;
            toast("已读取工作表“" + sheet + "”，请点击“解析并预览”");
          }).catch(function(err){
            toast("Excel 读取失败：" + err.message + "；可另存为 CSV 后导入", "warn");
          });
        };
        reader.onerror = function(){ toast("文件读取失败", "warn"); };
        reader.readAsArrayBuffer(file);
        return;
      }
      reader.onload = function(){ byId("cfInput").value = String(reader.result || ""); toast("文件已读入，请点击“解析并预览”"); };
      reader.onerror = function(){ toast("文件读取失败", "warn"); };
      reader.readAsText(file, "UTF-8");
    });
    byId("cfParse").addEventListener("click", function(){
      var text = byId("cfInput").value;
      if(!text.trim()){ toast("请先粘贴名单或选择文件", "warn"); return; }
      var parsed;
      try { parsed = parseRosterText(text); }
      catch(err){ toast(err.message, "warn"); return; }
      if(!parsed.rows.length){ toast("没有读到数据行", "warn"); return; }
      renderPreview(parsed);
    });
  }
  function renderPreview(parsed){
    var box = byId("cfPreview");
    if(!box) return;
    var guess = guessMapping(parsed);
    var keys = ["序号", "学号", "姓名", "专业", "状态", "备注"];
    var selects = parsed.header.map(function(h, i){
      return '<select data-col="' + i + '" aria-label="第' + (i + 1) + '列映射">' +
        '<option value="">不使用</option>' +
        keys.map(function(k){ return '<option value="' + k + '"' + (guess[k] === i ? " selected" : "") + '>' + k + "</option>"; }).join("") +
        "</select>";
    }).join("");
    var head = "<tr>" + selects + "</tr><tr>" + parsed.header.map(function(h){ return "<th>" + esc(h) + "</th>"; }).join("") + "</tr>";
    var body = parsed.rows.slice(0, 8).map(function(row){
      return "<tr>" + row.map(function(c){ return "<td>" + esc(c) + "</td>"; }).join("") + "</tr>";
    }).join("");
    box.innerHTML =
      '<div class="cf-preview-head">识别到 ' + parsed.rows.length + " 行 · 请在第一行下拉框确认列对应关系（下方预览前 8 行）</div>" +
      '<div class="cf-table-scroll"><table class="cf-table cf-preview-table"><thead>' + head + "</thead><tbody>" + body + "</tbody></table></div>" +
      '<button type="button" class="cf-btn" id="cfConfirm">确认导入</button>';
    box.hidden = false;
    byId("cfConfirm").addEventListener("click", function(){ confirmImport(parsed); });
    box.scrollIntoView({behavior:"smooth", block:"nearest"});
  }
  function confirmImport(parsed){
    var mapping = {};
    var sels = byId("cfPreview").querySelectorAll("select[data-col]");
    Array.prototype.forEach.call(sels, function(s){
      if(s.value) mapping[s.value] = parseInt(s.getAttribute("data-col"), 10);
    });
    if(mapping.学号 === undefined && mapping.姓名 === undefined){
      toast("请至少指定“学号”或“姓名”列", "warn"); return;
    }
    var mode = "replace";
    var checked = document.querySelector('input[name="cfMode"]:checked');
    if(checked) mode = checked.value;
    if(mode === "append" && !hasRoster()) mode = "replace";

    var list = mode === "append" ? state.roster.学生.slice() : [];
    var seen = {};
    list.forEach(function(s){ if(s.学号) seen[String(s.学号)] = true; });
    var added = 0;
    parsed.rows.forEach(function(row){
      var sid = mapping.学号 !== undefined ? trim(row[mapping.学号]) : "";
      var name = mapping.姓名 !== undefined ? trim(row[mapping.姓名]) : "";
      if(!sid && !name) return;
      if(sid && seen[sid]) return;
      var rawStatus = mapping.状态 !== undefined ? trim(row[mapping.状态]) : "";
      var major = mapping.专业 !== undefined ? trim(row[mapping.专业]) : "";
      var remark = mapping.备注 !== undefined ? trim(row[mapping.备注]) : "";
      var no = mapping.序号 !== undefined ? trim(row[mapping.序号]) : "";
      list.push({
        序号: no || (list.length + 1),
        学号: sid || ("—" + (list.length + 1)),
        姓名: name || "（未填）",
        专业: major,
        状态: STATUS.indexOf(rawStatus) > -1 ? rawStatus : "正常",
        备注: remark
      });
      if(sid) seen[sid] = true;
      added++;
    });
    if(!added){ toast("没有可导入的有效行，请检查列映射", "warn"); return; }
    list.forEach(function(s, i){ s.序号 = i + 1; });
    state.roster.学生 = list;
    state.roster.更新时间 = new Date().toLocaleString("zh-CN");
    saveLocal();
    var json = rosterJson();
    downloadJson(json);
    showImportSuccess(added, json);
  }
  function showImportSuccess(added, json){
    var m = state.modal;
    m.querySelector(".cf-modal-title").textContent = "导入完成";
    m.querySelector(".cf-modal-body").innerHTML =
      '<div class="cf-ok"><b>✓ 已导入 ' + added + " 条记录</b>" +
      "<p>已生成 <code>选课名单.json</code>，包含序号、学号、姓名、专业（另含状态、备注），并自动下载了一份。</p>" +
      '<p class="cf-sub">点击下方「上传到线上仓库」，用有写权限的 GitHub 令牌即可把 <code>选课名单.json</code> 直接提交到线上仓库；也可写入本地目录或下载后手动提交。</p></div>' +
      '<pre class="cf-json-preview">' + esc(json.slice(0, 1200)) + (json.length > 1200 ? "\n…" : "") + "</pre>";
    m.querySelector(".cf-modal-foot").innerHTML =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">重新下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="roster">查看全班名单</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    wireFoot();
  }

  /* ---------------- 全班名单与考勤状态 ---------------- */
  function statsHtml(){
    var c = {全部:state.roster.学生.length};
    STATUS.forEach(function(s){ c[s] = 0; });
    state.roster.学生.forEach(function(s){
      var k = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      c[k]++;
    });
    var keys = ["全部"].concat(STATUS);
    return '<div class="cf-stats">' + keys.map(function(k){
      return '<span class="cf-stat">' + k + " <b>" + c[k] + "</b></span>";
    }).join("") + "</div>";
  }
  function rowsHtml(){
    var kw = state.rosterView.keyword.toLowerCase();
    var filter = state.rosterView.filter;
    var rows = [];
    state.roster.学生.forEach(function(s, i){
      if(filter !== "全部" && (STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常") !== filter) return;
      var hay = [s.序号, s.学号, s.姓名, s.专业, s.备注].join(" ").toLowerCase();
      if(kw && hay.indexOf(kw) < 0) return;
      rows.push({i:i, s:s});
    });
    if(!rows.length) return '<tr><td colspan="6" class="cf-empty">没有符合条件的学生</td></tr>';
    return rows.map(function(r){
      var s = r.s, st = STATUS.indexOf(s.状态) > -1 ? s.状态 : "正常";
      return "<tr>" +
        "<td>" + esc(s.序号) + "</td>" +
        "<td>" + esc(s.学号) + "</td>" +
        "<td><b>" + esc(s.姓名) + "</b></td>" +
        "<td>" + esc(s.专业) + "</td>" +
        '<td><select class="cf-status cf-s-' + STATUS_CODE[st] + '" data-status="' + r.i + '" aria-label="' + esc(s.姓名) + '的考勤状态">' +
          STATUS.map(function(k){ return '<option value="' + k + '"' + (k === st ? " selected" : "") + ">" + k + "</option>"; }).join("") +
        "</select></td>" +
        '<td><input class="cf-remark" data-remark="' + r.i + '" value="' + esc(s.备注) + '" placeholder="备注" aria-label="' + esc(s.姓名) + '的备注"></td>' +
      "</tr>";
    }).join("");
  }
  function refreshRosterRows(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var body = m.querySelector(".cf-modal-body");
    var tbody = byId("cfRosterRows");
    if(!body || !tbody) return;
    tbody.innerHTML = rowsHtml();
    var stats = byId("cfStats");
    if(stats) stats.innerHTML = statsHtml();
    Array.prototype.forEach.call(body.querySelectorAll(".cf-chip"), function(chip){
      chip.classList.toggle("on", chip.getAttribute("data-filter") === state.rosterView.filter);
    });
  }
  function openRoster(){
    state.rosterView = {filter:"全部", keyword:""};
    var body =
      '<div id="cfStats">' + statsHtml() + "</div>" +
      '<div class="cf-toolbar"><input id="cfSearch" class="cf-search" type="search" placeholder="搜索学号 / 姓名 / 专业" aria-label="搜索名单">' +
      '<div class="cf-chips">' + ["全部"].concat(STATUS).map(function(k){
        return '<button type="button" class="cf-chip' + (k === "全部" ? " on" : "") + '" data-filter="' + k + '">' + k + "</button>";
      }).join("") + "</div></div>" +
      '<div class="cf-table-scroll"><table class="cf-table"><thead><tr>' +
        "<th>序号</th><th>学号</th><th>姓名</th><th>专业</th><th>状态</th><th>备注</th>" +
      "</tr></thead><tbody id=\"cfRosterRows\">" + rowsHtml() + "</tbody></table></div>" +
      '<p class="cf-sub" id="cfRepoState"></p>' +
      '<p class="cf-sub">状态与备注保存在本机浏览器；上传到线上仓库后全班可见。更新时间：' + esc(state.roster.更新时间 || "—") + "</p>";
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="save">上传到线上仓库</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="localSave">写入本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="download">下载 JSON</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="rebind">换本地目录</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="reload">从仓库载入</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="import">重新导入</button>' +
      '<button type="button" class="cf-btn danger" data-cf-modal="clear">清空名单</button>';
    var m = openModal("全班名单 · 考勤标记", body, foot);
    updateRepoState();
    var mb = m.querySelector(".cf-modal-body");
    mb.addEventListener("input", function(e){
      if(e.target.id === "cfSearch"){
        state.rosterView.keyword = e.target.value.trim();
        refreshRosterRows();
      }
      if(e.target.matches && e.target.matches("[data-remark]")){
        var i = parseInt(e.target.getAttribute("data-remark"), 10);
        if(state.roster.学生[i]){
          state.roster.学生[i].备注 = e.target.value;
          state.roster.更新时间 = new Date().toLocaleString("zh-CN");
          saveLocal();
        }
      }
    });
    mb.addEventListener("change", function(e){
      if(!e.target.matches || !e.target.matches("[data-status]")) return;
      var i = parseInt(e.target.getAttribute("data-status"), 10);
      var s = state.roster.学生[i];
      if(!s) return;
      s.状态 = e.target.value;
      s.备注 = s.备注 || "";
      state.roster.更新时间 = new Date().toLocaleString("zh-CN");
      saveLocal();
      e.target.className = "cf-status cf-s-" + (STATUS_CODE[s.状态] || "other");
      refreshRosterRows();
      toast(s.姓名 + " 已标记为“" + s.状态 + "”");
    });
    mb.addEventListener("click", function(e){
      var chip = e.target.closest ? e.target.closest("[data-filter]") : null;
      if(!chip) return;
      state.rosterView.filter = chip.getAttribute("data-filter");
      refreshRosterRows();
    });
  }

  /* ---------------- 云端师生互动 ---------------- */
  function hasCloud(){ return !!cloud(); }
  function liveIdentity(){ return hasCloud() ? cloud().getIdentity() : null; }

  function openLiveEntry(){
    if(!hasCloud()){ toast("互动模块未加载", "warn"); return; }
    var id = liveIdentity();
    if(id){ openLivePanel(); return; }
    var body =
      '<p class="cf-sub">输入课堂号与昵称即可进入；同一课堂号内学生弹幕与答题实时汇聚到教师端（约 2 秒同步）。</p>' +
      '<label class="cf-field"><span>身份</span><select id="cfLiveRole">' +
        '<option value="student">学生（发弹幕 / 答题）</option>' +
        '<option value="teacher">教师（发布题目 / 管理弹幕）</option>' +
      '</select></label>' +
      '<label class="cf-field"><span>课堂号</span><input id="cfLiveRoom" type="text" maxlength="24" value="' + esc(cloud().config.defaultRoom) + '" placeholder="ISAD"></label>' +
      '<label class="cf-field"><span>昵称 / 姓名</span><input id="cfLiveName" type="text" maxlength="40" placeholder="例如：张三"></label>' +
      '<div id="cfTeacherGate" hidden><label class="cf-field"><span>教师口令</span><input id="cfTeacherCode" type="password" autocomplete="off" placeholder="教师演示口令"></label>' +
      '<p class="cf-sub">教师口令仅用于本机切换演示角色，不写入云端、不作安全鉴权。</p></div>';
    var foot =
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">取消</button>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveEnter">进入课堂</button>';
    openModal("进入课堂互动", body, foot);
    var role = byId("cfLiveRole");
    role.addEventListener("change", function(){ byId("cfTeacherGate").hidden = role.value !== "teacher"; });
  }
  function enterLive(){
    var role = byId("cfLiveRole").value;
    var room = byId("cfLiveRoom").value.trim();
    var name = byId("cfLiveName").value.trim();
    if(!name){ toast("请输入昵称", "warn"); return; }
    if(role === "teacher" && !cloud().checkTeacherCode(byId("cfTeacherCode").value)){
      toast("教师口令不正确", "warn"); return;
    }
    cloud().setIdentity(role, room, name);
    startLiveSync();
    openLivePanel();
    toast("已进入课堂：" + (room || cloud().config.defaultRoom));
  }
  /* ---------------- 同步健壮化（MOD-04，FR-07–FR-11） ---------------- */
  function todayShanghai(){
    return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }
  function getPseudoId(){
    var pid = "";
    try { pid = localStorage.getItem(PSEUDO_KEY) || ""; } catch(e){}
    if(/^stu_[0-9a-f]{8}$/.test(pid)) return pid;
    var bytes = new Uint8Array(4);
    if(window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for(var i = 0; i < 4; i++) bytes[i] = Math.floor(Math.random() * 256);
    var hexs = "";
    for(var j = 0; j < bytes.length; j++) hexs += (bytes[j] < 16 ? "0" : "") + bytes[j].toString(16);
    pid = "stu_" + hexs;
    try { localStorage.setItem(PSEUDO_KEY, pid); } catch(e){}
    return pid;
  }
  function loadCursor(room){
    try {
      var raw = sessionStorage.getItem(CURSOR_KEY);
      var o = raw ? JSON.parse(raw) : null;
      if(o && o.room === room && Number(o.lastDm) >= 0 && Number(o.lastQ) >= 0){
        state.live.lastDm = Number(o.lastDm) || 0;
        state.live.lastQ = Number(o.lastQ) || 0;
        state.live.cursorRoom = room;
        return;
      }
    } catch(e){}
    state.live.lastDm = 0;
    state.live.lastQ = 0;
    state.live.cursorRoom = room;
  }
  function saveCursor(){
    try {
      sessionStorage.setItem(CURSOR_KEY, JSON.stringify({
        room: state.live.cursorRoom, lastDm: state.live.lastDm, lastQ: state.live.lastQ
      }));
    } catch(e){}
  }
  function recomputeSyncState(){
    if(state.live.downDm || state.live.downQ) state.live.syncState = "degraded";
    else if(state.live.failDm > 0 || state.live.failQ > 0) state.live.syncState = "retry";
    else if(state.live.dmStop || state.live.qStop) state.live.syncState = "ok";
    else state.live.syncState = "idle";
    updateSyncBar();
  }
  function updateSyncBar(){
    if(!state.modal || state.modal.hidden) return;
    var bar = byId("cfSyncBar");
    if(!bar) return;
    var s = state.live.syncState;
    if(s === "degraded"){
      bar.innerHTML = '⚠ 同步已暂停（连续失败 3 次） <button type="button" class="cf-btn ghost" data-cf-modal="liveRetry">重试</button>';
    } else if(s === "retry"){
      bar.textContent = "◐ 同步重试中（" + Math.max(state.live.failDm, state.live.failQ) + "/3）";
    } else if(s === "ok"){
      bar.textContent = "● 同步正常（2 秒）";
    } else {
      bar.textContent = "○ 同步未启动";
    }
  }
  function updateArchiveBar(){
    var box = byId("cfQueueInfo");
    if(!box) return;
    var arc = window.ClassFlowArchive;
    if(!arc || typeof arc.getQueueCount !== "function"){ box.textContent = "待提交：—"; return; }
    arc.getQueueCount().then(function(n){ box.textContent = "待提交：" + n + " 项"; }).catch(function(){ box.textContent = "待提交：—"; });
  }
  function handleDmRows(rows, id){
    var fresh = 0;
    (rows || []).forEach(function(r){
      if(!r || r.id == null) return;
      if(state.live.seenIds[r.id]) return;
      if(r.id <= state.live.lastDm) return;
      state.live.seenIds[r.id] = true;
      state.live.seenOrder.push(r.id);
      if(state.live.seenOrder.length > 500){
        var old = state.live.seenOrder.shift();
        delete state.live.seenIds[old];
      }
      state.live.lastDm = Math.max(state.live.lastDm, r.id);
      fresh += 1;
      if(r.visible !== false && (id.role === "teacher" || r.nickname !== id.nickname)) shoot(r.content);
    });
    if(fresh) saveCursor();
    if(id.role === "teacher" && fresh) refreshTeacherList();
    return fresh;
  }
  function handleQRows(rows, id){
    var fresh = [];
    (rows || []).forEach(function(r){
      if(!r || r.id == null) return;
      var key = "q" + r.id;
      if(state.live.seenIds[key]) return;
      if(r.id <= state.live.lastQ) return;
      state.live.seenIds[key] = true;
      state.live.seenOrder.push(key);
      if(state.live.seenOrder.length > 500){
        var old = state.live.seenOrder.shift();
        delete state.live.seenIds[old];
      }
      state.live.lastQ = Math.max(state.live.lastQ, r.id);
      fresh.push(r);
    });
    if(fresh.length){
      saveCursor();
      if(id.role === "student") fresh.forEach(function(q){ if(q.published !== false) showIncomingQuestion(q); });
      else refreshTeacherList();
    }
    return fresh.length;
  }
  /* syncOnce(kind)：kind 为 'dm' | 'q' 时只拉单通道；缺省一次补拉两通道，返回 {dm, q} 新增条数 */
  function syncOnce(kind){
    var id = liveIdentity();
    if(!id || !hasCloud()) return Promise.resolve({dm:0, q:0});
    function doDm(){
      return cloud().fetchDanmaku(state.live.lastDm).then(function(rows){ return handleDmRows(rows, id); });
    }
    function doQ(){
      return cloud().fetchQuestions(state.live.lastQ).then(function(rows){ return handleQRows(rows, id); });
    }
    if(kind === "dm") return doDm().then(function(n){ return {dm:n, q:0}; });
    if(kind === "q") return doQ().then(function(n){ return {dm:0, q:n}; });
    return Promise.all([doDm(), doQ()]).then(function(arr){ return {dm:arr[0], q:arr[1]}; });
  }
  function onVisibility(){
    if(document.visibilityState !== "visible") return;
    var id = liveIdentity();
    if(!id || !hasCloud()) return;
    if(state.live.syncState === "degraded" || state.live.syncState === "retry"){ startLiveSync(); return; }
    syncOnce().catch(function(){});
  }
  function stopLiveSync(){
    if(state.live.dmStop){ state.live.dmStop(); state.live.dmStop = null; }
    if(state.live.qStop){ state.live.qStop(); state.live.qStop = null; }
    document.removeEventListener("visibilitychange", onVisibility);
    state.live.downDm = false;
    state.live.downQ = false;
    state.live.syncState = "idle";
  }
  function startLiveSync(){
    stopLiveSync();
    var id = liveIdentity();
    if(!id || !hasCloud()) return;
    loadCursor(id.room || cloud().config.defaultRoom);
    state.live.downDm = false;
    state.live.downQ = false;
    state.live.failDm = 0;
    state.live.failQ = 0;
    state.live.syncState = "ok";
    function opts(channel){
      return {
        maxFails: 3,
        onSuccess: function(){
          if(channel === "dm") state.live.failDm = 0; else state.live.failQ = 0;
          recomputeSyncState();
        },
        onError: function(err, n){
          if(channel === "dm") state.live.failDm = n; else state.live.failQ = n;
          recomputeSyncState();
        },
        onDegraded: function(err, n){
          if(channel === "dm"){ state.live.failDm = n; state.live.downDm = true; state.live.dmStop = null; }
          else { state.live.failQ = n; state.live.downQ = true; state.live.qStop = null; }
          recomputeSyncState();
          toast("同步已暂停（连续失败 " + n + " 次），请检查网络后点击重试", "warn");
        }
      };
    }
    state.live.dmStop = cloud().poll(function(){ return syncOnce("dm"); }, cloud().config.pollMs, opts("dm"));
    state.live.qStop = cloud().poll(function(){ return syncOnce("q"); }, cloud().config.pollMs, opts("q"));
    document.addEventListener("visibilitychange", onVisibility);
    recomputeSyncState();
  }
  function refreshTeacherList(){
    var m = state.modal;
    if(!m || m.hidden) return;
    var box = byId("cfLiveDmList");
    if(box){
      cloud().fetchDanmaku(0, 100).then(function(rows){
        box.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.nickname) + "</span>" +
            '<span class="cf-dm-text">' + esc(r.content) + "</span>" +
            (r.visible !== false ? '<button type="button" class="cf-dm-hide" data-hide="' + r.id + '">隐藏</button>' : '<span class="cf-dm-hidden">已隐藏</span>') +
            "</div>";
        }).join("") : '<div class="cf-empty">暂无弹幕</div>';
      }).catch(function(){});
    }
    var qbox = byId("cfLiveQuestionList");
    if(qbox){
      cloud().fetchQuestions(0).then(function(rows){
        qbox.innerHTML = rows.length ? rows.slice().reverse().map(function(r){
          var opts = parseOptions(r.options);
          return '<div class="cf-q-row"><b>#' + r.id + " " + esc(r.stem) + "</b>" +
            '<span class="cf-sub">' + opts.map(function(o, i){ return "ABCD"[i] + ". " + esc(o); }).join(" · ") + "</span>" +
            '<button type="button" class="cf-btn ghost" data-stats="' + r.id + '">答题统计</button>' +
            '<button type="button" class="cf-btn ghost" data-withdraw="' + r.id + '">撤回</button></div>';
        }).join("") : '<div class="cf-empty">暂无已发布题目</div>';
      }).catch(function(){});
    }
  }
  function parseOptions(raw){
    if(Array.isArray(raw)) return raw;
    try { var a = JSON.parse(raw || "[]"); return Array.isArray(a) ? a : []; } catch(e){ return []; }
  }
  /* ---------------- 答题统计与异常识别（MOD-05，FR-12 / FR-13） ---------------- */
  function computeStats(rows){
    rows = Array.isArray(rows) ? rows : [];
    var earliest = {}, counts = [0, 0, 0, 0], total = 0;
    rows.forEach(function(r){
      if(!r) return;
      var key = r.pseudo_id ? String(r.pseudo_id) : ("nick:" + String(r.display_name || ""));
      var t = String(r.created_at || "");
      if(!earliest[key] || (t && t < String(earliest[key].created_at || ""))) earliest[key] = r;
    });
    Object.keys(earliest).forEach(function(k){
      var c = Number(earliest[k].choice);
      if(c >= 0 && c < 4){ counts[c] += 1; total += 1; }
    });
    var ratios = counts.map(function(n){ return total ? Number((n / total).toFixed(4)) : 0; });
    return {total: total, rawTotal: rows.length, counts: counts, ratios: ratios, empty: total === 0};
  }
  function detectAnomalies(rows){
    rows = Array.isArray(rows) ? rows : [];
    var out = [], seen = {};
    function push(type, pseudoId, questionId, count){
      var key = type + "|" + questionId + "|" + pseudoId;
      if(seen[key]) return;
      seen[key] = true;
      out.push({type:type, pseudoId:pseudoId, questionId:questionId, count:count});
    }
    var byQ = {};
    rows.forEach(function(r){
      if(!r) return;
      var q = String(r.question_id == null ? "" : r.question_id);
      (byQ[q] = byQ[q] || []).push(r);
    });
    Object.keys(byQ).forEach(function(q){
      var list = byQ[q], p2n = {}, n2p = {}, byP = {};
      list.forEach(function(r){
        var pid = String(r.pseudo_id || r.display_name || "");
        var name = String(r.display_name || "");
        if(r.pseudo_id !== undefined && r.pseudo_id !== null && r.pseudo_id !== ""){
          (p2n[pid] = p2n[pid] || {})[name] = true;
          (n2p[name] = n2p[name] || {})[pid] = true;
        }
        (byP[pid] = byP[pid] || []).push(r);
      });
      Object.keys(byP).forEach(function(p){
        if(byP[p].length >= 2) push("duplicate", p, Number(q), byP[p].length);
      });
      Object.keys(p2n).forEach(function(p){
        if(Object.keys(p2n[p]).length >= 2) push("suspect", p, Number(q), Object.keys(p2n[p]).length);
      });
      Object.keys(n2p).forEach(function(n){
        if(Object.keys(n2p[n]).length >= 2) push("suspect", n, Number(q), Object.keys(n2p[n]).length);
      });
    });
    return out;
  }
  /* 与入仓 stats.csv 完全同口径：question_id,option_index,option_label,count,ratio,effective_total,raw_total */
  function exportCsv(rows){
    rows = Array.isArray(rows) ? rows : [];
    var lines = ["question_id,option_index,option_label,count,ratio,effective_total,raw_total"];
    var groups = {};
    rows.forEach(function(r){
      if(!r) return;
      var q = Number(r.question_id) || 0;
      (groups[q] = groups[q] || []).push(r);
    });
    Object.keys(groups).map(Number).sort(function(a, b){ return a - b; }).forEach(function(q){
      var st = computeStats(groups[q]);
      for(var i = 0; i < 4; i++){
        lines.push([q, i, "ABCD".charAt(i), st.counts[i],
          st.total ? (st.counts[i] / st.total).toFixed(4) : "", st.total, st.rawTotal].join(","));
      }
    });
    return lines.join("\n") + "\n";
  }
  function downloadText(text, name, mime){
    try {
      var blob = new Blob([text], {type: mime || "text/plain;charset=utf-8"});
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function(){ URL.revokeObjectURL(url); }, 1500);
    } catch(e){ toast("下载失败：" + e.message, "warn"); }
  }
  function exportStatsCsv(){
    var csv = exportCsv(state.live.statsRows || []);
    downloadText(csv, "stats-q" + (state.live.statsQid || 0) + ".csv", "text/csv;charset=utf-8");
    toast("已导出答题统计 CSV");
  }

  /* ---------------- 归档（MOD-06 / 08 / 09 前端入口） ---------------- */
  function loadArchive(){
    if(window.ClassFlowArchive) return Promise.resolve(window.ClassFlowArchive);
    if(state.archivePromise) return state.archivePromise;
    state.archivePromise = new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = ARCHIVE_SRC;
      s.onload = function(){ window.ClassFlowArchive ? resolve(window.ClassFlowArchive) : reject(new Error("归档模块未就绪")); };
      s.onerror = function(){ state.archivePromise = null; reject(new Error("归档模块加载失败")); };
      document.head.appendChild(s);
    });
    return state.archivePromise;
  }
  function archiveSession(){
    var id = liveIdentity();
    if(!id){ toast("请先进入课堂", "warn"); return; }
    if(id.role !== "teacher"){ toast("仅教师可归档本场次", "warn"); return; }
    var token = getToken();
    if(!token){ toast("请先在「上传」中填写 GitHub 令牌", "warn"); openUploadModal(); return; }
    var t = ghTarget();
    if(!t.owner){ toast("请先在「上传」中填写仓库 owner（GitHub 用户名）", "warn"); openUploadModal(); return; }
    var status = byId("cfArchiveStatus");
    if(status) status.textContent = "正在汇总本场次数据…";
    loadArchive().then(function(arc){
      arc.ensureSalt();
      arc.configureTarget(t.owner, t.repo, t.branch);
      var room = id.room || cloud().config.defaultRoom;
      var date = todayShanghai();
      return Promise.all([
        cloud().fetchDanmaku(0, 100).catch(function(){ return []; }),
        cloud().fetchQuestions(0).catch(function(){ return []; })
      ]).then(function(res){
        var dmRows = res[0] || [], qRows = res[1] || [];
        return Promise.all(qRows.map(function(q){
          return cloud().fetchAnswers(q.id).catch(function(){ return []; });
        })).then(function(ansSets){
          var answers = [];
          ansSets.forEach(function(list, i){
            var qid = qRows[i].id;
            (list || []).forEach(function(r){
              var copy = {};
              Object.keys(r || {}).forEach(function(k){ copy[k] = r[k]; });
              copy.question_id = qid;
              answers.push(copy);
            });
          });
          if(status) status.textContent = "正在脱敏并提交…";
          return arc.commitSession({
            room: room, date: date,
            attendance: state.roster.学生 || [],
            danmaku: dmRows, questions: qRows, answers: answers
          }, token);
        });
      });
    }).then(function(res){
      var msg = "✓ 已提交 " + res.committed.length + " 个文件" +
        (res.skipped.length ? "，跳过未变 " + res.skipped.length + " 个" : "") +
        (res.queued ? "，已暂存待补交 " + res.pending + " 项" : "");
      if(status) status.textContent = msg;
      toast(res.queued ? "归档未完成，已暂存待补交" : "归档完成", res.queued ? "warn" : "ok");
      updateArchiveBar();
    }).catch(function(err){
      var msg = (err && err.message) || "归档失败";
      if(status) status.textContent = "归档失败：" + msg;
      toast("归档失败：" + msg, "warn");
    });
  }
  function flushQueueAction(){
    var token = getToken();
    if(!token){ toast("请先填写 GitHub 令牌", "warn"); openUploadModal(); return; }
    var t = ghTarget();
    loadArchive().then(function(arc){
      arc.configureTarget(t.owner, t.repo, t.branch);
      var status = byId("cfArchiveStatus");
      if(status) status.textContent = "正在补交待提交队列…";
      return arc.flushQueue(token).then(function(res){
        if(status) status.textContent = "✓ 已补交 " + res.flushed + " 项，剩余 " + res.pending + " 项";
        toast("补交完成：成功 " + res.flushed + " 项，剩余 " + res.pending + " 项");
        updateArchiveBar();
      });
    }).catch(function(err){ toast("补交失败：" + ((err && err.message) || "未知错误"), "warn"); });
  }
  function openAuditModal(){
    loadArchive().then(function(arc){
      var list = arc.getAuditLog(20);
      var rows = list.length ? list.map(function(e){
        return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(e.action) + '</span><span class="cf-dm-text">' +
          esc(e.result) + (e.room ? " · " + esc(e.room + "/" + (e.date || "")) : "") +
          (e.reason ? " · " + esc(e.reason) : "") + '</span></div>';
      }).join("") : '<div class="cf-empty">暂无审计记录</div>';
      var body = '<p class="cf-sub">仅记录本机产生的归档提交、拒绝、入队与补交事件（最多保留 200 条）。</p><div class="cf-live-list">' + rows + '</div>';
      openModal("归档审计记录", body, '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>');
    }).catch(function(err){ toast(err.message, "warn"); });
  }

  function openLivePanel(){
    var id = liveIdentity();
    if(!id) return openLiveEntry();
    startLiveSync();
    if(id.role === "teacher") openTeacherPanel(id);
    else openStudentPanel(id);
  }
  function openTeacherPanel(id){
    var room = id.room || cloud().config.defaultRoom;
    var today = todayShanghai();
    var body =
      '<div class="cf-live-head"><span class="cf-badge teacher">教师端</span> 课堂 ' + esc(room) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<div class="cf-sub" id="cfSyncBar" aria-live="polite">● 同步正常（2 秒）</div>' +
      '<div class="cf-archive-bar" style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:8px 0">' +
        '<span class="cf-sub">本场次 <b>' + esc(today) + '</b> · <code>data/' + esc(room) + '/' + esc(today) + '/</code></span>' +
        '<button type="button" class="cf-btn" data-cf-modal="archiveSession">归档本场次</button>' +
        '<button type="button" class="cf-btn ghost" id="cfQueueInfo" data-cf-modal="flushQueue">待提交：—</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="viewAudit">归档审计</button>' +
        '<div id="cfArchiveStatus" class="cf-sub" aria-live="polite"></div>' +
      '</div>' +
      '<h4 class="cf-h4">发布随堂题</h4>' +
      '<label class="cf-field"><span>题干</span><textarea id="cfQStem" rows="2" maxlength="500" placeholder="例如：需求分析阶段的核心产出是什么？"></textarea></label>' +
      '<label class="cf-field"><span>选项（每行一个，A/B/C/D）</span><textarea id="cfQOpts" rows="4" placeholder="需求规格说明书&#10;项目计划&#10;测试报告&#10;用户手册"></textarea></label>' +
      '<label class="cf-field"><span>正确答案</span><select id="cfQAnswer"><option value="0">A</option><option value="1">B</option><option value="2">C</option><option value="3">D</option></select></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="livePublish">发布题目</button>' +
      '<h4 class="cf-h4">弹幕管理</h4><div id="cfLiveDmList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>' +
      '<h4 class="cf-h4">已发布题目</h4><div id="cfLiveQuestionList" class="cf-live-list"><div class="cf-empty">加载中…</div></div>';
    var foot = '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>';
    openModal("课堂互动 · 教师端", body, foot);
    updateSyncBar();
    loadArchive().then(updateArchiveBar).catch(function(){});
    refreshTeacherList();
    var mb = state.modal.querySelector(".cf-modal-body");
    mb.addEventListener("click", function(e){
      var t = e.target;
      if(t.matches && t.matches("[data-hide]")){
        cloud().hideDanmaku(t.getAttribute("data-hide")).then(function(){ toast("已隐藏该弹幕"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-withdraw]")){
        cloud().withdrawQuestion(t.getAttribute("data-withdraw")).then(function(){ toast("题目已撤回"); refreshTeacherList(); }).catch(function(err){ toast(err.message, "warn"); });
      }
      if(t.matches && t.matches("[data-stats]")) showStats(t.getAttribute("data-stats"));
    });
  }
  function showStats(qid){
    cloud().fetchAnswers(qid).then(function(rows){
      state.live.statsRows = rows;
      state.live.statsQid = qid;
      var st = computeStats(rows);
      var anomalies = detectAnomalies(rows);
      var flagged = {};
      anomalies.forEach(function(a){
        if(a.type === "duplicate") flagged["d|" + a.questionId + "|" + a.pseudoId] = true;
        else flagged["s|" + a.questionId + "|" + a.pseudoId] = true;
      });
      var body = '<p class="cf-sub">题目 #' + esc(qid) + " · 有效作答 " + st.total + " 份（原始记录 " + st.rawTotal + " 条）</p>";
      if(st.empty){
        body += '<div class="cf-empty">暂无作答</div>';
      } else {
        body += '<div class="cf-stats">' + ["A", "B", "C", "D"].map(function(k, i){
          return '<span class="cf-stat">' + k + " <b>" + st.counts[i] + "</b> 人（" + (st.ratios[i] * 100).toFixed(1) + "%）</span>";
        }).join("") + "</div>";
      }
      if(anomalies.length){
        body += '<p class="cf-sub">⚠ ' + anomalies.length + " 组疑似异常（重复作答或昵称与伪 ID 冲突），待人工复核；仅标记，不自动处罚。</p>";
      }
      body += '<div class="cf-live-list">' + (rows.length ? rows.slice(-20).map(function(r){
        var pid = r.pseudo_id ? String(r.pseudo_id) : "";
        var key = r.question_id + "|" + (pid || r.display_name);
        var tag = flagged["s|" + r.question_id + "|" + pid] || flagged["s|" + r.question_id + "|" + r.display_name] ? "（疑似异常）"
          : (flagged["d|" + key] ? "（重复）" : "");
        return '<div class="cf-dm-row"><span class="cf-dm-nick">' + esc(r.display_name) + '</span><span class="cf-dm-text">' + (("ABCD"[r.choice] || "?")) + tag + "</span></div>";
      }).join("") : '<div class="cf-empty">暂无作答</div>') + "</div>";
      openModal("答题统计", body,
        '<button type="button" class="cf-btn ghost" data-cf-modal="liveBack">返回教师端</button>' +
        '<button type="button" class="cf-btn ghost" data-cf-modal="statsCsv">导出统计 CSV</button>');
    }).catch(function(err){ toast(err.message, "warn"); });
  }
  function openStudentPanel(id){
    var body =
      '<div class="cf-live-head"><span class="cf-badge">学生端</span> 课堂 ' + esc(id.room || cloud().config.defaultRoom) + ' · ' + esc(id.nickname) +
      ' <button type="button" class="cf-btn ghost" data-cf-modal="liveSwitch">切换身份</button></div>' +
      '<div class="cf-sub" id="cfSyncBar" aria-live="polite">● 同步正常（2 秒）</div>' +
      '<label class="cf-field"><span>发送弹幕到教师端</span><input id="cfLiveDmText" type="text" maxlength="200" placeholder="输入弹幕，回车发送"></label>' +
      '<button type="button" class="cf-btn" data-cf-modal="liveSend">发送弹幕</button>' +
      '<h4 class="cf-h4">当前题目</h4><div id="cfLiveQuestion" class="cf-q-card"><div class="cf-empty">等待教师发布题目…</div></div>' +
      '<p class="cf-sub">弹幕与题目每 2 秒自动同步；同步连续失败 3 次会暂停并提示重试。</p>';
    openModal("课堂互动 · 学生端", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
    updateSyncBar();
    var f = byId("cfLiveDmText");
    f.addEventListener("keydown", function(e){ if(e.key === "Enter"){ e.preventDefault(); sendLive(); } });
  }
  function sendLive(){
    var f = byId("cfLiveDmText");
    if(!f || !f.value.trim()){ toast("请输入弹幕内容", "warn"); return; }
    var text = f.value.trim();
    cloud().sendDanmaku(text).then(function(){ f.value = ""; shoot(text); f.focus(); }).catch(function(err){ toast(err.message, "warn"); });
  }
  function showIncomingQuestion(q){
    var box = byId("cfLiveQuestion");
    if(!box) return;
    if(state.live.currentQ === q.id) return;
    state.live.currentQ = q.id;
    var opts = parseOptions(q.options);
    box.innerHTML = '<div class="cf-q-stem">#' + q.id + " " + esc(q.stem) + "</div>" +
      opts.map(function(o, i){
        return '<button type="button" class="cf-q-opt" data-answer="' + q.id + ":" + i + '">' + "ABCD"[i] + ". " + esc(o) + "</button>";
      }).join("");
    var mb = state.modal && state.modal.querySelector(".cf-modal-body");
    if(!mb) return;
    mb.onclick = function(e){
      var b = e.target.closest ? e.target.closest("[data-answer]") : null;
      if(!b) return;
      var parts = b.getAttribute("data-answer").split(":");
      cloud().submitAnswer(parts[0], parts[1], getPseudoId()).then(function(){
        toast("已提交答案 " + "ABCD"[parseInt(parts[1], 10)]);
        Array.prototype.forEach.call(box.querySelectorAll(".cf-q-opt"), function(x){ x.classList.remove("picked"); });
        b.classList.add("picked");
      }).catch(function(err){ toast(err.message, "warn"); });
    };
  }

  /* ---------------- 弹幕 ---------------- */
  function shoot(text){
    var layer = byId("cfDanmaku");
    if(!layer || layer.hidden || !text) return;
    var item = document.createElement("span");
    item.className = "cf-danmaku-item";
    item.textContent = text;
    item.style.top = (6 + Math.random() * 76) + "%";
    item.style.animationDuration = (10 + Math.random() * 5) + "s";
    layer.appendChild(item);
    item.addEventListener("animationend", function(){ item.remove(); });
  }
  function toggleDanmaku(btn){
    state.danmakuOn = !state.danmakuOn;
    var layer = byId("cfDanmaku");
    if(!layer){
      layer = document.createElement("div");
      layer.id = "cfDanmaku";
      layer.className = "cf-danmaku";
      layer.hidden = true;
      layer.setAttribute("aria-hidden", "true");
      document.body.appendChild(layer);
    }
    layer.hidden = !state.danmakuOn;
    if(btn){
      btn.classList.toggle("on", state.danmakuOn);
      btn.setAttribute("aria-pressed", String(state.danmakuOn));
    }
    if(state.danmakuOn){
      shoot("ClassFlow 弹幕已开启");
      state.danmakuTimer = setInterval(function(){
        shoot(SEEDS[Math.floor(Math.random() * SEEDS.length)]);
      }, 2800);
      openDanmakuInput();
    }else{
      clearInterval(state.danmakuTimer);
      state.danmakuTimer = null;
      layer.innerHTML = "";
      toast("弹幕已关闭");
    }
  }
  function openDanmakuInput(){
    var body =
      '<p class="cf-sub">弹幕仅在本机显示，不上传、不共享。输入内容后点击发送。</p>' +
      '<label class="cf-field"><span>弹幕内容</span><input id="cfDanmakuText" type="text" maxlength="60" placeholder="例如：这道题我选 B，对吗？"></label>';
    var foot =
      '<button type="button" class="cf-btn" data-cf-modal="send">发送弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="stop">关闭弹幕</button>' +
      '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭面板</button>';
    openModal("课堂弹幕", body, foot);
    var f = byId("cfDanmakuText");
    f.addEventListener("keydown", function(e){
      if(e.key === "Enter"){
        e.preventDefault();
        if(f.value.trim()){ shoot(f.value.trim()); f.value = ""; f.focus(); }
        else toast("请输入弹幕内容", "warn");
      }
    });
  }

  /* ---------------- 练习入口 ---------------- */
  function openPractice(){
    var titles = [
      "信息系统与智能体概述", "规划与可行性", "需求分析", "总体设计与架构",
      "知识库与提示词", "记忆与多模态", "工作流与多智能体", "低代码与 AI 编程", "实施测试与项目管理"
    ];
    var cards = titles.map(function(t, i){
      var n = i + 1 < 10 ? "0" + (i + 1) : String(i + 1);
      return '<a class="cf-practice-card" href="' + baseHref() + 'ch' + n + '.html"><b>第 ' + n + " 章</b>" + esc(t) + "</a>";
    }).join("");
    var body =
      '<p class="cf-sub">九章练习与实验入口均来自教材现有页面，点击即可打开。</p>' +
      '<div class="cf-practice-grid">' + cards +
        '<a class="cf-practice-card" href="' + baseHref() + 'lab-redesign.html"><b>实验体系</b>抗 AI 代做四机制</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + 'project-packs.html"><b>场景项目包</b>三套贯穿式项目</a>' +
        '<a class="cf-practice-card" href="' + baseHref() + '课程实验环境.html"><b>实验环境</b>平台与工具说明</a>' +
      "</div>";
    openModal("练习入口", body, '<button type="button" class="cf-btn ghost" data-cf-modal="close">关闭</button>');
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("DOMContentLoaded", function(){
    var local = loadLocal();
    if(local) state.roster = local;
    else loadFromRepo(true).catch(function(){});
    initDock();
    /* FR-10：同步只在互动面板打开期间运行（openLivePanel 启动），不在页面加载时后台空转 */
    if(cloud() && cloud().getIdentity()){
      cloud().ready().catch(function(){});
    }
  });

  /* 供自动化检查使用 */
  window.ClassFlow = {
    parseText: parseRosterText,
    guessMapping: guessMapping,
    rosterJson: rosterJson,
    getRoster: function(){ return state.roster; },
    computeStats: computeStats,
    detectAnomalies: detectAnomalies,
    exportCsv: exportCsv,
    getPseudoId: getPseudoId,
    getLiveState: function(){ return state.live; }
  };
})();
