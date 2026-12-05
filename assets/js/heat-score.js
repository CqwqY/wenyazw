/* 热力评分：模型只给每段质量分，程序算权重、色阶与连续色带。
   红=写得弱，蓝=写得好；总分仍由 score 任务给，热力只解释分布。
   纯工具文件，不读写写作台状态；由 write.js 传入正文与容器。 */
(function () {
  "use strict";

  var ROLE = { opening: "开头", body: "中间", ending: "结尾" };
  var BANDS = [
    { max: 20, name: "明显弱", color: "#d64545" },
    { max: 40, name: "偏弱", color: "#e07a3f" },
    { max: 60, name: "平平", color: "#d9b53f" },
    { max: 80, name: "较稳", color: "#4a9d8f" },
    { max: 101, name: "立得住", color: "#2f6fb5" }
  ];
  /* 旧版 tone 到质量分的对照；旧会话仍能画出热力，不出现空页 */
  var LEGACY = { plus: 82, minus: 26, flat: 55 };

  function clamp(v, lo, hi) {
    v = Number(v);
    return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
  }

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

  /* 分数 → 红蓝单调插值：0 红 → 100 蓝，中间紫，不经过绿黄。
     走色相环会绕回绿黄，视觉上高分段反而不像蓝，所以直接插 RGB。 */
  var LOW = [198, 58, 58];    // 红
  var HIGH = [40, 96, 178];   // 蓝
  function colorOf(score) {
    var t = clamp(score, 0, 100) / 100;
    var c = [0, 1, 2].map(function (i) { return Math.round(LOW[i] + (HIGH[i] - LOW[i]) * t); });
    return "rgb(" + c.join(",") + ")";
  }

  function bandOf(score) {
    var v = clamp(score, 0, 100);
    for (var i = 0; i < BANDS.length; i++) if (v < BANDS[i].max) return BANDS[i];
    return BANDS[BANDS.length - 1];
  }

  function normalize(raw, text) {
    if (!raw || typeof raw !== "object") return null;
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
      /* v1 用 tone；v2 用 score。两者都归一到 0-100 质量分。 */
      var score;
      if (b.score === undefined || b.score === null) score = LEGACY[b.tone];
      else if (isFinite(Number(b.score))) score = clamp(b.score, 0, 100);
      else score = 55;   // 非法分数按中性处理，不能钳成 0 误判成最差
      if (score === undefined) score = 55;
      bands.push({
        i: i,
        role: roleOf(i, ps.length),
        score: Math.round(score),
        band: bandOf(score).name,
        color: colorOf(score),
        tag: String(b.tag || "").slice(0, 12),
        note: String(b.note || "").slice(0, 40)
      });
    });

    /* 老师必看开头结尾：模型漏给也补一条中性判，保证色带完整 */
    Object.keys(bases).forEach(function (role) {
      var at = role === "opening" ? 0 : role === "ending" ? ps.length - 1
        : Math.min(ps.length - 1, Math.floor((ps.length - 1) / 2));
      if (seen[at]) return;
      seen[at] = 1;
      bands.push({ i: at, role: role, score: 55, band: "平平", color: colorOf(55), tag: "未评", note: "" });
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
      v: 2,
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
      p.style.removeProperty("--heat-color");
      p.removeAttribute("data-heat-label");
      p.removeAttribute("data-heat-title");
    });
    if (!heat || !Array.isArray(heat.bands)) return;
    heat.bands.forEach(function (b) {
      var p = root.querySelector('p[data-para="' + b.i + '"]');
      if (!p) return;
      p.classList.add("heat-" + b.role);
      p.style.setProperty("--heat-color", b.color);
      p.setAttribute("data-heat-label", b.score + " · " + b.weightPct + "%");
      p.setAttribute("data-heat-title", ROLE[b.role] + " · 权重 " + b.weightPct + "% · " +
        b.score + " 分（" + b.band + "）" + (b.note ? "：" + b.note : ""));
    });
  }

  function spectrum(box, heat) {
    if (!box) return;
    box.textContent = "";
    if (!heat || !Array.isArray(heat.bands) || !heat.bands.length) { box.hidden = true; return; }
    box.hidden = false;
    var bar = document.createElement("div");
    bar.className = "heat-spectrum-bar";
    var stops = [];
    heat.bands.forEach(function (b, idx) {
      var start = Math.round(idx / heat.bands.length * 100);
      var end = Math.round((idx + 1) / heat.bands.length * 100);
      stops.push(b.color + " " + start + "%", b.color + " " + end + "%");
    });
    bar.style.background = "linear-gradient(90deg," + stops.join(",") + ")";
    box.appendChild(bar);
    var scale = document.createElement("div");
    scale.className = "heat-spectrum-scale";
    scale.innerHTML = '<span>0 弱</span><span>50</span><span>100 好</span>';
    box.appendChild(scale);
  }

  function mountDrawer(box, empty, heat, paperRoot) {
    if (!box) return;
    box.textContent = "";
    if (!heat || !Array.isArray(heat.bands) || !heat.bands.length) {
      if (empty) empty.hidden = false;
      return;
    }
    if (empty) empty.hidden = true;
    var holder = box.parentNode;
    spectrum(holder && holder.querySelector(".heat-spectrum"), heat);

    /* 老师先看首尾：开头、结尾、中间；色仍在原段号上 */
    var order = { opening: 0, ending: 1, body: 2 };
    var bands = heat.bands.slice().sort(function (a, b) {
      return (order[a.role] || 0) - (order[b.role] || 0) || a.i - b.i;
    });
    bands.forEach(function (b) {
      var card = document.createElement("div");
      card.className = "heat-card heat-" + b.role;
      card.style.setProperty("--heat-color", b.color);
      card.setAttribute("data-heat-i", String(b.i));

      var top = document.createElement("div");
      top.className = "heat-card-top";
      var name = document.createElement("strong");
      name.textContent = ROLE[b.role] + (b.role === "body" ? " · 第 " + (b.i + 1) + " 段" : "");
      var meta = document.createElement("span");
      meta.textContent = b.score + " 分 · " + b.band + " · 权重 " + b.weightPct + "%";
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
    colorOf: colorOf,
    bandOf: bandOf,
    labelOf: labelOf
  };
})();
