/* CCD / CMOS interactive lesson logic */
(function () {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const state = {
    light: 42,
    selectedPixel: 0,
    solved: new Set(),
    toastTimer: null
  };

  function showToast(message) {
    const toast = $("#toast");
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => toast.classList.remove("show"), 1800);
  }

  function updateProgress() {
    const solved = state.solved.size;
    const percent = Math.round((solved / 4) * 100);
    const label = $("#progress-label");
    const bar = $("#progress-bar");
    const mastery = $("#mastery-score");
    if (label) label.textContent = `${solved} / 4 关`;
    if (bar) bar.style.width = `${percent}%`;
    if (mastery) mastery.textContent = `${percent}%`;
  }

  function setupDepth() {
    $$(".depth-btn").forEach((button) => {
      button.addEventListener("click", () => {
        const physical = button.dataset.depth === "physical";
        document.body.classList.toggle("physical-mode", physical);
        $$(".depth-btn").forEach((item) => {
          const active = item === button;
          item.classList.toggle("active", active);
          item.setAttribute("aria-pressed", String(active));
        });
      });
    });
  }

  function setupJourney() {
    const toggle = $("#journey-toggle");
    const pipeline = $("#journey-pipeline");
    if (!toggle || !pipeline) return;
    toggle.addEventListener("click", () => {
      const collapsed = pipeline.classList.toggle("collapsed");
      toggle.setAttribute("aria-expanded", String(!collapsed));
      toggle.textContent = collapsed ? "展开全链路" : "收起全链路";
    });
    $$(".pipe-step").forEach((step) => {
      step.addEventListener("click", () => {
        const target = document.getElementById(step.dataset.target);
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  function setupNav() {
    const links = $$(".topnav a");
    const sections = links
      .map((link) => document.querySelector(link.getAttribute("href")))
      .filter(Boolean);
    if (!("IntersectionObserver" in window)) return;
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        links.forEach((link) => {
          link.classList.toggle("active", link.getAttribute("href") === `#${entry.target.id}`);
        });
      });
    }, { rootMargin: "-35% 0px -55% 0px" });
    sections.forEach((section) => observer.observe(section));
  }

  function chargeForPixel(index) {
    const variations = [1.0, 0.86, 1.12, 0.94, 0.78, 1.05, 0.9, 1.16, 0.84, 1.08, 0.96, 0.73, 1.13, 0.88, 1.02, 0.91];
    return Math.max(0, Math.min(100, Math.round(state.light * variations[index])));
  }

  function renderCollect() {
    const grid = $("#collect-grid");
    if (!grid) return;
    grid.innerHTML = "";
    for (let i = 0; i < 16; i += 1) {
      const charge = chargeForPixel(i);
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = `pixel-cell${i === state.selectedPixel ? " selected" : ""}`;
      cell.dataset.index = String(i);
      cell.style.setProperty("--level", `${charge}%`);
      cell.setAttribute("aria-label", `像素 ${i + 1}，${charge} 个光电子`);
      cell.innerHTML = `
        <small>P${String(i + 1).padStart(2, "0")}</small>
        <div class="well-inner">
          <div class="well-water" style="height:${charge}%"><span>${charge}</span></div>
        </div>
        <i class="well-base"></i>
      `;
      cell.addEventListener("click", () => {
        state.selectedPixel = i;
        renderCollect();
      });
      grid.appendChild(cell);
    }
    const charge = chargeForPixel(state.selectedPixel);
    const chargeValue = $("#charge-value");
    const chargePercent = $("#charge-percent");
    const chargeFill = $("#charge-bar-fill");
    const flux = $("#flux-readout");
    if (chargeValue) chargeValue.textContent = String(charge);
    if (chargePercent) chargePercent.textContent = `${charge}%`;
    if (chargeFill) chargeFill.style.width = `${charge}%`;
    if (flux) flux.textContent = `光照强度 ${state.light}`;
  }

  function setupCollect() {
    const slider = $("#light-slider");
    if (slider) {
      slider.addEventListener("input", () => {
        state.light = Number(slider.value);
        const label = $("#light-value");
        if (label) label.textContent = `${state.light}%`;
        renderCollect();
      });
    }
    const reset = $("#rain-reset");
    if (reset) {
      reset.addEventListener("click", () => {
        state.light = 42;
        state.selectedPixel = 0;
        if (slider) slider.value = "42";
        const label = $("#light-value");
        if (label) label.textContent = "42%";
        renderCollect();
        showToast("已重置收集实验");
      });
    }
    renderCollect();
  }

  function setupCCD() {
    const slider = $("#ccd-time");
    const readout = $("#clock-readout");
    if (!slider) return;
    const clockCells = $$(".clock-diagram .wave i");
    const wells = $$(".well");
    const waters = $$(".well .water");

    const render = () => {
      const progress = Number(slider.value) / 100;
      const position = progress * 3.15;
      const activeWell = Math.min(3, Math.round(position));
      const phaseIndex = Math.min(2, Math.floor(progress * 3));
      if (readout) {
        readout.textContent = progress >= 0.985
          ? "到达输出：开始读出"
          : `阶段 ${phaseIndex + 1} / 3 · 电荷向右移动`;
      }

      clockCells.forEach((cell, index) => {
        cell.classList.toggle("on", index === phaseIndex);
      });

      wells.forEach((well, index) => {
        well.classList.toggle("deeper", index === activeWell);
      });

      waters.forEach((water, index) => {
        const base = 46;
        const within = Math.max(0, 1 - Math.min(1, Math.abs(position - index) * 1.25));
        const active = activeWell === index;
        const height = active ? 34 + within * 14 : 23 + within * 8;
        water.style.transform = "none";
        water.style.right = "8px";
        water.style.left = "8px";
        water.style.opacity = String(0.3 + within * 0.7);
        water.style.height = `${height}px`;
      });
    };

    slider.addEventListener("input", render);
    render();
  }

  function setupReadout() {
    const electrons = $("#electron-slider");
    const gain = $("#gain-slider");
    const send = $("#send-packet");
    if (!electrons || !gain) return;

    const nodeValues = {
      q: $("#chain-q"),
      v: $("#chain-v"),
      amp: $("#chain-amp"),
      dn: $("#chain-dn"),
      vMeter: $("#meter-v"),
      dnMeter: $("#meter-dn"),
      fill: $("#dn-fill")
    };

    const render = () => {
      const q = Number(electrons.value);
      const g = Number(gain.value);
      const voltage = (q * 0.00012).toFixed(3);
      const dn = Math.round(q * 0.00012 * g * 1023);
      const clamped = Math.max(0, Math.min(1023, dn));
      const qLabel = $("#electron-label");
      const gainLabel = $("#gain-label");
      if (qLabel) qLabel.textContent = `${q.toLocaleString("en-US")} e⁻`;
      if (gainLabel) gainLabel.textContent = `× ${g.toFixed(1)}`;
      if (nodeValues.q) nodeValues.q.textContent = `${q.toLocaleString("en-US")} e⁻`;
      if (nodeValues.v) nodeValues.v.textContent = `${voltage} V`;
      if (nodeValues.amp) nodeValues.amp.textContent = `×${g.toFixed(1)}`;
      if (nodeValues.dn) nodeValues.dn.textContent = String(clamped);
      if (nodeValues.vMeter) nodeValues.vMeter.textContent = `${voltage} V`;
      if (nodeValues.dnMeter) nodeValues.dnMeter.textContent = `${clamped} / 1023`;
      if (nodeValues.fill) nodeValues.fill.style.width = `${(clamped / 1023) * 100}%`;
    };

    const stepChain = () => {
      const nodes = $$(".chain-node");
      const activeIndex = Math.max(0, nodes.findIndex((node) => node.classList.contains("active")));
      nodes.forEach((node) => node.classList.remove("active"));
      nodes[(activeIndex + 1) % nodes.length].classList.add("active");
      render();
    };

    electrons.addEventListener("input", render);
    gain.addEventListener("input", render);
    if (send) {
      send.addEventListener("click", () => {
        stepChain();
        showToast("电荷包完成一次 Q → V → 数字 的读出");
      });
    }
    render();
  }

  function setupCheckpoints() {
    $$(".choices").forEach((group) => {
      const question = group.dataset.question;
      const feedback = group.parentElement.querySelector(".feedback");
      group.querySelectorAll("button").forEach((button) => {
        button.addEventListener("click", () => {
          const correct = button.dataset.correct === "true";
          group.querySelectorAll("button").forEach((item) => {
            item.classList.remove("selected", "correct", "wrong");
          });
          button.classList.add(correct ? "correct" : "wrong", "selected");
          if (feedback) {
            feedback.className = `feedback ${correct ? "ok" : "no"}`;
            feedback.textContent = correct
              ? "答对了：你已经抓住这条因果链的关键。"
              : "再想一想：先判断这个物理量发生在“收集、转移、读出”的哪一步。";
          }
          if (correct) {
            state.solved.add(question);
            updateProgress();
          }
        });
      });
    });
    updateProgress();
  }

  function setupMisc() {
    const links = $$(".topnav a");
    links.forEach((link) => {
      link.addEventListener("click", () => {
        const target = document.querySelector(link.getAttribute("href"));
        if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    setupDepth();
    setupJourney();
    setupNav();
    setupCollect();
    setupCCD();
    setupReadout();
    setupCheckpoints();
    setupMisc();
  });
})();
