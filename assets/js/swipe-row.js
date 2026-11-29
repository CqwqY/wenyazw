/* SwipeRow - React Bits 风格左滑操作行（原生零依赖移植，手机端作文卡片专用）
   卡片包一层 .swipe-row，底层抽屉放 设置/海报/删除；左滑露出，松手吸附。
   跟手拖拽 + 阻尼，松手按位移/速度决定开合；一次只开一行；
   点击抽屉按钮仍走 essay-list.js 的 [data-act] 事件委托，业务逻辑不改。
   桌面端（>720px）不启用，保持原来的卡片按钮布局。 */
(function () {
  "use strict";

  var OPEN_W = 216;          /* 三个操作按钮各 72px */
  var DEADZONE = 8;
  var FLICK = 90;
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var mq = window.matchMedia("(max-width: 720px)");
  var mqTouch = window.matchMedia("(pointer: coarse)");
  var enabled = function () { return mq.matches && mqTouch.matches; };

  function rubber(over, dim) { return (over * dim * 0.55) / (dim + 0.55 * Math.abs(over)); }

  function mount(root) {
    if (!root || root.dataset.swipeReady) return null;
    root.dataset.swipeReady = "1";
    var surface = root.querySelector(".swipe-row__surface");
    var drawer = root.querySelector(".swipe-row__drawer");
    if (!surface || !drawer) return null;

    var x = 0, open = false, drag = null, phase = "idle";
    var width = OPEN_W;
    function paint() {
      surface.style.transform = "translate3d(" + (-x) + "px,0,0)";
      drawer.style.opacity = width ? Math.min(1, x / width) : 0;
      root.classList.toggle("is-open", x > 2);
    }
    function settle(to, velocity) {
      open = to > 0;
      x = to;
      surface.style.transition = reduce ? "none" : "transform .24s cubic-bezier(.2,.9,.2,1)";
      drawer.style.transition = surface.style.transition;
      paint();
      var done = function () { surface.style.transition = ""; drawer.style.transition = ""; };
      if (reduce) done();
      else setTimeout(done, 260);
    }
    function closeNow() { if (open || x) settle(0, 0); }

    function onDown(e) {
      if (!enabled() || phase !== "idle" || e.button !== 0) return;
      /* 点到卡片里的按钮不抢手势，让按钮正常点击 */
      if (e.target.closest("button, a, input, textarea, select")) return;
      clearTimeout(timer);
      surface.style.transition = "";
      drawer.style.transition = "";
      drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, base: x, moved: false, t0: performance.now() };
      try { surface.setPointerCapture(e.pointerId); } catch (err) {}
    }
    function onMove(e) {
      var d = drag;
      if (!d || d.id !== e.pointerId) return;
      var dx = e.clientX - d.x0, dy = e.clientY - d.y0;
      if (!d.moved) {
        if (Math.abs(dx) < DEADZONE || Math.abs(dx) < Math.abs(dy)) return;
        d.moved = true;
        surface.dataset.dragging = "1";
      }
      var raw = d.base - dx;                       /* 左滑 dx<0 → raw 增大 */
      x = raw < 0 ? rubber(raw, width) : (raw > width ? width + rubber(raw - width, width) : raw);
      x = Math.max(-24, Math.min(width + 24, x));
      paint();
    }
    function onUp(e) {
      var d = drag;
      if (!d || d.id !== e.pointerId) return;
      drag = null;
      delete surface.dataset.dragging;
      try { surface.releasePointerCapture(e.pointerId); } catch (err) {}
      if (!d.moved) {
        /* 轻点卡片：若有其它行展开，先收起它 */
        if (open) settle(0, 0);
        return;
      }
      var dt = Math.max(1, performance.now() - d.t0);
      var v = (d.base - x) / dt * 1000;            /* 正=向左甩 */
      var go = x > width * 0.5 || v > FLICK;
      settle(go ? width : 0, v);
    }
    function onCancel(e) {
      if (drag && drag.id === e.pointerId) { drag = null; delete surface.dataset.dragging; settle(open ? width : 0, 0); }
    }
    function onKey(e) {
      if (!enabled()) return;
      if (e.key === "Escape" && (open || x)) { e.preventDefault(); closeNow(); }
      else if (e.key === "ArrowLeft" && !open) { e.preventDefault(); settle(width, 0); }
      else if (e.key === "ArrowRight" && open) { e.preventDefault(); settle(0, 0); }
    }

    var timer = 0;
    surface.addEventListener("pointerdown", onDown);
    surface.addEventListener("pointermove", onMove);
    surface.addEventListener("pointerup", onUp);
    surface.addEventListener("pointercancel", onCancel);
    surface.addEventListener("keydown", onKey);
    surface.tabIndex = 0;
    surface.setAttribute("aria-label", scrollLabel());

    function scrollLabel() {
      var t = surface.querySelector(".essay-card-title");
      return "作文：" + (t ? t.textContent : "") + "，左滑显示更多操作";
    }

    /* 抽屉按钮点击：业务回调走 essay-list 的事件委托；这里只负责收起 */
    drawer.addEventListener("click", function (e) {
      if (e.target.closest("[data-act]")) {
        /* 删除/设置/海报会触发重绘或弹窗，这里收起当前行 */
        e.stopPropagation();
        var btn = e.target.closest("[data-act]");
        var act = btn.getAttribute("data-act");
        var api = window.WY_ESSAY_ACTIONS || {};
        var id = root.getAttribute("data-id");
        closeNow();
        if (act === "params" && api.params) api.params(id);
        else if (act === "poster" && api.poster) api.poster(id);
        else if (act === "delete" && api.delete) api.delete(id);
      }
    });

    /* 全局：点别处 / 开新行时收起其它行 */
    document.addEventListener("pointerdown", function (e) {
      if ((open || x) && !root.contains(e.target)) closeNow();
    }, true);

    return {
      close: closeNow,
      destroy: function () {
        surface.removeEventListener("pointerdown", onDown);
        surface.removeEventListener("pointermove", onMove);
        surface.removeEventListener("pointerup", onUp);
        surface.removeEventListener("pointercancel", onCancel);
        surface.removeEventListener("keydown", onKey);
      }
    };
  }

  /* 事件委托挂在 #essayGrid，卡片重绘后自动接管新卡片 */
  function boot() {
    var grid = document.getElementById("essayGrid");
    if (!grid || grid.dataset.swipeBound) return;
    grid.dataset.swipeBound = "1";
    grid.addEventListener("pointerdown", function (e) {
      if (!enabled()) return;
      var row = e.target.closest(".swipe-row");
      if (row && !row.dataset.swipeReady) mount(row);
    }, true);
    /* 渲染后立刻给所有卡片补手势（pointerdown 之前就可能要点） */
    var obs = new MutationObserver(function () {
      Array.prototype.forEach.call(grid.querySelectorAll(".swipe-row"), function (row) {
        if (!row.dataset.swipeReady) mount(row);
      });
    });
    obs.observe(grid, { childList: true, subtree: false });
  }

  window.WY_SWIPE_ROW = { mount: mount, boot: boot, enabled: enabled };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
