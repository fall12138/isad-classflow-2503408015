/* ===========================================================
   ClassFlow Archive · 课堂过程数据脱敏入仓（MOD-06 / 07 / 08 / 09）
   依赖：classflow.js 按需加载；浏览器 Web Crypto（crypto.subtle）
   职责：构建 data/<room>/<date>/ 四类 JSON + stats.csv；脱敏自检；
         写入目标白名单校验（fail-closed）；Contents API 写入与 409 重试；
         本地队列补交；审计日志。
   依据：04-详细设计.md §1.3 / §1.3.4 / §4.4；03-总体设计.md §4.4
   =========================================================== */
(function(){
  "use strict";

  function create(root){
    root = root || (typeof window !== "undefined" ? window : globalThis);

    var CFG = {
      schemaVersion: "1.0",
      dataDir: "data",
      roomPattern: /^[A-Za-z0-9_-]{1,32}$/,
      datePattern: /^\d{4}-\d{2}-\d{2}$/,
      whitelist: ["isad-classflow-2503408015"],
      denyOwners: ["DSDH-ar", "DSDH-Python"],
      apiBase: "https://api.github.com/repos",
      saltKey: "isad_classflow_salt_v1",
      auditKey: "isad_classflow_audit_v1",
      queueKey: "isad_classflow_queue_v1",
      branch: "main",
      target: {owner: "", repo: "isad-classflow-2503408015", branch: "main"},
      retryMax: 3,
      retryDelays: [500, 1000, 2000],
      fetchImpl: null
    };

    var STATUS = ["正常", "请假", "缺勤", "迟到", "早退", "其他"];
    var STATUS_CODE = {"正常":"normal", "请假":"leave", "缺勤":"absent", "迟到":"late", "早退":"early", "其他":"other"};
    var STATS_HEADER = "question_id,option_index,option_label,count,ratio,effective_total,raw_total";

    /* ---------------- 基础工具 ---------------- */
    function store() {
      var mem = {};
      var ls = null;
      try { ls = root.localStorage || null; } catch(e){ ls = null; }
      return {
        get: function(k){
          try { if(ls) return ls.getItem(k); } catch(e){}
          return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : null;
        },
        set: function(k, v){
          mem[k] = String(v);
          try { if(ls) ls.setItem(k, String(v)); } catch(e){}
        },
        del: function(k){
          delete mem[k];
          try { if(ls) ls.removeItem(k); } catch(e){}
        }
      };
    }
    var st = store();

    function trim(v){ return String(v == null ? "" : v).trim(); }
    function nowIso(){ return new Date().toISOString().replace(/\.\d+Z$/, "Z"); }
    function sleep(ms){ return new Promise(function(resolve){ setTimeout(resolve, Math.max(0, Number(ms) || 0)); }); }
    function hex(bytes){
      var out = "";
      for(var i = 0; i < bytes.length; i++){
        var h = bytes[i].toString(16);
        out += h.length === 1 ? "0" + h : h;
      }
      return out;
    }
    function pad4(n){ return n < 10 ? "000" + n : (n < 100 ? "00" + n : (n < 1000 ? "0" + n : "" + n)); }
    function pad2(n){ return n < 10 ? "0" + n : "" + n; }
    function encodePath(path){
      return String(path).split("/").map(function(seg){ return encodeURIComponent(seg); }).join("/");
    }
    function httpError(message, status){
      var e = new Error(message);
      if(status) e.status = status;
      return e;
    }
    function base64Encode(text){
      if(typeof Buffer !== "undefined"){
        return Buffer.from(String(text), "utf8").toString("base64");
      }
      if(typeof root.btoa === "function" && root.TextEncoder){
        var bytes = new root.TextEncoder().encode(String(text)), bin = "";
        for(var i = 0; i < bytes.length; i += 0x8000){
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        }
        return root.btoa(bin);
      }
      throw new Error("Base64 编码不可用");
    }
    function base64Decode(content, encoding){
      if(!content) return "";
      if(encoding && encoding !== "base64") return String(content);
      var clean = String(content).replace(/\s/g, "");
      if(typeof Buffer !== "undefined") return Buffer.from(clean, "base64").toString("utf8");
      var bin = root.atob(clean), bytes = new Uint8Array(bin.length);
      for(var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new root.TextDecoder().decode(bytes);
    }
    function clone(v){ return JSON.parse(JSON.stringify(v)); }

    /* ---------------- 脱敏（MOD-07） ---------------- */
    function getSalt(){ return st.get(CFG.saltKey) || ""; }
    function ensureSalt(){
      var cur = getSalt();
      if(cur && cur.length >= 16) return cur;
      var bytes = new Uint8Array(16);
      if(root.crypto && root.crypto.getRandomValues){
        root.crypto.getRandomValues(bytes);
      } else {
        for(var i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
      }
      var salt = hex(bytes);
      st.set(CFG.saltKey, salt);
      return salt;
    }
    async function hmacTrunc(message, len, saltOverride){
      if(!root.crypto || !root.crypto.subtle || typeof root.crypto.subtle.importKey !== "function"){
        throw new Error("crypto.subtle 不可用（需在 https 或 localhost 安全上下文运行）");
      }
      var salt = saltOverride || getSalt();
      if(!salt) throw new Error("脱敏盐未初始化（" + CFG.saltKey + "）");
      var enc = new root.TextEncoder();
      var key = await root.crypto.subtle.importKey(
        "raw", enc.encode(String(salt)), {name:"HMAC", hash:"SHA-256"}, false, ["sign"]
      );
      var sig = await root.crypto.subtle.sign("HMAC", key, enc.encode(String(message)));
      return hex(new Uint8Array(sig)).slice(0, len);
    }
    function maskName(v){
      var s = trim(v);
      if(!s) return "";
      if(s.length === 1) return s;
      var star = "";
      for(var i = 1; i < s.length; i++) star += "*";
      return s.charAt(0) + star;
    }
    /* 返回 Promise<string>：type = 'studentId'（stu_ + 6 hex） | 'name'（首字 + *） */
    async function desensitize(value, type){
      var raw = String(value == null ? "" : value);
      if(type === "name") return maskName(raw);
      if(type === "studentId"){
        if(!raw.trim()) return "";
        if(!getSalt()) throw new Error("脱敏盐未初始化（" + CFG.saltKey + "）");
        return "stu_" + await hmacTrunc(raw.trim(), 6);
      }
      throw new Error("不支持的脱敏类型：" + type);
    }

    /* ---------------- 写入目标白名单（MOD-08，fail-closed） ---------------- */
    function validateTarget(owner, repo){
      if(!CFG.whitelist || !CFG.whitelist.length){
        return {ok:false, reason:"白名单未配置，已拒绝（fail-closed）"};
      }
      var o = trim(owner), r = trim(repo);
      if(!r || CFG.whitelist.indexOf(r) === -1){
        return {ok:false, reason:"目标仓库不在白名单内：" + (o ? o + "/" : "") + (r || "(空)")};
      }
      if(!o || !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(o)){
        return {ok:false, reason:"仓库所有者（owner）缺失或不合法"};
      }
      var low = o.toLowerCase();
      var denied = CFG.denyOwners.some(function(d){ return String(d).toLowerCase() === low; });
      if(denied || r === "ISAD"){
        return {ok:false, reason:"禁止写入课程/生产组织仓库：" + o + "/" + r};
      }
      return {ok:true, reason:"ok"};
    }
    function configureTarget(owner, repo, branch){
      CFG.target = {
        owner: trim(owner),
        repo: trim(repo) || "isad-classflow-2503408015",
        branch: trim(branch) || CFG.branch
      };
      return CFG.target;
    }
    function currentTarget(branch){
      return {
        owner: trim(CFG.target && CFG.target.owner),
        repo: trim((CFG.target && CFG.target.repo) || "isad-classflow-2503408015"),
        branch: trim(branch || (CFG.target && CFG.target.branch) || CFG.branch)
      };
    }

    /* ---------------- 构建四类文件（MOD-06） ---------------- */
    function parseOptions(raw){
      if(Array.isArray(raw)) return raw.map(function(x){ return String(x); });
      if(typeof raw === "string" && raw.trim()){
        try { var a = JSON.parse(raw); return Array.isArray(a) ? a.map(function(x){ return String(x); }) : []; }
        catch(e){ return raw.split(/[\n,，|]/).map(function(x){ return x.trim(); }).filter(Boolean); }
      }
      return [];
    }
    function cmpTimeThenId(a, b){
      var ta = String(a.created_at || ""), tb = String(b.created_at || "");
      if(ta !== tb) return ta < tb ? -1 : 1;
      return (Number(a.id) || 0) - (Number(b.id) || 0);
    }
    function envelope(kind, room, date, generatedAt, records){
      return {
        schema_version: CFG.schemaVersion,
        kind: kind,
        room: room,
        session_date: date,
        generated_at: generatedAt,
        source: "classflow-archive.js",
        desensitized: true,
        records: records
      };
    }
    function jsonText(obj){ return JSON.stringify(obj, null, 2) + "\n"; }

    /* 公平机制 F-01（重复作答） / F-02（昵称↔伪 ID 映射冲突）的标记规则，仅标记不处罚 */
    function assignFlags(records){
      var byQ = {};
      records.forEach(function(r){
        var q = String(r.question_id);
        (byQ[q] = byQ[q] || []).push(r);
      });
      Object.keys(byQ).forEach(function(q){
        var list = byQ[q];
        var p2n = {}, n2p = {};
        list.forEach(function(r){
          (p2n[r.pseudo_id] = p2n[r.pseudo_id] || {})[r.display_name] = true;
          (n2p[r.display_name] = n2p[r.display_name] || {})[r.pseudo_id] = true;
        });
        var suspectP = {}, suspectN = {};
        Object.keys(p2n).forEach(function(p){ if(Object.keys(p2n[p]).length >= 2) suspectP[p] = true; });
        Object.keys(n2p).forEach(function(n){ if(Object.keys(n2p[n]).length >= 2) suspectN[n] = true; });
        var byP = {};
        list.forEach(function(r){ (byP[r.pseudo_id] = byP[r.pseudo_id] || []).push(r); });
        Object.keys(byP).forEach(function(p){
          var arr = byP[p].slice().sort(cmpTimeThenId);
          arr.forEach(function(r, i){
            var isDup = i > 0;
            var isSuspect = !!suspectP[p] || !!suspectN[r.display_name];
            r.flag = isSuspect ? "suspect" : (isDup ? "duplicate" : null);
          });
        });
      });
      return records;
    }

    /* 有效作答口径：同一 pseudo_id 对同一题只保留 created_at（同时间按 id）最早一条；suspect 仍计入 */
    function aggregateStats(answerRecords){
      var list = Array.isArray(answerRecords) ? answerRecords : [];
      var qids = [];
      list.forEach(function(r){ var q = Number(r.question_id); if(qids.indexOf(q) === -1) qids.push(q); });
      qids.sort(function(a, b){ return a - b; });
      var rows = [];
      qids.forEach(function(qid){
        var qrows = list.filter(function(r){ return Number(r.question_id) === qid; });
        var earliest = {};
        qrows.forEach(function(r){
          var key = String(r.pseudo_id || ("name:" + r.display_name));
          if(!earliest[key] || cmpTimeThenId(r, earliest[key]) < 0) earliest[key] = r;
        });
        var eff = Object.keys(earliest).map(function(k){ return earliest[k]; });
        var counts = [0, 0, 0, 0];
        eff.forEach(function(r){
          var c = Number(r.choice);
          if(c >= 0 && c < 4) counts[c] += 1;
        });
        var total = eff.length, raw = qrows.length;
        for(var i = 0; i < 4; i++){
          rows.push({
            question_id: qid,
            option_index: i,
            option_label: "ABCD".charAt(i),
            count: counts[i],
            ratio: total ? (counts[i] / total).toFixed(4) : "",
            effective_total: total,
            raw_total: raw
          });
        }
      });
      return rows;
    }
    function statsCsvText(answerRecords){
      var rows = aggregateStats(answerRecords);
      var lines = [STATS_HEADER];
      rows.forEach(function(r){
        lines.push([r.question_id, r.option_index, r.option_label, r.count, r.ratio, r.effective_total, r.raw_total].join(","));
      });
      return lines.join("\n") + "\n";
    }

    async function buildSessionFiles(session){
      if(!session || typeof session !== "object") throw new Error("场次对象不能为空");
      ["attendance", "danmaku", "questions", "answers"].forEach(function(k){
        if(!Array.isArray(session[k])) throw new Error("数据源必须为数组：" + k);
      });
      var room = trim(session.room);
      if(!CFG.roomPattern.test(room)) throw new Error("课堂号不合法（仅允许字母、数字、下划线、连字符，1–32 位）：" + room);
      var date = trim(session.date);
      if(!CFG.datePattern.test(date)) throw new Error("场次日期不合法（需为 YYYY-MM-DD）：" + date);
      var generatedAt = session.generatedAt || nowIso();

      /* 1) attendance.json：学号→带盐 HMAC 伪 ID；姓名→首字 + * */
      var attendance = [];
      for(var i = 0; i < session.attendance.length; i++){
        var s = session.attendance[i] || {};
        var sid = trim(s["学号"] != null ? s["学号"] : s.studentId);
        if(!sid) throw new Error("考勤记录缺少学号，无法脱敏（第 " + (i + 1) + " 行）");
        var nameRaw = s["姓名"] != null ? s["姓名"] : s.name;
        var rawStatus = trim(s["状态"]);
        var status = STATUS.indexOf(rawStatus) > -1 ? rawStatus : "正常";
        attendance.push({
          pseudo_id: await desensitize(sid, "studentId"),
          seq: Number(s["序号"] != null ? s["序号"] : s.seq) || 0,
          name_mask: maskName(nameRaw),
          major: trim(s["专业"] != null ? s["专业"] : s.major),
          status: status,
          status_code: STATUS_CODE[status],
          remark: trim(s["备注"] != null ? s["备注"] : s.remark)
        });
      }

      /* 2) danmaku.json */
      var danmaku = session.danmaku.map(function(r){
        r = r || {};
        return {
          id: Number(r.id) || 0,
          nickname: String(r.nickname == null ? "" : r.nickname),
          content: String(r.content == null ? "" : r.content),
          visible: r.visible !== false,
          created_at: String(r.created_at == null ? "" : r.created_at)
        };
      });

      /* 3) questions.json：明确只取公开列，不输出 answer_index / explanation */
      var questions = session.questions.map(function(r){
        r = r || {};
        return {
          id: Number(r.id) || 0,
          stem: String(r.stem == null ? "" : r.stem),
          options: parseOptions(r.options),
          published: r.published !== false,
          created_at: String(r.created_at == null ? "" : r.created_at)
        };
      });

      /* 4) answers.json：优先取云端 pseudo_id，缺失时按昵称回退派生（旧客户端兼容） */
      var answers = [];
      for(var j = 0; j < session.answers.length; j++){
        var a = session.answers[j] || {};
        var name = String(a.display_name == null ? "" : a.display_name);
        var pid = trim(a.pseudo_id);
        if(!/^stu_[0-9a-f]{6,12}$/i.test(pid)){
          pid = "stu_" + await hmacTrunc("nick:" + name, 6);
        }
        var ch = parseInt(a.choice, 10);
        if(!(ch >= 0 && ch <= 3)) throw new Error("答卷 choice 不合法（应为 0–3）：" + a.choice);
        answers.push({
          id: Number(a.id) || 0,
          question_id: Number(a.question_id) || 0,
          pseudo_id: pid,
          display_name: name,
          choice: ch,
          choice_label: "ABCD".charAt(ch),
          created_at: String(a.created_at == null ? "" : a.created_at),
          flag: null
        });
      }
      assignFlags(answers);
      answers.sort(function(x, y){ return (x.question_id - y.question_id) || cmpTimeThenId(x, y); });

      var dir = CFG.dataDir + "/" + room + "/" + date + "/";
      var files = [
        {path: dir + "attendance.json", text: jsonText(envelope("attendance", room, date, generatedAt, attendance))},
        {path: dir + "danmaku.json", text: jsonText(envelope("danmaku", room, date, generatedAt, danmaku))},
        {path: dir + "questions.json", text: jsonText(envelope("questions", room, date, generatedAt, questions))},
        {path: dir + "answers.json", text: jsonText(envelope("answers", room, date, generatedAt, answers))},
        {path: dir + "stats.csv", text: statsCsvText(answers)}
      ];
      return files;
    }

    /* 脱敏自检：data/ 目录下文件不得出现 8–12 位连续数字与凭据前缀 */
    function selfCheck(files){
      var hits = [];
      (files || []).forEach(function(f){
        var text = String(f && f.text || ""), m;
        var reDigits = /\d{8,12}/g;
        while((m = reDigits.exec(text))){
          hits.push({path:f.path, rule:"digits-8-12", match:m[0]});
        }
        var reSecret = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|wbpk_[A-Za-z0-9_\-]{16,})/g;
        while((m = reSecret.exec(text))){
          hits.push({path:f.path, rule:"credential", match:m[0].slice(0, 6) + "…"});
        }
      });
      return {ok: hits.length === 0, hits: hits};
    }

    /* ---------------- Contents API（MOD-06 写入通道） ---------------- */
    function doFetch(url, init){
      var f = CFG.fetchImpl || (root && root.fetch);
      if(typeof f !== "function") return Promise.reject(new Error("fetch 不可用"));
      return Promise.resolve().then(function(){ return f.call(root, url, init); });
    }
    function authHeaders(token){
      return {
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json"
      };
    }
    function contentsUrl(path, branch){
      var t = currentTarget(branch);
      return CFG.apiBase + "/" + encodeURIComponent(t.owner) + "/" + encodeURIComponent(t.repo) +
        "/contents/" + encodePath(path) + "?ref=" + encodeURIComponent(t.branch);
    }
    async function getRemoteFile(path, token, branch){
      var r = await doFetch(contentsUrl(path, branch), {headers: authHeaders(token)});
      if(r.status === 200){
        var j = await r.json();
        return {sha: j.sha, text: base64Decode(j.content || "", j.encoding)};
      }
      if(r.status === 404) return null;
      if(r.status === 401) throw httpError("令牌无效或已过期", 401);
      if(r.status === 403) throw httpError("没有访问权限或请求过于频繁", 403);
      throw httpError("HTTP " + r.status, r.status);
    }
    async function getFileSha(path, token){
      var remote = await getRemoteFile(path, token);
      return remote ? remote.sha : null;
    }
    async function putFile(path, text, sha, token, message, branch){
      var t = currentTarget(branch);
      var payload = {
        message: message || ("data: archive " + (trim(CFG.target && CFG.target.repo) || "")),
        content: base64Encode(text),
        branch: t.branch
      };
      if(sha) payload.sha = sha;
      var r = await doFetch(contentsUrl(path, branch), {
        method: "PUT", headers: authHeaders(token), body: JSON.stringify(payload)
      });
      var j = {};
      try { j = await r.json(); } catch(e){ j = {}; }
      if(r.status >= 400 || r.ok === false){
        throw httpError((j && j.message) || ("HTTP " + r.status), r.status);
      }
      return j;
    }
    function normalizeForCompare(objText){
      try {
        var o = JSON.parse(objText);
        return JSON.stringify(o, function(k, v){ return k === "generated_at" ? undefined : v; });
      } catch(e){
        return String(objText);
      }
    }
    function sameContent(remoteText, localText){
      return normalizeForCompare(remoteText) === normalizeForCompare(localText);
    }

    /* ---------------- 本地队列与审计 ---------------- */
    var idbOpenPromise = null;
    function openQueueDb(){
      if(idbOpenPromise) return idbOpenPromise;
      idbOpenPromise = new Promise(function(resolve, reject){
        if(!root.indexedDB || typeof root.indexedDB.open !== "function"){ reject(new Error("no-idb")); return; }
        var req = root.indexedDB.open("isad-classflow", 2);
        req.onupgradeneeded = function(){
          var db = req.result;
          if(!db.objectStoreNames.contains("settings")) db.createObjectStore("settings");
          if(!db.objectStoreNames.contains("queue")) db.createObjectStore("queue", {keyPath:"id"});
        };
        req.onsuccess = function(){ resolve(req.result); };
        req.onerror = function(){ reject(req.error || new Error("idb-open-failed")); };
      });
      return idbOpenPromise;
    }
    function queueReadFallback(){
      try {
        var raw = st.get(CFG.queueKey), arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
      } catch(e){ return []; }
    }
    function queueReadAll(){
      return openQueueDb().then(function(db){
        return new Promise(function(resolve, reject){
          var out = [], tx = db.transaction("queue", "readonly"), req = tx.objectStore("queue").openCursor();
          req.onsuccess = function(){
            var c = req.result;
            if(c){ out.push(c.value); c.continue(); } else resolve(out);
          };
          req.onerror = function(){ reject(req.error || new Error("idb-read-failed")); };
        });
      }).catch(function(){ return queueReadFallback(); });
    }
    function queueWriteAll(items){
      return openQueueDb().then(function(db){
        return new Promise(function(resolve, reject){
          var tx = db.transaction("queue", "readwrite"), os = tx.objectStore("queue");
          os.clear();
          items.forEach(function(it){ os.put(it); });
          tx.oncomplete = function(){ resolve(true); };
          tx.onerror = function(){ reject(tx.error || new Error("idb-write-failed")); };
        });
      }).catch(function(){
        st.set(CFG.queueKey, JSON.stringify(items));
        return true;
      });
    }
    function queueRemove(id){
      return openQueueDb().then(function(db){
        return new Promise(function(resolve, reject){
          var tx = db.transaction("queue", "readwrite");
          tx.objectStore("queue").delete(id);
          tx.oncomplete = function(){ resolve(true); };
          tx.onerror = function(){ reject(tx.error || new Error("idb-delete-failed")); };
        });
      }).catch(function(){
        var rest = queueReadFallback().filter(function(x){ return x.id !== id; });
        st.set(CFG.queueKey, JSON.stringify(rest));
        return true;
      });
    }
    async function enqueue(item){
      if(!item || !item.path) throw new Error("队列项缺少 path");
      var rec = {
        id: item.id || (item.room + "|" + item.date + "|" + item.path),
        room: item.room,
        date: item.date,
        path: item.path,
        text: item.text,
        message: item.message || ("data: archive " + item.room + "/" + item.date),
        queued_at: item.queued_at || nowIso()
      };
      var all = await queueReadAll();
      var found = false;
      all = all.map(function(x){ if(x.id === rec.id){ found = true; return rec; } return x; });
      if(!found) all.push(rec);
      await queueWriteAll(all);
      return all.length;
    }
    async function getQueueCount(){
      var all = await queueReadAll();
      return all.length;
    }
    function appendAudit(event){
      var ev = {};
      Object.keys(event || {}).forEach(function(k){ ev[k] = event[k]; });
      if(!ev.at) ev.at = nowIso();
      var arr = getAuditLog();
      arr.unshift(ev);
      st.set(CFG.auditKey, JSON.stringify(arr.slice(0, 200)));
      return ev;
    }
    function getAuditLog(limit){
      try {
        var raw = st.get(CFG.auditKey), arr = raw ? JSON.parse(raw) : [];
        if(!Array.isArray(arr)) return [];
        return typeof limit === "number" ? arr.slice(0, limit) : arr;
      } catch(e){ return []; }
    }

    /* ---------------- 场次提交（含 409 重试、幂等跳过、入队） ---------------- */
    async function commitSession(session, token){
      var target = currentTarget();
      var targetText = (target.owner ? target.owner + "/" : "") + target.repo;
      var v = validateTarget(target.owner, target.repo);
      if(!v.ok){
        appendAudit({action:"archive", result:"rejected", target:targetText, room:session && session.room, date:session && session.date, reason:v.reason});
        var e1 = new Error(v.reason); e1.code = "TARGET_REJECTED"; throw e1;
      }
      if(!token || !String(token).trim()){
        var e2 = new Error("缺少 GitHub 令牌"); e2.code = "NO_TOKEN"; throw e2;
      }
      var files;
      try { files = await buildSessionFiles(session); }
      catch(err){
        appendAudit({action:"archive", result:"rejected", target:targetText, room:session && session.room, date:session && session.date, reason:"build: " + err.message});
        throw err;
      }
      var chk = selfCheck(files);
      if(!chk.ok){
        var hitText = chk.hits.slice(0, 3).map(function(h){ return h.path + " (" + h.rule + ")"; }).join("；");
        appendAudit({action:"archive", result:"rejected", target:targetText, room:session.room, date:session.date, reason:"脱敏自检失败：" + hitText});
        var e3 = new Error("脱敏自检未通过，已阻断提交：" + hitText);
        e3.code = "SELFCHECK_FAILED"; e3.hits = chk.hits; throw e3;
      }
      var message = "data: archive " + session.room + "/" + session.date;
      var committed = [], skipped = [];
      for(var i = 0; i < files.length; i++){
        var file = files[i];
        try {
          var remote = await getRemoteFile(file.path, token, target.branch);
          if(remote && sameContent(remote.text, file.text)){ skipped.push(file.path); continue; }
          var sha = remote ? remote.sha : null;
          var wrote = false;
          for(var attempt = 0; attempt <= CFG.retryMax; attempt++){
            try {
              await putFile(file.path, file.text, sha, token, message, target.branch);
              wrote = true; break;
            } catch(err){
              if(err && err.status === 409 && attempt < CFG.retryMax){
                await sleep(CFG.retryDelays[Math.min(attempt, CFG.retryDelays.length - 1)]);
                var latest = await getRemoteFile(file.path, token, target.branch);
                sha = latest ? latest.sha : null;
                continue;
              }
              throw err;
            }
          }
          if(wrote) committed.push(file.path);
        } catch(err){
          var status = err && err.status;
          if(status === 401 || status === 403){
            appendAudit({action:"archive", result:"failed", target:targetText, room:session.room, date:session.date, path:file.path, reason:err.message});
            throw err;
          }
          for(var k = i; k < files.length; k++){
            await enqueue({
              room: session.room, date: session.date, path: files[k].path, text: files[k].text, message: message
            });
          }
          var pending = await getQueueCount();
          appendAudit({action:"archive", result:"queued", target:targetText, room:session.room, date:session.date,
            committed: committed.slice(), skipped: skipped.slice(), pending:pending, reason:(err && err.message) || "network"});
          return {committed:committed, skipped:skipped, queued:true, pending:pending};
        }
      }
      appendAudit({action:"archive", result:"ok", target:targetText, room:session.room, date:session.date,
        committed:committed.slice(), skipped:skipped.slice()});
      return {committed:committed, skipped:skipped, queued:false, pending:0};
    }

    async function flushQueue(token){
      var all = await queueReadAll();
      var flushed = 0;
      for(var i = 0; i < all.length; i++){
        var it = all[i];
        try {
          var remote = await getRemoteFile(it.path, token);
          if(remote && sameContent(remote.text, it.text)){
            await queueRemove(it.id); flushed += 1; continue;
          }
          var sha = remote ? remote.sha : null;
          var ok = false;
          for(var attempt = 0; attempt <= CFG.retryMax; attempt++){
            try {
              await putFile(it.path, it.text, sha, token, it.message || ("data: archive " + it.room + "/" + it.date));
              ok = true; break;
            } catch(err){
              if(err && err.status === 409 && attempt < CFG.retryMax){
                await sleep(CFG.retryDelays[Math.min(attempt, CFG.retryDelays.length - 1)]);
                var latest = await getRemoteFile(it.path, token);
                sha = latest ? latest.sha : null;
                continue;
              }
              throw err;
            }
          }
          if(ok){
            await queueRemove(it.id);
            flushed += 1;
            appendAudit({action:"flush", result:"ok", room:it.room, date:it.date, path:it.path});
          }
        } catch(err){
          if(err && (err.status === 401 || err.status === 403)){
            appendAudit({action:"flush", result:"failed", path:it.path, reason:err.message});
            throw err;
          }
          appendAudit({action:"flush", result:"queued", path:it.path, reason:(err && err.message) || "network"});
          break;   /* 网络失败：保留剩余队列，不丢弃 */
        }
      }
      return {pending: await getQueueCount(), flushed: flushed};
    }

    var api = {
      config: CFG,
      ensureSalt: ensureSalt,
      getSalt: getSalt,
      maskName: maskName,
      desensitize: desensitize,
      validateTarget: validateTarget,
      configureTarget: configureTarget,
      buildSessionFiles: buildSessionFiles,
      selfCheck: selfCheck,
      aggregateStats: aggregateStats,
      statsCsvText: statsCsvText,
      getRemoteFile: getRemoteFile,
      getFileSha: getFileSha,
      putFile: putFile,
      commitSession: commitSession,
      enqueue: enqueue,
      flushQueue: flushQueue,
      getQueueCount: getQueueCount,
      appendAudit: appendAudit,
      getAuditLog: getAuditLog
    };
    return api;
  }

  var api = create(typeof window !== "undefined" ? window : globalThis);
  if(typeof window !== "undefined") window.ClassFlowArchive = api;
  if(typeof module !== "undefined" && module.exports){
    module.exports = api;
    module.exports._create = create;
  }
})();
