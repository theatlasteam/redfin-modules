(function () {
  "use strict";
  if (window.__redfinBatteryExt) return;
  var power = window.redfin && window.redfin.power;
  if (!power || typeof power.getBattery !== "function") return;
  var device = document.getElementById("device");
  if (!device) return;
  window.__redfinBatteryExt = true;

  var statusRow = document.querySelector("#status .r");
  if (!statusRow) {
    delete window.__redfinBatteryExt;
    return;
  }

  var statusEl = document.createElement("span");
  statusEl.id = "redfin-status-battery";
  statusEl.hidden = true;
  statusRow.appendChild(statusEl);

  var shadeEl = null;
  var shadeHead = document.querySelector(".shade-heading");
  if (shadeHead) {
    shadeEl = document.createElement("span");
    shadeEl.id = "redfin-shade-battery";
    shadeEl.hidden = true;
    shadeHead.appendChild(shadeEl);
    document.documentElement.classList.add("redfin-battery-ext");
  }

  var disposed = false;
  var timer = 0;
  var unsubscribe = null;

  function paint(payload) {
    if (disposed) return;
    var info = payload && payload.info ? payload.info : payload;
    var raw = info && info.level;
    var level = raw === null || raw === undefined ? NaN : Number(raw);
    if (!Number.isFinite(level)) {
      statusEl.hidden = true;
      if (shadeEl) shadeEl.hidden = true;
      return;
    }
    level = Math.max(0, Math.min(100, Math.round(level)));
    var charging = !!(info && info.charging);
    statusEl.textContent = level + "%";
    statusEl.setAttribute("aria-label", "Battery " + level + "%" + (charging ? ", charging" : ""));
    statusEl.hidden = false;
    if (shadeEl) {
      shadeEl.textContent = level + "%" + (charging ? " · Charging" : "");
      shadeEl.hidden = false;
    }
  }

  function poll() {
    if (disposed || document.hidden) return;
    var pending;
    try {
      pending = power.getBattery();
    } catch (_) {
      return;
    }
    if (pending && typeof pending.then === "function") {
      pending.then(paint).catch(function () {});
    }
  }

  function onVisibility() {
    if (!document.hidden) poll();
  }

  function cleanup() {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    window.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("redfin:shell-extensions-unload", cleanup);
    if (typeof unsubscribe === "function") {
      try { unsubscribe(); } catch (_) {}
    }
    statusEl.remove();
    if (shadeEl) shadeEl.remove();
    document.documentElement.classList.remove("redfin-battery-ext");
    delete window.__redfinBatteryExt;
  }

  try {
    if (typeof power.on === "function") {
      var off = power.on("battery_changed", paint);
      if (typeof off === "function") unsubscribe = off;
    }
  } catch (_) {}

  window.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("redfin:shell-extensions-unload", cleanup);
  poll();
  timer = setInterval(poll, 15000);
})();
