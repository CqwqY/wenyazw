/* 文芽作文 - 记忆文章
   存文章 → 逐段朗读 → 深度读文 → 片段仿写默写 → AI 全程陪读。
   文章按账号存云端；AI 任务走 /api/llm/task，按实际用量扣积分，失败不收费。
   提示词不下发；深读/陪聊时正文由服务端按 articleId 取，前端不改正文。 */
(function () {
  "use strict";

  var API = "https://back.wenyazw.top";
  var LOCAL_KEY = "wy.memread.v1";
  var state = {
    articles: [],
    current: null,       // 详情 { id, title, body, guide, frags, progress }
    tab: "read",
    modalFrom: "paste",
    editId: "",
    fileBody: "",
    fileTitle: "",
    speaking: false,
    queue: [],
    qIndex: 0,
    chat: [],            // [{ role: "me"|"ai", text }]
    busy: { guide: false, frag: false, chat: false }
  };

  function $(id) { return document.getElementById(id); }
  function trim(s) { return String(s == null ? "" : s).trim(); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function auth() { return window.WY_AUTH; }
  function endpoint() {
    try { var a = auth(); if (a && a.endpoint) return String(a.endpoint()).replace(/\/+$/, ""); }
    catch (e) { /* 忽略 */ }
    return API;
  }
  function loggedIn() {
    try { var a = auth(); return !!(a && a.loggedIn() && a.token()); }
    catch (e) { return false; }
  }
  function header() {
    var a = auth();
    return { "Content-Type": "application/json", "Authorization": "Bearer " + (a && a.token ? a.token() : "") };
  }
  function setStatus(el, text, kind) {
    if (!el) return;
    el.textContent = text || "";
    el.className = "mr-status" + (kind ? " " + kind : "");
  }
  function paragraphs(body) {
    return String(body || "").split(/\n\s*\n/).map(function (s) { return trim(s); }).filter(Boolean);
  }
  function wordCount(body) { return Array.from(String(body || "").replace(/\s/g, "")).length; }
  function stamp(n) {
    if (!n) return "";
    var d = new Date(Number(n));
    if (isNaN(d.getTime())) return "";
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  /* ---------------- 本地镜像（未登录也能看到上次读的） ---------------- */
  function readLocal() {
    try { var raw = localStorage.getItem(LOCAL_KEY); return raw ? JSON.parse(raw) : null; }
    catch (e) { return null; }
  }
  function writeLocal() {
    try {
      localStorage.setItem(LOCAL_KEY, JSON.stringify({
        lastId: state.current && state.current.id,
        chat: state.chat.slice(-40),
        guideCache: state.current && state.current.guide ? { id: state.current.id, guide: state.current.guide } : null,
        fragCache: state.current && state.current.frags ? { id: state.current.id, frags: state.current.frags } : null
      }));
    } catch (e) { /* 隐私模式忽略 */ }
  }

  /* ---------------- 文章库 ---------------- */
  async function loadList() {
    if (!loggedIn()) return;
    var res, j;
    try {
      res = await fetch(endpoint() + "/api/mem/articles", { headers: header() });
      j = await res.json();
    } catch (e) { renderList(); return; }
    if (!res.ok || !j || !j.ok) { renderList(); return; }
    state.articles = j.articles || [];
    renderList();
  }
  function renderList() {
    var box = $("mrList");
    if (!box) return;
    box.innerHTML = "";
    $("mrCount").textContent = state.articles.length ? (state.articles.length + " 篇") : "";
    if (!state.articles.length) {
      var e = document.createElement("div");
      e.className = "mr-empty-list";
      e.textContent = "还没有文章。点上面「添加文章」，贴一篇范文或挑一篇自己的作文。";
      box.appendChild(e);
      return;
    }
    state.articles.forEach(function (a) {
      var row = document.createElement("div");
      row.className = "mr-item" + (state.current && state.current.id === a.id ? " is-on" : "");
      var t = document.createElement("div");
      t.className = "mr-item-title";
      t.textContent = a.title || "无题";
      row.appendChild(t);
      var meta = document.createElement("div");
      meta.className = "mr-item-meta";
      meta.textContent = (a.chars || 0) + " 字 · " + stamp(a.updated_at);
      row.appendChild(meta);
      var tags = document.createElement("div");
      tags.className = "mr-item-tags";
      var src = { import: "录入", existing: "已有作文", ai: "AI 写的" }[a.source] || "录入";
      var s1 = document.createElement("span"); s1.className = "mr-tag"; s1.textContent = src; tags.appendChild(s1);
      if (a.hasGuide) { var s2 = document.createElement("span"); s2.className = "mr-tag"; s2.textContent = "已深读"; tags.appendChild(s2); }
      if (a.hasFrags) { var s3 = document.createElement("span"); s3.className = "mr-tag is-warn"; s3.textContent = "有片段"; tags.appendChild(s3); }
      row.appendChild(tags);
      row.addEventListener("click", function () { openArticle(a.id); });
      box.appendChild(row);
    });
  }

  async function openArticle(id, fresh) {
    stopSpeak();
    if (state.current && state.current.id === id && !fresh) { renderArticle(); return; }
    setStatus($("mrGuideStatus"), "正在取文章…");
    var res, j;
    try {
      res = await fetch(endpoint() + "/api/mem/articles/" + encodeURIComponent(id), { headers: header() });
      j = await res.json();
    } catch (e) { setStatus($("mrGuideStatus"), "连不上服务器，稍后再试。", "err"); return; }
    if (res.status === 401) { auth() && auth().open("login"); return; }
    if (!res.ok || !j || !j.ok) { setStatus($("mrGuideStatus"), (j && j.error) || "取文章失败。", "err"); return; }
    state.current = j.article;
    state.chat = [];
    var saved = readLocal();
    if (saved && saved.chat && (!saved.lastId || saved.lastId === id)) state.chat = saved.chat.slice(-40);
    /* 云端没结果时，用本机缓存的深读结果先填上，省一次积分 */
    if (!state.current.guide && saved && saved.guideCache && saved.guideCache.id === id) {
      state.current.guide = saved.guideCache.guide;
    }
    if (!state.current.frags && saved && saved.fragCache && saved.fragCache.id === id) {
      state.current.frags = saved.fragCache.frags;
    }
    setStatus($("mrGuideStatus"), "");
    setStatus($("mrFragStatus"), "");
    if ($("mrGuideBtn")) $("mrGuideBtn").textContent = state.current.guide ? "重新深读" : "让 AI 深读";
    if ($("mrFragBtn")) $("mrFragBtn").textContent = state.current.frags ? "重新挑片段" : "挑片段";
    renderArticle();
    writeLocal();
  }
  function renderArticle() {
    var a = state.current;
    if (!a) return;
    $("mrEmpty").hidden = true;
    $("mrReader").hidden = false;
    $("mrTopTitle").textContent = a.title || "无题";
    $("mrEditBtn").hidden = false;
    $("mrDeleteBtn").hidden = false;
    renderParas();
    renderGuide();
    renderFrags();
    renderChat();
    renderList();
  }

  function renderParas() {
    var box = $("mrArticle");
    box.innerHTML = "";
    var ps = paragraphs(state.current.body);
    ps.forEach(function (p, i) {
      var d = document.createElement("p");
      d.className = "mr-para";
      d.setAttribute("data-i", String(i));
      var num = document.createElement("span");
      num.className = "mr-para-num";
      num.textContent = (i + 1) + ".";
      d.appendChild(num);
      d.appendChild(document.createTextNode(p));
      d.addEventListener("click", function () { speakFrom(i); });
      box.appendChild(d);
    });
  }

  /* ---------------- 朗读（浏览器语音合成，零成本） ---------------- */
  function voices() {
    try { return (window.speechSynthesis && window.speechSynthesis.getVoices()) || []; }
    catch (e) { return []; }
  }
  function fillVoices() {
    var sel = $("mrVoice");
    if (!sel) return;
    sel.innerHTML = "";
    var all = voices();
    var zh = all.filter(function (v) { return /^zh/i.test(v.lang || ""); });
    (zh.length ? zh : all).slice(0, 12).forEach(function (v, i) {
      var o = document.createElement("option");
      o.value = String(i);
      o.textContent = v.name || v.lang || ("声音 " + (i + 1));
      sel.appendChild(o);
    });
    if (!sel.options.length) {
      var o2 = document.createElement("option"); o2.value = ""; o2.textContent = "默认"; sel.appendChild(o2);
    }
  }
  function currentVoice() {
    var sel = $("mrVoice");
    if (!sel || !sel.value) return null;
    var all = voices();
    var zh = all.filter(function (v) { return /^zh/i.test(v.lang || ""); });
    return (zh.length ? zh : all)[Number(sel.value)] || null;
  }
  function rate() { return Number(($("mrRate") && $("mrRate").value) || 0.9) || 0.9; }

  function stopSpeak() {
    state.speaking = false;
    state.queue = [];
    state.qIndex = 0;
    state.endSpeakByUser = true;
    try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) { /* 忽略 */ }
    Array.prototype.forEach.call(document.querySelectorAll(".mr-para.is-speaking"), function (p) {
      p.classList.remove("is-speaking");
    });
    var b = $("mrPlay"); if (b) b.textContent = "▶";
  }
  function speakFrom(i) {
    if (!state.current) return;
    stopSpeak();
    state.endSpeakByUser = false;
    state.queue = paragraphs(state.current.body);
    state.qIndex = Math.max(0, Math.min(i, state.queue.length - 1));
    state.speaking = true;
    $("mrPlay").textContent = "Ⅱ";
    speakNext();
  }
  function speakNext() {
    if (!state.speaking || !state.queue.length) { stopSpeak(); return; }
    if (state.qIndex >= state.queue.length) { stopSpeak(); return; }
    var ps = document.querySelectorAll(".mr-para");
    Array.prototype.forEach.call(ps, function (p) { p.classList.remove("is-speaking"); });
    var cur = ps[state.qIndex];
    if (cur) {
      cur.classList.add("is-speaking");
      try { cur.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) { /* 忽略 */ }
    }
    try {
      if (!("speechSynthesis" in window)) throw new Error("不支持朗读");
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(state.queue[state.qIndex]);
      u.lang = "zh-CN";
      u.rate = rate();
      u.pitch = 1;
      var v = currentVoice();
      if (v) u.voice = v;
      u.onend = function () {
        if (!state.speaking || state.endSpeakByUser) return;
        state.qIndex++;
        setTimeout(speakNext, 260);
      };
      u.onerror = function () { /* 出错就停，不卡住 */ if (!state.endSpeakByUser) stopSpeak(); };
      window.speechSynthesis.speak(u);
    } catch (e) {
      setStatus($("mrGuideStatus"), "这个浏览器不支持朗读，可以换 Chrome 或 Edge。", "err");
      stopSpeak();
    }
  }
  function toggleSpeak() {
    if (state.speaking) { stopSpeak(); return; }
    if (!state.current) return;
    speakFrom(0);
  }

  /* ---------------- AI 任务（统一走站内计费链路） ---------------- */
  async function llmTask(task, vars, maxTokens, purpose, temperature) {
    if (!loggedIn()) { auth() && auth().open("login"); throw new Error("请先登录"); }
    var res, j = {};
    try {
      /* 带随机串：CORS 预检按完整 URL 缓存，换串可绕开旧失败结果，避免"站内调用也报 CORS" */
      res = await fetch(endpoint() + "/api/llm/task?_n=" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), {
        method: "POST", headers: header(),
        body: JSON.stringify({
          task: task, vars: vars, stream: false,
          temperature: typeof temperature === "number" ? temperature : 0.6,
          max_tokens: maxTokens || 2400, purpose: purpose || "记忆文章"
        })
      });
      try { j = await res.json(); } catch (e) { /* ignore */ }
    } catch (e) { throw new Error("连不上服务，检查网络后再试。"); }
    if (res.status === 401) { auth() && auth().open("login"); throw new Error("登录过期，请重新登录。"); }
    if (res.status === 402) throw new Error(j.error || "积分不足。");
    if (!res.ok || j.error) throw new Error(j.error || ("请求失败（HTTP " + res.status + "）"));
    var msg = j.choices && j.choices[0] && j.choices[0].message;
    var content = (msg && msg.content) || j.content || "";
    if (!trim(content)) throw new Error("模型没有返回结果，再试一次。");
    return String(content);
  }
  function parseJSON(raw) {
    var s = trim(raw).replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
    var a = s.indexOf("{"), b = s.lastIndexOf("}");
    if (a < 0 || b <= a) throw new Error("返回格式不对，再试一次。");
    return JSON.parse(s.slice(a, b + 1));
  }
  async function saveState(patch) {
    if (!state.current) return;
    var res, j = {};
    try {
      res = await fetch(endpoint() + "/api/mem/articles/" + encodeURIComponent(state.current.id) + "/state", {
        method: "POST", headers: header(), body: JSON.stringify(patch)
      });
      try { j = await res.json(); } catch (e) { /* ignore */ }
    } catch (e) { return; }
    if (res.ok && j.ok) writeLocal();
    return j;
  }

  /* ---------------- 深度读文 ---------------- */
  function renderGuide() {
    var box = $("mrGuide");
    if (!box) return;
    box.innerHTML = "";
    var raw = state.current && state.current.guide;
    if (!raw) {
      box.innerHTML = '<div class="mr-empty-list">还没有深读结果。点上面「让 AI 深读」，把这篇文章拆开看。</div>';
      return;
    }
    var g;
    try { g = JSON.parse(raw); } catch (e) { box.textContent = "深读结果读取失败，重新生成一次。"; return; }

    if (g.thread) {
      var c0 = document.createElement("div"); c0.className = "mr-card";
      var h0 = document.createElement("h4"); h0.textContent = "线索与立意"; c0.appendChild(h0);
      var p0 = document.createElement("p"); p0.textContent = g.thread; c0.appendChild(p0);
      box.appendChild(c0);
    }
    var ps = paragraphs(state.current.body);
    (Array.isArray(g.map) ? g.map : []).forEach(function (m) {
      var c = document.createElement("div"); c.className = "mr-card";
      var h = document.createElement("h4");
      var i = Number(m && m.i) || 0;
      h.textContent = "第 " + (i + 1) + " 段 · " + (m.role || "段落");
      c.appendChild(h);
      var rows = [
        ["讲了什么", m.gist], ["怎么写的", m.craft], ["能学什么", m.use]
      ];
      var grid = document.createElement("div"); grid.className = "mr-card-row";
      rows.forEach(function (r) {
        var b = document.createElement("b"); b.textContent = r[0]; grid.appendChild(b);
        var sp = document.createElement("span"); sp.textContent = r[1] || "—"; grid.appendChild(sp);
      });
      c.appendChild(grid);
      var src = document.createElement("p");
      src.textContent = "原文：" + (ps[i] || "").slice(0, 80) + ((ps[i] || "").length > 80 ? "…" : "");
      src.style.marginTop = "8px";
      src.style.opacity = ".8";
      c.appendChild(src);
      box.appendChild(c);
    });
    (Array.isArray(g.keys) ? g.keys : []).forEach(function (k) {
      var c = document.createElement("div"); c.className = "mr-card";
      var h = document.createElement("h4"); h.textContent = "值得摘的一句"; c.appendChild(h);
      var q = document.createElement("div"); q.className = "mr-key-text"; q.textContent = k.text || ""; c.appendChild(q);
      var p = document.createElement("p"); p.textContent = (k.why || "") + (k.how ? " · " + k.how : ""); c.appendChild(p);
      box.appendChild(c);
    });
    (Array.isArray(g.questions) ? g.questions : []).forEach(function (q) {
      var c = document.createElement("div"); c.className = "mr-card";
      var d = document.createElement("div"); d.className = "mr-qa";
      var qa = document.createElement("q"); qa.textContent = q.q || ""; d.appendChild(qa);
      var a = document.createElement("div"); a.textContent = "要点：" + (q.a || ""); d.appendChild(a);
      c.appendChild(d); box.appendChild(c);
    });
  }

  async function runGuide() {
    if (!state.current) { setStatus($("mrGuideStatus"), "先在左侧「文章库」点开一篇文章。", "err"); return; }
    if (state.busy.guide) return;
    state.busy.guide = true;
    var btn = $("mrGuideBtn"); btn.disabled = true; btn.textContent = "正在深读…";
    setStatus($("mrGuideStatus"), "AI 正在逐段拆这篇，十几秒就好。用完按实际用量扣积分。");
    try {
      var raw = await llmTask("memGuide", { articleId: state.current.id }, 3200, "记忆文章 · 深读");
      var g = parseJSON(raw);
      if (!g || typeof g !== "object" || (!Array.isArray(g.map) && !g.thread)) throw new Error("返回内容不完整，再试一次。");
      state.current.guide = JSON.stringify(g);
      renderGuide();
      await saveState({ guide: state.current.guide });
      setStatus($("mrGuideStatus"), "深读好了。逐段看下来，点「朗读」还能边听边对照。", "ok");
    } catch (e) {
      setStatus($("mrGuideStatus"), (e && e.message) || "深读失败，再试一次。", "err");
    } finally {
      state.busy.guide = false; btn.disabled = false; btn.textContent = state.current.guide ? "重新深读" : "让 AI 深读";
    }
  }

  /* ---------------- 挑片段 + 仿写默写 ---------------- */
  function renderFrags() {
    var box = $("mrFrags");
    if (!box) return;
    box.innerHTML = "";
    var raw = state.current && state.current.frags;
    if (!raw) {
      box.innerHTML = '<div class="mr-empty-list">还没有片段。点「挑片段」，AI 会从原文里选值得下水练的地方。</div>';
      return;
    }
    var d;
    try { d = JSON.parse(raw); } catch (e) { box.textContent = "片段读取失败，重新挑一次。"; return; }
    var list = Array.isArray(d.frags) ? d.frags : [];
    if (!list.length) { box.innerHTML = '<div class="mr-empty-list">这篇没挑出特别适合练的片段，换一篇试试。</div>'; return; }
    list.forEach(function (f, idx) {
      var card = document.createElement("div"); card.className = "mr-frag";
      var head = document.createElement("div"); head.className = "mr-frag-head";
      var name = document.createElement("strong"); name.textContent = "片段 " + (idx + 1); head.appendChild(name);
      var kind = document.createElement("span"); kind.className = "mr-frag-kind";
      var modeText = f.mode === "dictation" ? "适合默写" : (f.mode === "both" ? "默写 / 仿写" : "适合仿写");
      kind.textContent = (f.kind || "写法") + " · " + modeText; head.appendChild(kind);
      card.appendChild(head);
      var why = document.createElement("p"); why.className = "mr-frag-why"; why.textContent = f.why || ""; card.appendChild(why);

      var opRow = document.createElement("div"); opRow.className = "mr-frag-ops";
      var dictBtn = document.createElement("button"); dictBtn.className = "btn btn-primary"; dictBtn.type = "button"; dictBtn.textContent = "默写闯关";
      var imitBtn = document.createElement("button"); imitBtn.className = "btn-outline"; imitBtn.type = "button"; imitBtn.textContent = "照着仿写";
      opRow.appendChild(dictBtn); opRow.appendChild(imitBtn); card.appendChild(opRow);
      dictBtn.addEventListener("click", function () { startQuiz(idx); });

      var boxWrap = document.createElement("div"); boxWrap.className = "mr-practice-box"; boxWrap.hidden = true;
      var hint = document.createElement("div"); hint.className = "mr-status"; boxWrap.appendChild(hint);
      var textarea = document.createElement("textarea"); textarea.className = "input"; textarea.rows = 4; textarea.maxLength = 4000; boxWrap.appendChild(textarea);
      var ops = document.createElement("div"); ops.className = "mr-practice-ops";
      var submit = document.createElement("button"); submit.className = "btn btn-primary"; submit.type = "button"; submit.textContent = "让 AI 看一眼";
      var cancel = document.createElement("button"); cancel.className = "btn btn-ghost"; cancel.type = "button"; cancel.textContent = "收起";
      ops.appendChild(cancel); ops.appendChild(submit); boxWrap.appendChild(ops);
      var grade = document.createElement("div"); grade.className = "mr-grade"; grade.hidden = true; boxWrap.appendChild(grade);
      /* 回显上次的批改分数，别让用户以为没记下来 */
      var prog = (state.current.progress && typeof state.current.progress === "object") ? state.current.progress : {};
      var last = prog["frag_" + idx + "_imitate"] || prog["frag_" + idx + "_dictation"];
      if (last && typeof last === "object" && Number.isFinite(Number(last.score))) {
        grade.innerHTML = "";
        var s = document.createElement("div"); s.className = "mr-grade-score";
        s.textContent = "上次 " + Math.max(0, Math.min(100, Number(last.score))) + " 分 · " + stamp(last.at);
        grade.appendChild(s);
        grade.hidden = false;
      }
      card.appendChild(boxWrap);

      function openPractice(mode) {
        boxWrap.hidden = false;
        textarea.value = "";
        grade.hidden = true;
        if (mode === "dictation") {
          /* 默写已走全屏闯关，这里不再做输入框补空 */
          boxWrap.hidden = true;
          startQuiz(idx);
          return;
        } else {
          hint.textContent = "读上面的写法，写一件自己的事。不用和原文内容一样，学的是写法。";
          textarea.value = "";
          textarea.dataset.mode = "imitate";
          textarea.placeholder = "照着这段的写法，写你自己的一段…";
        }
        textarea.focus();
      }
      dictBtn.addEventListener("click", function () { openPractice("dictation"); });
      imitBtn.addEventListener("click", function () { openPractice("imitate"); });
      cancel.addEventListener("click", function () { boxWrap.hidden = true; });
      submit.addEventListener("click", function () {
        var answer = trim(textarea.value);
        if (!answer) { hint.textContent = "先写点什么，哪怕只补一个词。"; hint.className = "mr-status err"; return; }
        var mode = textarea.dataset.mode || "imitate";
        hint.className = "mr-status";
        hint.textContent = "AI 正在对照原文看…";
        submit.disabled = true;
        llmTask("memGrade", {
          articleId: state.current.id, fragment: f.text || "", answer: answer, mode: mode
        }, 900, "记忆文章 · " + (mode === "dictation" ? "默写批改" : "仿写批改")).then(function (raw) {
          var g = parseJSON(raw);
          grade.innerHTML = "";
          var sc = document.createElement("div"); sc.className = "mr-grade-score";
          sc.textContent = "这次 " + (Math.max(0, Math.min(100, Number(g.score) || 0))) + " 分";
          grade.appendChild(sc);
          ["hits", "miss"].forEach(function (k) {
            var arr = Array.isArray(g[k]) ? g[k] : [];
            if (!arr.length) return;
            var ul = document.createElement("ul");
            arr.slice(0, 3).forEach(function (x) {
              var li = document.createElement("li"); li.textContent = (k === "hits" ? "做到了：" : "还能改：") + String(x).slice(0, 120); ul.appendChild(li);
            });
            grade.appendChild(ul);
          });
          var fix = document.createElement("p"); fix.textContent = "建议：" + (g.fix || "再读一遍原文，照着写一句。"); grade.appendChild(fix);
          if (g.model) {
            var m = document.createElement("p"); m.textContent = "示范：" + g.model; grade.appendChild(m);
          }
          grade.hidden = false;
          hint.textContent = "看完了。想再练一次就改上面的字。";
          saveState({ progress: { ["frag_" + idx + "_" + mode]: { score: Number(g.score) || 0, at: Date.now() } } });
        }).catch(function (e) {
          hint.textContent = (e && e.message) || "批改失败，再试一次。";
          hint.className = "mr-status err";
        }).then(function () { submit.disabled = false; });
      });
      box.appendChild(card);
    });
  }

  async function runFrags() {
    if (!state.current) { setStatus($("mrFragStatus"), "先在左侧「文章库」点开一篇文章。", "err"); return; }
    if (state.busy.frag) return;
    state.busy.frag = true;
    var btn = $("mrFragBtn"); btn.disabled = true; btn.textContent = "正在挑…";
    setStatus($("mrFragStatus"), "AI 正在从原文里挑值得练的片段。");
    try {
      var raw = await llmTask("memFrag", { articleId: state.current.id }, 2000, "记忆文章 · 挑片段");
      var d = parseJSON(raw);
      if (!d || !Array.isArray(d.frags)) throw new Error("返回格式不对，再试一次。");
      state.current.frags = JSON.stringify(d);
      renderFrags();
      await saveState({ frags: state.current.frags });
      setStatus($("mrFragStatus"), "挑好了。片段都来自原文，逐字对照着练。", "ok");
    } catch (e) {
      setStatus($("mrFragStatus"), (e && e.message) || "挑片段失败，再试一次。", "err");
    } finally {
      state.busy.frag = false; btn.disabled = false; btn.textContent = state.current.frags ? "重新挑片段" : "挑片段";
    }
  }

  /* ---------------- AI 陪读 ---------------- */
  /* ---------------- 默写闯关（复用「记一记」四步） ----------------
     认读两遍 → 主动回想 → 挖空选择 → 排序成句。错题不出队，重考到对。 */
  var QZ = {
    on: false, items: [], queues: { cloze: [], order: [] }, stage: "read",
    idx: 0, pass: 0, mistakes: 0, results: [], current: null, sound: true, timer: 0, longFired: false
  };
  function quizShuffle(a) {
    var b = a.slice();
    for (var i = b.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var t = b[i]; b[i] = b[j]; b[j] = t; }
    return b;
  }
  function quizFrags() {
    if (!state.current || !state.current.frags) return [];
    try { var d = JSON.parse(state.current.frags); return (d && Array.isArray(d.frags)) ? d.frags : []; }
    catch (e) { return []; }
  }
  function startQuiz(fromIdx) {
    var all = quizFrags();
    if (!all.length) { setStatus($("mrFragStatus"), "先点「挑片段」，才有得默写。", "err"); return; }
    var items = fromIdx === undefined ? all : [all[fromIdx]].concat(all.filter(function (_, i) { return i !== fromIdx; }));
    items = items.slice(0, Math.min(6, items.length));
    QZ.on = true; QZ.items = items;
    QZ.queues = { cloze: items.slice(), order: items.slice() };
    QZ.stage = "read"; QZ.idx = 0; QZ.pass = 0; QZ.mistakes = 0; QZ.results = []; QZ.current = null;
    $("mrQuizMask").hidden = false;
    document.body.classList.add("mem-open");
    renderQuiz();
  }
  function endQuiz() {
    QZ.on = false;
    clearTimeout(QZ.timer);
    quizStopSpeak();
    $("mrQuizMask").hidden = true;
    document.body.classList.remove("mem-open");
    renderFrags();
  }
  function quizSpeak(text) {
    if (!QZ.sound) return;
    try {
      if (!("speechSynthesis" in window)) return;
      window.speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN"; u.rate = 0.85;
      var vs = (window.speechSynthesis.getVoices() || []).filter(function (v) { return /^zh/i.test(v.lang || ""); });
      if (vs[0]) u.voice = vs[0];
      window.speechSynthesis.speak(u);
    } catch (e) { /* 朗读不支持不影响闯关 */ }
  }
  function quizStopSpeak() { try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} }
  function quizSplit(text) {
    var s = String(text || ""), segs = [], buf = "";
    for (var i = 0; i < s.length; i++) {
      buf += s.charAt(i);
      if (/[，。！？、；：,!?;:]$/.test(s.charAt(i)) || buf.length >= 5) { segs.push(buf); buf = ""; }
    }
    if (buf) segs.push(buf);
    if (segs.length < 2) segs = s.split("");
    return segs.slice(0, 12);
  }
  function quizMakeCloze(f) {
    var text = String(f.text || "");
    var blanks = (Array.isArray(f.blanks) ? f.blanks : []).filter(function (b) { return b && text.indexOf(b) >= 0; }).slice(0, 4);
    var ans = blanks[0] || text.slice(0, 3);
    var shown = ans ? text.split(ans).join("＿＿＿＿") : text;
    var pool = [];
    quizFrags().forEach(function (x) {
      if (x === f) return;
      var segs = String(x.text || "").split(/[，。！？、；：\s]+/).filter(function (z) { return z.length >= 2 && z.length <= 8; });
      segs.forEach(function (z) { if (z !== ans && pool.indexOf(z) < 0 && pool.length < 12) pool.push(z); });
      var b = (Array.isArray(x.blanks) ? x.blanks : [])[0];
      if (b && b !== ans && pool.indexOf(b) < 0 && pool.length < 12) pool.push(b);
    });
    if (pool.length < 3) {
      ["这一处", "另一句", "那样的", "慢慢地", "忽然间", "一开始"].forEach(function (z) {
        if (z !== ans && pool.indexOf(z) < 0 && pool.length < 12) pool.push(z);
      });
    }
    return { shown: shown, answer: ans, options: quizShuffle([ans].concat(quizShuffle(pool).slice(0, 3))) };
  }
  function renderQuiz() {
    if (!QZ.on) return;
    var s = QZ, item;
    if (s.stage === "read" || s.stage === "recall") item = s.items[s.idx];
    else {
      var q = s.queues[s.stage];
      if (!q || !q.length) {
        if (s.stage === "cloze") { s.stage = "order"; renderQuiz(); return; }
        finishQuiz(); return;
      }
      item = q[0];
    }
    if (!item) { finishQuiz(); return; }
    var labels = { read: "认读", recall: "回想", cloze: "挖空", order: "排序" };
    $("mqPhase").textContent = labels[s.stage];
    $("mqProgress").textContent = (s.stage === "read" || s.stage === "recall")
      ? ((s.idx + 1) + " / " + s.items.length + (s.stage === "read" ? (" · 第 " + (s.pass + 1) + " 遍") : ""))
      : ("还剩 " + s.queues[s.stage].length + " 条" + (s.mistakes ? (" · 重考 " + s.mistakes + " 次") : ""));
    $("mqDots").innerHTML = "";
    ["read", "recall", "cloze", "order"].forEach(function (k) {
      var d = document.createElement("span");
      d.className = "mem-dot" + (k === s.stage ? " is-on" : "");
      $("mqDots").appendChild(d);
    });
    ["mqReadPanel", "mqRecallPanel", "mqClozePanel", "mqOrderPanel", "mqDonePanel"].forEach(function (id) { $(id).hidden = true; });
    if (s.stage === "read") renderQuizRead(item);
    else if (s.stage === "recall") renderQuizRecall(item);
    else if (s.stage === "cloze") renderQuizCloze(item);
    else renderQuizOrder(item);
  }
  function renderQuizRead(item) {
    $("mqReadPanel").hidden = false;
    $("mqCardText").textContent = String(item.text || "");
    $("mqCardHint").textContent = item.why || "读两遍，记一记这个写法";
    $("mqReadTip").textContent = "点卡片下一条 · 点「重听」再听一遍";
    quizSpeak(item.text);
  }
  function quizNext(replayOnly) {
    if (!QZ.on) return;
    if (replayOnly) { quizSpeak(QZ.items[QZ.idx].text); return; }
    quizStopSpeak();
    QZ.idx++;
    if (QZ.idx >= QZ.items.length) {
      QZ.pass++; QZ.idx = 0;
      if (QZ.pass < 2) { renderQuiz(); return; }
      QZ.stage = "recall"; QZ.idx = 0; QZ.pass = 0;
    }
    renderQuiz();
  }
  function renderQuizRecall(item) {
    $("mqRecallPanel").hidden = false;
    $("mqRecallTheme").textContent = item.kind || "回忆原文";
    $("mqRecallHint").textContent = item.why || "想想刚才那段怎么写的";
    $("mqRecallText").textContent = String(item.text || "");
    $("mqRecallText").hidden = true;
    $("mqReveal").hidden = false;
    $("mqRecallNext").hidden = true;
    $("mqReveal").onclick = function () {
      $("mqRecallText").hidden = false;
      $("mqReveal").hidden = true;
      $("mqRecallNext").hidden = false;
      quizSpeak(item.text);
    };
    $("mqRecallNext").onclick = function () {
      quizStopSpeak();
      QZ.idx++;
      if (QZ.idx >= QZ.items.length) { QZ.stage = "cloze"; QZ.idx = 0; }
      renderQuiz();
    };
  }
  function renderQuizCloze(item) {
    $("mqClozePanel").hidden = false;
    var q = quizMakeCloze(item);
    QZ.current = q;
    $("mqClozeText").textContent = q.shown;
    $("mqClozeFeedback").textContent = "";
    $("mqClozeFeedback").className = "mem-feedback";
    $("mqOptions").innerHTML = "";
    q.options.forEach(function (opt) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "mem-option"; b.textContent = opt;
      b.addEventListener("click", function () {
        var ok = opt === q.answer;
        Array.prototype.forEach.call($("mqOptions").children, function (x) { x.disabled = true; });
        if (ok) {
          QZ.results.push(true);
          $("mqClozeFeedback").textContent = "对了";
          $("mqClozeFeedback").className = "mem-feedback ok";
        } else {
          QZ.mistakes++;
          $("mqClozeFeedback").textContent = "答案是「" + q.answer + "」，这条待会儿再考一次";
          $("mqClozeFeedback").className = "mem-feedback no";
        }
        quizSpeak(item.text);
        var cur = QZ;
        setTimeout(function () {
          if (QZ !== cur || !QZ.on) return;
          if (ok) QZ.queues.cloze.shift();
          else QZ.queues.cloze.push(QZ.queues.cloze.shift());
          renderQuiz();
        }, ok ? 700 : 1500);
      });
      $("mqOptions").appendChild(b);
    });
  }
  function renderQuizOrder(item) {
    $("mqOrderPanel").hidden = false;
    var segs = quizSplit(item.text);
    QZ.current = { segs: segs, shuffled: quizShuffle(segs.map(function (_, i) { return i; })), picked: [] };
    $("mqOrderFeedback").textContent = item.why || "";
    $("mqOrderFeedback").className = "mem-feedback";
    drawQuizOrder();
  }
  function drawQuizOrder() {
    var q = QZ.current;
    $("mqOrderSlots").innerHTML = "";
    q.picked.forEach(function (i) {
      var b = document.createElement("button");
      b.type = "button"; b.className = "mem-tile is-picked"; b.textContent = q.segs[i];
      b.addEventListener("click", function () { q.picked.pop(); drawQuizOrder(); });
      $("mqOrderSlots").appendChild(b);
    });
    $("mqOrderBank").innerHTML = "";
    q.shuffled.forEach(function (i) {
      if (q.picked.indexOf(i) >= 0) return;
      var b = document.createElement("button");
      b.type = "button"; b.className = "mem-tile"; b.textContent = q.segs[i];
      b.addEventListener("click", function () {
        q.picked.push(i); drawQuizOrder();
        if (q.picked.length === q.segs.length) checkQuizOrder();
      });
      $("mqOrderBank").appendChild(b);
    });
  }
  function checkQuizOrder() {
    var q = QZ.current;
    var item = QZ.queues.order[0];
    var ok = q.picked.every(function (v, i) { return v === i; });
    if (ok) {
      QZ.results.push(true);
      $("mqOrderFeedback").textContent = "拼对了 · " + (item.why || "");
      $("mqOrderFeedback").className = "mem-feedback ok";
    } else {
      QZ.mistakes++;
      $("mqOrderFeedback").textContent = "原句：" + item.text + " · 待会儿再拼一次";
      $("mqOrderFeedback").className = "mem-feedback no";
    }
    quizSpeak(item.text);
    var cur = QZ;
    setTimeout(function () {
      if (QZ !== cur || !QZ.on) return;
      if (ok) QZ.queues.order.shift();
      else QZ.queues.order.push(QZ.queues.order.shift());
      renderQuiz();
    }, ok ? 800 : 1700);
  }
  function finishQuiz() {
    var s = QZ;
    var passed = s.results.filter(Boolean).length;
    quizStopSpeak();
    ["mqReadPanel", "mqRecallPanel", "mqClozePanel", "mqOrderPanel"].forEach(function (id) { $(id).hidden = true; });
    $("mqDonePanel").hidden = false;
    $("mqPhase").textContent = "完成";
    $("mqProgress").textContent = "";
    $("mqDots").innerHTML = "";
    $("mqDoneLine").textContent = "全部过关 · " + passed + " / " + (s.items.length * 2) + " 题";
    $("mqDoneSub").textContent = s.mistakes
      ? ("中间重考了 " + s.mistakes + " 次，错过的地方再读一遍就牢了。")
      : "一遍全对，隔天再来一次更牢。";
    var prog = {};
    prog["quiz_" + Date.now()] = { score: s.items.length * 2 ? Math.round(passed / (s.items.length * 2) * 100) : 0, at: Date.now() };
    saveState({ progress: prog });
  }
  function bindQuiz() {
    $("mqExit").addEventListener("click", endQuiz);
    $("mqDoneBtn").addEventListener("click", endQuiz);
    $("mqNext").addEventListener("click", function () { quizNext(false); });
    $("mqReplay").addEventListener("click", function () { quizNext(true); });
    $("mqSound").addEventListener("click", function () {
      QZ.sound = !QZ.sound;
      $("mqSound").textContent = "声音：" + (QZ.sound ? "开" : "关");
      if (!QZ.sound) quizStopSpeak();
    });
    $("mqCard").addEventListener("pointerdown", function () {
      QZ.longFired = false;
      clearTimeout(QZ.timer);
      QZ.timer = setTimeout(function () { QZ.longFired = true; quizNext(true); }, 600);
    });
    function clearTimer() { clearTimeout(QZ.timer); }
    $("mqCard").addEventListener("pointerup", function () { clearTimer(); if (!QZ.longFired) quizNext(false); });
    $("mqCard").addEventListener("pointercancel", clearTimer);
    $("mqCard").addEventListener("pointerleave", clearTimer);
    $("mqOrderReset").addEventListener("click", function () {
      if (!QZ.current) return;
      QZ.current.picked = []; drawQuizOrder();
    });
    document.addEventListener("keydown", function (e) {
      if (!QZ.on || $("mrQuizMask").hidden) return;
      if (e.key === "Escape") { endQuiz(); return; }
      if (QZ.stage === "read" && (e.key === " " || e.key === "Enter")) { e.preventDefault(); quizNext(false); }
    });
  }

  function renderChat() {
    var box = $("mrChatBody");
    if (!box) return;
    box.innerHTML = "";
    state.chat.forEach(function (m) {
      var d = document.createElement("div");
      d.className = "mr-bubble " + (m.role === "me" ? "me" : "ai");
      d.textContent = m.text;
      box.appendChild(d);
    });
    box.scrollTop = box.scrollHeight;
  }
  async function askChat(q) {
    var ask = trim(q);
    if (!ask || !state.current || state.busy.chat) return;
    if (!loggedIn()) { auth() && auth().open("login"); return; }
    state.busy.chat = true;
    state.chat.push({ role: "me", text: ask });
    renderChat();
    $("mrChatInput").value = "";
    var wait = document.createElement("div");
    wait.className = "mr-bubble ai wait";
    wait.textContent = "正在想…";
    $("mrChatBody").appendChild(wait);
    var hist = state.chat.slice(-10, -1).map(function (m) {
      return (m.role === "me" ? "学生：" : "老师：") + m.text;
    }).join("\n");
    var stageMap = { read: "朗读", guide: "深度读文", practice: "仿写默写" };
    try {
      var raw = await llmTask("memChat", {
        articleId: state.current.id, ask: ask, history: hist, stage: stageMap[state.tab] || ""
      }, 900, "记忆文章 · 陪读", 0.7);
      state.chat.push({ role: "ai", text: trim(raw) });
    } catch (e) {
      state.chat.push({ role: "ai", text: (e && e.message) || "没答上来，再问一次。" });
    } finally {
      state.busy.chat = false;
      renderChat();
      writeLocal();
    }
  }

  /* ---------------- 添加 / 编辑弹层 ---------------- */
  function openModal(id) {
    state.editId = id || "";
    state.fileBody = "";
    state.fileTitle = "";
    $("mrModal").hidden = false;
    $("mrModalTitle").textContent = id ? "编辑文章" : "添加文章";
    $("mrFormTitle").value = "";
    $("mrFormBody").value = "";
    $("mrFormNote").value = "";
    $("mrFileTitle").value = "";
    $("mrFileInput").value = "";
    setStatus($("mrFileStatus"), "");
    setStatus($("mrSaveStatus"), "");
    switchFrom("paste");
    if (id) {
      var res, j;
      $("mrSaveStatus").textContent = "正在取文章…";
      fetch(endpoint() + "/api/mem/articles/" + encodeURIComponent(id), { headers: header() })
        .then(function (r) { return r.json(); })
        .then(function (d) {
          if (!d || !d.ok) throw new Error((d && d.error) || "取文章失败");
          $("mrFormTitle").value = d.article.title || "";
          $("mrFormBody").value = d.article.body || "";
          $("mrFormNote").value = d.article.note || "";
          setStatus($("mrSaveStatus"), "");
        })
        .catch(function (e) { setStatus($("mrSaveStatus"), e.message || "失败", "err"); });
    }
  }
  function closeModal() { $("mrModal").hidden = true; }
  function switchFrom(from) {
    state.modalFrom = from;
    ["paste", "file", "essay"].forEach(function (k) {
      var pane = $("mrFrom" + k.charAt(0).toUpperCase() + k.slice(1));
      if (pane) pane.hidden = k !== from;
    });
    Array.prototype.forEach.call(document.querySelectorAll(".mr-from-tab"), function (b) {
      b.classList.toggle("is-on", b.getAttribute("data-from") === from);
    });
    if (from === "essay") loadEssayList();
  }
  async function loadEssayList() {
    var box = $("mrEssayList");
    var status = $("mrEssayStatus");
    setStatus(status, "正在取作文列表…");
    var res, j;
    try {
      res = await fetch(endpoint() + "/api/essays", { headers: header() });
      j = await res.json();
    } catch (e) { setStatus(status, "连不上服务器，稍后再试。", "err"); return; }
    if (!res.ok || !j || !j.ok) { setStatus(status, (j && j.error) || "取作文失败。", "err"); return; }
    var essays = j.essays || [];
    box.innerHTML = "";
    if (!essays.length) { setStatus(status, "还没有作文，先去写作台写一篇。", "err"); return; }
    setStatus(status, "点「存进来」把作文复制一份到记忆文章，原作文不受影响。", "ok");
    essays.forEach(function (e) {
      var row = document.createElement("div"); row.className = "mr-essay-row";
      var name = document.createElement("span"); name.textContent = e.title || "无题"; row.appendChild(name);
      var b = document.createElement("button"); b.type = "button"; b.textContent = "存进来";
      b.addEventListener("click", function () {
        b.disabled = true; b.textContent = "取正文…";
        fetch(endpoint() + "/api/essays/" + encodeURIComponent(e.id), { headers: header() })
          .then(function (r) { return r.json(); })
          .then(function (d) {
            if (!d || !d.ok) throw new Error((d && d.error) || "取正文失败");
            var body = String(d.essay && d.essay.body || "").trim();
            if (!body) throw new Error("这篇作文还没有正文");
            $("mrFormTitle").value = d.essay.title || e.title || "无题";
            $("mrFormBody").value = body;
            state.fileBody = "";
            switchFrom("paste");
            setStatus($("mrSaveStatus"), "正文取好了，点「存进文章库」就完成。", "ok");
          })
          .catch(function (err) { setStatus($("mrSaveStatus"), err.message || "失败", "err"); })
          .then(function () { b.disabled = false; b.textContent = "存进来"; });
      });
      row.appendChild(b);
      box.appendChild(row);
    });
  }
  async function saveArticle() {
    var title = trim($("mrFormTitle").value);
    var body = trim(state.modalFrom === "file" ? state.fileBody : $("mrFormBody").value);
    if (!body) { setStatus($("mrSaveStatus"), "正文不能为空。", "err"); return; }
    if (wordCount(body) < 20) { setStatus($("mrSaveStatus"), "正文太短了，至少 20 字。", "err"); return; }
    var btn = $("mrSave"); btn.disabled = true; btn.textContent = "正在存…";
    var payload = {
      title: title || "无题", body: body, note: trim($("mrFormNote").value),
      source: state.editId ? undefined : (state.modalFrom === "essay" ? "existing" : "import")
    };
    if (state.editId) payload.id = state.editId;
    try {
      var res = await fetch(endpoint() + "/api/mem/articles", {
        method: "POST", headers: header(), body: JSON.stringify(payload)
      });
      var j = {};
      try { j = await res.json(); } catch (e) { /* ignore */ }
      if (res.status === 401) { auth() && auth().open("login"); throw new Error("登录过期，请重新登录。"); }
      if (!res.ok || !j.ok) throw new Error(j.error || ("保存失败（HTTP " + res.status + "）"));
      closeModal();
      await loadList();
      await openArticle(j.id, true);
    } catch (e) {
      setStatus($("mrSaveStatus"), (e && e.message) || "保存失败，再试一次。", "err");
    } finally {
      btn.disabled = false; btn.textContent = "存进文章库";
    }
  }
  async function deleteArticle() {
    if (!state.current) return;
    if (!window.confirm("确定删掉这篇记忆文章？深读结果和练习记录也会一起删掉。")) return;
    var res, j;
    try {
      res = await fetch(endpoint() + "/api/mem/articles/" + encodeURIComponent(state.current.id), {
        method: "DELETE", headers: header()
      });
      j = await res.json();
    } catch (e) { return; }
    if (!res.ok || !j.ok) { window.alert((j && j.error) || "删除失败"); return; }
    stopSpeak();
    state.current = null;
    $("mrReader").hidden = true;
    $("mrEmpty").hidden = false;
    await loadList();
  }

  /* ---------------- 事件绑定与启动 ---------------- */
  function bind() {
    bindQuiz();
    /* 左栏：AI 陪读 / 文章库 切换（与写作台的聊天/素材库滑道同构） */
    Array.prototype.forEach.call(document.querySelectorAll(".mr-left-tabs .wm-btn"), function (b) {
      b.addEventListener("click", function () {
        var pane = b.getAttribute("data-pane");
        Array.prototype.forEach.call(document.querySelectorAll(".mr-left-tabs .wm-btn"), function (x) { x.classList.toggle("active", x === b); });
        $("mrChatPane").hidden = pane !== "chat";
        $("mrLibPane").hidden = pane !== "lib";
        $("mrChatFoot").hidden = pane !== "chat";
      });
    });
    var gateLogin = $("mrGateLogin");
    if (gateLogin) gateLogin.addEventListener("click", function () { auth() && auth().open("login"); });
    $("mrAdd").addEventListener("click", function () { openModal(""); });
    $("mrEmptyAdd").addEventListener("click", function () { openModal(""); });
    $("mrModalClose").addEventListener("click", closeModal);
    $("mrModalCancel").addEventListener("click", closeModal);
    $("mrModal").addEventListener("click", function (e) { if (e.target === $("mrModal")) closeModal(); });
    $("mrSave").addEventListener("click", saveArticle);
    Array.prototype.forEach.call(document.querySelectorAll(".mr-from-tab"), function (b) {
      b.addEventListener("click", function () { switchFrom(b.getAttribute("data-from")); });
    });
    $("mrFileInput").addEventListener("change", function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) return;
      setStatus($("mrFileStatus"), "正在读文件…");
      var reader = new FileReader();
      reader.onload = function () {
        state.fileBody = String(reader.result || "").trim();
        state.fileTitle = String(f.name || "").replace(/\.txt$/i, "").slice(0, 120) || "无题";
        $("mrFileTitle").value = state.fileTitle;
        setStatus($("mrFileStatus"), "读好了：" + wordCount(state.fileBody) + " 字。标题可以在下面改。", "ok");
      };
      reader.onerror = function () { setStatus($("mrFileStatus"), "文件读不出来，换个试试。", "err"); };
      reader.readAsText(f, "utf-8");
    });

    Array.prototype.forEach.call(document.querySelectorAll(".mr-tab"), function (b) {
      b.addEventListener("click", function () {
        state.tab = b.getAttribute("data-tab");
        Array.prototype.forEach.call(document.querySelectorAll(".mr-tab"), function (x) {
          x.classList.toggle("is-on", x === b);
        });
        ["read", "guide", "practice"].forEach(function (k) {
          var pane = $("mrPane" + k.charAt(0).toUpperCase() + k.slice(1));
          if (pane) pane.hidden = k !== state.tab;
        });
        stopSpeak();
      });
    });
    $("mrPlay").addEventListener("click", toggleSpeak);
    $("mrStop").addEventListener("click", stopSpeak);
    $("mrGuideBtn").addEventListener("click", runGuide);
    $("mrFragBtn").addEventListener("click", runFrags);
    $("mrEditBtn").addEventListener("click", function () { if (state.current) openModal(state.current.id); });
    $("mrDeleteBtn").addEventListener("click", deleteArticle);

    $("mrChatForm").addEventListener("submit", function (e) {
      e.preventDefault();
      askChat($("mrChatInput").value);
    });
    $("mrChatInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); askChat(this.value); }
    });
    Array.prototype.forEach.call(document.querySelectorAll(".mr-chat-quick button"), function (b) {
      b.addEventListener("click", function () { askChat(b.getAttribute("data-q")); });
    });

    if (auth() && auth().onChange) {
      auth().onChange(function () {
        var now = loggedIn();
        $("mrGate").hidden = now;
        $("mrGrid").hidden = !now;
        if (now) {
          loadList().then(function () {
            /* 登录后列表到了但没选中任何文章：打开上次那篇或第一篇 */
            if (!state.current && state.articles.length) {
              var saved = readLocal();
              var lastId = saved && saved.lastId;
              var hit = state.articles.some(function (a) { return a.id === lastId; });
              openArticle(hit ? lastId : state.articles[0].id);
            }
          });
        }
        else { stopSpeak(); state.current = null; state.chat = []; $("mrReader").hidden = true; $("mrEmpty").hidden = false; $("mrEditBtn").hidden = true; $("mrDeleteBtn").hidden = true; $("mrTopTitle").textContent = "还没选文章"; }
      });
    }

    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = fillVoices;
      setTimeout(fillVoices, 200);
    }
    $("mrAudioNote").textContent = ("speechSynthesis" in window)
      ? "点段落也能从那里开始读。浏览器朗读，不额外扣分。"
      : "这个浏览器不支持朗读，换 Chrome 或 Edge 就能听。";

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !$("mrModal").hidden) closeModal();
    });
    window.addEventListener("beforeunload", function () { try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {} });
  }

  async function boot() {
    bind();
    fillVoices();
    // 左栏默认 AI 陪读；文章库为独立页签
    if (!loggedIn()) {
      $("mrGate").hidden = false;
      $("mrGrid").hidden = true;
      return;
    }
    $("mrGate").hidden = true;
    $("mrGrid").hidden = false;
    await loadList();
    var saved = readLocal();
    var lastId = saved && saved.lastId;
    var inList = state.articles.some(function (a) { return a.id === lastId; });
    /* 没有上次记录（首次进来 / 换设备 / 清了本地）就自动打开第一篇，
       否则页面停在空态，用户直接点「让 AI 深读」会因为 state.current 为空而毫无反应。 */
    if (inList) await openArticle(lastId);
    else if (state.articles.length) await openArticle(state.articles[0].id);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
