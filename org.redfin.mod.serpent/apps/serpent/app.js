/*
 * Serpent — neon snake.
 *
 * Swipe the board, tap the pad, or use arrow keys / WASD. Eating orbs
 * grows the snake and speeds it up; every fourth orb spawns a timed
 * star worth triple. Best score persists in localStorage. Fully
 * offline, no permissions needed.
 */
(function () {
  "use strict";

  var BEST_KEY = "redfin.serpent.best.v1";
  var GRID = 21;
  var START_MS = 150;
  var MIN_MS = 72;

  var $ = function (id) { return document.getElementById(id); };
  var canvas = $("board");
  var ctx = canvas.getContext && canvas.getContext("2d");
  var overlay = $("overlay");
  var ovTitle = $("ovTitle");
  var ovText = $("ovText");
  var ovBtn = $("ovBtn");
  var pauseBtn = $("pauseBtn");
  var scoreEl = $("score");
  var bestEl = $("best");
  var lengthEl = $("length");

  var ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1.4"/><rect x="14" y="4" width="4" height="16" rx="1.4"/></svg>';
  var ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4c0 .9 1 1.5 1.8 1L20 13c.8-.5.8-1.6 0-2L9.8 3.9C9 3.4 8 4 8 4.8z"/></svg>';

  function loadBest() {
    try {
      var v = Number(localStorage.getItem(BEST_KEY) || 0);
      return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
    } catch (_) { return 0; }
  }
  function saveBest(v) {
    try { localStorage.setItem(BEST_KEY, String(v)); } catch (_) {}
  }

  var best = loadBest();

  var snake = [], dir = { x: 1, y: 0 }, pending = [];
  var food = null, bonus = null;
  var score = 0, eaten = 0, speedMs = START_MS;
  var state = "menu"; /* menu | playing | paused | over */
  var timer = 0;
  var size = 0, cell = 0;

  function emptyCell() {
    var occupied = {};
    snake.forEach(function (s) { occupied[s.x + "," + s.y] = true; });
    if (food) occupied[food.x + "," + food.y] = true;
    if (bonus) occupied[bonus.x + "," + bonus.y] = true;
    for (var tries = 0; tries < 400; tries++) {
      var x = Math.floor(Math.random() * GRID);
      var y = Math.floor(Math.random() * GRID);
      if (!occupied[x + "," + y]) return { x: x, y: y };
    }
    return null;
  }

  function reset() {
    var mid = Math.floor(GRID / 2);
    snake = [
      { x: mid, y: mid }, { x: mid - 1, y: mid },
      { x: mid - 2, y: mid }, { x: mid - 3, y: mid }
    ];
    dir = { x: 1, y: 0 };
    pending = [];
    score = 0;
    eaten = 0;
    speedMs = START_MS;
    bonus = null;
    food = emptyCell();
  }

  function syncHUD() {
    scoreEl.textContent = String(score);
    bestEl.textContent = String(Math.max(best, score));
    lengthEl.textContent = String(snake.length);
  }

  function showOverlay(title, text, btn) {
    ovTitle.textContent = title;
    ovText.textContent = text;
    ovBtn.textContent = btn;
    overlay.classList.remove("hidden");
  }
  function hideOverlay() { overlay.classList.add("hidden"); }

  function syncPauseBtn() {
    pauseBtn.innerHTML = state === "playing" ? ICON_PAUSE : ICON_PLAY;
    pauseBtn.setAttribute("aria-label", state === "playing" ? "Pause game" : "Resume game");
    pauseBtn.title = state === "playing" ? "Pause" : "Play";
  }

  function stopTimer() {
    if (timer) { clearInterval(timer); timer = 0; }
  }
  function startTimer() {
    stopTimer();
    timer = setInterval(tick, speedMs);
  }

  function setDir(nx, ny) {
    var last = pending.length ? pending[pending.length - 1] : dir;
    if (last.x === -nx && last.y === -ny) return; /* no reversing */
    if (last.x === nx && last.y === ny) return;
    if (pending.length < 3) pending.push({ x: nx, y: ny });
  }

  function buzz(pattern) {
    try {
      if (window.redfin && window.redfin.power && typeof window.redfin.power.vibrate === "function") {
        window.redfin.power.vibrate(pattern[0] || 40);
      } else if (navigator.vibrate) {
        navigator.vibrate(pattern);
      }
    } catch (_) {}
  }

  function gameOver() {
    state = "over";
    stopTimer();
    if (score > best) { best = score; saveBest(best); }
    buzz([70, 40, 70]);
    syncHUD();
    syncPauseBtn();
    showOverlay("Game over", "Score " + score + " · best " + best + ". One more run?", "Play again");
    draw();
  }

  function tick() {
    if (state !== "playing") return;
    if (pending.length) dir = pending.shift();
    var head = { x: snake[0].x + dir.x, y: snake[0].y + dir.y };

    if (head.x < 0 || head.y < 0 || head.x >= GRID || head.y >= GRID) { gameOver(); return; }
    for (var i = 0; i < snake.length; i++) {
      /* the tail cell vacates this tick unless we are about to eat */
      var willEat = (food && head.x === food.x && head.y === food.y) ||
        (bonus && head.x === bonus.x && head.y === bonus.y);
      if (!willEat && i === snake.length - 1) continue;
      if (snake[i].x === head.x && snake[i].y === head.y) { gameOver(); return; }
    }

    snake.unshift(head);

    if (food && head.x === food.x && head.y === food.y) {
      eaten++;
      score += 10;
      speedMs = Math.max(MIN_MS, START_MS - eaten * 4);
      buzz([25]);
      food = emptyCell();
      if (eaten % 4 === 0 && !bonus) {
        var b = emptyCell();
        if (b) bonus = { x: b.x, y: b.y, expiresAt: Date.now() + 6000 };
      }
      startTimer();
    } else if (bonus && head.x === bonus.x && head.y === bonus.y) {
      score += 30;
      bonus = null;
      buzz([35, 30, 35]);
    } else {
      snake.pop();
    }

    if (bonus && Date.now() > bonus.expiresAt) bonus = null;
    syncHUD();
    draw();
  }

  /* ---- rendering ---- */
  function resize() {
    var rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    size = Math.round(rect.width);
    cell = size / GRID;
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);
    if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  function roundRectPath(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y); ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r); ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h); ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r); ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
  }

  function draw() {
    if (!ctx || !size) return;
    var now = Date.now();
    ctx.fillStyle = "#04070a";
    ctx.fillRect(0, 0, size, size);

    /* checkerboard */
    ctx.fillStyle = "rgba(255,255,255,0.025)";
    for (var gy = 0; gy < GRID; gy++) {
      for (var gx = 0; gx < GRID; gx++) {
        if ((gx + gy) % 2 === 0) ctx.fillRect(gx * cell, gy * cell, cell, cell);
      }
    }

    /* food */
    if (food) {
      var pulse = 0.72 + Math.sin(now / 220) * 0.18;
      var fx = food.x * cell, fy = food.y * cell;
      var fr = cell * 0.3 * pulse;
      ctx.save();
      ctx.shadowColor = "rgba(255,94,122,0.85)";
      ctx.shadowBlur = cell * 0.5;
      ctx.fillStyle = "#ff5e7a";
      ctx.beginPath();
      ctx.arc(fx + cell / 2, fy + cell / 2, fr, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    /* bonus star */
    if (bonus) {
      var remain = bonus.expiresAt - now;
      if (remain > 0) {
        var bx = bonus.x * cell, by = bonus.y * cell;
        var bs = cell * (0.42 + Math.sin(now / 130) * 0.08);
        ctx.save();
        ctx.translate(bx + cell / 2, by + cell / 2);
        ctx.rotate(now / 900);
        ctx.shadowColor = "rgba(255,214,64,0.9)";
        ctx.shadowBlur = cell * 0.6;
        ctx.fillStyle = remain < 1800 && Math.floor(now / 180) % 2 === 0 ? "rgba(255,214,64,0.4)" : "#ffd640";
        ctx.beginPath();
        for (var s = 0; s < 10; s++) {
          var rad = s % 2 === 0 ? bs : bs * 0.45;
          var a = (Math.PI / 5) * s - Math.PI / 2;
          var px = Math.cos(a) * rad, py = Math.sin(a) * rad;
          if (s === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      } else {
        bonus = null;
      }
    }

    /* snake, tail first so the head sits on top */
    for (var i = snake.length - 1; i >= 0; i--) {
      var seg = snake[i];
      var t = snake.length > 1 ? 1 - i / snake.length : 0;
      var inset = cell * (0.16 - t * 0.07);
      var x = seg.x * cell + inset, y = seg.y * cell + inset;
      var w = cell - inset * 2;
      if (i === 0) {
        ctx.save();
        ctx.shadowColor = "rgba(46,230,168,0.8)";
        ctx.shadowBlur = cell * 0.55;
        ctx.fillStyle = "#5cffbe";
        roundRectPath(x, y, w, w, cell * 0.32);
        ctx.fill();
        ctx.restore();
        /* eyes */
        var ex = dir.x * cell * 0.14, ey = dir.y * cell * 0.14;
        var px = -dir.y * cell * 0.18, py = dir.x * cell * 0.18;
        var cx = seg.x * cell + cell / 2 + ex, cy = seg.y * cell + cell / 2 + ey;
        ctx.fillStyle = "#04120c";
        ctx.beginPath();
        ctx.arc(cx + px, cy + py, cell * 0.09, 0, Math.PI * 2);
        ctx.arc(cx - px, cy - py, cell * 0.09, 0, Math.PI * 2);
        ctx.fill();
      } else {
        var fade = 0.45 + t * 0.5;
        ctx.fillStyle = "rgba(46,230,168," + fade.toFixed(2) + ")";
        roundRectPath(x, y, w, w, cell * 0.3);
        ctx.fill();
      }
    }
  }

  /* gentle idle animation for the menu backdrop */
  var rafId = 0;
  function menuLoop() {
    rafId = requestAnimationFrame(menuLoop);
    if (state === "menu" || state === "over") draw();
  }

  /* ---- controls ---- */
  function startGame() {
    reset();
    state = "playing";
    hideOverlay();
    syncHUD();
    syncPauseBtn();
    startTimer();
    draw();
    try { canvas.focus({ preventScroll: true }); } catch (_) { try { canvas.focus(); } catch (__) {} }
  }

  function togglePause() {
    if (state === "playing") {
      state = "paused";
      stopTimer();
      syncPauseBtn();
      showOverlay("Paused", "Score " + score + ". Take a breath.", "Resume");
    } else if (state === "paused") {
      state = "playing";
      hideOverlay();
      syncPauseBtn();
      startTimer();
    } else {
      startGame();
    }
  }

  ovBtn.addEventListener("click", function () {
    if (state === "paused") togglePause();
    else startGame();
  });
  pauseBtn.addEventListener("click", togglePause);

  var DIRS = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  document.querySelectorAll(".pad-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var d = DIRS[btn.getAttribute("data-dir")];
      if (d) setDir(d[0], d[1]);
    });
  });

  /* swipe on the board */
  var touchStart = null;
  canvas.addEventListener("touchstart", function (event) {
    var t0 = event.changedTouches[0];
    touchStart = { x: t0.clientX, y: t0.clientY };
  }, { passive: true });
  canvas.addEventListener("touchend", function (event) {
    if (!touchStart) return;
    var t0 = event.changedTouches[0];
    var dx = t0.clientX - touchStart.x, dy = t0.clientY - touchStart.y;
    touchStart = null;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < 24) return;
    if (Math.abs(dx) > Math.abs(dy)) setDir(dx > 0 ? 1 : -1, 0);
    else setDir(0, dy > 0 ? 1 : -1);
  }, { passive: true });
  canvas.addEventListener("click", function () {
    if (state === "menu" || state === "over") startGame();
  });

  document.addEventListener("keydown", function (event) {
    var k = event.key;
    var handled = true;
    if (k === "ArrowUp" || k === "w" || k === "W") setDir(0, -1);
    else if (k === "ArrowDown" || k === "s" || k === "S") setDir(0, 1);
    else if (k === "ArrowLeft" || k === "a" || k === "A") setDir(-1, 0);
    else if (k === "ArrowRight" || k === "d" || k === "D") setDir(1, 0);
    else if (k === " " || k === "Enter") {
      if (state === "playing" || state === "paused") togglePause();
      else startGame();
    } else {
      handled = false;
    }
    if (handled) event.preventDefault();
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden && state === "playing") togglePause();
  });
  window.addEventListener("pagehide", function () {
    stopTimer();
    cancelAnimationFrame(rafId);
  });
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(function () { resize(); }).observe(canvas);
  }
  window.addEventListener("resize", resize);

  reset();
  syncHUD();
  syncPauseBtn();
  resize();
  draw();
  menuLoop();
})();
