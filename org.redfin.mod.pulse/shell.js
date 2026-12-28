/*
 * Pulse — a Dynamic-Island-style activity pill for the Redfin shell,
 * designed for notch-less hardware (no fake camera cutout: the pill
 * floats in the empty centre of the status bar, between the clock and
 * the status icons).
 *
 * Idle it is a slim capsule. It stretches open for events — charging
 * (with a fill ring), low battery, Wi-Fi changes, torch and Do Not
 * Disturb (observed from the stock shell's own #stFlags indicators) —
 * then settles back. While charging it stays as a compact percentage
 * readout; tapping it expands a detail line (voltage, temperature,
 * technology, network name). Settings live in the shared same-origin
 * key "redfin.pulse.v1" so a future companion app can write them.
 *
 * Everything is feature-detected, following the battery/navbuttons/
 * aurora modules: window.RedfinShell state when the store shell
 * provides it, otherwise the stock shell DOM. Battery/Wi-Fi events are
 * subscribed on both the bare topic ("battery_changed") and the
 * namespaced one ("power.battery_changed") with envelope-tolerant
 * payload unwrapping, because the real gonk services emit service-less
 * topics that the generated SDK's namespaced subscription misses
 * (polling at 15s is the further safety net). The font comes from the
 * shell itself (var(--font), Medeo Sans), so no UI kit is needed.
 * Transitions are disabled under the stock Reduce-effects ("fast")
 * profile and for reduced-motion users.
 */
