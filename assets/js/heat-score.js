/* 热力评分：模型给每段质量分，程序做字符位赋值 + 邻域扩散，逐字盖红蓝色图。
   总分仍由 score 任务给，热力只解释分布；不读写写作台状态。 */
(function () {
  "use strict";

  var ROLE = { opening: "开头", body: "中间", ending: "结尾" };
  var BANDS = [
    { max: 20, name: "明显弱" },
    { max: 40, name: "偏弱" },
    { max: 60, name: "平平" },
    { max: 80, name: "较稳" },
    { max: 101, name: "立得住" }
  ];
  var LEGACY = { plus: 82, minus: 26, flat: 55 };
  var ALPHA = 0.5;      // 扩散系数：每个字每轮把自身 50% 让给邻居均值
  var ROUNDS = 8;       // 迭代轮数：中度扩散，段间明显渗透但首尾仍可辨
  var FIDELITY = 0.35;  // 首尾段的 alpha 乘数，越小越"固执"，不被邻居稀释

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
    /* 老师先看首尾：开头、结尾各 40%，中间整体 20%。 */
    return { opening: 0.4, body: 0.2, ending: 0.4 };
  }

  /* 红=写得好，蓝=写得差：0 分蓝 → 100 分红。 */
  var LOW = [40, 96, 178];     // 蓝（差）
  var HIGH = [198, 58, 58];    // 红（好）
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
      var score;
      if (b.score === undefined || b.score === null) score = LEGACY[b.tone];
      else if (isFinite(Number(b.score))) score = clamp(b.score, 0, 100);
      else score = 55;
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

    Object.keys(bases).forEach(function (role) {
      var at = role === "opening" ? 0 : role === "ending" ? ps.length - 1
        : Math.min(ps.length - 1, Math.floor((ps.length - 1) / 2));
      if (seen[at]) return;
      seen[at] = 1;
      bands.push({ i: at, role: role, score: 55, band: "平平", color: colorOf(55), tag: "未评", note: "" });
    });

    bands.sort(function (a, b) { return a.i - b.i; });

    /* 模型给分普遍偏高（常常全 80+），直接用绝对分上色会整篇一片红。
       按这篇自己的分数区间做相对拉伸：最好的段顶到红，最差的段落到蓝，
       中间按原顺序展开。卡片仍显示模型原始分，只有颜色用拉伸后的 heat。 */
    var lo = Infinity, hi = -Infinity;
    bands.forEach(function (b) { if (b.score < lo) lo = b.score; if (b.score > hi) hi = b.score; });
    var span = hi - lo;
    bands.forEach(function (b) {
      b.raw = b.score;                       // 模型原始分，卡片显示用
      b.score = span >= 1
        ? Math.round(18 + (b.score - lo) / span * 64)
        : Math.round(b.score);
      b.band = bandOf(b.score).name;
      b.color = colorOf(b.score);
    });

    var counts = { opening: 0, body: 0, ending: 0 };
    bands.forEach(function (b) { counts[b.role] = (counts[b.role] || 0) + 1; });
    bands.forEach(function (b) {
      var base = bases[b.role] || 0;
      var n = counts[b.role] || 1;
      b.weight = Math.round(base / n * 1000) / 1000;
      b.weightPct = Math.round(b.weight * 100);
    });

    return {
      v: 3,
      bodyHash: hash(text),
      paras: ps.length,
      first: String(raw.first || "").slice(0, 40),
      last: String(raw.last || "").slice(0, 40),
      bands: bands
    };
  }

  /* 把段级分铺到字符位，再做邻域热扩散。
     返回与正文逐字一一对应的分数数组：v[k] 是第 k 个字的热值。 */
  function field(heat, text) {
    var ps = paragraphs(text);
    if (!heat || !Array.isArray(heat.bands) || !ps.length) return null;
    var byI = {};
    heat.bands.forEach(function (b) { if (b && Number.isInteger(b.i)) byI[b.i] = clamp(b.score, 0, 100); });
    var known = ps.map(function (_, i) { return byI[i]; });

    /* 没给分的段：在最近的已知段之间线性插值，保证色场连续不塌成单色 */
    var seg = [];
    for (var i = 0; i < ps.length; i++) {
      if (known[i] !== undefined) { seg[i] = known[i]; continue; }
      var l = -1, r = -1, k;
      for (k = i - 1; k >= 0; k--) if (known[k] !== undefined) { l = k; break; }
      for (k = i + 1; k < ps.length; k++) if (known[k] !== undefined) { r = k; break; }
      if (l >= 0 && r >= 0) seg[i] = known[l] + (known[r] - known[l]) * ((i - l) / (r - l));
      else if (l >= 0) seg[i] = known[l];
      else if (r >= 0) seg[i] = known[r];
      else seg[i] = 55;
    }

    /* 逐字赋值：一个字符一个热值，与稿纸 .ch 一一对应。
       首尾权重高：热值向两端放大，颜色更醒目；中间权重低：向 50 收敛，退到背景。 */
    var v = [], alpha = [];
    ps.forEach(function (p, pi) {
      var role = roleOf(pi, ps.length);
      var isEdge = role !== "body";
      var a = ALPHA * (isEdge ? FIDELITY : 1);
      var sv = isEdge ? clamp(50 + (seg[pi] - 50) * 1.15, 0, 100)
                      : 50 + (seg[pi] - 50) * 0.85;
      for (var k = 0; k < p.length; k++) { v.push(sv); alpha.push(a); }
    });
    if (!v.length) return null;

    /* 邻域卷积：v' = (1-a)v + a*(左+右)/2；端点复制边界值 */
    for (var t = 0; t < ROUNDS; t++) {
      var next = new Array(v.length);
      for (var j = 0; j < v.length; j++) {
        var left = j > 0 ? v[j - 1] : v[j];
        var right = j < v.length - 1 ? v[j + 1] : v[j];
        next[j] = (1 - alpha[j]) * v[j] + alpha[j] * (left + right) / 2;
      }
      v = next;
    }
    return v;
  }

  function mountPaper(root, heat, text) {
    if (!root) return;
    /* 清掉旧热力，恢复原样 */
    Array.prototype.forEach.call(root.querySelectorAll(".ch[data-hot]"), function (c) {
      c.removeAttribute("data-hot");
      c.style.removeProperty("--hot-color");
    });
    root.classList.remove("paper-heat");
    if (!heat || !Array.isArray(heat.bands)) return;

    var vals = field(heat, text || "");
    if (!vals) return;
    var chars = root.querySelectorAll(".ch");
    /* 逐字覆盖：字数对不上（如版本切换、批注结构不同）就整篇放弃，
       绝不错位上色，免得把热力贴到错误的字上。 */
    if (chars.length !== vals.length) return;
    root.classList.add("paper-heat");
    for (var i = 0; i < chars.length; i++) {
      chars[i].setAttribute("data-hot", String(Math.round(vals[i])));
      chars[i].style.setProperty("--hot-color", colorOf(vals[i]));
    }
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
      meta.textContent = (b.raw === undefined ? b.score : b.raw) + " 分 · " + b.band +
        " · 权重 " + b.weightPct + "%";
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
    field: field,
    colorOf: colorOf,
    bandOf: bandOf
  };
})();
