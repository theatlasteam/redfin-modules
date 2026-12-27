/*
 * Aurora — live wallpaper studio.
 *
 * A touchable aurora sky rendered on canvas. Settings are preview-only
 * until "Set as home wallpaper" saves them to the shared same-origin
 * key "redfin.aurora.v1"; the shell extension (../../shell.js) picks
 * the change up through the `storage` event and a best-effort
 * postMessage to the shell window. Works fully offline and standalone
 * (theme tokens are optional enhancements, like the Focus module).
 */
(function () {
  "use strict";

  var STORAGE_KEY = "redfin.aurora.v1";

  /* Keep these rgb triplets in sync with ../../shell.js. */
  var PALETTES = {
    aurora:      { label: "Aurora",      skyTop: "#03081C", skyBottom: "#02030A", c1: [0, 255, 163],   c2: [0, 207, 255],   c3: [123, 97, 255] },
    ember:       { label: "Ember",       skyTop: "#2A0E1E", skyBottom: "#12040E", c1: [255, 176, 58],  c2: [255, 94, 58],   c3: [225, 29, 72] },
    abyss:       { label: "Abyss",       skyTop: "#04122E", skyBottom: "#02040C", c1: [55, 224, 255],  c2: [47, 107, 216],  c3: [99, 102, 255] },
    sakura:      { label: "Sakura",      skyTop: "#241026", skyBottom: "#0D0518", c1: [255, 209, 232], c2: [255, 143, 181], c3: [182, 140, 255] },
    ultraviolet: { label: "Ultraviolet", skyTop: "#160826", skyBottom: "#07030F", c1: [190, 120, 255], c2: [123, 97, 255],  c3: [255, 92, 205] }
  };
  var ORDER = ["aurora", "ember", "abyss", "sakura", "ultraviolet"];

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $("sky");
  var ctx = canvas.getContext("2d");
  var swatchesEl = $("swatches");
  var paletteNameEl = $("paletteName");
  var previewLabelEl = $("previewLabel");
  var appliedNameEl = $("appliedName");
  var appliedDotEl = $("appliedDot");
  var speedEl = $("speed");
  var glowEl = $("glow");
  var speedValEl = $("speedVal");
  var glowValEl = $("glowVal");
  var starsSwitchEl = $("starsSwitch");
  var motionSwitchEl = $("motionSwitch");
  var motionBtnEl = $("motionBtn");
  var applyBtnEl = $("apply");
  var toastEl = $("toast");
  var stirHintEl = $("stirHint");

  var ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1.4"/><rect x="14" y="4" width="4" height="16" rx="1.4"/></svg>';
  var ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4c0 .9 1 1.5 1.8 1L20 13c.8-.5.8-1.6 0-2L9.8 3.9C9 3.4 8 4 8 4.8z"/></svg>';

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function rgb(c, a) { return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")"; }
  function cssRgb(c) { return "rgb(" + c[0] + "," + c[1] + "," + c[2] + ")"; }

  /* Deterministic PRNG so the star field is stable between visits. */
  function mulberry32(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function reducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (_) {
      return false;
    }
  }

  var DEFAULTS = { palette: "aurora", speed: 1, intensity: 0.6, stars: true, motion: !reducedMotion() };

  function sanitize(raw) {
    var s = {
      palette: DEFAULTS.palette, speed: DEFAULTS.speed,
      intensity: DEFAULTS.intensity, stars: DEFAULTS.stars, motion: DEFAULTS.motion
    };
    if (!raw || typeof raw !== "object") return s;
    if (raw.palette in PALETTES) s.palette = raw.palette;
    var speed = Number(raw.speed);
    if (Number.isFinite(speed)) s.speed = clamp(speed, 0, 2);
    var glow = Number(raw.intensity);
    if (Number.isFinite(glow)) s.intensity = clamp(glow, 0, 1);
    s.stars = raw.stars !== false;
    s.motion = raw.motion !== false;
    return s;
  }

  function loadSettings() {
    try {
      var raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      return sanitize(raw);
    } catch (_) {
      return sanitize(null);
    }
  }

  function core(s) {
    return { palette: s.palette, speed: s.speed, intensity: s.intensity, stars: s.stars, motion: s.motion };
  }
  function sameCore(a, b) { return JSON.stringify(core(a)) === JSON.stringify(core(b)); }

  var settings = loadSettings();   /* preview state */
  var applied = loadSettings();    /* what's on the home screen */

  /* ---- toast ---- */
  var toastTimer = 0;
  function toast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 2300);
  }

  /* ---- star field ---- */
  var rand = mulberry32(20261227);
  var stars = [];
  for (var i = 0; i < 120; i++) {
    stars.push({
      x: rand(), y: rand() * rand() * 0.8,
      r: 0.5 + rand() * 1.3, ph: rand() * Math.PI * 2,
      sp: 0.4 + rand() * 1.3, big: rand() > 0.93
    });
  }

  /* ---- canvas sizing ---- */
  var W = 0, H = 0;
  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    var dpr = clamp(window.devicePixelRatio || 1, 1, 1.5);
    W = Math.round(rect.width);
    H = Math.round(rect.height);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawFrame(performance.now() / 1000);
  }

  /* ---- stirring: pointer drags throw ripples through the curtains ---- */
  var waves = [];
  var stirring = false;
  var lastX = 0;

  function addWave(x, power) {
    waves.push({ x: x, born: performance.now() / 1000, amp: clamp(Math.abs(power), 6, 30) });
    if (waves.length > 7) waves.shift();
    stirHintEl.classList.add("gone");
    if (!settings.motion) drawFrame(performance.now() / 1000);
  }

  function waveOffset(x, now) {
    var sum = 0;
    for (var i = waves.length - 1; i >= 0; i--) {
      var w = waves[i];
      var age = now - w.born;
      if (age > 2.4) { waves.splice(i, 1); continue; }
      sum += Math.sin((x - w.x) * 0.02 - age * 7) * w.amp *
        Math.exp(-Math.abs(x - w.x) / 95) * Math.exp(-age * 1.5);
    }
    return sum;
  }

  function pointerPos(event) {
    var rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  canvas.addEventListener("pointerdown", function (event) {
    stirring = true;
    lastX = pointerPos(event).x;
    try { canvas.setPointerCapture(event.pointerId); } catch (_) {}
    addWave(lastX, 10);
  });
  canvas.addEventListener("pointermove", function (event) {
    if (!stirring) return;
    var p = pointerPos(event);
    var dx = p.x - lastX;
    if (Math.abs(dx) > 14) {
      addWave(p.x, dx * 0.55);
      lastX = p.x;
    }
  });
  function endStir() { stirring = false; }
  canvas.addEventListener("pointerup", endStir);
  canvas.addEventListener("pointercancel", endStir);
  canvas.addEventListener("keydown", function (event) {
    var mid = W / 2;
    if (event.key === "ArrowLeft") { addWave(mid - 40, 16); event.preventDefault(); }
    else if (event.key === "ArrowRight") { addWave(mid + 40, 16); event.preventDefault(); }
  });

  /* ---- meteors ---- */
  var meteor = null;
  var nextMeteorAt = 3 + Math.random() * 5;

  function spawnMeteor(now) {
    var fromRight = Math.random() > 0.5;
    meteor = {
      x: fromRight ? W * (0.55 + Math.random() * 0.4) : W * Math.random() * 0.35,
      y: H * (0.05 + Math.random() * 0.22),
      vx: (fromRight ? -1 : 1) * (W * 0.55),
      vy: H * 0.34,
      born: now, life: 0.9
    };
  }

  /* ---- renderer ---- */
  function drawFrame(now) {
    if (!W || !H) return;
    var p = PALETTES[settings.palette] || PALETTES.aurora;
    var glow = 0.3 + settings.intensity * 0.85;

    /* sky */
    var sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, p.skyTop);
    sky.addColorStop(1, p.skyBottom);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);

    /* horizon bloom */
    var bloom = ctx.createRadialGradient(W * 0.5, H * 1.12, 10, W * 0.5, H * 1.12, W * 0.95);
    bloom.addColorStop(0, rgb(p.c3, 0.2 * glow));
    bloom.addColorStop(1, rgb(p.c3, 0));
    ctx.fillStyle = bloom;
    ctx.fillRect(0, 0, W, H);

    /* stars */
    if (settings.stars) {
      for (var s = 0; s < stars.length; s++) {
        var st = stars[s];
        var tw = 0.35 + 0.65 * Math.abs(Math.sin(now * st.sp + st.ph));
        ctx.fillStyle = "rgba(255,255,255," + (0.75 * tw).toFixed(3) + ")";
        ctx.beginPath();
        ctx.arc(st.x * W, st.y * H, st.r, 0, Math.PI * 2);
        ctx.fill();
        if (st.big) {
          ctx.strokeStyle = "rgba(255,255,255," + (0.3 * tw).toFixed(3) + ")";
          ctx.lineWidth = 1;
          var sx = st.x * W, sy = st.y * H, len = st.r * 4 * tw;
          ctx.beginPath();
          ctx.moveTo(sx - len, sy); ctx.lineTo(sx + len, sy);
          ctx.moveTo(sx, sy - len); ctx.lineTo(sx, sy + len);
          ctx.stroke();
        }
      }
    }

    /* aurora curtains */
    var cols = [p.c1, p.c2, p.c3];
    ctx.globalCompositeOperation = "lighter";
    for (var L = 0; L < 3; L++) {
      var baseY = H * (0.2 + L * 0.115);
      var speed = (0.32 + L * 0.13) * (0.35 + L * 0.18);
      var phase = L * 1.9;
      var points = [];
      for (var x = 0; x <= W; x += 6) {
        var y = baseY +
          Math.sin(x * 0.0055 + animT * speed + phase) * H * 0.052 +
          Math.sin(x * 0.013 - animT * speed * 0.7 + phase * 2) * H * 0.024 +
          waveOffset(x, now);
        points.push([x, y]);
      }
      var grad = ctx.createLinearGradient(0, baseY - H * 0.1, 0, H);
      grad.addColorStop(0, rgb(cols[L], 0.3 * glow));
      grad.addColorStop(0.45, rgb(cols[L], 0.13 * glow));
      grad.addColorStop(1, rgb(cols[L], 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (var q = 1; q < points.length; q++) ctx.lineTo(points[q][0], points[q][1]);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fill();

      /* bright leading edge */
      ctx.strokeStyle = rgb(cols[L], 0.34 * glow);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(points[0][0], points[0][1]);
      for (var r = 1; r < points.length; r++) ctx.lineTo(points[r][0], points[r][1]);
      ctx.stroke();
    }

    /* meteor */
    if (settings.motion && settings.stars) {
      if (!meteor && now > nextMeteorAt) spawnMeteor(now);
      if (meteor) {
        var age = now - meteor.born;
        if (age > meteor.life) {
          meteor = null;
          nextMeteorAt = now + 5 + Math.random() * 8;
        } else {
          var mx = meteor.x + meteor.vx * age;
          var my = meteor.y + meteor.vy * age;
          var fade = 1 - age / meteor.life;
          var tx = mx - meteor.vx * 0.16;
          var ty = my - meteor.vy * 0.16;
          var trail = ctx.createLinearGradient(tx, ty, mx, my);
          trail.addColorStop(0, "rgba(255,255,255,0)");
          trail.addColorStop(1, "rgba(255,255,255," + (0.85 * fade).toFixed(3) + ")");
          ctx.strokeStyle = trail;
          ctx.lineWidth = 1.8;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(tx, ty);
          ctx.lineTo(mx, my);
          ctx.stroke();
          ctx.fillStyle = "rgba(255,255,255," + fade.toFixed(3) + ")";
          ctx.beginPath();
          ctx.arc(mx, my, 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
    ctx.globalCompositeOperation = "source-over";
  }

  /* ---- animation loop ---- */
  var animT = 0;
  var lastTs = 0;
  function loop(ts) {
    requestAnimationFrame(loop);
    var now = ts / 1000;
    if (lastTs) {
      var dt = Math.min(0.1, now - lastTs);
      if (settings.motion && !document.hidden) animT += dt * settings.speed;
    }
    lastTs = now;
    if (document.hidden) return;
    if (settings.motion) drawFrame(now);
  }

  /* ---- controls ---- */
  function formatSpeed(v) {
    var s = (Math.round(v * 100) / 100).toString();
    return s + "×";
  }

  var swatchBtns = {};
  ORDER.forEach(function (key) {
    var p = PALETTES[key];
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "swatch-btn";
    btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", p.label + " palette");
    btn.innerHTML = '<i style="background:linear-gradient(135deg,' + cssRgb(p.c1) + "," + cssRgb(p.c2) + " 55%," + cssRgb(p.c3) + ')"></i><span>' + p.label + "</span>";
    btn.addEventListener("click", function () {
      settings.palette = key;
      syncUI();
      drawFrame(performance.now() / 1000);
    });
    swatchBtns[key] = btn;
    swatchesEl.appendChild(btn);
  });

  function setSwitch(el, on) {
    el.setAttribute("aria-checked", on ? "true" : "false");
  }

  function syncMotionButton() {
    motionBtnEl.innerHTML = settings.motion ? ICON_PAUSE : ICON_PLAY;
    var label = settings.motion ? "Pause animation" : "Play animation";
    motionBtnEl.setAttribute("aria-label", label);
    motionBtnEl.title = label;
  }

  function syncUI() {
    ORDER.forEach(function (key) {
      var on = settings.palette === key;
      swatchBtns[key].classList.toggle("on", on);
      swatchBtns[key].setAttribute("aria-pressed", on ? "true" : "false");
    });
    paletteNameEl.textContent = PALETTES[settings.palette].label;
    previewLabelEl.textContent = PALETTES[settings.palette].label + (settings.motion ? "" : " · Frozen");
    speedEl.value = String(settings.speed);
    glowEl.value = String(Math.round(settings.intensity * 100));
    speedValEl.textContent = formatSpeed(settings.speed);
    glowValEl.textContent = Math.round(settings.intensity * 100) + "%";
    setSwitch(starsSwitchEl, settings.stars);
    setSwitch(motionSwitchEl, settings.motion);
    syncMotionButton();
    syncApplyState();
  }

  function syncApplyState() {
    var clean = sameCore(settings, applied);
    applyBtnEl.classList.toggle("clean", clean);
    applyBtnEl.textContent = clean ? "On your home screen ✓" : "Set as home wallpaper";
    appliedNameEl.textContent = PALETTES[applied.palette].label;
    appliedDotEl.style.background = clean ? "#2ee6a8" : "#ffb03a";
    appliedDotEl.style.boxShadow = clean ? "0 0 10px rgba(46,230,168,.8)" : "0 0 10px rgba(255,176,58,.8)";
  }

  speedEl.addEventListener("input", function () {
    settings.speed = clamp(parseFloat(speedEl.value) || 0, 0, 2);
    speedValEl.textContent = formatSpeed(settings.speed);
    if (!settings.motion) drawFrame(performance.now() / 1000);
    syncApplyState();
  });
  glowEl.addEventListener("input", function () {
    settings.intensity = clamp((parseFloat(glowEl.value) || 0) / 100, 0, 1);
    glowValEl.textContent = Math.round(settings.intensity * 100) + "%";
    syncApplyState();
  });
  starsSwitchEl.addEventListener("click", function () {
    settings.stars = !settings.stars;
    setSwitch(starsSwitchEl, settings.stars);
    drawFrame(performance.now() / 1000);
    syncApplyState();
  });
  function toggleMotion() {
    settings.motion = !settings.motion;
    setSwitch(motionSwitchEl, settings.motion);
    syncMotionButton();
    syncUI();
    if (!settings.motion) drawFrame(performance.now() / 1000);
  }
  motionSwitchEl.addEventListener("click", toggleMotion);
  motionBtnEl.addEventListener("click", toggleMotion);

  applyBtnEl.addEventListener("click", function () {
    applied = core(settings);
    var saved = core(settings);
    saved.v = 1;
    saved.updatedAt = Date.now();
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(saved)); } catch (_) {}
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: "redfin:aurora", palette: saved.palette }, location.origin);
      }
    } catch (_) {}
    try {
      if (window.redfin && window.redfin.power && typeof window.redfin.power.vibrate === "function") {
        window.redfin.power.vibrate(35);
      } else if (navigator.vibrate) {
        navigator.vibrate(35);
      }
    } catch (_) {}
    syncApplyState();
    toast("Wallpaper applied — check your home screen");
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden) drawFrame(performance.now() / 1000);
  });
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(function () { resize(); }).observe(canvas);
  }
  window.addEventListener("resize", resize);

  syncUI();
  resize();
  requestAnimationFrame(loop);
})();
