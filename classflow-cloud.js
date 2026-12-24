/* ===========================================================
   ClassFlow Cloud · 师生双向互动数据层
   依赖：vendor/workbuddy-cloud-sdk.global.js（本地内置，CDN 兜底）
   说明：云端 SDK 不提供实时订阅，采用 2 秒轮询实现秒级同步。
   身份：课堂号 + 昵称；教师需口令，仅用于 UI 角色区分。
   =========================================================== */
(function(){
  "use strict";

  /* publicConfig 来自云服务开通返回值，可直接随静态站点分发 */
  var CFG = {
    endpoint: "https://isad-classflow.app.workbuddy.host",
    oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
    publishableKey: "wbpk_toVO64kJ8hHUM8rxfKeMGi_DJbJQYTwlr8gceOzDv9EeggtRH553m6N",
    sdkLocal: "../vendor/workbuddy-cloud-sdk.global.js",
    sdkCdn: "https://cdn.jsdelivr.net/npm/@tencent-ai/workbuddy-cloud-sdk@dev/lib/index.global.js",
    teacherCode: "1111",
    defaultRoom: "ISAD2503408015",
    pollMs: 2000
  };

  var ID_KEY = "isad_classflow_live_identity_v1";
  var state = {
    client: null,
    readyPromise: null,
    identity: null,
    localMode: false,
    localReason: ""
  };

  function loadScript(src){
    return new Promise(function(resolve, reject){
      var s = document.createElement("script");
      var done = false;
      var timer = setTimeout(function(){
        if(done) return;
        done = true;
        try { s.parentNode && s.parentNode.removeChild(s); } catch(e){}
        reject(new Error("加载超时：" + src));
      }, 8000);
      function finish(ok, err){
        if(done) return;
        done = true;
        clearTimeout(timer);
        if(ok) resolve(true); else reject(err);
      }
      s.src = src;
      s.onload = function(){ finish(true); };
      s.onerror = function(){ finish(false, new Error("加载失败：" + src)); };
      document.head.appendChild(s);
    });
  }
  function ensureClient(){
    if(state.localMode) return Promise.reject(new Error(state.localReason || "本机演示模式"));
    if(state.client) return Promise.resolve(state.client);
    if(state.readyPromise) return state.readyPromise;
    state.readyPromise = (window.WorkBuddyCloud
        ? Promise.resolve(true)
        : loadScript(CFG.sdkLocal).catch(function(){ return loadScript(CFG.sdkCdn); })
      ).then(function(){
        if(!window.WorkBuddyCloud || typeof window.WorkBuddyCloud.createWorkBuddyCloud !== "function"){
          throw new Error("云端 SDK 未就绪");
        }
        state.client = window.WorkBuddyCloud.createWorkBuddyCloud({
          endpoint: CFG.endpoint,
          oauthRelayBaseUrl: CFG.oauthRelayBaseUrl,
          publishableKey: CFG.publishableKey
        });
        return state.client;
      }).catch(function(e){
        state.readyPromise = null;
        throw e;
      });
    return state.readyPromise;
  }

  function unwrap(res){
    if(res && res.error) throw new Error(res.error.message || "云端请求失败");
    return (res && res.data) || [];
  }
  function trim(v){ return String(v == null ? "" : v).trim(); }
  function roomOf(){ return (state.identity && state.identity.room) || CFG.defaultRoom; }

  function loadIdentity(){
    try {
      var raw = localStorage.getItem(ID_KEY);
      var obj = raw ? JSON.parse(raw) : null;
      if(obj && obj.role && obj.nickname){
        /* 旧版默认房间 ISAD 为课程共享房间，遗留身份不再沿用，避免串入他人测试数据 */
        if(obj.room === "ISAD" && CFG.defaultRoom !== "ISAD") return null;
        return obj;
      }
      return null;
    } catch(e){ return null; }
  }
  function setIdentity(role, room, nickname){
    state.identity = {role: role, room: trim(room) || CFG.defaultRoom, nickname: trim(nickname) || "同学"};
    try { localStorage.setItem(ID_KEY, JSON.stringify(state.identity)); } catch(e){}
    return state.identity;
  }
  function clearIdentity(){
    state.identity = null;
    try { localStorage.removeItem(ID_KEY); } catch(e){}
  }
  function checkTeacherCode(code){ return trim(code) === CFG.teacherCode; }

  /* ---------------- 课堂签到（第二版新增；预览页用本机存储模拟云端表） ---------------- */
  var LOCAL_CHECKIN_KEY = "isad_classflow_checkins_local_v1";
  function previewCheckinMode(){ return !!window.CF_PREVIEW_LOCAL_CHECKIN; }
  function localCheckinList(){
    try {
      var raw = localStorage.getItem(LOCAL_CHECKIN_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch(e){ return []; }
  }
  function localCheckinSave(arr){
    try { localStorage.setItem(LOCAL_CHECKIN_KEY, JSON.stringify(arr)); } catch(e){}
  }
  function localSendCheckin(p){
    return new Promise(function(resolve, reject){
      setTimeout(function(){
        var room = trim(p.room) || roomOf();
        var sid = trim(p.studentNo);
        var list = localCheckinList();
        for(var i = 0; i < list.length; i++){
          if(list[i].room === room && list[i].session_id === p.sessionId && String(list[i].student_no) === sid){
            var err = new Error("该学号已签到，无需重复提交");
            err.code = "DUPLICATE";
            reject(err);
            return;
          }
        }
        var maxId = 0;
        list.forEach(function(r){ if(Number(r.id) > maxId) maxId = Number(r.id); });
        var rec = {
          id: maxId + 1,
          room: room,
          session_id: p.sessionId,
          code: p.code,
          student_no: sid,
          student_name: trim(p.studentName),
          created_at: new Date().toISOString()
        };
        list.push(rec);
        localCheckinSave(list);
        resolve(rec);
      }, 120);
    });
  }
  /* ---------------- 云端不可用时的本机降级（GitHub Pages 跨域受限等场景） ----------------
     线上静态页可能无法访问云端（跨域被拒 / SDK 加载失败 / 网络不通）。
     此时自动切换到 localStorage 演示数据，保证「弹幕管理」「随堂题目」「课堂签到」可用；
     仅本机生效，页面右上同步条会提示「本机演示模式」。 */
  var LOCAL_DM_KEY = "isad_classflow_local_dm_v1";
  var LOCAL_Q_KEY = "isad_classflow_local_questions_v1";
  var LOCAL_A_KEY = "isad_classflow_local_answers_v1";
  var DM_SEEDS = [
    {nickname: "张三", content: "老师，需求分析先写功能需求还是非功能需求？"},
    {nickname: "李四", content: "实验三的模板在哪里下载？"},
    {nickname: "王小明", content: "这题我选 B。"}
  ];
  function localMode(){ return !!state.localMode; }
  function enableLocalMode(err){
    if(state.localMode) return;
    state.localMode = true;
    state.localReason = String((err && err.message) || err || "云端不可用");
    try { if(window.ClassFlow && typeof window.ClassFlow.recomputeSyncState === "function") window.ClassFlow.recomputeSyncState(); } catch(e){}
  }
  /* GitHub Pages 域名未登记在云端允许来源中（跨域 403），直接使用本机演示数据，避免等待 SDK/CDN 超时 */
  try {
    if(/\.github\.io$/i.test(window.location.hostname)){
      state.localMode = true;
      state.localReason = "GitHub Pages 跨域受限，已启用本机演示数据";
    } else if(window.CF_PREVIEW_LOCAL_CHECKIN){
      state.localMode = true;
      state.localReason = "单文件预览，已启用本机演示数据";
    }
  } catch(e){}
  function isNetworkError(err){
    var msg = String((err && err.message) || err || "");
    return /Failed to fetch|NetworkError|Load failed|aborted|CORS|Access-Control|401|403|invalid_client|SDK 未就绪|加载失败|加载超时|ERR_/i.test(msg);
  }
  function localRead(key){
    try {
      var raw = localStorage.getItem(key);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch(e){ return []; }
  }
  function localWrite(key, arr){
    try { localStorage.setItem(key, JSON.stringify(arr)); } catch(e){}
  }
  function localNextId(list){
    var max = 0;
    (list || []).forEach(function(r){ if(r && Number(r.id) > max) max = Number(r.id); });
    return max + 1;
  }
  function localNow(){ return new Date().toISOString(); }
  function localDanmakuAll(room){
    var list = localRead(LOCAL_DM_KEY);
    var hasRoom = list.some(function(r){ return r && r.room === room; });
    if(!hasRoom){
      var markKey = "isad_classflow_local_dm_seeded_" + room;
      var marked = false;
      try { marked = !!localStorage.getItem(markKey); } catch(e){}
      if(!marked){
        var id = localNextId(list);
        DM_SEEDS.forEach(function(s, i){
          list.push({id: id + i, room: room, content: s.content, nickname: s.nickname, visible: true, created_at: new Date(Date.now() + i * 1000).toISOString()});
        });
        try { localStorage.setItem(markKey, "1"); } catch(e){}
        localWrite(LOCAL_DM_KEY, list);
      }
    }
    return list;
  }
  function localFetchDanmaku(sinceId, limit){
    var rm = roomOf(), n = parseInt(sinceId, 10) || 0;
    var lim = Math.min(parseInt(limit, 10) || 50, 100);
    var list = localDanmakuAll(rm).filter(function(r){ return r && r.room === rm && Number(r.id) > n; });
    list.sort(function(a, b){ return Number(a.id) - Number(b.id); });
    return list.slice(0, lim);
  }
  function localSendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    var list = localDanmakuAll(id.room);
    var row = {id: localNextId(list), room: id.room, content: content, nickname: id.nickname, visible: true, created_at: localNow()};
    list.push(row);
    localWrite(LOCAL_DM_KEY, list);
    return Promise.resolve([row]);
  }
  function localHideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    var list = localDanmakuAll(roomOf()), found = null;
    list.forEach(function(r){
      if(String(r.id) === String(id)){ r.visible = false; found = r; }
    });
    if(!found) return Promise.reject(new Error("弹幕不存在"));
    localWrite(LOCAL_DM_KEY, list);
    return Promise.resolve([{id: found.id, visible: false}]);
  }
  function localFetchQuestions(sinceId, withAnswer){
    var rm = roomOf(), n = parseInt(sinceId, 10) || 0;
    return localRead(LOCAL_Q_KEY).filter(function(r){
      return r && r.room === rm && r.published !== false && Number(r.id) > n;
    }).sort(function(a, b){ return Number(a.id) - Number(b.id); }).slice(0, 100).map(function(r){
      /* 学生端（withAnswer 为假）不返回答案与解析，保持与云端列级权限一致的隔离口径 */
      if(withAnswer) return r;
      var copy = {};
      Object.keys(r).forEach(function(k){
        if(k !== "answer_index" && k !== "explanation") copy[k] = r[k];
      });
      return copy;
    });
  }
  function localPublishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    q = q || {};
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var list = localRead(LOCAL_Q_KEY);
    var row = {
      id: localNextId(list), room: roomOf(), stem: stem,
      options: JSON.stringify((q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
      answer_index: parseInt(q.answer_index, 10) >= 0 ? parseInt(q.answer_index, 10) : 0,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true, created_at: localNow(), updated_at: localNow()
    };
    list.push(row);
    localWrite(LOCAL_Q_KEY, list);
    return Promise.resolve([row]);
  }
  function localWithdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    var list = localRead(LOCAL_Q_KEY), found = null;
    list.forEach(function(r){
      if(String(r.id) === String(id)){ r.published = false; r.updated_at = localNow(); found = r; }
    });
    if(!found) return Promise.reject(new Error("题目不存在"));
    localWrite(LOCAL_Q_KEY, list);
    return Promise.resolve([{id: found.id, published: false}]);
  }
  function localSubmitAnswer(questionId, choice, pseudoId){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var qid = parseInt(questionId, 10), idx = parseInt(choice, 10);
    if(!qid || idx < 0) return Promise.reject(new Error("作答无效"));
    var list = localRead(LOCAL_A_KEY);
    var row = {id: localNextId(list), question_id: qid, room: roomOf(), display_name: state.identity.nickname, choice: idx, created_at: localNow()};
    var pid = trim(pseudoId).slice(0, 32);
    if(pid) row.pseudo_id = pid;
    list.push(row);
    localWrite(LOCAL_A_KEY, list);
    return Promise.resolve([row]);
  }
  function localFetchAnswers(questionId){
    var rm = roomOf(), qid = parseInt(questionId, 10);
    return localRead(LOCAL_A_KEY).filter(function(r){
      return r && r.room === rm && Number(r.question_id) === qid;
    }).sort(function(a, b){ return Number(a.id) - Number(b.id); }).slice(-500);
  }
  /* 云端优先，失败时自动降级本机；非网络类的业务错误（如重复签到）仍抛给调用方 */
  function cloudOrLocal(cloudFn, localFn, opts){
    opts = opts || {};
    if(state.localMode) return Promise.resolve().then(localFn);
    return Promise.resolve().then(cloudFn).catch(function(err){
      if(state.localMode) return localFn();
      if(isNetworkError(err)){
        enableLocalMode(err);
        return localFn();
      }
      if(opts.fallbackAny) return localFn();
      throw err;
    });
  }

  function sendCheckin(payload){
    payload = payload || {};
    var room = trim(payload.room) || roomOf();
    var sessionId = trim(payload.sessionId);
    var code = trim(payload.code);
    var sid = trim(payload.studentNo);
    var sname = trim(payload.studentName);
    if(!sessionId || !code || !sid || !sname){
      return Promise.reject(new Error("请填写学号、姓名和签到码"));
    }
    if(previewCheckinMode()){
      return localSendCheckin({room:room, sessionId:sessionId, code:code, studentNo:sid, studentName:sname});
    }
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_checkins").insert({
          room: room, session_id: sessionId, code: code, student_no: sid, student_name: sname
        }).select("id, room, session_id, code, student_no, student_name, created_at");
      }).then(function(res){
        var rows = unwrap(res);
        if(!rows || !rows.length) throw new Error("签到记录未返回");
        return rows[0];
      });
    }, function(){
      return localSendCheckin({room:room, sessionId:sessionId, code:code, studentNo:sid, studentName:sname});
    }, {fallbackAny: true}).catch(function(err){
      var msg = String((err && err.message) || err || "");
      if(/duplicate|unique|23505|已签到/i.test(msg)){
        var e = new Error("该学号已签到，无需重复提交");
        e.code = "DUPLICATE";
        throw e;
      }
      throw err;
    });
  }
  function fetchCheckins(sessionId, room){
    var sid = trim(sessionId);
    var rm = trim(room) || roomOf();
    if(previewCheckinMode()){
      var list = localCheckinList().filter(function(r){
        return r && r.room === rm && r.session_id === sid;
      });
      list.sort(function(a, b){
        return String(a.created_at || "").localeCompare(String(b.created_at || "")) || (Number(a.id) - Number(b.id));
      });
      return Promise.resolve(list);
    }
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_checkins")
          .select("id, room, session_id, code, student_no, student_name, created_at")
          .eq("room", rm)
          .eq("session_id", sid)
          .order("id", {ascending:true})
          .limit(500);
      }).then(unwrap);
    }, function(){
      var arr = localCheckinList().filter(function(r){
        return r && r.room === rm && r.session_id === sid;
      });
      arr.sort(function(a, b){ return Number(a.id) - Number(b.id); });
      return arr;
    }, {fallbackAny: true});
  }

  /* ---------------- 弹幕 ---------------- */
  function sendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_danmaku").insert({
          room: id.room, content: content, nickname: id.nickname, visible: true
        }).select("id, content, nickname, created_at");
      }).then(unwrap);
    }, function(){
      return localSendDanmaku(content);
    });
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    var lim = Math.min(parseInt(limit, 10) || 50, 100);
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        var q = c.database.from("cf_danmaku")
          .select("id, room, content, nickname, visible, created_at")
          .eq("room", roomOf())
          .gt("id", n)
          .order("id", {ascending:true})
          .limit(lim);
        return q;
      }).then(unwrap);
    }, function(){
      return localFetchDanmaku(n, lim);
    });
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_danmaku").update({visible:false}).eq("id", id).select("id, visible");
      }).then(unwrap);
    }, function(){
      return localHideDanmaku(id);
    });
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q && q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    q = q || {};
    var payload = {
      room: roomOf(),
      stem: stem,
      options: JSON.stringify((q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
      answer_index: parseInt(q.answer_index, 10) >= 0 ? parseInt(q.answer_index, 10) : 0,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true,
      updated_at: new Date().toISOString()
    };
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_questions").insert(payload).select("id, stem, options, published, created_at");
      }).then(unwrap);
    }, function(){
      return localPublishQuestion(q);
    });
  }
  function fetchQuestions(sinceId, opts){
    opts = opts || {};
    var n = parseInt(sinceId, 10) || 0;
    return cloudOrLocal(function(){
      function query(withAns){
        return ensureClient().then(function(c){
          return c.database.from("cf_questions")
            .select("id, room, stem, options, published, created_at" + (withAns ? ", answer_index" : ""))
            .eq("room", roomOf())
            .eq("published", true)
            .gt("id", n)
            .order("id", {ascending:true})
            .limit(100);
        });
      }
      if(!opts.withAnswer) return query(false).then(unwrap);
      /* 教师端统计正确率需要读取 answer_index；云端未开放该列时回退到旧查询，不中断列表 */
      return query(true).catch(function(err){
        var msg = String((err && err.message) || "");
        if(/answer_index|column|permission|42501/i.test(msg)) return query(false);
        throw err;
      }).then(unwrap);
    }, function(){
      return localFetchQuestions(n, !!opts.withAnswer);
    });
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_questions").update({published:false, updated_at:new Date().toISOString()}).eq("id", id).select("id, published");
      }).then(unwrap);
    }, function(){
      return localWithdrawQuestion(id);
    });
  }

  /* ---------------- 答卷 ---------------- */
  /* pseudoId 为可选第 3 参数（D4 §5.2）：提供时随插入写入 pseudo_id（本地 mock 与增量列）；
     缺省时不写该列，行为与 v1.0 完全一致（向后兼容）。 */
  function submitAnswer(questionId, choice, pseudoId){
    if(!state.identity) return Promise.reject(new Error("请先进入课堂"));
    var qid = parseInt(questionId, 10);
    var idx = parseInt(choice, 10);
    if(!qid || idx < 0) return Promise.reject(new Error("作答无效"));
    var payload = {
      question_id: qid, room: roomOf(), display_name: state.identity.nickname, choice: idx
    };
    var pid = trim(pseudoId).slice(0, 32);
    if(pid) payload.pseudo_id = pid;
    return cloudOrLocal(function(){
      return ensureClient().then(function(c){
        return c.database.from("cf_answers").insert(payload)
          .select("id, question_id, choice, created_at");
      }).then(unwrap);
    }, function(){
      return localSubmitAnswer(qid, idx, pid);
    });
  }
  /* 优先按 D4 §5.2 追加读取 pseudo_id（可空）；若目标表尚未添加该列（线上未执行 DDL），
     自动回退到 v1.0 的 select 字段，由归档层按昵称回退派生伪 ID（D4 §4.4）。 */
  function fetchAnswers(questionId){
    function query(withPseudo){
      return ensureClient().then(function(c){
        return c.database.from("cf_answers")
          .select("id, question_id, display_name, choice, created_at" + (withPseudo ? ", pseudo_id" : ""))
          .eq("room", roomOf())
          .eq("question_id", parseInt(questionId, 10))
          .order("id", {ascending:true})
          .limit(500);
      }).then(unwrap);
    }
    return cloudOrLocal(function(){
      return query(true).catch(function(err){
        var msg = String(err && err.message || "");
        if(/pseudo_id|column|42703/i.test(msg)) return query(false);
        throw err;
      });
    }, function(){
      return localFetchAnswers(questionId);
    });
  }

  /* ---------------- 轮询调度（A2 改造） ----------------
     poll(task, ms, opts)：opts 缺省时保持 v1.0 行为（异常静默吞掉、不停止）；
     传入 opts 时：连续失败计数，达到 maxFails（默认 3）停止轮询并回调 onDegraded，
     任一次成功则失败计数清零；running 标志避免任务耗时超过周期时叠加请求。
     opts: { maxFails:number, onSuccess(res), onError(err, failCount), onDegraded(err, failCount) } */
  function poll(task, ms, opts){
    var legacy = !opts;
    opts = opts || {};
    var maxFails = parseInt(opts.maxFails, 10) > 0 ? parseInt(opts.maxFails, 10) : 3;
    var timer = null, stopped = false, running = false, failCount = 0;

    function stop(){
      if(stopped) return;
      stopped = true;
      if(timer){ clearInterval(timer); timer = null; }
    }
    function safeCall(fn, a, b){
      if(typeof fn !== "function") return;
      try { fn(a, b); } catch(e){}
    }
    function run(){
      if(stopped || running) return;
      running = true;
      Promise.resolve().then(task).then(function(res){
        running = false;
        if(stopped) return;
        failCount = 0;
        safeCall(opts.onSuccess, res);
      }, function(err){
        running = false;
        if(stopped) return;
        if(legacy) return;               /* 兼容 v1.0：静默吞掉、不计数不停止 */
        failCount += 1;
        safeCall(opts.onError, err, failCount);
        if(failCount >= maxFails){
          stop();
          safeCall(opts.onDegraded, err, failCount);
        }
      });
    }
    run();
    timer = setInterval(run, ms || CFG.pollMs);
    return stop;
  }

  state.identity = loadIdentity();

  window.ClassFlowCloud = {
    config: CFG,
    ready: ensureClient,
    isLocalMode: localMode,
    getLocalReason: function(){ return state.localReason; },
    getIdentity: function(){ return state.identity; },
    setIdentity: setIdentity,
    clearIdentity: clearIdentity,
    checkTeacherCode: checkTeacherCode,
    sendCheckin: sendCheckin,
    fetchCheckins: fetchCheckins,
    sendDanmaku: sendDanmaku,
    fetchDanmaku: fetchDanmaku,
    hideDanmaku: hideDanmaku,
    publishQuestion: publishQuestion,
    fetchQuestions: fetchQuestions,
    withdrawQuestion: withdrawQuestion,
    submitAnswer: submitAnswer,
    fetchAnswers: fetchAnswers,
    poll: poll
  };
})();
