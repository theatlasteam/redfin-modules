(function () {
  "use strict";
  var count = 0;
  try { count = Number(localStorage.getItem("redfin.hello.count")) || 0; } catch (_) {}
  var countEl = document.getElementById("count");
  var greeting = document.getElementById("greeting");
  var tap = document.getElementById("tap");
  var reset = document.getElementById("reset");
  var timeEl = document.getElementById("time");

  function paint() {
    if (countEl) countEl.textContent = String(count);
  }
  function tick() {
    var now = new Date();
    var hour = now.getHours();
    if (greeting) {
      greeting.textContent = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
    }
    if (timeEl) {
      timeEl.textContent = "Local time: " + now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
  }
  if (tap) {
    tap.addEventListener("click", function () {
      count += 1;
      try { localStorage.setItem("redfin.hello.count", String(count)); } catch (_) {}
      paint();
    });
  }
  if (reset) {
    reset.addEventListener("click", function () {
      count = 0;
      try { localStorage.removeItem("redfin.hello.count"); } catch (_) {}
      paint();
    });
  }
  paint();
  tick();
  setInterval(tick, 30000);
})();
