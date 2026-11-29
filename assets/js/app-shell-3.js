/* App Shell 3 原生外壳：顶栏标题同步 + 侧栏折叠。
   不接管导航逻辑，只包装 WY_NAV.setView 以更新标题。 */
(function () {
  "use strict";

  var KEY = "wenyazw.app.shell.compact";
  var TITLES = {
    home: "主页",
    essays: "我的作文",
    create: "创建作文",
    topics: "找作文题",
    quotes: "金句与成语",
    account: "账户设置"
  };

  function byId(id) { return document.getElementById(id); }

  function updateTitle() {
    var title = byId("appTitle");
    if (!title) return;
    var side = byId("sideSegment");
    var active = side && side.querySelector('[data-view][aria-checked="true"], [data-view].active');
    var view = active ? (active.getAttribute("data-view") || "") : "";
    if (!view) {
      var hash = (location.hash || "").replace("#", "");
      view = TITLES[hash] ? hash : "home";
    }
    title.textContent = TITLES[view] || "主页";
  }

  function refreshSegment() {
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(function () {
        if (window.WY_SEG_SIDE && window.WY_SEG_SIDE.refresh) window.WY_SEG_SIDE.refresh();
      });
    });
  }

  function setCompact(on, persist) {
    var shell = byId("appShell");
    var btn = byId("appCollapse");
    if (!shell) return;
    shell.classList.toggle("is-compact", !!on);
    if (btn) {
      btn.setAttribute("aria-expanded", on ? "false" : "true");
      btn.setAttribute("aria-label", on ? "展开侧栏" : "收起侧栏");
      btn.title = on ? "展开侧栏" : "收起侧栏";
    }
    if (persist) {
      try { localStorage.setItem(KEY, on ? "1" : "0"); } catch (e) { /* ignore */ }
    }
    refreshSegment();
  }

  function init() {
    var btn = byId("appCollapse");
    var write = byId("atWrite");
    var account = byId("atAccount");

    var nav = window.WY_NAV;
    if (nav && typeof nav.setView === "function") {
      var original = nav.setView;
      nav.setView = function (view) {
        var result = original.apply(nav, arguments);
        if (TITLES[view]) {
          var title = byId("appTitle");
          if (title) title.textContent = TITLES[view];
        } else {
          updateTitle();
        }
        return result;
      };
    }
    window.addEventListener("hashchange", updateTitle);

    var saved = "0";
    try { saved = localStorage.getItem(KEY) || "0"; } catch (e) { /* ignore */ }
    if (window.matchMedia && window.matchMedia("(min-width: 721px)").matches && saved === "1") {
      setCompact(true, false);
    }
    if (btn) {
      btn.addEventListener("click", function () {
        var shell = byId("appShell");
        setCompact(!(shell && shell.classList.contains("is-compact")), true);
      });
    }
    if (write) {
      write.addEventListener("click", function () {
        if (window.WY_NAV) window.WY_NAV.setView("create");
      });
    }
    if (account) {
      account.addEventListener("click", function () {
        if (window.WY_NAV) window.WY_NAV.setView("account");
      });
    }
    updateTitle();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
