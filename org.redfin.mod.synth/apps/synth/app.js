/*
 * Pocket Synth — a small playable WebAudio synth.
 *
 * One shared lowpass filter shape the voice is coloured by: each touch
 * (or pointer) owns a voice (oscillator + gain), sliding across keys
 * glissandos that pointer's voice. Waveform / cutoff / resonance /
 * glide / volume / octave and presets persist in localStorage.
 * Everything is guarded: without WebAudio the keyboard still renders
 * and shows note names.
 */
(function () {
  "use strict";

  var STORAGE_KEY = "redfin.synth.v1";

  var $ = function (id) { return document.getElementById(id); };
  var keysEl = $("keys");
  var scope = $("scope");
  var sctx = scope.getContext && scope.getContext("2d");
  var noteNameEl = $("noteName");
  var noteFreqEl = $("noteFreq");
  var waveSeg = $("waveSeg");
  var octSeg = $("octSeg");
  var presetRow = $("presetRow");
  var cutoffEl = $("cutoff");
  var resEl = $("resonance");
  var glideEl = $("glide");
  var volEl = $("volume");
  var cutoffVal = $("cutoffVal");
  var resVal = $("resVal");
  var glideVal = $("glideVal");
  var volVal = $("volVal");

  var NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  var WHITES = [0, 2, 4, 5, 7, 9, 11, 12]; /* semitones from C4, last = C5 */
  var BLACKS = [
    { semi: 1, left: 12.5 }, { semi: 3, left: 25 }, { semi: 6, left: 50 },
    { semi: 8, left: 62.5 }, { semi: 10, left: 75 }
  ];

  var PRESETS = {
    pluck: { wave: "square",   cutoff: 42, res: 30, glide: 0,  vol: 70, oct: 0 },
    pad:   { wave: "triangle", cutoff: 28, res: 12, glide: 62, vol: 55, oct: 0 },
    bass:  { wave: "sawtooth", cutoff: 16, res: 58, glide: 10, vol: 85, oct: -1 },
    lead:  { wave: "sawtooth", cutoff: 78, res: 36, glide: 22, vol: 62, oct: 0 }
  };

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  var settings = { wave: "sawtooth", cutoff: 62, res: 34, glide: 16, vol: 70, oct: 0, preset: "" };
  try {
    var saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved && typeof saved === "object") {
      ["wave", "preset"].forEach(function (k) { if (typeof saved[k] === "string") settings[k] = saved[k]; });
      ["cutoff", "res", "glide", "vol"].forEach(function (k) {
        var v = Number(saved[k]);
        if (Number.isFinite(v)) settings[k] = clamp(v, 0, 100);
      });
      var oct = Number(saved.oct);
      if (Number.isFinite(oct)) settings.oct = clamp(Math.round(oct), -2, 2);
    }
  } catch (_) {}

  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch (_) {}
  }

  /* slider -> physical mappings */
  function cutoffHz() { return Math.round(120 * Math.pow(9000 / 120, settings.cutoff / 100)); }
  function qValue() { return Math.round((0.5 + (settings.res / 100) * 17.5) * 10) / 10; }
  function glideSec() { return (settings.glide / 100) * 0.25; }
  function freqFor(semi) {
    return 261.6256 * Math.pow(2, semi / 12) * Math.pow(2, settings.oct);
  }
  function fmtHz(hz) { return hz >= 1000 ? (Math.round(hz / 100) / 10) + " kHz" : Math.round(hz) + " Hz"; }

  /* ---- audio engine (lazy, created on first touch) ---- */
  var actx = null, filter = null, master = null, analyser = null, audioOK = false;
  function ensureAudio() {
    if (actx) {
      if (actx.state === "suspended") { try { actx.resume(); } catch (_) {} }
      return audioOK;
    }
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      actx = new AC();
      filter = actx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = cutoffHz();
      filter.Q.value = qValue();
      master = actx.createGain();
      master.gain.value = settings.vol / 100;
      analyser = actx.createAnalyser();
      analyser.fftSize = 2048;
      filter.connect(master);
      master.connect(analyser);
      analyser.connect(actx.destination);
      audioOK = true;
    } catch (_) {
      actx = null;
      audioOK = false;
    }
    return audioOK;
  }

  function applyAudioParams() {
    if (!audioOK || !actx) return;
    var t = actx.currentTime;
    filter.frequency.setTargetAtTime(cutoffHz(), t, 0.03);
    filter.Q.setTargetAtTime(qValue(), t, 0.03);
    master.gain.setTargetAtTime(settings.vol / 100, t, 0.03);
  }

  /* voices keyed by pointerId */
  var voices = {};

  function startVoice(pointerId, semi, fromSemi) {
    stopVoice(pointerId, true);
    var el = keyEls[semi];
    if (el) el.classList.add("active");
    showNote(semi);
    if (!ensureAudio()) return;
    var t = actx.currentTime;
    var osc = actx.createOscillator();
    osc.type = settings.wave;
    var f = freqFor(semi);
    if (fromSemi !== null && fromSemi !== undefined && glideSec() > 0.005) {
      osc.frequency.setValueAtTime(freqFor(fromSemi), t);
      osc.frequency.setTargetAtTime(f, t, glideSec() / 3);
    } else {
      osc.frequency.setValueAtTime(f, t);
    }
    var g = actx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.55, t + 0.012);
    osc.connect(g);
    g.connect(filter);
    osc.start(t);
    voices[pointerId] = { osc: osc, gain: g, semi: semi };
  }

  function stopVoice(pointerId, fast) {
    var v = voices[pointerId];
    if (!v) return;
    delete voices[pointerId];
    var el = keyEls[v.semi];
    if (el && !Object.keys(voices).some(function (k) { return voices[k].semi === v.semi; })) {
      el.classList.remove("active");
    }
    if (!audioOK || !actx) return;
    var t = actx.currentTime;
    try {
      v.gain.gain.cancelScheduledValues(t);
      v.gain.gain.setTargetAtTime(0.0001, t, fast ? 0.02 : 0.06);
      v.osc.stop(t + (fast ? 0.12 : 0.4));
    } catch (_) {}
  }

  function stopAll() {
    Object.keys(voices).forEach(function (k) { stopVoice(k, false); });
  }

  function showNote(semi) {
    var name = NOTE_NAMES[((semi % 12) + 12) % 12];
    var octave = 4 + Math.floor(semi / 12) + settings.oct;
    noteNameEl.textContent = name + octave;
    noteFreqEl.textContent = Math.round(freqFor(semi)) + " Hz";
  }

  /* ---- keyboard construction ---- */
  var keyEls = {};
  function makeKey(semi, isBlack, leftPct) {
    var b = document.createElement("button");
    b.type = "button";
    b.className = isBlack ? "key-black" : "key-white";
    b.setAttribute("aria-label", "Play " + NOTE_NAMES[((semi % 12) + 12) % 12] + (4 + Math.floor(semi / 12)));
    if (isBlack) b.style.left = leftPct + "%";
    else {
      var label = document.createElement("span");
      label.className = "key-label";
      label.textContent = semi % 12 === 0 ? "C" + (4 + Math.floor(semi / 12)) : "";
      b.appendChild(label);
    }
    b.dataset.semi = String(semi);
    attachKey(b, semi);
    keyEls[semi] = b;
    return b;
  }

  function attachKey(el, semi) {
    el.addEventListener("pointerdown", function (event) {
      event.preventDefault();
      try { el.setPointerCapture(event.pointerId); } catch (_) {}
      try { if (navigator.vibrate) navigator.vibrate(8); } catch (_) {}
      startVoice(event.pointerId, semi, null);
    });
    el.addEventListener("pointerenter", function (event) {
      if (!event.buttons) return;
      var v = voices[event.pointerId];
      if (v && v.semi !== semi) startVoice(event.pointerId, semi, v.semi);
    });
    function release(event) { stopVoice(event.pointerId, false); }
    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
    el.addEventListener("lostpointercapture", release);
    el.addEventListener("keydown", function (event) {
      if ((event.key === "Enter" || event.key === " ") && !event.repeat) {
        event.preventDefault();
        startVoice("kbd" + semi, semi, null);
      }
    });
    el.addEventListener("keyup", function (event) {
      if (event.key === "Enter" || event.key === " ") stopVoice("kbd" + semi, false);
    });
  }

  WHITES.forEach(function (semi) { keysEl.appendChild(makeKey(semi, false, 0)); });
  BLACKS.forEach(function (b) { keysEl.appendChild(makeKey(b.semi, true, b.left)); });

  /* ---- oscilloscope ---- */
  var scopeW = 0, scopeH = 0;
  function sizeScope() {
    var rect = scope.getBoundingClientRect();
    if (!rect.width) return;
    var dpr = clamp(window.devicePixelRatio || 1, 1, 1.5);
    scopeW = Math.round(rect.width);
    scopeH = Math.round(rect.height);
    scope.width = scopeW * dpr;
    scope.height = scopeH * dpr;
    if (sctx) sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  var idleT = 0;
  function drawScope(now) {
    if (!sctx || !scopeW) return;
    sctx.clearRect(0, 0, scopeW, scopeH);
    var mid = scopeH / 2;
    var grad = sctx.createLinearGradient(0, 0, scopeW, 0);
    grad.addColorStop(0, "#00ffa3");
    grad.addColorStop(0.55, "#00cfff");
    grad.addColorStop(1, "#ff5ec4");
    sctx.strokeStyle = grad;
    sctx.lineWidth = 2.5;
    sctx.lineJoin = "round";
    sctx.beginPath();
    if (audioOK && analyser && Object.keys(voices).length) {
      var data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      var step = Math.max(1, Math.floor(data.length / scopeW));
      for (var x = 0; x < scopeW; x++) {
        var v = data[x * step] / 128 - 1;
        var y = mid + v * mid * 0.92;
        if (x === 0) sctx.moveTo(x, y); else sctx.lineTo(x, y);
      }
    } else {
      idleT = now / 1000;
      for (var x2 = 0; x2 <= scopeW; x2 += 4) {
        var y2 = mid + Math.sin(x2 * 0.045 + idleT * 1.6) * mid * 0.32 * Math.sin(x2 * 0.006 + idleT * 0.7);
        if (x2 === 0) sctx.moveTo(x2, y2); else sctx.lineTo(x2, y2);
      }
    }
    sctx.stroke();
  }

  function scopeLoop(ts) {
    requestAnimationFrame(scopeLoop);
    if (!document.hidden) drawScope(ts || 0);
  }

  /* ---- controls ---- */
  function setSeg(segEl, attr, value) {
    var btns = segEl.querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle("on", btns[i].getAttribute(attr) === String(value));
    }
  }

  function clearPreset() {
    settings.preset = "";
    var chips = presetRow.querySelectorAll(".chip");
    for (var i = 0; i < chips.length; i++) chips[i].setAttribute("aria-pressed", "false");
  }

  function syncUI() {
    setSeg(waveSeg, "data-wave", settings.wave);
    setSeg(octSeg, "data-oct", settings.oct);
    cutoffEl.value = String(settings.cutoff);
    resEl.value = String(settings.res);
    glideEl.value = String(settings.glide);
    volEl.value = String(settings.vol);
    cutoffVal.textContent = fmtHz(cutoffHz());
    resVal.textContent = qValue().toFixed(1);
    glideVal.textContent = Math.round((settings.glide / 100) * 250) + " ms";
    volVal.textContent = Math.round(settings.vol) + "%";
    var chips = presetRow.querySelectorAll(".chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].setAttribute("aria-pressed", chips[i].getAttribute("data-preset") === settings.preset ? "true" : "false");
    }
  }

  waveSeg.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest("button[data-wave]") : null;
    if (!btn) return;
    settings.wave = btn.getAttribute("data-wave");
    clearPreset();
    Object.keys(voices).forEach(function (k) { if (voices[k].osc) voices[k].osc.type = settings.wave; });
    syncUI();
    save();
  });

  octSeg.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest("button[data-oct]") : null;
    if (!btn) return;
    settings.oct = clamp(parseInt(btn.getAttribute("data-oct"), 10) || 0, -2, 2);
    syncUI();
    save();
  });

  presetRow.addEventListener("click", function (event) {
    var btn = event.target.closest ? event.target.closest("button[data-preset]") : null;
    if (!btn) return;
    var name = btn.getAttribute("data-preset");
    var p = PRESETS[name];
    if (!p) return;
    settings.wave = p.wave; settings.cutoff = p.cutoff; settings.res = p.res;
    settings.glide = p.glide; settings.vol = p.vol; settings.oct = p.oct;
    settings.preset = name;
    Object.keys(voices).forEach(function (k) { if (voices[k].osc) voices[k].osc.type = settings.wave; });
    applyAudioParams();
    syncUI();
    save();
    try { if (navigator.vibrate) navigator.vibrate(20); } catch (_) {}
  });

  function onSlider(el, key, labelFn) {
    el.addEventListener("input", function () {
      settings[key] = clamp(parseFloat(el.value) || 0, 0, 100);
      if (key !== "preset") clearPreset();
      labelFn();
      applyAudioParams();
      syncUI();
      save();
    });
  }
  onSlider(cutoffEl, "cutoff", function () { cutoffVal.textContent = fmtHz(cutoffHz()); });
  onSlider(resEl, "res", function () { resVal.textContent = qValue().toFixed(1); });
  onSlider(glideEl, "glide", function () { glideVal.textContent = Math.round((settings.glide / 100) * 250) + " ms"; });
  onSlider(volEl, "vol", function () { volVal.textContent = Math.round(settings.vol) + "%"; });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) stopAll();
  });
  window.addEventListener("pagehide", stopAll);
  if (typeof ResizeObserver === "function") {
    new ResizeObserver(function () { sizeScope(); }).observe(scope);
  }
  window.addEventListener("resize", sizeScope);

  syncUI();
  sizeScope();
  requestAnimationFrame(scopeLoop);
})();
