(function () {
  "use strict";
  var count = 0;
  try { count = Number(localStorage.getItem("redfin.hello.count")) || 0; } catch (_) {}
  RedfinUI.app("Hello", function (b) {
    var hero = RedfinUI.el("section", "hello-hero");
    hero.innerHTML = '<span class="badge">Redfin Module Store</span><h1 id="greeting">Hello!</h1><p>This app was installed from a module bundle. It uses the shared Redfin UI Kit module so it matches the rest of the OS.</p>';
    var stat = RedfinUI.el("div", "hello-stat");
    stat.innerHTML = '<span class="label">Taps</span><strong id="count">0</strong>';
    var actions = RedfinUI.el("div", "hello-actions");
    var tap = RedfinUI.button("Tap me", { cls: "pri" });
    var reset = RedfinUI.button("Reset");
    actions.append(tap, reset);
    var info = RedfinUI.card(
      RedfinUI.el("div", "hello-info", '<div class="row"><span class="grow">Module</span><span class="muted">org.redfin.demo.hello</span></div><div class="row"><span class="grow">Version</span><span class="muted">1.0.0</span></div><div class="row"><span class="grow">Kind</span><span class="muted">app (declarative)</span></div>'),
      RedfinUI.el("p", "hello-time", "")
    );
    b.append(hero, RedfinUI.card(stat, actions), info);

    var countEl = document.getElementById("count");
    var greeting = document.getElementById("greeting");
    var timeEl = info.querySelector(".hello-time");
    function paint() { if (countEl) countEl.textContent = String(count); }
    function tick() {
      var now = new Date();
      var hour = now.getHours();
      if (greeting) greeting.textContent = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
      if (timeEl) timeEl.textContent = "Local time: " + now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
    tap.onclick = function () {
      count += 1;
      try { localStorage.setItem("redfin.hello.count", String(count)); } catch (_) {}
      paint();
    };
    reset.onclick = function () {
      count = 0;
      try { localStorage.removeItem("redfin.hello.count"); } catch (_) {}
      paint();
    };
    paint(); tick();
    var timer = setInterval(tick, 30000);
    return function () { clearInterval(timer); };
  });
})();
