/* 热力评分：位置权重由代码算，模型只给局部判断。
   纯工具文件，不读写写作台状态；由 write.js 传入正文与容器。 */
(function () {
  "use strict";

  var TONE = { plus: "立住了", minus: "有硬伤", flat: "平平" };
  var ROLE = { opening: "开头", body: "中间", ending: "结尾" };

  function hash(text) {
    var s = String(text || "");
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36) + ":" + s.length;
  }

  function paragraphs(text) {
    return String(text || "").split(/\n+/).filter(function (p) { return !!p.trim(); });
  }

  function roleOf(i, total) {
    if (total <= 1) return "body";
    if (i === 0) return "opening";
    if (i === total - 1) return "ending";
    return "body";
  }

  function baseWeights(total) {
    if (total <= 1) return { body: 1 };
    if (total === 2) return { opening: 0.5, ending: 0.5 };
    return { opening: 0.3, body: 0.4, ending: 0.3 };
  }

  function normalize(raw, text) {
    if (!raw || typeof raw !== "object" || Number(raw.v) !== 1) return null;
    var ps = paragraphs(text);
    if (!ps.length) return null;
    var bases = baseWeights(ps.length);
    var seen = {};
    var bands = [];

    (Array.isArray(raw.bands) ? raw.bands : []).slice(0, 12).forEach(function (b) {
      if (!b) return;
      var i = Number(b.i);
      if (!Number.isInteger(i) || i < 0 || i >= ps.length || seen[i]) return;
      seen[i] = 1;
      var tone = b.tone === "plus" || b.tone === "minus" ? b.tone : "flat";
      bands.push({
        i: i,
        role: roleOf(i, ps.length),
        tone: tone,
        tag: String(b.tag || "").slice(0, 12),
        note: String(b.note || "").slice(0, 40)
      });
    });

    /* 老师必看开头结尾：模型漏给也补一条空判，保证权重有落点 */
    Object.keys(bases).forEach(function (role) {
      var at = role === "opening" ? 0 : role === "ending" ? ps.length - 1
        : Math.min(ps.length - 1, Math.floor((ps.length - 1) / 2));
      if (seen[at]) return;
      seen[at] = 1;
      bands.push({ i: at, role: role, tone: "flat", tag: "未评", note: "" });
    });

    bands.sort(function (a, b) { return a.i - b.i; });
    var counts = { opening: 0, body: 0, ending: 0 };
    bands.forEach(function (b) { counts[b.role] = (counts[b.role] || 0) + 1; });
    bands.forEach(function (b) {
      var base = bases[b.role] || 0;
      var n = counts[b.role] || 1;
      b.weight = Math.round(base / n * 1000) / 1000;
      b.weightPct = Math.round(b.weight * 100);
    });

    return {
      v: 1,
      bodyHash: hash(text),
      paras: ps.length,
      first: String(raw.first || "").slice(0, 40),
      last: String(raw.last || "").slice(0, 40),
      bands: bands
    };
  }

  function labelOf(b) {
    return ROLE[b.role] + " " + b.weightPct + "%";
  }

  function mountPaper(root, heat) {
    if (!root) return;
    Array.prototype.forEach.call(root.querySelectorAll("p[data-para]"), function (p) {
      p.classList.remove("heat-plus", "heat-minus", "heat-flat", "heat-opening", "heat-body", "heat-ending");
      p.removeAttribute("data-heat-label");
      p.removeAttribute("data-heat-title");
    });
    if (!heat || !Array.isArray(heat.bands)) return;
    heat.bands.forEach(function (b) {
      var p = root.querySelector('p[data-para="' + b.i + '"]');
      if (!p) return;
      p.classList.add("heat-" + b.tone, "heat-" + b.role);
      p.setAttribute("data-heat-label", labelOf(b));
      p.setAttribute("data-heat-title", ROLE[b.role] + " · 权重 " + b.weightPct + "% · " +
        TONE[b.tone] + (b.note ? "：" + b.note : ""));
    });
  }

  function mountDrawer(box, empty, heat, paperRoot) {
    if (!box) return;
    box.textContent = "";
    if (!heat || !Array.isArray(heat.bands) || !heat.bands.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    var order = { opening: 0, ending: 1, body: 2 };
    var bands = heat.bands.slice().sort(function (a, b) {
      return (order[a.role] || 0) - (order[b.role] || 0) || a.i - b.i;
    });
    bands.forEach(function (b) {
      var card = document.createElement("div");
      card.className = "heat-card heat-" + b.tone + " heat-" + b.role;
      card.setAttribute("data-heat-i", String(b.i));

      var top = document.createElement("div");
      top.className = "heat-card-top";
      var name = document.createElement("strong");
      name.textContent = ROLE[b.role] + (b.role === "body" ? " · 第 " + (b.i + 1) + " 段" : "");
      var meta = document.createElement("span");
      meta.textContent = "权重 " + b.weightPct + "% · " + TONE[b.tone];
      top.appendChild(name);
      top.appendChild(meta);
      card.appendChild(top);

      var note = document.createElement("div");
      note.className = "heat-card-note";
      note.textContent = b.tag ? (b.tag + "：" + b.note) : (b.note || "没明显问题");
      card.appendChild(note);

      if (paperRoot) {
        card.title = "点一下跳到稿纸第 " + (b.i + 1) + " 段";
        card.addEventListener("click", function () {
          var p = paperRoot.querySelector('p[data-para="' + b.i + '"]');
          if (p && p.scrollIntoView) p.scrollIntoView({ block: "center", behavior: "smooth" });
        });
      }
      box.appendChild(card);
    });
  }

  window.WY_HEAT = {
    hash: hash,
    normalize: normalize,
    mountPaper: mountPaper,
    mountDrawer: mountDrawer,
    labelOf: labelOf
  };
})();
