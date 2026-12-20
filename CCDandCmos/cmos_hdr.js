/* CMOS HDR interactive lesson logic */
(function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const fmt = (n) => Math.round(Number(n)).toLocaleString("en-US");
  const fmt1 = (n) => (Math.round(Number(n) * 10) / 10).toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const pctStr = (count, total = SCENE_N) => {
    const p = (count / total) * 100;
    if (p === 0) return "0%";
    if (p < 10) return p.toFixed(1) + "%";
    return Math.round(p) + "%";
  };
  const sumMask = (arr) => {
    let s = 0;
    for (let i = 0; i < arr.length; i += 1) s += arr[i] ? 1 : 0;
    return s;
  };

  // ---------------------------------------------------------------------------
  // 合成 HDR 场景：室内暗部 + 中间调墙面 + 亮窗 + 太阳（数值单位：基准曝光 1× 时光电子数）
  // ---------------------------------------------------------------------------
  const SCENE_W = 320;
  const SCENE_H = 160;
  const SCENE_N = SCENE_W * SCENE_H;
  const DISPLAY_MAX = 100000;
  const ZONE = { dark: 3, mid: 300, bright: 12000, sun: 70000 };

  function buildScene() {
    const arr = new Float32Array(SCENE_N);
    for (let y = 0; y < SCENE_H; y += 1) {
      const v = y / (SCENE_H - 1);
      for (let x = 0; x < SCENE_W; x += 1) {
        const u = x / (SCENE_W - 1);
        // 墙面中间调
        let L = 185 + 185 * Math.exp(-Math.pow((v - 0.4) / 0.34, 2)) + 70 * u;

        // 左侧暗部幕布 / 阴影，带一点纹理
        const edge = 0.29 + 0.04 * Math.sin(v * 11) + 0.018 * Math.cos(v * 27);
        if (u < edge) {
          const d = clamp((edge - u) / 0.09, 0, 1);
          const texture = 2.6 + 2.4 * (((x * 13 + y * 7) % 17) / 16);
          L = L * (1 - d) + texture * d;
        }

        // 地面
        if (v > 0.78) {
          const f = (v - 0.78) / 0.22;
          const tex = 0.82 + 0.36 * (((x * 7 + y * 3) % 13) / 12);
          L = (54 + 150 * (1 - f)) * tex + 20;
        }

        // 窗边墙面的散射光：在中间调与高光之间补一段连续过渡
        if (u >= edge && v <= 0.78) {
          const gx = (u - 0.58) / 0.17;
          const gy = (v - 0.38) / 0.34;
          L += 3400 * Math.exp(-(gx * gx + gy * gy) * 1.25);
        }

        // 窗户：高亮天空 + 太阳 + 窗棂
        if (u > 0.56 && u < 0.92 && v > 0.1 && v < 0.64) {
          const wu = (u - 0.56) / 0.36;
          const wv = (v - 0.1) / 0.54;
          let sky = 7500 + 6500 * (1 - wv) + 3600 * wu;
          const dx = wu - 0.64;
          const dy = (wv - 0.3) * 0.75;
          const r = Math.sqrt(dx * dx + dy * dy);
          sky += 47000 * Math.exp(-(r * r) / (2 * 0.042 * 0.042));
          sky += 8000 * Math.exp(-(r * r) / (2 * 0.2 * 0.2));
          L = sky;
          if (Math.abs(wu - 0.5) < 0.024 || Math.abs(wv - 0.48) < 0.022) L = 55;
        }

        // 窗框
        if ((u > 0.545 && u < 0.56) || (u > 0.92 && u < 0.935) || (v > 0.088 && v < 0.1) || (v > 0.64 && v < 0.652)) {
          if (u > 0.54 && u < 0.94 && v > 0.084 && v < 0.656) L = 42;
        }

        arr[y * SCENE_W + x] = Math.max(0.2, L);
      }
    }
    return arr;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function buildNoise() {
    const rnd = mulberry32(20251220);
    const a = new Float32Array(SCENE_N);
    const b = new Float32Array(SCENE_N);
    for (let i = 0; i < SCENE_N; i += 1) {
      const u1 = Math.max(rnd(), 1e-7);
      const u2 = rnd();
      const r = Math.sqrt(-2 * Math.log(u1));
      a[i] = r * Math.cos(2 * Math.PI * u2);
      b[i] = r * Math.sin(2 * Math.PI * u2);
    }
    return { a, b };
  }

  const scene = buildScene();
  const noise = buildNoise();
  const noiseA = noise.a;
  const noiseB = noise.b;

  // ---------------------------------------------------------------------------
  // 配色 LUT（类似 magma，让暗部噪声和亮部饱和同时可见）
  // ---------------------------------------------------------------------------
  const LUT_STOPS = [
    [0.0, 8, 6, 24],
    [0.12, 28, 12, 66],
    [0.24, 68, 16, 106],
    [0.36, 122, 28, 124],
    [0.48, 176, 48, 112],
    [0.6, 222, 82, 78],
    [0.72, 244, 128, 42],
    [0.84, 251, 184, 62],
    [0.93, 255, 226, 126],
    [1.0, 255, 247, 214],
  ];
  const LUT_R = new Uint8Array(256);
  const LUT_G = new Uint8Array(256);
  const LUT_B = new Uint8Array(256);
  (function buildLut() {
    for (let i = 0; i < 256; i += 1) {
      const t = i / 255;
      let k = 0;
      while (k < LUT_STOPS.length - 2 && t > LUT_STOPS[k + 1][0]) k += 1;
      const a = LUT_STOPS[k];
      const b = LUT_STOPS[k + 1];
      const f = clamp((t - a[0]) / Math.max(1e-6, b[0] - a[0]), 0, 1);
      LUT_R[i] = Math.round(a[1] + (b[1] - a[1]) * f);
      LUT_G[i] = Math.round(a[2] + (b[2] - a[2]) * f);
      LUT_B[i] = Math.round(a[3] + (b[3] - a[3]) * f);
    }
  })();

  function paintScene(canvas, values, satMask, opts = {}) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const n = w * h;
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const maxRef = opts.maxRef || DISPLAY_MAX;
    const logMax = Math.log10(1 + maxRef);
    const mask = satMask || null;
    for (let i = 0; i < n; i += 1) {
      const val = Math.max(0, values[i]);
      let t = Math.log10(1 + val) / logMax;
      t = clamp(t, 0, 1);
      const li = Math.round(t * 255);
      let r = LUT_R[li];
      let g = LUT_G[li];
      let b = LUT_B[li];
      if (mask && mask[i]) {
        const x = i % w;
        const y = (i / w) | 0;
        const inner = x > 0 && y > 0 && x < w - 1 && y < h - 1 && mask[i - 1] && mask[i + 1] && mask[i - w] && mask[i + w];
        if (!inner) {
          r = 72;
          g = 214;
          b = 255;
        } else {
          r = Math.round(r + (255 - r) * 0.36);
          g = Math.round(g + (248 - g) * 0.36);
          b = Math.round(b + (224 - b) * 0.36);
        }
      }
      const j = i * 4;
      data[j] = r;
      data[j + 1] = g;
      data[j + 2] = b;
      data[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  function paintDecision(canvas, map, signal) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const w = canvas.width;
    const h = canvas.height;
    const n = w * h;
    const img = ctx.createImageData(w, h);
    const data = img.data;
    const logMax = Math.log10(1 + DISPLAY_MAX);
    const base = {
      0: [46, 111, 158],
      1: [216, 146, 36],
      2: [78, 156, 132],
      3: [189, 92, 78],
    };
    for (let i = 0; i < n; i += 1) {
      const t = clamp(Math.log10(1 + Math.max(0, signal[i])) / logMax, 0, 1);
      const c = base[map[i]] || base[0];
      const mix = 0.12 + t * 0.58;
      const j = i * 4;
      data[j] = Math.round(c[0] * (1 - mix) + 246 * mix);
      data[j + 1] = Math.round(c[1] * (1 - mix) + 237 * mix);
      data[j + 2] = Math.round(c[2] * (1 - mix) + 215 * mix);
      data[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }

  // ---------------------------------------------------------------------------
  // 响应曲线绘制（双对数）
  // ---------------------------------------------------------------------------
  function roundRect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function fmtTick(v) {
    return v >= 1000 ? v / 1000 + "k" : String(v);
  }

  function drawCurve(canvas, cfg) {
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    const L = 64;
    const R = 18;
    const T = 36;
    const B = 44;
    const pw = W - L - R;
    const ph = H - T - B;
    const xMax = cfg.xMax || 200000;
    const yMax = cfg.yMax || 200000;
    const lxMax = Math.log10(xMax);
    const lyMax = Math.log10(yMax);
    const X = (v) => L + (Math.log10(Math.max(v, 1)) / lxMax) * pw;
    const Y = (v) => T + ph - (Math.log10(Math.max(v, 1)) / lyMax) * ph;

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = "rgba(255,253,247,.58)";
    roundRect(ctx, L, T, pw, ph, 8);
    ctx.fill();

    // 坐标网格
    ctx.save();
    ctx.strokeStyle = "#ded5c5";
    ctx.lineWidth = 1;
    ctx.fillStyle = "#7c7366";
    ctx.font = "10px Consolas, monospace";
    const decades = [1, 10, 100, 1000, 10000, 100000];
    for (const d of decades) {
      const gx = X(d);
      const gy = Y(d);
      ctx.beginPath();
      ctx.moveTo(gx, T);
      ctx.lineTo(gx, T + ph);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(L, gy);
      ctx.lineTo(L + pw, gy);
      ctx.stroke();
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.fillText(fmtTick(d), gx, T + ph + 6);
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText(fmtTick(d), L - 7, gy);
    }
    ctx.strokeStyle = "#948a7b";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(L, T);
    ctx.lineTo(L, T + ph);
    ctx.lineTo(L + pw, T + ph);
    ctx.stroke();
    ctx.fillStyle = "#5d554a";
    ctx.font = "11px 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(cfg.xLabel || "入射光电子数（对数坐标）", L + pw / 2, H - 4);
    ctx.save();
    ctx.translate(15, T + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(cfg.yLabel || "读出信号（电子数当量，对数坐标）", 0, 0);
    ctx.restore();
    ctx.restore();

    // 水平参考线
    (cfg.hlines || []).forEach((hl) => {
      const y = Y(hl.y);
      if (y < T || y > T + ph) return;
      ctx.save();
      ctx.strokeStyle = hl.color || "#bd5c4e";
      ctx.lineWidth = hl.width || 1.2;
      ctx.setLineDash(hl.dash || [5, 4]);
      ctx.beginPath();
      ctx.moveTo(L, y);
      ctx.lineTo(L + pw, y);
      ctx.stroke();
      ctx.setLineDash([]);
      if (hl.label) {
        ctx.fillStyle = hl.color || "#bd5c4e";
        ctx.font = "10px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "bottom";
        ctx.fillText(hl.label, L + pw - 4, y - 3);
      }
      ctx.restore();
    });

    // 垂直参考线
    (cfg.vlines || []).forEach((vl) => {
      const x = X(vl.x);
      if (x < L || x > L + pw) return;
      ctx.save();
      ctx.strokeStyle = vl.color || "#a99c86";
      ctx.lineWidth = vl.width || 1;
      ctx.setLineDash(vl.dash || [3, 4]);
      ctx.beginPath();
      ctx.moveTo(x, T);
      ctx.lineTo(x, T + ph);
      ctx.stroke();
      ctx.setLineDash([]);
      if (vl.label) {
        ctx.fillStyle = vl.color || "#6a6255";
        ctx.font = "10px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = vl.align || "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(vl.label, x + (vl.dx == null ? 4 : vl.dx), T + (vl.labelY || 12));
      }
      ctx.restore();
    });

    // 数据曲线
    (cfg.series || []).forEach((s) => {
      ctx.save();
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.width || 2.2;
      ctx.globalAlpha = s.alpha == null ? 1 : s.alpha;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (s.dash) ctx.setLineDash(s.dash);
      ctx.beginPath();
      let started = false;
      for (let i = 0; i <= 240; i += 1) {
        const x = Math.pow(10, (i / 240) * lxMax);
        const y = s.fn(x);
        if (y == null || !isFinite(y) || y <= 0) {
          started = false;
          continue;
        }
        const px = X(x);
        const py = Y(Math.min(y, yMax));
        if (!started) {
          ctx.moveTo(px, py);
          started = true;
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();
      ctx.restore();
    });

    // 数据点标记
    (cfg.markers || []).forEach((m) => {
      const px = X(m.x);
      const py = Y(Math.min(m.y, yMax));
      if (px < L - 1 || px > L + pw + 1) return;
      ctx.save();
      ctx.beginPath();
      ctx.arc(px, py, m.r || 4.4, 0, Math.PI * 2);
      ctx.fillStyle = m.color;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#fffaf0";
      ctx.stroke();
      if (m.label) {
        ctx.font = "10px 'Microsoft YaHei', sans-serif";
        ctx.fillStyle = m.color;
        ctx.textAlign = m.align || "left";
        ctx.textBaseline = "bottom";
        ctx.fillText(m.label, px + (m.dx == null ? 6 : m.dx), clamp(py + (m.dy == null ? -6 : m.dy), T + 10, T + ph - 2));
      }
      ctx.restore();
    });

    // 图例
    const legend = cfg.legend || cfg.series || [];
    let lx = L + 8;
    let ly = 17;
    ctx.save();
    ctx.font = "10.5px 'Microsoft YaHei', sans-serif";
    ctx.textBaseline = "middle";
    legend.forEach((item) => {
      if (!item || !item.label) return;
      const tw = ctx.measureText(item.label).width;
      const need = tw + 28;
      if (lx + need > L + pw) {
        lx = L + 8;
        ly += 15;
      }
      ctx.save();
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 2.2;
      if (item.dash) ctx.setLineDash(item.dash);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 16, ly);
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = "#3b4a56";
      ctx.textAlign = "left";
      ctx.fillText(item.label, lx + 21, ly);
      lx += need + 10;
    });
    ctx.restore();
  }

  // ---------------------------------------------------------------------------
  // 全局进度 / 测验 / 导航
  // ---------------------------------------------------------------------------
  const appState = { solved: new Set(), toastTimer: null };

  function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    window.clearTimeout(appState.toastTimer);
    appState.toastTimer = window.setTimeout(() => toast.classList.remove("show"), 1800);
  }

  function updateProgress() {
    const solved = appState.solved.size;
    const percent = Math.round((solved / 6) * 100);
    const label = $("#progress-label");
    const bar = $("#progress-bar");
    const mastery = $("#mastery-score");
    if (label) label.textContent = `${solved} / 6 关`;
    if (bar) bar.style.width = `${percent}%`;
    if (mastery) mastery.textContent = `${percent}%`;
  }

  function setupQuizzes() {
    $$(".choices").forEach((group) => {
      const question = group.dataset.question;
      const wrap = group.closest(".checkpoint");
      const feedback = wrap ? wrap.querySelector(".feedback") : null;
      group.querySelectorAll("button").forEach((button) => {
        button.addEventListener("click", () => {
          const correct = button.dataset.correct === "true";
          const why = button.dataset.why || "";
          group.querySelectorAll("button").forEach((b) => b.classList.remove("correct", "wrong"));
          button.classList.add(correct ? "correct" : "wrong");
          if (feedback) {
            feedback.className = `feedback ${correct ? "ok" : "no"}`;
            feedback.textContent = correct
              ? `答对了：${why}`
              : `再想一想：${why}`;
          }
          if (correct) {
            appState.solved.add(question);
            updateProgress();
          }
        });
      });
    });
    updateProgress();
  }

  function setupNav() {
    const links = $$(".topnav a");
    const sections = links
      .map((link) => document.querySelector(link.getAttribute("href")))
      .filter(Boolean);
    if (!("IntersectionObserver" in window) || sections.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          links.forEach((link) => {
            link.classList.toggle("active", link.getAttribute("href") === `#${entry.target.id}`);
          });
        });
      },
      { rootMargin: "-32% 0px -58% 0px" }
    );
    sections.forEach((sec) => observer.observe(sec));
  }

  function setupTechChips() {
    $$(".tech-chip[data-target]").forEach((chip) => {
      chip.addEventListener("click", () => {
        const target = document.getElementById(chip.dataset.target);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  // ---------------------------------------------------------------------------
  // 总览链路：走一遍读出链
  // ---------------------------------------------------------------------------
  function setupChain() {
    const slider = $("#chain-slider");
    if (!slider) return;
    const FWC = 20000;
    const CG = 50e-6; // 50 µV/e-
    const G = 4;
    const VREF = 4;
    const MAXDN = 4095;
    const valLabel = $("#chain-slider-val");
    const status = $("#chain-status");
    const playBtn = $("#chain-play");
    const cards = $$(".chain-card");
    const stepNames = [
      "① 收集：光子变成电子，攒在 PD 势阱里。",
      "② 转移：TX 打开，电荷包整体送入 FD 节点。",
      "③ 转换：FD 电容把电荷换成电压 V = Q / C。",
      "④ 放大：源极跟随器 + 列级 PGA 把电压按 G 倍放大。",
      "⑤ 量化：ADC 把模拟电压切成 12-bit 数字码。",
      "⑥ 输出：单流直接成像；双流送入 Fusion 逐像素融合。",
    ];
    let timers = [];
    let playing = false;

    function stopPlay(resetText) {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
      playing = false;
      cards.forEach((c) => c.classList.remove("active"));
      if (playBtn) {
        playBtn.disabled = false;
        playBtn.textContent = "播放一次读出 ▷";
      }
      if (resetText) update();
    }

    function update() {
      const qIn = Number(slider.value);
      const qCollected = Math.min(qIn, FWC);
      const overflow = Math.max(0, qIn - FWC);
      const vFd = qCollected * CG;
      const vAmp = vFd * G;
      const dn = Math.round(clamp(vAmp / VREF, 0, 1) * MAXDN);

      if (valLabel) valLabel.textContent = `${fmt(qIn)} e-`;
      const qEl = $("#chain-q");
      const ofEl = $("#chain-overflow");
      const tEl = $("#chain-transfer");
      const vEl = $("#chain-vfd");
      const ampEl = $("#chain-vamp");
      const dnEl = $("#chain-dn");
      if (qEl) qEl.textContent = `${fmt(qCollected)} e-`;
      if (ofEl) ofEl.textContent = overflow > 0 ? `⚠ 超出满阱 ${fmt(overflow)} e-` : "未超过 PD 满阱 20,000 e-";
      if (tEl) tEl.textContent = overflow > 0 ? `${fmt(qCollected)} e-（超出部分丢失）` : `${fmt(qCollected)} e-`;
      if (vEl) vEl.textContent = `${vFd.toFixed(3)} V`;
      if (ampEl) ampEl.textContent = `${vAmp.toFixed(2)} V`;
      if (dnEl) dnEl.textContent = `${dn} DN`;

      const pdFill = $("#chain-pd-fill");
      const fdFill = $("#chain-fd-fill");
      const adcFill = $("#chain-adc-fill");
      if (pdFill) pdFill.style.width = `${Math.min(1, qIn / FWC) * 100}%`;
      if (fdFill) fdFill.style.width = `${clamp(vFd / 1.0, 0, 1) * 100}%`;
      if (adcFill) adcFill.style.width = `${(dn / MAXDN) * 100}%`;

      if (!status || playing) return;
      status.classList.remove("warn", "danger");
      if (qIn === 0) {
        status.textContent = "没有光生电荷：输出接近 0 DN。";
      } else if (overflow > 0) {
        status.classList.add("danger");
        status.textContent = `⚠ 收集 ${fmt(qIn)} e- 超过满阱 20,000 e-：普通像素只有 20,000 e- 能进入 FD，多出的 ${fmt(overflow)} e- 溢出丢失（LOFIC 可接住）。`;
      } else {
        status.textContent = `链路正常：Q=${fmt(qIn)} e- → V_FD=${vFd.toFixed(3)} V → V_amp=${vAmp.toFixed(2)} V → ${fmt(dn)} DN。`;
      }
    }

    slider.addEventListener("input", () => {
      if (playing) stopPlay(false);
      update();
    });
    slider.addEventListener("change", update);

    if (playBtn) {
      playBtn.addEventListener("click", () => {
        if (playing) {
          stopPlay(true);
          return;
        }
        timers.forEach((t) => window.clearTimeout(t));
        timers = [];
        playing = true;
        playBtn.disabled = true;
        playBtn.textContent = "读出中…";
        cards.forEach((c) => c.classList.remove("active"));
        let i = 0;
        const step = () => {
          cards.forEach((c) => c.classList.remove("active"));
          if (i >= cards.length) {
            playing = false;
            playBtn.disabled = false;
            playBtn.textContent = "播放一次读出 ▷";
            update();
            return;
          }
          cards[i].classList.add("active");
          if (status) {
            status.classList.remove("warn", "danger");
            status.textContent = stepNames[i];
          }
          i += 1;
          timers.push(window.setTimeout(step, 560));
        };
        step();
      });
    }
    update();
  }

  // ---------------------------------------------------------------------------
  // 第 1 关：单曝光
  // ---------------------------------------------------------------------------
  function setupSingle() {
    const slider = $("#single-exposure");
    if (!slider) return;
    const FWC = 20000;
    const RN = 5;
    const val = $("#single-exposure-val");
    const status = $("#single-status");
    const canvas = $("#single-canvas");
    const refCanvas = $("#single-ref-canvas");
    const curve = $("#single-curve");
    const zoneCards = $$("#single .zone-card");
    const fDark = new Float32Array(SCENE_N);
    const mDark = new Uint8Array(SCENE_N);

    paintScene(refCanvas, scene, null, { maxRef: DISPLAY_MAX });

    function setCard(card, cls) {
      if (!card) return;
      card.classList.remove("ok", "warn", "bad");
      if (cls) card.classList.add(cls);
    }

    function update() {
      const e = Number(slider.value);
      if (val) val.textContent = `${e.toFixed(2)}×`;
      if (status) status.textContent = `曝光 ${e.toFixed(2)}×`;

      for (let i = 0; i < SCENE_N; i += 1) {
        const mean = scene[i] * e;
        const raw = mean + Math.sqrt(Math.max(mean, 0.05)) * noiseA[i] + RN * noiseB[i];
        mDark[i] = mean > FWC ? 1 : 0;
        fDark[i] = Math.min(Math.max(raw, 0), FWC);
      }
      paintScene(canvas, fDark, mDark);

      const darkMean = ZONE.dark * e;
      const midMean = ZONE.mid * e;
      const sunMean = ZONE.sun * e;

      const snrDark = darkMean / Math.sqrt(darkMean + RN * RN);
      const darkQ = $("#single-dark-q");
      const darkNote = $("#single-dark-note");
      if (darkQ) darkQ.textContent = darkMean < 10 ? `≈${fmt1(darkMean)} e-` : `≈${fmt(darkMean)} e-`;
      if (darkNote) {
        darkNote.textContent = snrDark < 2 ? "淹没在读出噪声里" : snrDark < 5 ? "很暗，噪声明显" : "暗部基本可用";
      }
      setCard(zoneCards[0], snrDark < 2 ? "bad" : snrDark < 5 ? "warn" : "ok");

      const midOut = Math.min(midMean, FWC);
      const snrMid = midOut / Math.sqrt(midOut + RN * RN);
      const midQ = $("#single-mid-q");
      const midNote = $("#single-mid-note");
      if (midQ) midQ.textContent = midMean > FWC ? `${fmt(FWC)} e-` : `${fmt(midMean)} e-`;
      if (midNote) {
        if (midMean > FWC) midNote.textContent = "中间调也已过曝截断";
        else if (snrMid >= 10) midNote.textContent = "细节可用";
        else if (snrMid >= 4) midNote.textContent = "偏暗，但还能辨认";
        else midNote.textContent = "偏暗，噪声明显";
      }
      setCard(zoneCards[1], midMean > FWC ? "bad" : snrMid >= 10 ? "ok" : snrMid >= 4 ? "warn" : "bad");

      const sunQ = $("#single-sun-q");
      const sunNote = $("#single-sun-note");
      if (sunMean > FWC) {
        if (sunQ) sunQ.textContent = `${fmt(FWC)} e-`;
        if (sunNote) sunNote.textContent = `已截断：真实 ${fmt(sunMean)} e-，损失 ${Math.round((1 - FWC / sunMean) * 100)}%`;
        setCard(zoneCards[2], "bad");
      } else {
        if (sunQ) sunQ.textContent = `${fmt(sunMean)} e-`;
        if (sunNote) sunNote.textContent = sunMean > FWC * 0.9 ? "接近满阱，未截断" : "未截断（暗部会更暗）";
        setCard(zoneCards[2], sunMean > FWC * 0.9 ? "warn" : "ok");
      }

      const inputDark = clamp(ZONE.dark * e, 1, 200000);
      const inputMid = clamp(ZONE.mid * e, 1, 200000);
      const inputSun = clamp(ZONE.sun * e, 1, 200000);
      drawCurve(curve, {
        series: [
          { label: "理想 y = x", color: "#b9ad9b", dash: [5, 5], width: 1.4, fn: (x) => x },
          { label: "单曝光输出", color: "#2e6f9e", width: 2.6, fn: (x) => Math.min(x, FWC) },
        ],
        hlines: [
          { y: FWC, color: "#bd5c4e", label: "满阱 20,000 e-" },
          { y: RN, color: "#8d8375", label: "读出噪声 5 e-" },
        ],
        vlines: [{ x: FWC, color: "#c9bda9", label: "输入达到满阱" }],
        markers: [
          { x: inputDark, y: Math.min(inputDark, FWC), color: "#4e9c84", label: "暗部" },
          { x: inputMid, y: Math.min(inputMid, FWC), color: "#d89224", label: "中间调" },
          { x: inputSun, y: Math.min(inputSun, FWC), color: "#c9503f", label: "太阳", align: "right", dx: -7, dy: 15 },
        ],
      });
    }

    slider.addEventListener("input", update);
    update();
  }

  // ---------------------------------------------------------------------------
  // 共用双流模型：DCG / DAG / LOFIC / 长短曝
  // ---------------------------------------------------------------------------
  const STREAM_MODES = {
    dcg: {
      aMax: 4000, bMax: 20000, fusedMax: 20000, aNoise: 1.2, bNoise: 8, kind: "select",
      aLabel: "HCG 高灵敏", bLabel: "LCG 高容量", aSub: "上限 4,000 e-", bSub: "上限 20,000 e-",
      fusedTitle: "暗取 HCG · 亮取 LCG",
    },
    dag: {
      aMax: 2500, bMax: 20000, fusedMax: 20000, aNoise: 1.5, bNoise: 10, kind: "select",
      aLabel: "HGA 高模拟增益 ×8", bLabel: "LGA 低模拟增益 ×1", aSub: "等效上限 2,500 e-", bSub: "上限 20,000 e-",
      fusedTitle: "暗取 HGA · 亮取 LGA",
    },
    lofic: {
      aMax: 5000, bMax: 100000, fusedMax: 105000, aNoise: 1.5, bNoise: 8, kind: "add",
      aLabel: "PD / FD 高灵敏", bLabel: "LOFIC 溢流信号", aSub: "PD 满阱 5,000 e-", bSub: "容量 100,000 e-",
      fusedTitle: "PD + LOFIC 相加",
    },
    ls: {
      aMax: 20000, bMax: 160000, rawBMax: 20000, ratio: 8, fusedMax: 160000, aNoise: 4, bNoise: 4, kind: "select",
      aLabel: "长曝 L（高灵敏）", bLabel: "短曝 S ×8（归一化）", aSub: "上限 20,000 e-", bSub: "归一化上限 160,000 e-",
      fusedTitle: "暗取长曝 · 亮取短曝",
    },
  };

  function simulateStreams(modeKey, exposure, thresholdFrac = 0.85, blendFrac = 0.08) {
    const cfg = STREAM_MODES[modeKey];
    const n = SCENE_N;
    const a = new Float32Array(n);
    const b = new Float32Array(n);
    const fused = new Float32Array(n);
    const map = new Uint8Array(n);
    const maskA = new Uint8Array(n);
    const maskB = new Uint8Array(n);
    const maskFused = new Uint8Array(n);
    const threshold = thresholdFrac * cfg.aMax;
    const blendW = blendFrac * cfg.aMax;

    for (let i = 0; i < n; i += 1) {
      const mean = scene[i] * exposure;
      const shot = Math.sqrt(Math.max(mean, 0.05)) * noiseA[i];

      if (modeKey === "lofic") {
        const pdMean = Math.min(mean, cfg.aMax);
        const ovMean = Math.min(Math.max(mean - cfg.aMax, 0), cfg.bMax);
        const rawA = Math.max(0, pdMean + Math.sqrt(Math.max(pdMean, 0.05)) * noiseA[i] + cfg.aNoise * noiseB[i]);
        a[i] = Math.min(rawA, cfg.aMax);
        maskA[i] = mean > cfg.aMax ? 1 : 0;
        if (ovMean > 0) {
          const rawB = Math.max(0, ovMean + Math.sqrt(ovMean) * noiseA[i] + cfg.bNoise * noiseB[i]);
          b[i] = Math.min(rawB, cfg.bMax);
          fused[i] = Math.min(a[i] + b[i], cfg.fusedMax);
          map[i] = 2;
        } else {
          b[i] = 0;
          fused[i] = a[i];
          map[i] = 0;
        }
        maskB[i] = mean > cfg.fusedMax ? 1 : 0;
        maskFused[i] = maskB[i];
        if (maskFused[i]) map[i] = 3;
        continue;
      }

      let rawA;
      let valB;
      if (modeKey === "ls") {
        const meanShort = mean / cfg.ratio;
        const longRaw = Math.max(0, mean + shot + cfg.aNoise * noiseB[i]);
        const shortRaw = Math.max(0, meanShort + Math.sqrt(Math.max(meanShort, 0.05)) * noiseA[i] + cfg.bNoise * noiseB[i]);
        rawA = longRaw;
        a[i] = Math.min(longRaw, cfg.aMax);
        maskA[i] = mean > cfg.aMax ? 1 : 0;
        const shortClip = Math.min(shortRaw, cfg.rawBMax);
        maskB[i] = meanShort > cfg.rawBMax ? 1 : 0;
        valB = shortClip * cfg.ratio;
        b[i] = valB;
      } else {
        rawA = Math.max(0, mean + shot + cfg.aNoise * noiseB[i]);
        const rawB = Math.max(0, mean + shot + cfg.bNoise * noiseB[i]);
        a[i] = Math.min(rawA, cfg.aMax);
        b[i] = Math.min(rawB, cfg.bMax);
        maskA[i] = mean > cfg.aMax ? 1 : 0;
        maskB[i] = mean > cfg.bMax ? 1 : 0;
        valB = b[i];
      }

      let out;
      let dec;
      if (blendW <= 0) {
        if (rawA < threshold) {
          out = a[i];
          dec = 0;
        } else {
          out = valB;
          dec = 1;
        }
      } else if (rawA < threshold - blendW) {
        out = a[i];
        dec = 0;
      } else if (rawA > threshold + blendW) {
        out = valB;
        dec = 1;
      } else {
        const t = (rawA - (threshold - blendW)) / (2 * blendW);
        out = a[i] * (1 - t) + valB * t;
        dec = 2;
      }

      fused[i] = out;
      maskFused[i] = maskB[i];
      if (maskFused[i]) dec = 3;
      map[i] = dec;
    }

    return { a, b, fused, map, maskA, maskB, maskFused, cfg };
  }

  // ---------------------------------------------------------------------------
  // 第 2 关：DCG
  // ---------------------------------------------------------------------------
  function setupDcg() {
    const exp = $("#dcg-exposure");
    if (!exp) return;
    const expVal = $("#dcg-exposure-val");
    const canvasA = $("#dcg-hcg-canvas");
    const canvasB = $("#dcg-lcg-canvas");
    const canvasF = $("#dcg-fused-canvas");
    const curve = $("#dcg-curve");
    const btnHcg = $("#dcg-switch-hcg");
    const btnLcg = $("#dcg-switch-lcg");
    const cupZone = $("#dcg-fd-cup");
    let switchMode = "hcg";

    function updateSwitch() {
      if (btnHcg && btnLcg) {
        btnHcg.classList.toggle("active", switchMode === "hcg");
        btnLcg.classList.toggle("active", switchMode === "lcg");
        btnHcg.setAttribute("aria-pressed", String(switchMode === "hcg"));
        btnLcg.setAttribute("aria-pressed", String(switchMode === "lcg"));
      }
      if (cupZone) {
        const big = cupZone.querySelector(".fd-cup-big");
        const small = cupZone.querySelector(".fd-cup-small");
        if (big) {
          big.classList.toggle("highlight", switchMode === "lcg");
          big.classList.toggle("dim", switchMode !== "lcg");
        }
        if (small) {
          small.classList.toggle("highlight", switchMode === "hcg");
          small.classList.toggle("dim", switchMode !== "hcg");
        }
      }
      const map = switchMode === "hcg"
        ? { c: "1.6 fF", cg: "100 µV/e-", fd: "4,000 e-", rn: "1.2 e-" }
        : { c: "8 fF", cg: "20 µV/e-", fd: "20,000 e-", rn: "8 e-" };
      const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };
      set("#dcg-dyn-c", map.c);
      set("#dcg-dyn-cg", map.cg);
      set("#dcg-dyn-fd", map.fd);
      set("#dcg-dyn-rn", map.rn);
    }

    if (btnHcg) btnHcg.addEventListener("click", () => { switchMode = "hcg"; updateSwitch(); });
    if (btnLcg) btnLcg.addEventListener("click", () => { switchMode = "lcg"; updateSwitch(); });

    function update() {
      const e = Number(exp.value);
      if (expVal) expVal.textContent = `${e.toFixed(2)}×`;
      const r = simulateStreams("dcg", e, 0.86, 0.06);
      paintScene(canvasA, r.a, r.maskA);
      paintScene(canvasB, r.b, r.maskB);
      paintScene(canvasF, r.fused, r.maskFused);

      const cA = sumMask(r.maskA);
      const cB = sumMask(r.maskB);
      const cF = sumMask(r.maskFused);
      const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };
      set("#dcg-hcg-count", `饱和 ${pctStr(cA)}`);
      set("#dcg-lcg-count", `饱和 ${pctStr(cB)}`);
      set("#dcg-hcg-cap", `截断 ${pctStr(cA)} · 上限 4,000 e-`);
      set("#dcg-lcg-cap", `截断 ${pctStr(cB)} · 上限 20,000 e-`);
      set("#dcg-fused-cap", `融合后饱和 ${pctStr(cF)}（PD 满阱限制）`);

      drawCurve(curve, {
        series: [
          { label: "理想 y = x", color: "#b9ad9b", dash: [5, 5], width: 1.4, fn: (x) => x },
          { label: "DCG 融合", color: "#4e9c84", width: 5.5, alpha: 0.42, fn: (x) => Math.min(x, 20000) },
          { label: "HCG 单流", color: "#2e6f9e", width: 2.2, fn: (x) => Math.min(x, 4000) },
          { label: "LCG 单流", color: "#d89224", width: 2, dash: [5, 4], fn: (x) => Math.min(x, 20000) },
        ],
        hlines: [
          { y: 4000, color: "#2e6f9e", label: "HCG 读出上限 4,000 e-" },
          { y: 20000, color: "#bd5c4e", label: "PD 满阱 20,000 e-" },
        ],
        vlines: [{ x: 4000, color: "#9a9183", label: "拐点 ≈ 4,000 e-" }],
      });
    }

    exp.addEventListener("input", update);
    updateSwitch();
    update();
  }

  // ---------------------------------------------------------------------------
  // 第 3 关：DAG
  // ---------------------------------------------------------------------------
  function setupDag() {
    const exp = $("#dag-exposure");
    if (!exp) return;
    const expVal = $("#dag-exposure-val");
    const canvasA = $("#dag-hga-canvas");
    const canvasB = $("#dag-lga-canvas");
    const canvasF = $("#dag-fused-canvas");
    const curve = $("#dag-curve");

    function update() {
      const e = Number(exp.value);
      if (expVal) expVal.textContent = `${e.toFixed(2)}×`;
      const r = simulateStreams("dag", e, 0.86, 0.06);
      paintScene(canvasA, r.a, r.maskA);
      paintScene(canvasB, r.b, r.maskB);
      paintScene(canvasF, r.fused, r.maskFused);

      const cA = sumMask(r.maskA);
      const cB = sumMask(r.maskB);
      const cF = sumMask(r.maskFused);
      const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };
      set("#dag-hga-count", `饱和 ${pctStr(cA)}`);
      set("#dag-lga-count", `饱和 ${pctStr(cB)}`);
      set("#dag-hga-cap", `截断 ${pctStr(cA)} · 上限 2,500 e-`);
      set("#dag-lga-cap", `截断 ${pctStr(cB)} · 上限 20,000 e-`);
      set("#dag-fused-cap", `融合后饱和 ${pctStr(cF)}（PD 满阱限制）`);

      const warn = $("#dag-warn");
      if (warn) {
        warn.classList.toggle("warn-text", cF > 0);
        warn.textContent = cF > 0
          ? `⚠ 当前有 ${pctStr(cF)} 像元超过 PD 满阱 20,000 e-：像素内电荷已饱和，后级两路放大都救不回来——这正是 LOFIC 的用武之地。`
          : "当前曝光下没有像元超过 PD 满阱；调高曝光后融合也会先撞上 PD 上限。";
      }

      drawCurve(curve, {
        series: [
          { label: "理想 y = x", color: "#b9ad9b", dash: [5, 5], width: 1.4, fn: (x) => x },
          { label: "DAG 融合", color: "#4e9c84", width: 5.5, alpha: 0.42, fn: (x) => Math.min(x, 20000) },
          { label: "HGA 单流", color: "#2e6f9e", width: 2.2, fn: (x) => Math.min(x, 2500) },
          { label: "LGA 单流", color: "#d89224", width: 2, dash: [5, 4], fn: (x) => Math.min(x, 20000) },
        ],
        hlines: [
          { y: 2500, color: "#2e6f9e", label: "HGA 等效上限 2,500 e-" },
          { y: 20000, color: "#bd5c4e", label: "PD 满阱 20,000 e-" },
        ],
        vlines: [{ x: 2500, color: "#9a9183", label: "拐点 ≈ 2,500 e-" }],
      });
    }

    exp.addEventListener("input", update);
    update();
  }

  // ---------------------------------------------------------------------------
  // 第 4 关：LOFIC
  // ---------------------------------------------------------------------------
  function setupLofic() {
    const slider = $("#lofic-q");
    if (!slider) return;
    const PD_MAX = 5000;
    const CAP_MAX = 100000;
    const TOTAL_MAX = PD_MAX + CAP_MAX;
    const qVal = $("#lofic-q-val");
    const pdVal = $("#lofic-pd-val");
    const ovVal = $("#lofic-ov-val");
    const totalVal = $("#lofic-total-val");
    const stage = $("#lofic-stage");
    const pipe = $("#lofic-pipe");
    const pdFill = $("#lofic-pd-fill");
    const tankFill = $("#lofic-tank-fill");
    const curve = $("#lofic-curve");

    // 静态画面：仅 PD 路径 vs LOFIC 融合（固定 1× 曝光）
    const fixed = simulateStreams("lofic", 1.0, 0.85, 0.08);
    paintScene($("#lofic-pd-canvas"), fixed.a, fixed.maskA);
    paintScene($("#lofic-fused-canvas"), fixed.fused, fixed.maskFused);

    function update() {
      const qIn = Number(slider.value);
      const pd = Math.min(qIn, PD_MAX);
      const ov = Math.min(Math.max(qIn - PD_MAX, 0), CAP_MAX);
      const total = pd + ov;
      const lost = Math.max(0, qIn - TOTAL_MAX);

      if (qVal) qVal.textContent = `${fmt(qIn)} e-`;
      if (pdVal) pdVal.textContent = `${fmt(pd)} e-`;
      if (ovVal) ovVal.textContent = `${fmt(ov)} e-`;
      if (totalVal) totalVal.textContent = `${fmt(total)} e-`;
      if (pdFill) pdFill.style.height = `${(pd / PD_MAX) * 100}%`;
      if (tankFill) tankFill.style.height = `${(ov / CAP_MAX) * 100}%`;
      if (pipe) pipe.classList.toggle("flowing", qIn > PD_MAX);

      if (stage) {
        if (qIn <= PD_MAX) {
          stage.textContent = `① PD 独立收集：主桶未满（${fmt(pd)} / 5,000 e-），LOFIC 还没开始装。`;
        } else if (lost === 0) {
          stage.textContent = `② PD 已满 5,000 e- → 多余的 ${fmt(ov)} e- 通过溢流口进入 LOFIC 副水箱。`;
        } else {
          stage.textContent = `③ PD 与 LOFIC 都满了：总容量上限 105,000 e-，超出 ${fmt(lost)} e- 会丢失。`;
        }
      }

      const currentMarker = qIn >= 1 ? {
        x: clamp(qIn, 1, 200000),
        y: Math.max(1, Math.min(qIn, TOTAL_MAX)),
        color: "#18232f",
        label: "当前 Q_in",
        align: qIn > 110000 ? "right" : "left",
        dx: qIn > 110000 ? -7 : 7,
        dy: -7,
      } : null;

      drawCurve(curve, {
        series: [
          { label: "理想 y = x", color: "#b9ad9b", dash: [5, 5], width: 1.4, fn: (x) => x },
          { label: "LOFIC 融合总电荷", color: "#4e9c84", width: 5.5, alpha: 0.42, fn: (x) => Math.min(x, TOTAL_MAX) },
          { label: "仅 PD 信号", color: "#2e6f9e", width: 2.2, fn: (x) => Math.min(x, PD_MAX) },
          { label: "LOFIC 溢流信号", color: "#d89224", width: 2, dash: [5, 4], fn: (x) => (x > PD_MAX ? Math.min(x - PD_MAX, CAP_MAX) : null) },
        ],
        hlines: [
          { y: PD_MAX, color: "#2e6f9e", label: "PD 满阱 5,000 e-" },
          { y: TOTAL_MAX, color: "#3f8b74", label: "总容量 105,000 e-" },
        ],
        vlines: [
          { x: PD_MAX, color: "#9a9183", label: "拐点：PD 满阱", align: "left" },
          { x: clamp(qIn, 1, 200000), color: "#6a6255", dash: [2, 4] },
        ],
        markers: currentMarker ? [currentMarker] : [],
      });
    }

    slider.addEventListener("input", update);
    update();
  }

  // ---------------------------------------------------------------------------
  // 第 5 关：LBMF / DOL 多帧时序
  // ---------------------------------------------------------------------------
  function setupLbmf() {
    const canvas = $("#lbmf-timeline");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    const W = canvas.width;
    const H = canvas.height;
    const x0 = 72;
    const x1 = 652;
    const X = (t) => x0 + (t / 16) * (x1 - x0);
    const speedSlider = $("#lbmf-speed");
    const speedVal = $("#lbmf-speed-val");
    const playBtn = $("#lbmf-play");
    const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const MODES = {
      seq: {
        label: "传统顺序多帧",
        gap: 4.0,
        complexity: "低",
        desc: "<b>传统顺序多帧：</b>先完整拍完一帧长曝光并读出，再等待一段时间，接着拍短曝光。长、短曝光之间隔着一个读出加空闲时间，场景里一动，两帧物体位置就对不上，融合后容易出现鬼影。",
      },
      dol: {
        label: "DOL 行交织",
        gap: 0.2,
        complexity: "高",
        desc: "<b>DOL 行交织：</b>每一行拍完长曝光后立刻开始短曝光，行与行依次错开。同一行的长、短曝光几乎无缝，时间差大幅缩小；代价是传感器需要行级时序控制和行缓存，把同一行的长/短数据配对输出为 <code>L1S1, L2S2…</code>。",
      },
      lbmf: {
        label: "LBMF 低空闲突发",
        gap: 0.6,
        complexity: "中",
        desc: "<b>LBMF 低空闲突发多帧：</b>把长、短曝光紧凑地排成突发序列，尽量压缩两次曝光之间的空闲/消隐，再成对送出（不同平台也写作 iZoom 2DOL / Low Blanking Multi-Frame 等）。时间差比顺序多帧小得多，实现上比完整行交织更简洁，常用于手机 HDR / 变焦视频。",
      },
    };

    const state = { mode: "seq", speed: 45, playing: !reduceMotion, t: 0 };
    let raf = null;
    let lastTs = 0;

    if (reduceMotion && playBtn) playBtn.textContent = "▶ 播放动画";

    function riskInfo() {
      const m = MODES[state.mode];
      const off = state.speed * m.gap * 0.28;
      if (off < 6) return { off, label: "低", color: "#3f8b74" };
      if (off < 26) return { off, label: "中", color: "#b2771c" };
      return { off, label: "高", color: "#b04c3d" };
    }

    function drawBar(t0, t1, y, h, fill, label, textColor) {
      const x = X(t0);
      const w = Math.max(3, X(t1) - x);
      const active = state.t >= t0 && state.t <= t1;
      ctx.save();
      roundRect(ctx, x, y, w, h, 5);
      ctx.fillStyle = fill;
      ctx.fill();
      if (active) {
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = "#fffaf0";
        ctx.stroke();
      }
      if (label && w > 25) {
        ctx.fillStyle = textColor;
        ctx.font = "600 10px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
      }
      ctx.restore();
    }

    function drawHatch(t0, t1, y, h, label) {
      const x = X(t0);
      const w = Math.max(4, X(t1) - x);
      ctx.save();
      roundRect(ctx, x, y, w, h, 5);
      ctx.fillStyle = "#d2d8db";
      ctx.fill();
      ctx.clip();
      ctx.strokeStyle = "#9ba6ad";
      ctx.lineWidth = 1;
      for (let sx = x - h; sx < x + w + h; sx += 6) {
        ctx.beginPath();
        ctx.moveTo(sx, y + h);
        ctx.lineTo(sx + h, y);
        ctx.stroke();
      }
      ctx.restore();
      ctx.save();
      roundRect(ctx, x, y, w, h, 5);
      ctx.strokeStyle = "#95a0a8";
      ctx.lineWidth = 1;
      ctx.stroke();
      if (label && w > 40) {
        ctx.fillStyle = "rgba(250,247,239,.88)";
        const tw = ctx.measureText(label).width;
        ctx.fillRect(x + w / 2 - tw / 2 - 3, y + h / 2 - 7, tw + 6, 14);
        ctx.fillStyle = "#26333d";
        ctx.font = "600 9.5px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
      }
      ctx.restore();
    }

    function drawIdle(t0, t1, y, h, label) {
      const x = X(t0);
      const w = Math.max(4, X(t1) - x);
      ctx.save();
      ctx.fillStyle = "rgba(190,178,158,.24)";
      roundRect(ctx, x, y + 2, w, h - 4, 5);
      ctx.fill();
      ctx.strokeStyle = "#b7aa96";
      ctx.lineWidth = 1;
      ctx.setLineDash([2, 4]);
      ctx.beginPath();
      ctx.moveTo(x + 2, y + h / 2);
      ctx.lineTo(x + w - 2, y + h / 2);
      ctx.stroke();
      ctx.restore();
      if (label && w > 48) {
        ctx.save();
        ctx.font = "9.5px 'Microsoft YaHei', sans-serif";
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = "rgba(247,242,232,.92)";
        ctx.fillRect(x + w / 2 - tw / 2 - 3, y + h / 2 - 7, tw + 6, 14);
        ctx.fillStyle = "#7a6f60";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(label, x + w / 2, y + h / 2);
        ctx.restore();
      }
    }

    function drawPair(t0, t1, y, h, label) {
      const x = X(t0);
      const w = Math.max(6, X(t1) - x);
      ctx.save();
      roundRect(ctx, x, y, w, h, 6);
      ctx.fillStyle = "#dcefe7";
      ctx.fill();
      ctx.strokeStyle = "#4e9c84";
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.fillStyle = "#246650";
      ctx.font = "600 9.5px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x + w / 2, y + h / 2 + 0.5);
      ctx.restore();
    }

    function drawSeq() {
      const y = 66;
      const h = 42;
      ctx.fillStyle = "#6a6255";
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillText("长 / 短帧", x0 - 8, y + h / 2);

      drawBar(0, 6, y, h, "#d89224", "长曝 L", "#3a2604");
      drawHatch(6, 7.4, y, h, "读出");
      drawIdle(7.4, 10, y, h, "空闲 / 消隐");
      drawBar(10, 11, y, h, "#3d8bb8", "短曝 S", "#ffffff");
      drawHatch(11, 12.4, y, h, "读出");

      const gx0 = X(6);
      const gx1 = X(10);
      const gy = y + h + 15;
      ctx.save();
      ctx.strokeStyle = "#b04c3d";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(gx0, gy - 5);
      ctx.lineTo(gx0, gy);
      ctx.lineTo(gx1, gy);
      ctx.lineTo(gx1, gy - 5);
      ctx.stroke();
      ctx.fillStyle = "#b04c3d";
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText("长曝结束 → 短曝开始：间隔 4.0（示意）", (gx0 + gx1) / 2, gy - 3);
      ctx.restore();

      const py = 142;
      const ph = 30;
      ctx.save();
      ctx.strokeStyle = "#4e9c84";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(X(12.4), y + h + 2);
      ctx.lineTo(X(12.4), py - 6);
      ctx.lineTo(X(13.0), py - 6);
      ctx.stroke();
      ctx.restore();
      drawPair(13.0, 15.8, py, ph, "L1 + S1 配对 → Fusion");

      ctx.fillStyle = "#6a6255";
      ctx.font = "10.5px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("两帧之间隔着读出 + 空闲：运动物体早已换了位置，融合容易出鬼影。", x0, 212);
      ctx.fillText("示意：总时长 16 个单位，只比较相对间隔，不代表真实毫秒数。", x0, 232);
    }

    function drawDol() {
      const rows = [
        { shift: 0.0, label: "第 1 行", out: "L1S1" },
        { shift: 0.8, label: "第 2 行", out: "L2S2" },
        { shift: 1.6, label: "第 3 行", out: "L3S3" },
      ];
      rows.forEach((r, idx) => {
        const y = 52 + idx * 48;
        const h = 30;
        ctx.fillStyle = "#6a6255";
        ctx.font = "10px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(r.label, x0 - 8, y + h / 2);
        drawBar(r.shift, r.shift + 5.2, y, h, "#d89224", "长曝", "#3a2604");
        drawBar(r.shift + 5.4, r.shift + 6.3, y, h, "#3d8bb8", "短曝", "#ffffff");
        drawHatch(r.shift + 6.3, r.shift + 7.2, y, h, "");
        drawPair(r.shift + 7.6, r.shift + 9.4, y + 3, h - 6, r.out);
      });

      ctx.fillStyle = "#b04c3d";
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("同一行：长曝结束只隔 0.2 就接短曝（示意）", x0, 212);
      ctx.fillStyle = "#6a6255";
      ctx.font = "10.5px 'Microsoft YaHei', sans-serif";
      ctx.fillText("行与行错开、行级时序 + 行缓存把同一行的 L/S 配对输出 → 鬼影显著降低。", x0, 232);
      ctx.fillText("代价：传感器要支持行交织时序，读出与配对缓存更复杂。", x0, 250);
    }

    function drawLbmf() {
      const groups = [
        { l0: 0.2, l1: 4.4, s0: 4.8, s1: 5.6, p0: 5.9, p1: 7.4, out: "L1S1 →", label: "第 1 组" },
        { l0: 8.2, l1: 12.4, s0: 12.8, s1: 13.6, p0: 13.9, p1: 15.4, out: "L2S2 →", label: "第 2 组" },
      ];
      groups.forEach((g, idx) => {
        const y = 60 + idx * 60;
        const h = 36;
        ctx.fillStyle = "#6a6255";
        ctx.font = "10px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";
        ctx.fillText(g.label, x0 - 8, y + h / 2);
        drawBar(g.l0, g.l1, y, h, "#d89224", "长曝 L", "#3a2604");
        drawBar(g.s0, g.s1, y, h, "#3d8bb8", "短曝 S", "#ffffff");
        drawPair(g.p0, g.p1, y + 4, h - 8, g.out);
      });
      drawIdle(7.4, 8.2, 60, 36, "");

      const yLane = 60;
      const gy = yLane + 36 + 13;
      ctx.save();
      ctx.strokeStyle = "#b04c3d";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(X(4.4), yLane + 36 + 2);
      ctx.lineTo(X(4.4), gy);
      ctx.lineTo(X(4.8), gy);
      ctx.lineTo(X(4.8), yLane + 36 + 2);
      ctx.moveTo(X(4.8), gy);
      ctx.lineTo(X(5.3), gy);
      ctx.stroke();
      ctx.fillStyle = "#b04c3d";
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText("长 → 短只隔 0.6（示意）", X(5.35), gy);
      ctx.restore();

      ctx.fillStyle = "#6a6255";
      ctx.font = "10.5px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("LBMF：长、短曝光紧凑排成突发对，压缩帧间空闲 → 鬼影明显小于顺序多帧。", x0, 216);
      ctx.fillText("两路仍需成对送往 Fusion；定义随平台不同（也见 iZoom 2DOL / Low Blanking Multi-Frame）。", x0, 236);
    }

    function drawGhostPanel(risk) {
      const px = 678;
      const py = 42;
      const pw = 224;
      const ph = 244;
      ctx.save();
      roundRect(ctx, px, py, pw, ph, 12);
      ctx.fillStyle = "#f1eadc";
      ctx.fill();
      ctx.strokeStyle = "#d7ccba";
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.fillStyle = "#18232f";
      ctx.font = "600 11px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("运动物体：鬼影预览", px + 16, py + 24);

      ctx.font = "9.5px 'Microsoft YaHei', sans-serif";
      ctx.fillStyle = "#d89224";
      ctx.beginPath();
      ctx.arc(px + 22, py + 42, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#5c564c";
      ctx.fillText("长曝位置", px + 30, py + 45.5);
      ctx.fillStyle = "#3d8bb8";
      ctx.beginPath();
      ctx.arc(px + 120, py + 42, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#5c564c";
      ctx.fillText("短曝位置", px + 128, py + 45.5);

      const cx = px + pw / 2;
      const cy = py + 122;
      const r = 20;
      const off = Math.min(54, risk.off);
      ctx.globalAlpha = 0.78;
      ctx.fillStyle = "#d89224";
      ctx.beginPath();
      ctx.arc(cx - off / 2, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#3d8bb8";
      ctx.beginPath();
      ctx.arc(cx + off / 2, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#a56e17";
      ctx.beginPath();
      ctx.arc(cx - off / 2, cy, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "#2e6f9e";
      ctx.beginPath();
      ctx.arc(cx + off / 2, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      if (off > 12) {
        const y = cy + r + 14;
        ctx.strokeStyle = "#8d8171";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx - off / 2, y);
        ctx.lineTo(cx + off / 2, y);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(cx - off / 2, y - 4);
        ctx.lineTo(cx - off / 2, y + 4);
        ctx.moveTo(cx + off / 2, y - 4);
        ctx.lineTo(cx + off / 2, y + 4);
        ctx.stroke();
        ctx.fillStyle = "#6a6255";
        ctx.font = "9.5px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("两次曝光的位置差 → 鬼影", cx, y + 17);
      } else {
        ctx.fillStyle = "#3f8b74";
        ctx.font = "9.5px 'Microsoft YaHei', sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "alphabetic";
        ctx.fillText("几乎重合 → 鬼影很轻", cx, cy + r + 22);
      }

      ctx.fillStyle = "#3a3630";
      ctx.font = "600 10.5px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(`鬼影风险：${risk.label}`, px + 16, py + 198);
      const barX = px + 16;
      const barY = py + 206;
      const barW = pw - 32;
      const barH = 9;
      roundRect(ctx, barX, barY, barW, barH, 4.5);
      ctx.fillStyle = "#d8cebc";
      ctx.fill();
      const ratio = clamp(off / 54, 0.04, 1);
      roundRect(ctx, barX, barY, barW * ratio, barH, 4.5);
      ctx.fillStyle = risk.color;
      ctx.fill();
      ctx.fillStyle = "#7a6f60";
      ctx.font = "9.5px 'Microsoft YaHei', sans-serif";
      ctx.fillText("运动速度 × 长/短曝光时间差", px + 16, py + 232);
      ctx.restore();
    }

    function drawPlayhead() {
      const x = X(state.t);
      ctx.save();
      ctx.strokeStyle = "#18232f";
      ctx.globalAlpha = 0.82;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(x, 34);
      ctx.lineTo(x, 278);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#18232f";
      ctx.beginPath();
      ctx.arc(x, 34, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "#fffaf0";
      ctx.beginPath();
      ctx.arc(x, 34, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    function draw() {
      const modeCfg = MODES[state.mode];
      const risk = riskInfo();
      ctx.clearRect(0, 0, W, H);
      ctx.fillStyle = "#f7f2e8";
      ctx.fillRect(0, 0, W, H);

      // 标题与图例
      ctx.fillStyle = "#18232f";
      ctx.font = "600 13px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(`${modeCfg.label} · 时序示意`, x0, 22);
      ctx.fillStyle = "#7a6f60";
      ctx.font = "10px 'Microsoft YaHei', sans-serif";
      ctx.textAlign = "right";
      ctx.fillText("金色 = 长曝 · 蓝色 = 短曝 · 斜纹 = 读出 · 点线 = 空闲/消隐", x1, 22);

      // 时间网格与坐标轴
      ctx.save();
      ctx.strokeStyle = "#e4dbcb";
      ctx.lineWidth = 1;
      for (let t = 0; t <= 16; t += 2) {
        const x = X(t);
        ctx.beginPath();
        ctx.moveTo(x, 38);
        ctx.lineTo(x, 278);
        ctx.stroke();
        ctx.fillStyle = "#8a8174";
        ctx.font = "10px Consolas, monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.fillText(String(t), x, 284);
      }
      ctx.strokeStyle = "#a79b88";
      ctx.beginPath();
      ctx.moveTo(x0, 278);
      ctx.lineTo(x1, 278);
      ctx.stroke();
      ctx.restore();

      if (state.mode === "seq") drawSeq();
      else if (state.mode === "dol") drawDol();
      else drawLbmf();

      drawGhostPanel(risk);
      drawPlayhead();
    }

    function refreshInfo() {
      const m = MODES[state.mode];
      const risk = riskInfo();
      const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };
      set("#lbmf-gap", m.gap.toFixed(1));
      const riskEl = $("#lbmf-risk");
      if (riskEl) {
        riskEl.textContent = risk.label;
        riskEl.style.color = risk.color;
      }
      set("#lbmf-complexity", m.complexity);
      const desc = $("#lbmf-desc");
      if (desc) desc.innerHTML = m.desc;
      if (speedVal) speedVal.textContent = String(state.speed);
    }

    function loop(ts) {
      if (!state.playing) {
        raf = null;
        return;
      }
      if (lastTs) {
        const dt = Math.min(0.06, (ts - lastTs) / 1000);
        state.t = (state.t + dt * 2.2) % 16;
      }
      lastTs = ts;
      draw();
      raf = window.requestAnimationFrame(loop);
    }

    function startLoop() {
      if (raf) return;
      lastTs = 0;
      raf = window.requestAnimationFrame(loop);
    }

    function stopLoop() {
      if (raf) {
        window.cancelAnimationFrame(raf);
        raf = null;
      }
    }

    $$(".lbmf-mode").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        state.t = 0;
        $$(".lbmf-mode").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", String(on));
        });
        refreshInfo();
        draw();
        if (state.playing) {
          stopLoop();
          startLoop();
        }
      });
    });

    if (speedSlider) {
      speedSlider.addEventListener("input", () => {
        state.speed = Number(speedSlider.value);
        refreshInfo();
        if (!state.playing) draw();
      });
    }

    if (playBtn) {
      playBtn.addEventListener("click", () => {
        state.playing = !state.playing;
        playBtn.textContent = state.playing ? "⏸ 暂停动画" : "▶ 播放动画";
        if (state.playing) startLoop();
        else {
          stopLoop();
          draw();
        }
      });
    }

    refreshInfo();
    draw();
    if (state.playing) startLoop();
  }

  // ---------------------------------------------------------------------------
  // 第 6 关：双串流 + Fusion
  // ---------------------------------------------------------------------------
  function setupFusion() {
    const canvasA = $("#fusion-a-canvas");
    if (!canvasA) return;
    const canvasB = $("#fusion-b-canvas");
    const canvasF = $("#fusion-fused-canvas");
    const canvasMap = $("#fusion-map-canvas");
    const expSlider = $("#fusion-exposure");
    const thSlider = $("#fusion-threshold");
    const blSlider = $("#fusion-blend");
    const expVal = $("#fusion-exposure-val");
    const thVal = $("#fusion-threshold-val");
    const blVal = $("#fusion-blend-val");
    const state = { mode: "dcg" };

    const TEXT = {
      dcg: {
        note: "DCG：HCG 与 LCG 来自同一份电荷、同一次曝光 → 天然对齐，不需要去鬼影。",
        codeTitle: "阈值选通 + 交叠混合",
        detail: "当前模式：DCG 双流。两路来自同一曝光、同一电荷，对齐最好，但两路都无法恢复超过 PD 满阱 20,000 e- 的太阳。",
        code: [
          "// 两路先按增益比归一化到电子数当量",
          "T = 阈值 × A 上限;   W = 平滑宽度",
          "",
          "if (A < T - W)       out = A;           // 暗部：高灵敏 HCG",
          "else if (A > T + W)  out = B;           // 亮部：高容量 LCG",
          "else                 out = mix(A, B, w); // 交叠区平滑过渡",
          "",
          "// 若 B 也已饱和（> PD 满阱 20,000 e-）→ 高光仍然丢失",
        ].join("\n"),
      },
      dag: {
        note: "DAG：同一 FD 电压分成高/低两路模拟增益；两路同源、同曝光，效果像 DCG，但机制在像素外。",
        codeTitle: "阈值选通 + 交叠混合",
        detail: "当前模式：DAG 双流。DAG 不改变像素内 FD 电容，但两路共享同一 PD 满阱 20,000 e- 上限；优势是省像素面积、增益比可做大，常与 DCG 组合使用。",
        code: [
          "// 同一份 FD 电压 → HGA(×8) / LGA(×1) 两路模拟放大",
          "T = 阈值 × A 上限;   W = 平滑宽度",
          "",
          "if (A < T - W)       out = A;           // 暗部：高增益 HGA",
          "else if (A > T + W)  out = B;           // 亮部：低增益 LGA",
          "else                 out = mix(A, B, w); // 交叠区平滑过渡",
          "",
          "// 像素内电荷一旦饱和，后级放大再大也救不回来",
        ].join("\n"),
      },
      lofic: {
        note: "LOFIC：低于 PD 满阱只读 PD；超过后溢流电荷进入 LOFIC，Fusion 把 PD 与 LOFIC 信号相加。",
        codeTitle: "相加还原总电荷（不是二选一）",
        detail: "当前模式：LOFIC 双流。低于 PD 满阱 5,000 e- 时只走 PD 高灵敏路径；超过后溢流电荷进入 LOFIC 电容。融合是 Q_total = Q_PD + Q_LOFIC，总容量 105,000 e-，示例里的太阳 70,000 e- 也能完整保留；实际芯片需要做拐点/增益/偏置标定。",
        code: [
          "// 低光：只读 PD / FD（高灵敏，低噪声）",
          "// 高光：PD 满阱后，溢流电荷进入 LOFIC 电容",
          "",
          "if (Q_in <= FWC_PD) {",
          "    out = Q_PD;",
          "} else {",
          "    out = Q_PD + Q_LOFIC;   // 两块电容记录的电荷相加",
          "}",
          "",
          "// 总容量 = FWC_PD + FWC_LOFIC = 5,000 + 100,000 = 105,000 e-",
        ].join("\n"),
      },
      ls: {
        note: "长短曝双流：长曝保暗部、短曝保高光；两路来自不同时刻，需要先对齐/去鬼影（对应上一关的 LBMF / DOL 时序）。",
        codeTitle: "曝光比归一化 + 阈值选通",
        detail: "当前模式：长短曝双流。短曝画面先乘曝光比 8 归一化到长曝尺度；等效满阱约 160,000 e-，但两路来自不同时刻，运动物体若未对齐就会产生鬼影——这是它和单帧 DCG / DAG / LOFIC 的本质区别。",
        code: [
          "// 短曝先乘曝光比 r = 8，归一化到长曝尺度",
          "B_norm = B_short × 8;",
          "",
          "if (A_long < T)  out = A_long;    // 暗部：长曝（高灵敏）",
          "else             out = B_norm;    // 亮部：短曝 × 曝光比",
          "",
          "// 两路来自不同时刻 → 运动场景需先对齐 / 去鬼影",
          "// 否则融合后会出现重影（见上一关 LBMF / DOL）",
        ].join("\n"),
      },
    };

    function update() {
      const mode = state.mode;
      const cfg = STREAM_MODES[mode];
      const info = TEXT[mode];
      const e = Number(expSlider.value);
      const th = Number(thSlider.value) / 100;
      const bl = Number(blSlider.value) / 100;
      const isLofic = mode === "lofic";

      if (expVal) expVal.textContent = `${e.toFixed(2)}×`;
      if (thVal) thVal.textContent = isLofic ? "不适用（相加）" : `${Math.round(th * 100)}%`;
      if (blVal) blVal.textContent = isLofic ? "不适用（相加）" : `${Math.round(bl * 100)}%`;

      $$(".cond-select").forEach((block) => {
        block.classList.toggle("disabled", isLofic);
        const input = block.querySelector("input");
        if (input) input.disabled = isLofic;
      });

      const r = simulateStreams(mode, e, th, bl);
      paintScene(canvasA, r.a, r.maskA);
      paintScene(canvasB, r.b, r.maskB);
      paintScene(canvasF, r.fused, r.maskFused);
      paintDecision(canvasMap, r.map, r.fused);

      const set = (id, text) => {
        const el = $(id);
        if (el) el.textContent = text;
      };
      set("#fusion-a-title", `流 A · ${cfg.aLabel}`);
      set("#fusion-b-title", `流 B · ${cfg.bLabel}`);
      set("#fusion-a-sub", cfg.aSub);
      set("#fusion-b-sub", cfg.bSub);
      set("#fusion-fused-title", cfg.fusedTitle);
      set("#fusion-mode-note", info.note);
      set("#fusion-code-title", info.codeTitle);
      set("#fusion-detail", info.detail);
      const codeEl = $("#fusion-code");
      if (codeEl) codeEl.textContent = info.code;

      const hintEl = $("#fusion-hint");
      if (hintEl) {
        hintEl.textContent = isLofic
          ? "蓝 = 仅 PD 高灵敏 · 金 = LOFIC 溢流 · 绿 = PD + LOFIC 相加 · 红 = 超过总容量"
          : "蓝 = 选高灵敏流 A · 金 = 选高容量流 B · 绿 = 交叠区混合 · 红 = 两路都饱和";
      }
      const mixLegend = $("#fusion-lg-mix");
      const satLegend = $("#fusion-lg-sat");
      const useLabel = $("#fusion-b-use-label");
      if (mixLegend) mixLegend.innerHTML = `<i class="lg-mix"></i>${isLofic ? "相加" : "混合"}`;
      if (satLegend) satLegend.innerHTML = `<i class="lg-sat"></i>${isLofic ? "超总容量" : "都饱和"}`;
      if (useLabel) useLabel.textContent = isLofic ? "走 LOFIC / 相加像元占比" : "选 B / 混合像元占比";

      const clipA = sumMask(r.maskA);
      const clipB = sumMask(r.maskB);
      const clipF = sumMask(r.maskFused);
      let useB = 0;
      for (let i = 0; i < SCENE_N; i += 1) {
        if (r.map[i] === 1 || r.map[i] === 2) useB += 1;
      }
      set("#fusion-a-clip", `饱和像元：${pctStr(clipA)}`);
      set("#fusion-b-clip", `饱和像元：${pctStr(clipB)}`);
      set("#fusion-fused-clip", `融合后饱和像元：${pctStr(clipF)}`);
      set("#fusion-b-use", pctStr(useB));
      set("#fusion-fwc", `${fmt(cfg.fusedMax)} e-`);
      set("#fusion-noise", `${cfg.aNoise} e-`);
      const dr = (20 * Math.log10(cfg.fusedMax / cfg.aNoise)).toFixed(0);
      set("#fusion-dr", `≈ ${dr} dB`);
    }

    $$(".fusion-mode").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        $$(".fusion-mode").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", String(on));
        });
        update();
      });
    });

    [expSlider, thSlider, blSlider].forEach((s) => {
      if (s) s.addEventListener("input", update);
    });

    update();
  }


  function init() {
    setupNav();
    setupTechChips();
    setupQuizzes();
    setupChain();
    setupSingle();
    setupDcg();
    setupDag();
    setupLofic();
    setupLbmf();
    setupFusion();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
