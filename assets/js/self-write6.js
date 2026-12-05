/* 我来写模式：模式切换转场、横线信纸、文章素材检索与详情。
   只操作 DOM 与 WY_SELFWRITE 桥接，不改写作台内部状态。 */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var grid, mode = "ai";
  var createMode = "ai";   // 创建作文时选的方式：ai / self
  var items = [];
  var lastDraft = "";
  var suggestBusy = false;

  function authToken() {
    return (window.WY_AUTH && window.WY_AUTH.token && window.WY_AUTH.token()) || "";
  }
  function apiBase() {
    return "https://back.wenyazw.top";
  }
  function count(s) { return String(s || "").replace(/\s/g, "").length; }

  function updateCount() {
    var el = $("lpCount");
    if (el) el.textContent = count($("lpLines") ? $("lpLines").innerText : "") + " 字";
  }

  /* 创建方式：只影响向导与「开始生成」按钮，真正进哪种模式由 write-self2.js 决定 */
  function setCreateMode(next) {
    if (next !== "ai" && next !== "self") return;
    createMode = next;
    try { localStorage.setItem("wy.createMode", next); } catch (e) { /* ignore */ }
    document.querySelectorAll(".cm-btn").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-cm") === next);
    });
    var hint = $("cmHint");
    if (hint) {
      hint.textContent = next === "self"
        ? "你自己一路写，AI 只在左边帮你找参考文章"
        : "AI 拟大纲、写正文，你随时提要求改稿";
    }
    if (window.WY_WIZARD_SYNC) window.WY_WIZARD_SYNC();
    var start = $("startBtn");
    if (start) start.textContent = next === "self" ? "开始写作" : "开始生成";
  }

  function setMode(next) {
    if (next !== "ai" && next !== "self") return;
    mode = next;
    if (grid) grid.classList.toggle("self-mode", mode === "self");
    document.querySelectorAll(".wm-btn").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-wm") === mode);
    });
    var hint = $("wmHint");
    if (hint) {
      hint.textContent = mode === "self"
        ? "你自己一路写下去；AI 只在左边帮你找参考文章"
        : "AI 拟大纲、写正文；你随时提要求改稿";
    }
    if (mode === "self") enterSelf();
    else leaveSelf();
  }

  /* 进入我来写：把现有正文带进横线纸；没有就留空 */
  function enterSelf() {
    var api = window.WY_SELFWRITE;
    if (!api) return;
    var d = api.get();
    var title = $("lpTitle"), lines = $("lpLines");
    if (title) title.value = d.title || "";
    if (lines) {
      /* AI 侧正文变了（生成/改稿）才覆盖横线纸；自己写的内容没被 AI 动过时原样留着。
         这样「AI 没生成过文章」时两边共用同一份正文，不会互相清空。 */
      var cur = lines.innerText.replace(/\u00a0/g, " ");
      if (d.body && d.body !== lastDraft && (!cur.trim() || cur !== d.body)) {
        lines.innerText = d.body;
        lastDraft = d.body;
      } else if (!d.body && cur.trim()) {
        /* AI 侧空、横线纸有稿：先同步给 AI，再把 AI 侧标成正文已成稿 */
        api.set(title ? title.value.trim() : "", cur);
        if (window.WY_SELFWRITE_MARK_DRAFT) window.WY_SELFWRITE_MARK_DRAFT();
        lastDraft = cur;
      }
    }
    updateCount();
  }

  /* 离开我来写：把横线纸内容写回稿纸，避免切换丢内容。
     横线纸始终保留正文，来回切不靠「重新注入」恢复——AI 侧没生成过大纲/正文时
     两边共用同一份正文，谁也不清空谁。 */
  function leaveSelf() {
    var api = window.WY_SELFWRITE;
    if (!api) return;
    var title = $("lpTitle") ? $("lpTitle").value.trim() : "";
    var lines = $("lpLines") ? $("lpLines").innerText.replace(/\u00a0/g, " ") : "";
    if (!lines.trim()) return;
    if (lines !== lastDraft || title !== (api.get().title || "")) {
      api.set(title, lines);
      lastDraft = lines;
    }
    /* api.set 会清空批注/评分/热力；AI 侧也把 stage 标成正文已成稿，
       否则「没生成过文章」时 AI 侧一直停在 outline，两边显示互相打架。 */
    if (window.WY_SELFWRITE_MARK_DRAFT) window.WY_SELFWRITE_MARK_DRAFT();
  }

  function toast(msg) {
    var tip = $("libTip");
    if (tip) tip.textContent = msg;
  }

  function renderList() {
    var box = $("libList"), empty = $("libEmpty");
    if (!box) return;
    box.textContent = "";
    if (!items.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    items.forEach(function (it, idx) {
      var card = document.createElement("div");
      card.className = "lib-card";
      card.setAttribute("data-idx", String(idx));
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");

      var top = document.createElement("div");
      top.className = "lib-card-top";
      var title = document.createElement("span");
      title.className = "lib-card-title";
      title.textContent = it.title || "无题";
      var board = document.createElement("span");
      board.className = "lib-card-board";
      board.textContent = it.url ? (it.source || "网页") : ((it.board || "作文") + " · " + (it.wordCount || count(it.body)) + " 字");
      top.appendChild(title);
      top.appendChild(board);
      card.appendChild(top);

      var why = document.createElement("div");
      why.className = "lib-card-why";
      why.textContent = it.why || "";
      card.appendChild(why);

      var ex = document.createElement("div");
      ex.className = "lib-card-excerpt";
      ex.textContent = it.excerpt || "";
      card.appendChild(ex);

      var open = function () { openDetail(idx); };
      card.addEventListener("click", open);
      card.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
      });
      box.appendChild(card);
    });
  }

  function openDetail(idx) {
    var it = items[idx];
    if (!it) return;
    var box = $("libDetail");
    if (!box) return;
    $("ldTitle").textContent = it.title || "无题";
    $("ldMeta").textContent = it.url
      ? ((it.source || "网页") + " · 摘要来自搜索，版权归原作者")
      : ((it.board || "作文") + " · " + (it.wordCount || count(it.body)) + " 字" + (it.why ? " · " + it.why : ""));
    $("ldBody").textContent = it.body || "";
    var link = $("ldLink");
    if (link) {
      if (it.url) {
        link.href = it.url;
        link.textContent = "打开原文";
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.hidden = false;
      } else {
        link.hidden = true;
      }
    }
    box.hidden = false;
    /* 下一帧再加 class，保证 transition 生效 */
    requestAnimationFrame(function () { box.classList.add("open"); });
    document.querySelectorAll(".lib-card").forEach(function (c) {
      c.classList.toggle("active", Number(c.getAttribute("data-idx")) === idx);
    });
  }

  function closeDetail() {
    var box = $("libDetail");
    if (!box || box.hidden) return;
    box.classList.remove("open");
    setTimeout(function () { box.hidden = true; }, 300);
  }

  async function findMaterial() {
    if (suggestBusy) return;
    var token = authToken();
    if (!token) {
      if (window.WY_AUTH) window.WY_AUTH.open("login");
      toast("先登录，才能联网找素材。");
      return;
    }
    var api = window.WY_SELFWRITE;
    var topic = ((api && api.get().topic) || ($("lpTitle") && $("lpTitle").value) || "").trim();
    var draft = ($("lpLines") && $("lpLines").innerText) || "";
    if (!topic) {
      var first = String(draft).split(/[\n。！？]/)[0].slice(0, 30);
      topic = first || "我的作文";
    }
    suggestBusy = true;
    var btn = $("findMaterialBtn");
    if (btn) { btn.disabled = true; btn.textContent = "找素材中…"; }
    toast("正在权威文学站点搜索，再让 AI 挑有原文段落的文章…");
    try {
      var res = await fetch(apiBase() + "/api/essays/suggest", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + token },
        body: JSON.stringify({ topic: topic, draft: String(draft).slice(0, 800) })
      });
      var txt = await res.text();
      var j;
      try { j = JSON.parse(txt); } catch (e) { throw new Error("返回看不懂，稍后再试"); }
      if (!res.ok || !j.ok) throw new Error((j && j.error) || "找素材没成");
      if (j.credits != null && window.WY_AUTH && window.WY_AUTH.refreshCredits) window.WY_AUTH.refreshCredits();
      if (j.matched === false) {
        items = [];
        renderList();
        toast(j.reason || "这次没搜到合适的文章，换个题目试试。");
        return;
      }
      items = Array.isArray(j.items) ? j.items.slice(0, 5) : [];
      renderList();
      toast(items.length ? ("找到 " + items.length + " 篇文章，点卡片看摘要和原文。") : "这次没找到合适的文章。");
    } catch (e) {
      toast((e && e.message) || "找素材没成，稍后再点一次。");
    } finally {
      suggestBusy = false;
      if (btn) { btn.disabled = false; btn.textContent = "找素材"; }
    }
  }

  function finishWriting() {
    var api = window.WY_SELFWRITE;
    if (!api) return;
    var title = $("lpTitle") ? $("lpTitle").value.trim() : "";
    var lines = $("lpLines") ? $("lpLines").innerText.replace(/\u00a0/g, " ") : "";
    if (count(lines) < 20) {
      toast("再写几句吧，至少 20 字再交给 AI。");
      return;
    }
    api.set(title, lines);
    lastDraft = lines;
    /* 切回 AI 写作，稿纸显示刚写的正文 */
    setMode("ai");
    var tabs = document.querySelectorAll(".doc-tab");
    for (var i = 0; i < tabs.length; i++) {
      if (tabs[i].getAttribute("data-pane") === "paper") { tabs[i].click(); break; }
    }
    toast("写好了。现在可以点「AI 评分」看分数和热力图。");
  }

  function init() {
    grid = $("studioGrid");
    document.querySelectorAll(".wm-btn").forEach(function (b) {
      b.addEventListener("click", function () { setMode(b.getAttribute("data-wm")); });
    });
    document.querySelectorAll(".cm-btn").forEach(function (b) {
      b.addEventListener("click", function () { setCreateMode(b.getAttribute("data-cm")); });
    });
    var savedMode = "ai";
    try { savedMode = localStorage.getItem("wy.createMode") || "ai"; } catch (e) { /* ignore */ }
    setCreateMode(savedMode);
    var lines = $("lpLines");
    if (lines) {
      lines.addEventListener("input", function () { updateCount(); });
    }
    var f = $("findMaterialBtn");
    if (f) f.addEventListener("click", findMaterial);
    var fin = $("finishWritingBtn");
    if (fin) fin.addEventListener("click", finishWriting);
    var close = $("ldClose");
    if (close) close.addEventListener("click", closeDetail);
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") closeDetail();
    });
    updateCount();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();

  window.WY_SELFWRITE_UI = {
    setMode: setMode, openDetail: openDetail,
    createMode: function () { return createMode; },
    setCreateMode: setCreateMode
  };
})();
