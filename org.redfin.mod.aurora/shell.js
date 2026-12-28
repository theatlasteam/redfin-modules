/*
 * Aurora Live Wallpaper — shell extension.
 *
 * Injects an animated aurora sky layer into the shell wallpaper (#wall on
 * the stock shell, falling back to #device). Settings live in the shared
 * same-origin storage key "redfin.aurora.v1" written by the Aurora
 * companion app, so palette / drift / glow changes apply live via the
 * `storage` event (all packaged Redfin apps share one origin).
 *
 * Everything is feature-detected, following the battery/navbuttons
 * modules: window.RedfinShell is used when the store shell provides it,
 * otherwise the stock shell DOM (#device.app-active, #lock) is observed.
 * The animation pauses while an app or the lock screen covers the
 * wallpaper, while the document is hidden, on low battery, in the
 * shell's Reduce-effects ("fast") profile, and for reduced-motion users
 * — a live wallpaper must never fight the CPU-saver modes it runs under.
 */
(function () {
  "use strict";
  if (window.__redfinAurora) return;

  var device = document.getElementById("device");
  if (!device) return;
  window.__redfinAurora = true;

  var SETTINGS_KEY = "redfin.aurora.v1";
  var CFG_KEY = "redfin.cfg";

  /* Keep these rgb triplets in sync with apps/aurora/app.js. */
  var PALETTES = {
    aurora:      { skyTop: "#03081C", skyBottom: "#02030A", c1: [0, 255, 163],   c2: [0, 207, 255],   c3: [123, 97, 255] },
    ember:       { skyTop: "#2A0E1E", skyBottom: "#12040E", c1: [255, 176, 58],  c2: [255, 94, 58],   c3: [225, 29, 72] },
    abyss:       { skyTop: "#04122E", skyBottom: "#02040C", c1: [55, 224, 255],  c2: [47, 107, 216],  c3: [99, 102, 255] },
    sakura:      { skyTop: "#241026", skyBottom: "#0D0518", c1: [255, 209, 232], c2: [255, 143, 181], c3: [182, 140, 255] },
    ultraviolet: { skyTop: "#160826", skyBottom: "#07030F", c1: [190, 120, 255], c2: [123, 97, 255],  c3: [255, 92, 205] }
  };

  function rgba(c, a) {
    return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + a + ")";
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function defaults() {
    return { palette: "aurora", speed: 1, intensity: 0.6, stars: true, motion: true };
  }

  function loadSettings() {
    var s = defaults();
    try {
      var raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      if (!raw || typeof raw !== "object") return s;
      if (raw.palette in PALETTES) s.palette = raw.palette;
      var speed = Number(raw.speed);
      if (Number.isFinite(speed)) s.speed = clamp(speed, 0, 2);
      var glow = Number(raw.intensity);
      if (Number.isFinite(glow)) s.intensity = clamp(glow, 0, 1);
      s.stars = raw.stars !== false;
      s.motion = raw.motion !== false;
      return s;
    } catch (_) {
      return s;
    }
  }

  /* The shell's own animation-speed preference (Settings -> Appearance). */
  function shellSpeed() {
    try {
      var cfg = JSON.parse(localStorage.getItem(CFG_KEY) || "{}");
      var v = Number(cfg.speed);
      return Number.isFinite(v) && v > 0 ? clamp(v, 0.1, 2) : 1;
    } catch (_) {
      return 1;
    }
  }

  var settings = loadSettings();
  var lastPalette = settings.palette;

  var wall = document.getElementById("wall");
  var layer = document.createElement("div");
  layer.id = "redfin-aurora";
  layer.setAttribute("aria-hidden", "true");
  (wall || device).appendChild(layer);
  document.documentElement.classList.add("redfin-aurora-on");

  var disposed = false;
  var swapTimer = 0;
  var batteryTimer = 0;
  var reasons = { hidden: !!document.hidden, app: false, locked: false, fast: false, reduced: false, lowbat: false };
  var unsubscribes = [];

  function applySettings() {
    if (disposed) return;
    var p = PALETTES[settings.palette] || PALETTES.aurora;
    var glow = settings.intensity;
    layer.style.setProperty("--aurora-sky1", p.skyTop);
    layer.style.setProperty("--aurora-sky2", p.skyBottom);
    layer.style.setProperty("--aurora-c1", rgba(p.c1, 0.16 + glow * 0.5));
    layer.style.setProperty("--aurora-c2", rgba(p.c2, 0.14 + glow * 0.46));
    layer.style.setProperty("--aurora-c3", rgba(p.c3, 0.12 + glow * 0.42));
    layer.style.setProperty("--aurora-curtain", rgba(p.c2, 0.1 + glow * 0.34));
    var effective = Math.max(0.05, settings.speed * shellSpeed());
    var dur = clamp(26 / effective, 8, 120);
    layer.style.setProperty("--aurora-dur", dur + "s");
    layer.style.setProperty("--aurora-sway-dur", clamp(dur * 0.7, 6, 90) + "s");
    layer.classList.toggle("redfin-aurora-no-stars", !settings.stars);
    layer.classList.toggle("redfin-aurora-static", !settings.motion);
    if (settings.palette !== lastPalette) {
      lastPalette = settings.palette;
      layer.classList.add("redfin-aurora-swapping");
      clearTimeout(swapTimer);
      swapTimer = setTimeout(function () { layer.classList.remove("redfin-aurora-swapping"); }, 240);
    }
  }

  function refreshPause() {
    if (disposed) return;
    var paused = reasons.hidden || reasons.app || reasons.locked ||
      reasons.fast || reasons.reduced || reasons.lowbat;
    layer.classList.toggle("redfin-aurora-paused", paused);
    layer.classList.toggle("redfin-aurora-dim", reasons.lowbat && !paused);
  }

  function readDomState() {
    /* Stock shell: .app-active on #device while a window is open,
       #lock carries an inline display style once unlocked. */
    if (!window.RedfinShell) {
      reasons.app = device.classList.contains("app-active");
      var lock = document.getElementById("lock");
      reasons.locked = !lock || lock.style.display !== "none";
    }
    reasons.fast = document.documentElement.classList.contains("fast");
    refreshPause();
  }

  function wonder(state) {
    /* window.RedfinShell state push (store shell contract). */
    if (!state) return;
    if (state.state) state = state.state;
    reasons.app = !!state.appOpen;
    reasons.locked = !!state.locked;
    refreshPause();
  }

  var motionQuery = null;
  try {
    motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    reasons.reduced = !!motionQuery.matches;
  } catch (_) {}

  function onMotionChange(event) {
    reasons.reduced = !!(event && event.matches);
    refreshPause();
  }

  /* --- battery awareness (defensive, mirrors the battery module) --- */
  var power = null;
  try { power = window.redfin && window.redfin.power; } catch (_) {}
  function paintBattery(payload) {
    if (disposed) return;
    var info = (payload && payload.info) || payload;
    var level = info && info.level !== null && info.level !== undefined ? Number(info.level) : NaN;
    if (!Number.isFinite(level)) { reasons.lowbat = false; refreshPause(); return; }
    reasons.lowbat = level <= 20 && !(info && info.charging);
    refreshPause();
  }
  function pollBattery() {
    if (disposed || !power || typeof power.getBattery !== "function" || document.hidden) return;
    try {
      var pending = power.getBattery();
      if (pending && typeof pending.then === "function") pending.then(paintBattery).catch(function () {});
    } catch (_) {}
  }

  /* --- DOM observation fallback for the stock shell --- */
  var observer = null;
  try {
    if (typeof MutationObserver === "function") {
      observer = new MutationObserver(readDomState);
      observer.observe(device, { attributes: true, attributeFilter: ["class"] });
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      var lockEl = document.getElementById("lock");
      if (lockEl) observer.observe(lockEl, { attributes: true, attributeFilter: ["style"] });
    }
  } catch (_) {}
  addEventListener("resize", readDomState);

  /* --- store-shell API when present --- */
  try {
    if (window.RedfinShell && typeof window.RedfinShell.on === "function") {
      ["state", "app-open", "app-close"].forEach(function (name) {
        try {
          var off = window.RedfinShell.on(name, wonder);
          if (typeof off === "function") unsubscribes.push(off);
        } catch (_) {}
      });
      if (typeof window.RedfinShell.getState === "function") wonder(window.RedfinShell.getState());
    }
  } catch (_) {}

  function onVisibility() {
    reasons.hidden = !!document.hidden;
    refreshPause();
    if (!document.hidden) pollBattery();
  }
  function onStorage(event) {
    if (event.key === SETTINGS_KEY) {
      settings = loadSettings();
      applySettings();
    } else if (event.key === CFG_KEY) {
      applySettings();
      readDomState();
    }
  }
  function onMessage(event) {
    /* The companion app posts this right after saving so the shell can
       react even in webviews where storage events are throttled. */
    if (event.origin !== location.origin) return;
    if (event.data && event.data.type === "redfin:aurora") {
      settings = loadSettings();
      applySettings();
    }
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    clearInterval(batteryTimer);
    clearTimeout(swapTimer);
    removeEventListener("visibilitychange", onVisibility);
    removeEventListener("storage", onStorage);
    removeEventListener("message", onMessage);
    removeEventListener("resize", readDomState);
    removeEventListener("redfin:shell-extensions-unload", cleanup);
    if (motionQuery && typeof motionQuery.removeEventListener === "function") {
      try { motionQuery.removeEventListener("change", onMotionChange); } catch (_) {}
    }
    if (observer) { try { observer.disconnect(); } catch (_) {} }
    unsubscribes.forEach(function (off) { try { off(); } catch (_) {} });
    if (batteryOff) { try { batteryOff(); } catch (_) {} }
    layer.remove();
    document.documentElement.classList.remove("redfin-aurora-on");
    delete window.__redfinAurora;
  }
  var batteryOff = null;

  try {
    if (power && typeof power.on === "function") {
      var off = power.on("battery_changed", paintBattery);
      if (typeof off === "function") batteryOff = off;
    }
  } catch (_) {}

  if (motionQuery && typeof motionQuery.addEventListener === "function") {
    try { motionQuery.addEventListener("change", onMotionChange); } catch (_) {}
  }
  addEventListener("visibilitychange", onVisibility);
  addEventListener("storage", onStorage);
  addEventListener("message", onMessage);
  addEventListener("redfin:shell-extensions-unload", cleanup);

  applySettings();
  readDomState();
  pollBattery();
  batteryTimer = setInterval(pollBattery, 30000);
})();