(function () {
  "use strict";
  if (window.__redfinPulse) return;

  var device = document.getElementById("device");
  if (!device) return;
  window.__redfinPulse = true;

  var SETTINGS_KEY = "redfin.pulse.v1";
  var LOW_BATTERY = 20;
  var RING_C = 56.55; /* circumference for r=9 */

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function defaults() {
    return {
      enabled: true,
      idle: "capsule",
      bannerMs: 3200,
      events: { charging: true, low: true, wifi: true, torch: true, dnd: true }
    };
  }

  function loadSettings() {
    var s = defaults();
    try {
      var raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "null");
      if (!raw || typeof raw !== "object") return s;
      s.enabled = raw.enabled !== false;
      if (raw.idle === "dot" || raw.idle === "hidden") s.idle = raw.idle;
      var ms = Number(raw.bannerMs);
      if (Number.isFinite(ms)) s.bannerMs = clamp(ms, 1200, 9000);
      if (raw.events && typeof raw.events === "object") {
        ["charging", "low", "wifi", "torch", "dnd"].forEach(function (k) {
          if (k in raw.events) s.events[k] = raw.events[k] !== false;
        });
      }
      return s;
    } catch (_) {
      return s;
    }
  }

  var settings = loadSettings();

  var pill = document.createElement("div");
  pill.id = "redfin-pulse";
  pill.setAttribute("role", "button");
  pill.setAttribute("tabindex", "0");
  pill.setAttribute("aria-label", "Pulse");
  pill.innerHTML =
    '<span class="pulse-icon" aria-hidden="true"></span>' +
    '<span class="pulse-text"><span class="pulse-title"></span><span class="pulse-sub"></span></span>' +
    '<span class="pulse-sr" aria-live="polite"></span>';
  device.appendChild(pill);
  document.documentElement.classList.add("redfin-pulse-on");

  var iconEl = pill.querySelector(".pulse-icon");
  var titleEl = pill.querySelector(".pulse-title");
  var subEl = pill.querySelector(".pulse-sub");
  var srEl = pill.querySelector(".pulse-sr");

  var RING_SVG =
    '<svg viewBox="0 0 24 24" class="pulse-ring" aria-hidden="true">' +
    '<circle class="pulse-ring-track" cx="12" cy="12" r="9"></circle>' +
    '<circle class="pulse-ring-fill" cx="12" cy="12" r="9"></circle></svg>';

  var disposed = false;
  var bannerTimer = 0;
  var batteryTimer = 0;
  var wifiTimer = 0;
  var bannerActive = false;
  var detailOpen = false;
  var locked = false;
  var battery = { level: null, charging: false, voltageMv: null, tempC: null, technology: "", status: "" };
  var wifi = { ready: false, enabled: null, ssid: null };
  var flags = { torch: false, dnd: false, ready: false };
  var view = { icon: "", title: "", sub: "" };
  var unsubscribes = [];

  pill.dataset.idle = settings.idle;

  function detailLine() {
    var parts = [];
    if (battery.charging) parts.push("Charging");
    else if (battery.status) parts.push(battery.status);
    if (battery.voltageMv !== null && battery.voltageMv !== undefined && Number.isFinite(Number(battery.voltageMv))) {
      parts.push((Number(battery.voltageMv) / 1000).toFixed(2) + " V");
    }
    if (battery.tempC !== null && battery.tempC !== undefined && Number.isFinite(Number(battery.tempC))) {
      parts.push(Number(battery.tempC) + "°C");
    }
    if (battery.technology) parts.push(String(battery.technology));
    return parts.join(" · ");
  }

  function paint() {
    if (disposed) return;
    if (view.icon === "ring") {
      if (!iconEl.querySelector(".pulse-ring")) iconEl.innerHTML = RING_SVG;
      var fill = iconEl.querySelector(".pulse-ring-fill");
      if (fill) {
        var lvl = battery.level === null ? 0 : battery.level;
        fill.style.strokeDasharray = String(RING_C);
        fill.style.strokeDashoffset = String(RING_C * (1 - lvl / 100));
      }
    } else if (iconEl.textContent !== view.icon) {
      iconEl.textContent = view.icon;
    }
    titleEl.textContent = view.title;
    subEl.textContent = view.sub || "";
    var label = "Pulse" + (view.title ? ": " + view.title : "") + (view.sub ? ", " + view.sub : "");
    pill.setAttribute("aria-label", label);
    srEl.textContent = label;
  }

  function mode() {
    if (detailOpen) return "detail";
    if (bannerActive) return "banner";
    if (battery.charging && battery.level !== null && settings.events.charging) return "compact";
    return "idle";
  }

  function render() {
    if (disposed) return;
    var m = mode();
    pill.classList.toggle("is-idle", m === "idle");
    pill.classList.toggle("is-compact", m === "compact");
    pill.classList.toggle("is-banner", m === "banner");
    pill.classList.toggle("is-detail", m === "detail");
    var low = battery.level !== null && battery.level <= LOW_BATTERY && !battery.charging;
    pill.classList.toggle("tone-amber", low);
    pill.classList.toggle("tone-green", !!(battery.charging && battery.level !== null));
    var off = !settings.enabled || locked || !!document.hidden ||
      (m === "idle" && settings.idle === "hidden");
    pill.classList.toggle("is-off", off);
  }

  function showBanner(icon, title, sub) {
    if (disposed || detailOpen) return;
    view = { icon: icon, title: title, sub: sub || "" };
    bannerActive = true;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () {
      bannerActive = false;
      syncBatteryView();
      render();
    }, settings.bannerMs);
    paint();
    render();
  }

  function syncBatteryView() {
    if (battery.level !== null && (battery.charging || detailOpen)) {
      view = { icon: "ring", title: battery.level + "%", sub: detailLine() };
    }
    paint();
  }

  /* Event payloads arrive in several shapes depending on origin:
     gonk emits {info: {...}} service-less, the daemon mock emits the
     struct directly with a service field, and envelopes may nest under
     data/payload/result. Walk down until a plausible payload appears. */
  function unwrap(payload) {
    var cur = payload;
    var seen = [];
    for (var i = 0; i < 5 && cur && typeof cur === "object"; i++) {
      if (cur.level !== undefined || cur.enabled !== undefined ||
          cur.ssid !== undefined || cur.state !== undefined) return cur;
      if (seen.indexOf(cur) >= 0) break;
      seen.push(cur);
      var next = null;
      if (cur.info && typeof cur.info === "object") next = cur.info;
      else if (cur.data && typeof cur.data === "object") next = cur.data;
      else if (cur.payload && typeof cur.payload === "object") next = cur.payload;
      else if (cur.result && typeof cur.result === "object") next = cur.result;
      else if (cur.status && typeof cur.status === "object") next = cur.status;
      if (!next || next === cur) break;
      cur = next;
    }
    return cur && typeof cur === "object" ? cur : {};
  }

  /* Subscribe via the core client on both bare and namespaced topics
     (covers service-less gonk events and daemon-originated ones), with
     a fallback to the per-service wrapper. Duplicate deliveries are
     harmless: paintBattery/paintWifi only banner on transitions. */
  function subscribeAll(nsObj, shortService, eventName, handler) {
    var core = null;
    try { core = (window.redfin && window.redfin.core) || window.redfin || null; } catch (_) {}
    if (core && core !== nsObj && typeof core.on === "function") {
      [eventName, shortService + "." + eventName].forEach(function (topic) {
        try {
          var off = core.on(topic, handler);
          if (typeof off === "function") unsubscribes.push(off);
        } catch (_) {}
      });
      return;
    }
    if (nsObj && typeof nsObj.on === "function") {
      try {
        var off2 = nsObj.on(eventName, handler);
        if (typeof off2 === "function") unsubscribes.push(off2);
      } catch (_) {}
    }
  }

  /* --- battery (mirrors the battery module's defensive handling) --- */
  var power = null;
  try { power = window.redfin && window.redfin.power; } catch (_) {}

  function paintBattery(payload) {
    if (disposed) return;
    var info = unwrap(payload);
    var level = info.level !== null && info.level !== undefined ? Number(info.level) : NaN;
    if (!Number.isFinite(level)) return;
    var prevLevel = battery.level;
    var wasCharging = battery.charging;
    battery.level = clamp(Math.round(level), 0, 100);
    battery.charging = !!(info && info.charging);
    battery.voltageMv = info.voltage_mv !== undefined ? info.voltage_mv : info.voltageMv;
    battery.tempC = info.temp_c !== undefined ? info.temp_c : info.tempC;
    battery.technology = (info && info.technology) || "";
    battery.status = (info && info.status) || "";

    if (battery.charging && !wasCharging && settings.events.charging) {
      showBanner("ring", battery.level + "%", detailLine());
    } else if (!battery.charging && battery.level <= LOW_BATTERY && settings.events.low &&
      (prevLevel === null || prevLevel > LOW_BATTERY)) {
      showBanner("🪫", "Low battery", battery.level + "% — plug in");
    } else if (battery.charging && battery.level >= 100 && (prevLevel === null || prevLevel < 100)) {
      showBanner("🔋", "Fully charged", detailLine());
    } else if (mode() === "compact" || mode() === "detail" ||
      (bannerActive && view.icon === "ring")) {
      syncBatteryView();
    }
    render();
  }

  function pollBattery() {
    if (disposed || !power || typeof power.getBattery !== "function" || document.hidden) return;
    try {
      var pending = power.getBattery();
      if (pending && typeof pending.then === "function") pending.then(paintBattery).catch(function () {});
    } catch (_) {}
  }

  /* --- Wi-Fi --- */
  var wifiSvc = null;
  try { wifiSvc = window.redfin && window.redfin.wifi; } catch (_) {}

  function paintWifi(payload, isEvent) {
    if (disposed) return;
    var info = unwrap(payload);
    if (!info || typeof info !== "object") return;
    var enabled = info.enabled !== undefined ? !!info.enabled : null;
    if (enabled === null) return;
    var ssid = info.ssid || null;
    var prevEnabled = wifi.enabled;
    var prevSsid = wifi.ssid;
    wifi = { ready: true, enabled: enabled, ssid: ssid };
    if (!isEvent || !wifiSvc) return;
    if (settings.events.wifi) {
      if (enabled && ssid && ssid !== prevSsid) showBanner("📶", ssid, "Wi-Fi connected");
      else if (!enabled && prevEnabled === true) showBanner("📶", "Wi-Fi off", "");
      else if (enabled && prevEnabled === false && !ssid) showBanner("📶", "Wi-Fi on", "");
    }
  }

  function pollWifi() {
    if (disposed || !wifiSvc || typeof wifiSvc.getStatus !== "function" || document.hidden) return;
    try {
      var pending = wifiSvc.getStatus();
      if (pending && typeof pending.then === "function") {
        pending.then(function (w) { paintWifi(w, wifi.ready); }).catch(function () {});
      }
    } catch (_) {}
  }

  /* --- stock shell flags: torch / Do Not Disturb emoji in #stFlags --- */
  var flagsEl = document.getElementById("stFlags");
  function readFlags() {
    if (disposed) return;
    var text = flagsEl ? (flagsEl.textContent || "") : "";
    var torch = text.indexOf("🔦") >= 0;
    var dnd = text.indexOf("☾") >= 0;
    if (flags.ready) {
      /* If both flipped at once, announce whichever turned on; the
         other state is still visible in the status bar itself. */
      var torchChanged = torch !== flags.torch;
      var dndChanged = dnd !== flags.dnd;
      if (torchChanged && torch && settings.events.torch) {
        showBanner("🔦", "Torch on", "");
      } else if (dndChanged && dnd && settings.events.dnd) {
        showBanner("☾", "Do not disturb on", "");
      } else if (torchChanged && settings.events.torch) {
        showBanner("🔦", "Torch off", "");
      } else if (dndChanged && settings.events.dnd) {
        showBanner("☾", "Do not disturb off", "");
      }
    }
    flags = { torch: torch, dnd: dnd, ready: true };
  }

  /* --- lock screen / RedfinShell state --- */
  function readDomState() {
    if (disposed) return;
    if (!window.RedfinShell) {
      var lock = document.getElementById("lock");
      if (lock) locked = lock.style.display !== "none";
    }
    render();
  }
  function onShellState(state) {
    if (disposed || !state) return;
    if (state.state) state = state.state;
    if (typeof state.locked === "boolean") locked = state.locked;
    render();
  }

  var flagsObserver = null, domObserver = null;
  try {
    if (typeof MutationObserver === "function") {
      if (flagsEl) {
        flagsObserver = new MutationObserver(readFlags);
        flagsObserver.observe(flagsEl, { childList: true, characterData: true, subtree: true });
      }
      domObserver = new MutationObserver(readDomState);
      var lockEl = document.getElementById("lock");
      if (lockEl) domObserver.observe(lockEl, { attributes: true, attributeFilter: ["style"] });
      domObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    }
  } catch (_) {}

  try {
    if (window.RedfinShell && typeof window.RedfinShell.on === "function") {
      var off = window.RedfinShell.on("state", onShellState);
      if (typeof off === "function") unsubscribes.push(off);
      if (typeof window.RedfinShell.getState === "function") onShellState(window.RedfinShell.getState());
    }
  } catch (_) {}

  /* --- interaction: tap toggles the detail line --- */
  function toggleDetail() {
    if (disposed || !settings.enabled) return;
    detailOpen = !detailOpen;
    if (detailOpen) {
      clearTimeout(bannerTimer);
      bannerActive = false;
      if (battery.level !== null) {
        view = {
          icon: battery.charging ? "ring" : "🪫",
          title: battery.level + "%" + (battery.charging ? " · Charging" : ""),
          sub: wifi.enabled ? (wifi.ssid ? "Wi-Fi · " + wifi.ssid : "Wi-Fi on") : detailLine()
        };
        if (wifi.enabled && detailLine()) view.sub = detailLine() + " · " + (wifi.ssid || "Wi-Fi");
      }
    } else {
      syncBatteryView();
    }
    paint();
    render();
  }
  function onClick() { toggleDetail(); }
  function onKeydown(event) {
    if (event.key === "Enter" || event.key === " " || event.key === "Spacebar") {
      event.preventDefault();
      toggleDetail();
    } else if (event.key === "Escape" && detailOpen) {
      detailOpen = false;
      syncBatteryView();
      paint();
      render();
    }
  }

  function onVisibility() {
    render();
    if (!document.hidden) { pollBattery(); pollWifi(); }
  }
  function onStorage(event) {
    if (event.key !== SETTINGS_KEY) return;
    settings = loadSettings();
    pill.dataset.idle = settings.idle;
    if (!settings.enabled) { detailOpen = false; bannerActive = false; }
    render();
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    clearTimeout(bannerTimer);
    clearInterval(batteryTimer);
    clearInterval(wifiTimer);
    pill.removeEventListener("click", onClick);
    pill.removeEventListener("keydown", onKeydown);
    removeEventListener("visibilitychange", onVisibility);
    removeEventListener("storage", onStorage);
    removeEventListener("redfin:shell-extensions-unload", cleanup);
    if (flagsObserver) { try { flagsObserver.disconnect(); } catch (_) {} }
    if (domObserver) { try { domObserver.disconnect(); } catch (_) {} }
    unsubscribes.forEach(function (off) { try { off(); } catch (_) {} });
    pill.remove();
    document.documentElement.classList.remove("redfin-pulse-on");
    delete window.__redfinPulse;
  }

  subscribeAll(power, "power", "battery_changed", paintBattery);
  subscribeAll(wifiSvc, "wifi", "status_changed", function (p) { paintWifi(p, true); });

  pill.addEventListener("click", onClick);
  pill.addEventListener("keydown", onKeydown);
  addEventListener("visibilitychange", onVisibility);
  addEventListener("storage", onStorage);
  addEventListener("redfin:shell-extensions-unload", cleanup);

  readFlags();
  readDomState();
  pollBattery();
  pollWifi();
  batteryTimer = setInterval(pollBattery, 15000);
  wifiTimer = setInterval(pollWifi, 60000);
  syncBatteryView();
  render();
})();
