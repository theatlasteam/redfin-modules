(function () {
  "use strict";

  var STORAGE_KEY = "redfin.focus.state.v1";
  var MODES = {
    focus: { seconds: 25 * 60, title: "Deep Focus", preset: "Focus · 25m" },
    break: { seconds: 5 * 60, title: "Short Break", preset: "Break · 5m" }
  };
  var CIRCUMFERENCE = 2 * Math.PI * 96;

  var $ = function (id) { return document.getElementById(id); };
  var timeEl = $("time");
  var statusEl = $("statusLabel");
  var titleEl = $("modeTitle");
  var sessionsEl = $("sessions");
  var lenEl = $("lenLabel");
  var ringEl = $("ring");
  var startBtn = $("start");
  var resetBtn = $("reset");
  var skipBtn = $("skip");
  var focusBtn = $("presetFocus");
  var breakBtn = $("presetBreak");
  var dotsEl = $("dots");

  function dayKey() {
    var d = new Date();
    var m = String(d.getMonth() + 1).padStart(2, "0");
    var day = String(d.getDate()).padStart(2, "0");
    return d.getFullYear() + "-" + m + "-" + day;
  }

  function format(totalSeconds) {
    var s = Math.max(0, Math.ceil(totalSeconds));
    var m = Math.floor(s / 60);
    var sec = s % 60;
    return String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0");
  }

  function initialState() {
    return {
      mode: "focus",
      remaining: MODES.focus.seconds,
      running: false,
      endsAt: 0,
      completed: 0,
      day: dayKey(),
      status: "Ready"
    };
  }

  function loadState() {
    var state = initialState();
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return state;
      var saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return state;
      if (saved.mode !== "focus" && saved.mode !== "break") saved.mode = "focus";
      var preset = MODES[saved.mode].seconds;
      if (saved.day !== state.day) {
        saved.day = state.day;
        saved.completed = 0;
      }
      saved.completed = Math.max(0, Math.min(999, Number(saved.completed) || 0));
      saved.remaining = Number.isFinite(Number(saved.remaining))
        ? Math.max(0, Math.min(preset, Math.round(Number(saved.remaining))))
        : preset;
      saved.running = !!saved.running;
      saved.endsAt = Number(saved.endsAt) || 0;
      saved.status = typeof saved.status === "string" ? saved.status : "Ready";
      return saved;
    } catch (_) {
      return state;
    }
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  var state = loadState();
  var ticker = 0;

  function stopTicker() {
    if (ticker) {
      clearInterval(ticker);
      ticker = 0;
    }
  }

  function startTicker() {
    stopTicker();
    ticker = setInterval(tick, 250);
  }

  function render() {
    var preset = MODES[state.mode].seconds;
    var remaining = state.running && state.endsAt
      ? Math.max(0, Math.ceil((state.endsAt - Date.now()) / 1000))
      : state.remaining;
    state.remaining = remaining;
    document.body.dataset.mode = state.mode;
    document.body.dataset.running = state.running ? "true" : "false";
    titleEl.textContent = MODES[state.mode].title;
    lenEl.textContent = format(preset);
    sessionsEl.textContent = String(state.completed);
    timeEl.textContent = format(remaining);
    timeEl.setAttribute("aria-label", format(remaining) + " remaining");
    statusEl.textContent = state.running ? "In progress" : state.status;
    startBtn.textContent = state.running ? "Pause" : "Start";
    focusBtn.classList.toggle("on", state.mode === "focus");
    focusBtn.setAttribute("aria-pressed", String(state.mode === "focus"));
    breakBtn.classList.toggle("on", state.mode === "break");
    breakBtn.setAttribute("aria-pressed", String(state.mode === "break"));
    var elapsed = preset > 0 ? Math.min(1, Math.max(0, (preset - remaining) / preset)) : 0;
    ringEl.style.strokeDasharray = String(CIRCUMFERENCE);
    ringEl.style.strokeDashoffset = String(CIRCUMFERENCE * (1 - elapsed));
    renderDots();
  }

  function renderDots() {
    var count = Math.min(8, state.completed);
    var html = "";
    for (var i = 0; i < 8; i++) {
      html += '<i class="' + (i < count ? "on" : "") + '"></i>';
    }
    dotsEl.innerHTML = html;
  }

  function completeSession(silent) {
    var finishedMode = state.mode;
    state.running = false;
    state.endsAt = 0;
    stopTicker();
    if (finishedMode === "focus") {
      state.completed = Math.min(999, state.completed + 1);
    }
    var nextMode = finishedMode === "focus" ? "break" : "focus";
    state.mode = nextMode;
    state.remaining = MODES[nextMode].seconds;
    if (silent) {
      state.status = "Ready";
    } else {
      state.status = finishedMode === "focus" ? "Focus complete" : "Break over";
      try {
        if (navigator.vibrate) navigator.vibrate([60, 40, 60]);
      } catch (_) {}
    }
    saveState();
    render();
  }

  function tick() {
    if (!state.running) {
      stopTicker();
      return;
    }
    var msLeft = state.endsAt - Date.now();
    if (msLeft <= 0) {
      completeSession(false);
      return;
    }
    state.remaining = Math.max(0, Math.ceil(msLeft / 1000));
    render();
    saveState();
  }

  function setMode(mode) {
    if (mode !== "focus" && mode !== "break") return;
    stopTicker();
    state.mode = mode;
    state.running = false;
    state.endsAt = 0;
    state.remaining = MODES[mode].seconds;
    state.status = "Ready";
    saveState();
    render();
  }

  startBtn.addEventListener("click", function () {
    if (state.running) {
      var msLeft = Math.max(0, state.endsAt - Date.now());
      state.remaining = Math.max(0, Math.ceil(msLeft / 1000));
      state.running = false;
      state.endsAt = 0;
      state.status = "Paused";
      stopTicker();
      saveState();
      render();
      return;
    }
    if (state.remaining <= 0) {
      state.remaining = MODES[state.mode].seconds;
    }
    state.running = true;
    state.endsAt = Date.now() + state.remaining * 1000;
    state.status = "In progress";
    saveState();
    render();
    startTicker();
  });

  resetBtn.addEventListener("click", function () {
    setMode(state.mode);
  });

  focusBtn.addEventListener("click", function () {
    setMode("focus");
  });

  breakBtn.addEventListener("click", function () {
    setMode("break");
  });

  skipBtn.addEventListener("click", function () {
    completeSession(true);
  });

  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && state.running) tick();
  });

  // Reconcile a running timer that expired while the app was closed.
  if (state.running) {
    if (!state.endsAt || state.endsAt <= Date.now()) {
      completeSession(true);
    } else {
      state.remaining = Math.max(1, Math.ceil((state.endsAt - Date.now()) / 1000));
      startTicker();
    }
  }
  render();
  saveState();
})();
