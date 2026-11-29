/* CodeSlots - React Bits 风格的 6 格验证码输入（原生零依赖移植）
   真实 input 保留在 DOM（auth.js 照常读写 value / focus），本组件只接管视觉：
   6 个格子显示数字，数字落下 / 错误逐格排空 / 成功合并打勾，均为 CSS 过渡。
   输入、粘贴、退格、自动填充仍走原生 input，业务逻辑一行不改。 */
(function () {
  "use strict";

  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function mount(input, opt) {
    if (!input) return null;
    opt = opt || {};
    var length = opt.length || 6;
    var host = opt.host || input.parentNode;
    if (!host) return null;

    input.setAttribute("inputmode", "numeric");
    input.setAttribute("autocomplete", "one-time-code");
    input.setAttribute("maxlength", String(length));
    input.classList.add("code-slots__input");

    var row = document.createElement("div");
    row.className = "code-slots";
    row.setAttribute("role", "presentation");
    var cells = [];
    for (var i = 0; i < length; i++) {
      var cell = document.createElement("span");
      cell.className = "code-slots__cell";
      cell.setAttribute("data-i", String(i));
      cell.innerHTML = '<span class="code-slots__fill"></span><span class="code-slots__digit"></span>';
      row.appendChild(cell);
      cells.push({ root: cell, digit: cell.querySelector(".code-slots__digit") });
    }
    var wash = document.createElement("span");
    wash.className = "code-slots__wash";
    wash.setAttribute("aria-hidden", "true");
    wash.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.2 4.2L19 7"/></svg>';
    row.appendChild(wash);
    host.insertBefore(row, input);

    var status = "idle";
    var timers = [];
    function later(fn, ms) { var t = setTimeout(fn, ms); timers.push(t); }
    function clearTimers() { timers.forEach(clearTimeout); timers = []; }

    function paint(animate) {
      var val = String(input.value || "").replace(/\D/g, "").slice(0, length);
      cells.forEach(function (c, i) {
        var ch = val[i] || "";
        c.root.classList.toggle("is-filled", !!ch);
        c.root.classList.toggle("is-active", !reduce && !!animate && !ch && i === val.length && status === "idle" && document.activeElement === input);
        if (c.digit.textContent !== ch) c.digit.textContent = ch;
      });
      row.setAttribute("data-status", status);
      row.setAttribute("data-count", String(val.length));
    }

    input.addEventListener("input", function () {
      /* 上次提交失败/成功后重新输入，自动回到 idle，否则格子被锁死 */
      if (status === "error" || status === "success") {
        clearTimers();
        status = "idle";
        cells.forEach(function (c) { c.root.classList.remove("is-draining"); });
      }
      /* 只留数字、限长；这一步和 auth.js 自带的清洗一致，做了双保险 */
      var clean = String(input.value || "").replace(/\D/g, "").slice(0, length);
      if (input.value !== clean) input.value = clean;
      paint(true);
    });
    input.addEventListener("focus", function () { paint(false); });
    input.addEventListener("blur", function () { paint(false); });
    input.addEventListener("paste", function () {
      later(function () { paint(true); }, 0);
    });
    row.addEventListener("mousedown", function (e) {
      if (e.target.closest(".code-slots__input")) return;
      e.preventDefault();
      input.focus();
      /* 点到第几格就把光标定位到对应位置（只读态不抢） */
      var cell = e.target.closest(".code-slots__cell");
      if (cell && !input.readOnly && status === "idle") {
        var i = Number(cell.getAttribute("data-i"));
        try { input.setSelectionRange(i, i); } catch (err) {}
      }
    });

    function setStatus(next) {
      status = next || "idle";
      clearTimers();
      if (status === "error") {
        /* 逐格从右往左排空，与 React 版一致，但不改 input.value（交给业务层决定） */
        for (var i = length - 1; i >= 0; i--) {
          (function (idx) {
            later(function () { cells[idx].root.classList.add("is-draining"); }, (length - 1 - idx) * 70);
          })(i);
        }
        later(function () {
          cells.forEach(function (c) { c.root.classList.remove("is-draining"); });
          paint(false);
        }, length * 70 + 220);
      }
      paint(false);
    }

    function reset() {
      clearTimers();
      status = "idle";
      cells.forEach(function (c) { c.root.classList.remove("is-draining"); });
      paint(false);
    }

    paint(false);
    return {
      el: row,
      paint: paint,
      setStatus: setStatus,
      reset: reset,
      destroy: function () {
        clearTimers();
        if (row.parentNode) row.parentNode.removeChild(row);
        input.classList.remove("code-slots__input");
      }
    };
  }

  window.WY_CODESLOTS = { mount: mount, reduceMotion: reduce };

  /* 自动接管登录弹窗的验证码格；auth.js 仍通过 #authCode 读写，接口不变 */
  function boot() {
    var input = document.getElementById("authCode");
    var row = document.getElementById("authCodeRow");
    if (!input || !row || window.WY_CODE_SLOTS) return;
    window.WY_CODE_SLOTS = mount(input, { host: row, length: 6 });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();
