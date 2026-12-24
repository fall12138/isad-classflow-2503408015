/* ===========================================================
   ClassFlow Mock · 本地验证层（MOD-10）
   用途：在不触碰线上生产数据的前提下模拟 GitHub Contents API，
         支持断网、409 冲突、401 鉴权失败等故障注入，供测试脚本与
         课堂演示使用（D1 M5 / D4 §1.3.4 / D5 测试）。
   用法：var mock = ClassFlowMock.createGitHubMock({owner:"demo", repo:"isad-classflow-2503408015"});
        ClassFlowArchive.config.fetchImpl = mock.fetch;
   =========================================================== */
(function(){
  "use strict";

  function createGitHubMock(options){
    options = options || {};
    var token = options.token || "mock-token";
    var owner = options.owner || "demo-owner";
    var repo = options.repo || "isad-classflow-2503408015";
    var branch = options.branch || "main";
    var files = {};         /* path -> {sha, text} */
    var requests = [];      /* {method, path, status} */
    var commits = [];       /* {message, path} */
    var seq = 0;
    var networkDown = false;
    var conflictQueue = []; /* {pathPattern:string|RegExp, times:number} */
    var maxRetriesBeforeFail = null;

    function toBase64(text){
      if(typeof Buffer !== "undefined") return Buffer.from(String(text), "utf8").toString("base64");
      var bytes = new TextEncoder().encode(String(text)), bin = "";
      for(var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    function fromBase64(b64){
      if(typeof Buffer !== "undefined") return Buffer.from(String(b64), "base64").toString("utf8");
      var bin = atob(String(b64)), bytes = new Uint8Array(bin.length);
      for(var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    function nextSha(text){
      seq += 1;
      var s = "mocksha" + seq.toString(16) + "_" + String(text).length;
      while(s.length < 40) s += "0";
      return s.slice(0, 40);
    }
    function parseUrl(url){
      var u = String(url);
      var m = /\/repos\/([^/]+)\/([^/]+)\/contents\/([^?]+)(?:\?ref=([^&]+))?/.exec(u);
      if(!m) return null;
      return {
        owner: decodeURIComponent(m[1]),
        repo: decodeURIComponent(m[2]),
        path: m[3].split("/").map(function(x){ return decodeURIComponent(x); }).join("/"),
        ref: m[4] ? decodeURIComponent(m[4]) : branch
      };
    }
    function takeConflict(path){
      for(var i = 0; i < conflictQueue.length; i++){
        var c = conflictQueue[i];
        var hit = (c.pathPattern instanceof RegExp) ? c.pathPattern.test(path) : String(path).indexOf(c.pathPattern) > -1;
        if(hit && c.times > 0){ c.times -= 1; return true; }
      }
      return false;
    }
    function jsonResp(status, body){
      return {
        status: status,
        ok: status >= 200 && status < 300,
        json: function(){ return Promise.resolve(body); }
      };
    }
    function headersOf(init){
      var h = (init && init.headers) || {};
      var auth = h.Authorization || h.authorization || "";
      return String(auth).indexOf("Bearer " + token) === 0;
    }
    function fetch(url, init){
      init = init || {};
      var method = String(init.method || "GET").toUpperCase();
      var parsed = parseUrl(url) || {path:"?", ref:branch, owner:owner, repo:repo};
      function log(status, extra){
        requests.push({
          method: method, path: parsed.path, status: status,
          owner: parsed.owner, repo: parsed.repo, branch: parsed.ref,
          message: extra && extra.message, conflict: !!(extra && extra.conflict)
        });
      }
      if(networkDown){
        log(0);
        return Promise.reject(new TypeError("Failed to fetch (mock network down)"));
      }
      if(!headersOf(init)){
        log(401);
        return Promise.resolve(jsonResp(401, {message:"Bad credentials"}));
      }
      if(method === "GET"){
        var f = files[parsed.path];
        if(!f){ log(404); return Promise.resolve(jsonResp(404, {message:"Not Found"})); }
        log(200);
        return Promise.resolve(jsonResp(200, {
          sha: f.sha, path: parsed.path, encoding: "base64",
          content: toBase64(f.text)
        }));
      }
      if(method === "PUT"){
        var body = {};
        try { body = JSON.parse(init.body || "{}"); } catch(e){ body = {}; }
        if(takeConflict(parsed.path)){
          log(409, {message: body.message, conflict: true});
          return Promise.resolve(jsonResp(409, {message:"sha does not match"}));
        }
        if(maxRetriesBeforeFail !== null && maxRetriesBeforeFail > 0){
          maxRetriesBeforeFail -= 1;
          log(409, {message: body.message, conflict: true});
          return Promise.resolve(jsonResp(409, {message:"sha does not match"}));
        }
        var cur = files[parsed.path];
        if(cur && body.sha && body.sha !== cur.sha){
          log(409, {message: body.message, conflict: true});
          return Promise.resolve(jsonResp(409, {message:"sha does not match"}));
        }
        if(cur && !body.sha){
          log(409, {message: body.message, conflict: true});
          return Promise.resolve(jsonResp(409, {message:"sha does not match"}));
        }
        var text = fromBase64(body.content || "");
        var sha = nextSha(text);
        files[parsed.path] = {sha: sha, text: text};
        commits.push({message: body.message, path: parsed.path, sha: sha});
        log(cur ? 200 : 201, {message: body.message});
        return Promise.resolve(jsonResp(cur ? 200 : 201, {
          content: {sha: sha, path: parsed.path},
          commit: {sha: sha, message: body.message}
        }));
      }
      log(405);
      return Promise.resolve(jsonResp(405, {message:"Method Not Allowed"}));
    }

    return {
      fetch: fetch,
      files: files,
      requests: requests,
      commits: commits,
      owner: owner,
      repo: repo,
      branch: branch,
      token: token,
      seedFile: function(path, text){ files[path] = {sha: nextSha(text), text: String(text)}; return files[path].sha; },
      setNetworkDown: function(v){ networkDown = !!v; },
      fail409: function(pathPattern, times){ conflictQueue.push({pathPattern: pathPattern, times: times == null ? 1 : times}); },
      failAllPutsOnce: function(n){ maxRetriesBeforeFail = n == null ? 1 : n; },
      resetLog: function(){ requests.length = 0; }
    };
  }

  var api = {createGitHubMock: createGitHubMock};
  if(typeof window !== "undefined") window.ClassFlowMock = api;
  if(typeof module !== "undefined" && module.exports) module.exports = api;
})();
