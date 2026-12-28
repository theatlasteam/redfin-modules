(function () {
  "use strict";
  if (window.__redfinNavButtons) return;

  var device = document.getElementById("device");
  if (!device) return;
  window.__redfinNavButtons = true;

  var icons = {
    back: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>',
    home: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 11l8-7 8 7"/><path d="M6 10v9a1 1 0 0 0 1 1h3.5v-5.5h3V20H17a1 1 0 0 0 1-1v-9"/></svg>',
    apps: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/></svg>'
  };

  var bar = document.createElement("nav");
  bar.id = "redfin-nav";
  bar.setAttribute("aria-label", "System navigation");
  bar.innerHTML =
    '<button type="button" data-action="back" aria-label="Back" title="Back">' + icons.back + "</button>" +
    '<button type="button" data-action="home" aria-label="Home" title="Home">' + icons.home + "</button>" +
    '<button type="button" data-action="apps" aria-label="Apps and recent apps" title="Apps">' + icons.apps + "</button>";

  function call(name) {
    try {
      if (window.RedfinShell && typeof window.RedfinShell[name] === "function") {
        return window.RedfinShell[name]();
      }
    } catch (err) {
      console.warn("[navbuttons] RedfinShell." + name + " failed", err);
    }
    return false;
  }

  function onClick(event) {
    var button = event.target && event.target.closest ? event.target.closest("button[data-action]") : null;
    if (!button) return;
    var action = button.getAttribute("data-action");
    if (action === "back") call("back");
    else if (action === "home") call("home");
    else if (action === "apps") call("toggleDrawer");
  }
  bar.addEventListener("click", onClick);

  var unsubscribe = [];
  function paintState(state) {
    if (!state) {
      try {
        state = window.RedfinShell && typeof window.RedfinShell.getState === "function"
          ? window.RedfinShell.getState()
          : null;
      } catch (_) {
        state = null;
      }
    }
    if (!state) return;
    if (state.state) state = state.state;
    var back = bar.querySelector('[data-action="back"]');
    var apps = bar.querySelector('[data-action="apps"]');
    if (apps) apps.classList.toggle("is-active", !!state.drawerOpen);
    if (back) back.disabled = false;
  }

  if (window.RedfinShell && typeof window.RedfinShell.on === "function") {
    ["state", "drawer", "app-open", "app-close"].forEach(function (name) {
      try {
        var off = window.RedfinShell.on(name, paintState);
        if (typeof off === "function") unsubscribe.push(off);
      } catch (_) {}
    });
  }
  paintState();

  var disposed = false;
  function cleanup() {
    if (disposed) return;
    disposed = true;
    bar.removeEventListener("click", onClick);
    unsubscribe.forEach(function (off) { try { off(); } catch (_) {} });
    bar.remove();
    window.removeEventListener("redfin:shell-extensions-unload", cleanup);
    delete window.__redfinNavButtons;
  }
  window.addEventListener("redfin:shell-extensions-unload", cleanup);
  device.appendChild(bar);
})();
