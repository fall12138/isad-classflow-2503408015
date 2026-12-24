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
    identity: null
  };

  function loadScript(src){
    return new Promise(function(resolve, reject){
      var s = document.createElement("script");
      s.src = src;
      s.onload = function(){ resolve(true); };
      s.onerror = function(){ reject(new Error("加载失败：" + src)); };
      document.head.appendChild(s);
    });
  }
  function ensureClient(){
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
    return ensureClient().then(function(c){
      return c.database.from("cf_checkins").insert({
        room: room, session_id: sessionId, code: code, student_no: sid, student_name: sname
      }).select("id, room, session_id, code, student_no, student_name, created_at");
    }).then(function(res){
      var rows = unwrap(res);
      if(!rows || !rows.length) throw new Error("签到记录未返回");
      return rows[0];
    }).catch(function(err){
      var msg = String((err && err.message) || err || "");
      if(/duplicate|unique|23505/i.test(msg)){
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
    return ensureClient().then(function(c){
      return c.database.from("cf_checkins")
        .select("id, room, session_id, code, student_no, student_name, created_at")
        .eq("room", rm)
        .eq("session_id", sid)
        .order("id", {ascending:true})
        .limit(500);
    }).then(unwrap);
  }

  /* ---------------- 弹幕 ---------------- */
  function sendDanmaku(text){
    var id = state.identity;
    if(!id) return Promise.reject(new Error("请先进入课堂"));
    var content = trim(text).slice(0, 200);
    if(!content) return Promise.reject(new Error("弹幕内容不能为空"));
    return ensureClient().then(function(c){
      return c.database.from("cf_danmaku").insert({
        room: id.room, content: content, nickname: id.nickname, visible: true
      }).select("id, content, nickname, created_at");
    }).then(unwrap);
  }
  function fetchDanmaku(sinceId, limit){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      var q = c.database.from("cf_danmaku")
        .select("id, room, content, nickname, visible, created_at")
        .eq("room", roomOf())
        .gt("id", n)
        .order("id", {ascending:true})
        .limit(Math.min(parseInt(limit, 10) || 50, 100));
      return q;
    }).then(unwrap);
  }
  function hideDanmaku(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可隐藏弹幕"));
    return ensureClient().then(function(c){
      return c.database.from("cf_danmaku").update({visible:false}).eq("id", id).select("id, visible");
    }).then(unwrap);
  }

  /* ---------------- 题目 ---------------- */
  function publishQuestion(q){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可发布题目"));
    var stem = trim(q.stem).slice(0, 500);
    if(!stem) return Promise.reject(new Error("题干不能为空"));
    var payload = {
      room: roomOf(),
      stem: stem,
      options: JSON.stringify((q.options || []).map(function(o){ return trim(o).slice(0, 120); }).filter(Boolean)),
      answer_index: parseInt(q.answer_index, 10) >= 0 ? parseInt(q.answer_index, 10) : 0,
      explanation: trim(q.explanation || "").slice(0, 500),
      published: true,
      updated_at: new Date().toISOString()
    };
    return ensureClient().then(function(c){
      return c.database.from("cf_questions").insert(payload).select("id, stem, options, published, created_at");
    }).then(unwrap);
  }
  function fetchQuestions(sinceId){
    var n = parseInt(sinceId, 10) || 0;
    return ensureClient().then(function(c){
      return c.database.from("cf_questions")
        .select("id, room, stem, options, published, created_at")
        .eq("room", roomOf())
        .eq("published", true)
        .gt("id", n)
        .order("id", {ascending:true})
        .limit(100);
    }).then(unwrap);
  }
  function withdrawQuestion(id){
    if(!state.identity || state.identity.role !== "teacher") return Promise.reject(new Error("仅教师可撤回题目"));
    return ensureClient().then(function(c){
      return c.database.from("cf_questions").update({published:false, updated_at:new Date().toISOString()}).eq("id", id).select("id, published");
    }).then(unwrap);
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
    return ensureClient().then(function(c){
      return c.database.from("cf_answers").insert(payload)
        .select("id, question_id, choice, created_at");
    }).then(unwrap);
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
    return query(true).catch(function(err){
      var msg = String(err && err.message || "");
      if(/pseudo_id|column|42703/i.test(msg)) return query(false);
      throw err;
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
