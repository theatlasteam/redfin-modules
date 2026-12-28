"use strict";
/* Proxy — Throne-style sing-box profile manager.
 *
 * Profiles are parsed from share links / subscriptions, stored in
 * localStorage, and turned into a sing-box config (TUN inbound) that is
 * POSTed to the local proxy-supervisor service (127.0.0.1:17890), which
 * owns the sing-box process. The web app never touches /dev/net/tun itself.
 */

const SUPERVISOR = "http://127.0.0.1:17890";
const STORE_KEY = "redfin.proxy.v1";

function uid() {
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function safeDecode(s) {
  try { return decodeURIComponent(String(s)); } catch (e) { return String(s); }
}

function b64decode(str) {
  let s = String(str).trim().replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  try {
    return decodeURIComponent(Array.prototype.map.call(bin, function (c) {
      return "%" + ("00" + c.charCodeAt(0).toString(16)).slice(-2);
    }).join(""));
  } catch (e) { return bin; }
}

function b64encodeUtf8(str) {
  const bytes = new TextEncoder().encode(String(str));
  let bin = "";
  bytes.forEach(function (b) { bin += String.fromCharCode(b); });
  return btoa(bin);
}

function splitList(v) {
  if (Array.isArray(v)) return v.map(String).filter(Boolean);
  if (typeof v !== "string") return [];
  return v.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
}

function wantInsecure(p) {
  return p.insecure === "1" || p.allowInsecure === "1" || p.allow_insecure === "1";
}

function tlsFromParams(p, server) {
  const sec = String(p.security || "").toLowerCase();
  if (sec !== "tls" && sec !== "reality") return undefined;
  const tls = { enabled: true };
  const sni = p.sni || p.peer || p.host;
  if (sni) tls.server_name = sni;
  if (wantInsecure(p)) tls.insecure = true;
  const alpn = splitList(p.alpn);
  if (alpn.length) tls.alpn = alpn;
  if (p.fp) tls.utls = { enabled: true, fingerprint: p.fp };
  if (sec === "reality") {
    tls.reality = { enabled: true };
    if (p.pbk) tls.reality.public_key = p.pbk;
    if (p.sid) tls.reality.short_id = p.sid;
  }
  return tls;
}

function transportFromParams(p) {
  const net = String(p.type || p.net || "tcp").toLowerCase();
  if (net === "ws") {
    const t = { type: "ws", path: p.path || "/" };
    if (p.host) t.headers = { Host: p.host };
    return t;
  }
  if (net === "grpc") {
    return { type: "grpc", service_name: p.serviceName || p.path || "" };
  }
  if (net === "httpupgrade") {
    const t = { type: "httpupgrade", path: p.path || "/" };
    if (p.host) t.host = p.host;
    return t;
  }
  if (net === "http" || net === "h2") {
    const t = { type: "http", path: p.path || "/" };
    if (p.host) t.host = [p.host];
    return t;
  }
  if (net === "tcp" || net === "raw" || net === "") return undefined;
  throw new Error("unsupported transport: " + net);
}

function paramsOf(u) {
  const o = {};
  u.searchParams.forEach(function (v, k) { o[k] = v; });
  return o;
}

function nameFrom(u, server, port) {
  const n = safeDecode(u.hash.replace(/^#/, "")).trim();
  return n || (server + ":" + port);
}

function parseVless(u) {
  const p = paramsOf(u);
  const server = u.hostname;
  const port = parseInt(u.port || "443", 10);
  const outbound = {
    type: "vless",
    server: server,
    server_port: port,
    uuid: safeDecode(u.username),
  };
  if (p.flow) outbound.flow = p.flow;
  const tls = tlsFromParams(p, server);
  if (tls) outbound.tls = tls;
  const tr = transportFromParams(p);
  if (tr) outbound.transport = tr;
  return { type: "vless", name: nameFrom(u, server, port), server: server, port: port, outbound: outbound };
}

function parseTrojan(u) {
  const p = paramsOf(u);
  const server = u.hostname;
  const port = parseInt(u.port || "443", 10);
  const tls = tlsFromParams(Object.assign({}, p, { security: p.security || "tls" }), server);
  const outbound = {
    type: "trojan",
    server: server,
    server_port: port,
    password: safeDecode(u.username),
    tls: tls,
  };
  const tr = transportFromParams(p);
  if (tr) outbound.transport = tr;
  return { type: "trojan", name: nameFrom(u, server, port), server: server, port: port, outbound: outbound };
}

function parseVmess(raw) {
  const json = JSON.parse(b64decode(raw.slice("vmess://".length)));
  const server = String(json.add || "");
  const port = parseInt(json.port || "443", 10);
  if (!server || !json.id) throw new Error("vmess link missing add/id");
  const outbound = {
    type: "vmess",
    server: server,
    server_port: port,
    uuid: String(json.id),
    alter_id: parseInt(json.aid || "0", 10) || 0,
  };
  if (json.scy && json.scy !== "auto") outbound.security = String(json.scy);
  if (String(json.tls || "").toLowerCase() === "tls") {
    const tls = { enabled: true };
    const sni = json.sni || json.host || server;
    if (sni) tls.server_name = String(sni);
    const alpn = splitList(json.alpn);
    if (alpn.length) tls.alpn = alpn;
    if (json.fp) tls.utls = { enabled: true, fingerprint: String(json.fp) };
    outbound.tls = tls;
  }
  const net = String(json.net || "tcp").toLowerCase();
  if (net === "ws") {
    outbound.transport = { type: "ws", path: json.path || "/" };
    if (json.host) outbound.transport.headers = { Host: String(json.host) };
  } else if (net === "grpc") {
    outbound.transport = { type: "grpc", service_name: String(json.path || "") };
  } else if (net === "h2") {
    outbound.transport = { type: "http", path: json.path || "/" };
    if (json.host) outbound.transport.host = [String(json.host)];
  } else if (net !== "tcp" && net !== "raw" && net !== "") {
    throw new Error("unsupported vmess transport: " + net);
  }
  return { type: "vmess", name: String(json.ps || (server + ":" + port)), server: server, port: port, outbound: outbound };
}

function parseHostPort(hostport) {
  hostport = hostport.trim();
  if (hostport.startsWith("[")) {
    const close = hostport.indexOf("]");
    const host = hostport.slice(1, close);
    const port = parseInt(hostport.slice(close + 2), 10);
    return { server: host, port: port };
  }
  const idx = hostport.lastIndexOf(":");
  if (idx < 0) throw new Error("ss link missing port");
  return { server: hostport.slice(0, idx), port: parseInt(hostport.slice(idx + 1), 10) };
}

function parseShadowsocks(raw) {
  const rest = raw.slice("ss://".length);
  const hashIdx = rest.indexOf("#");
  const main = (hashIdx >= 0 ? rest.slice(0, hashIdx) : rest).replace(/\/$/, "");
  const name = hashIdx >= 0 ? safeDecode(rest.slice(hashIdx + 1)).trim() : "";
  const qIdx = main.indexOf("?");
  const mainNoQuery = qIdx >= 0 ? main.slice(0, qIdx) : main;
  if (qIdx >= 0 && /plugin=/.test(main.slice(qIdx))) {
    throw new Error("ss plugin links are not supported yet");
  }
  let methodPass = "";
  let hostport = "";
  const at = mainNoQuery.lastIndexOf("@");
  if (at > 0) {
    let user = safeDecode(mainNoQuery.slice(0, at));
    if (user.indexOf(":") < 0) {
      try { user = b64decode(user); } catch (e) { /* keep raw */ }
    }
    methodPass = user;
    hostport = mainNoQuery.slice(at + 1);
  } else {
    const dec = b64decode(mainNoQuery);
    const at2 = dec.lastIndexOf("@");
    if (at2 < 0) throw new Error("ss link missing @");
    methodPass = dec.slice(0, at2);
    hostport = dec.slice(at2 + 1);
  }
  const colon = methodPass.indexOf(":");
  if (colon < 0) throw new Error("ss link missing method:password");
  const hp = parseHostPort(hostport);
  const outbound = {
    type: "shadowsocks",
    server: hp.server,
    server_port: hp.port,
    method: methodPass.slice(0, colon),
    password: methodPass.slice(colon + 1),
  };
  return {
    type: "shadowsocks",
    name: name || (hp.server + ":" + hp.port),
    server: hp.server,
    port: hp.port,
    outbound: outbound,
  };
}

function parseHysteria2(u) {
  const p = paramsOf(u);
  const server = u.hostname;
  const port = parseInt(u.port || "443", 10);
  const tls = { enabled: true };
  const sni = p.sni || p.peer || server;
  if (sni) tls.server_name = sni;
  if (wantInsecure(p)) tls.insecure = true;
  const alpn = splitList(p.alpn);
  if (alpn.length) tls.alpn = alpn;
  const outbound = {
    type: "hysteria2",
    server: server,
    server_port: port,
    password: safeDecode(u.username),
    tls: tls,
  };
  if (String(p.obfs || "").toLowerCase() === "salamander" && p["obfs-password"]) {
    outbound.obfs = { type: "salamander", password: p["obfs-password"] };
  }
  const up = parseFloat(p.upmbps || p.up || "");
  const down = parseFloat(p.downmbps || p.down || "");
  if (up > 0) outbound.up_mbps = up;
  if (down > 0) outbound.down_mbps = down;
  return { type: "hysteria2", name: nameFrom(u, server, port), server: server, port: port, outbound: outbound };
}

function parseTuic(u) {
  const p = paramsOf(u);
  const server = u.hostname;
  const port = parseInt(u.port || "443", 10);
  /* URL splits userinfo at the first ':' into username/password, but some
     share links percent-encode the colon — handle both shapes. */
  let uuid = safeDecode(u.username);
  let password = safeDecode(u.password || "");
  const colon = uuid.indexOf(":");
  if (colon >= 0) {
    password = uuid.slice(colon + 1) + password;
    uuid = uuid.slice(0, colon);
  }
  const tls = { enabled: true };
  const sni = p.sni || server;
  if (sni) tls.server_name = sni;
  if (wantInsecure(p)) tls.insecure = true;
  const alpn = splitList(p.alpn);
  if (alpn.length) tls.alpn = alpn;
  const outbound = {
    type: "tuic",
    server: server,
    server_port: port,
    uuid: uuid,
    password: password,
    tls: tls,
  };
  if (p.congestion_control) outbound.congestion_control = p.congestion_control;
  if (p.udp_relay_mode) outbound.udp_relay_mode = p.udp_relay_mode;
  return { type: "tuic", name: nameFrom(u, server, port), server: server, port: port, outbound: outbound };
}

const SCHEMES = ["vless", "vmess", "trojan", "ss", "hysteria2", "tuic"];

function parseShareLink(line) {
  const raw = String(line || "").trim();
  if (!raw) throw new Error("empty link");
  const lower = raw.toLowerCase();
  let parsed;
  if (lower.startsWith("vmess://")) parsed = parseVmess(raw);
  else if (lower.startsWith("ss://")) parsed = parseShadowsocks(raw);
  else if (lower.startsWith("vless://")) parsed = parseVless(new URL(raw));
  else if (lower.startsWith("trojan://")) parsed = parseTrojan(new URL(raw));
  else if (lower.startsWith("hysteria2://")) parsed = parseHysteria2(new URL(raw));
  else if (lower.startsWith("tuic://")) parsed = parseTuic(new URL(raw));
  else throw new Error("unsupported link scheme");
  parsed.id = uid();
  parsed.raw = raw;
  return parsed;
}

function isShareLine(line) {
  return SCHEMES.some(function (s) { return line.toLowerCase().startsWith(s + "://"); });
}

function parseSubscription(text) {
  let lines = String(text || "").split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
  if (!lines.some(isShareLine)) {
    try {
      const dec = b64decode(lines.join(""));
      const decLines = dec.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean);
      if (decLines.some(isShareLine)) lines = decLines;
    } catch (e) { /* treat input as-is */ }
  }
  const profiles = [];
  const errors = [];
  lines.forEach(function (line) {
    if (!isShareLine(line)) { errors.push("skipped non-link line"); return; }
    try { profiles.push(parseShareLink(line)); }
    catch (e) { errors.push(String(e && e.message || e)); }
  });
  return { profiles: profiles, errors: errors };
}

function buildSingBoxConfig(profile) {
  const outbound = JSON.parse(JSON.stringify(profile.outbound));
  outbound.tag = "proxy";
  return {
    log: { level: "info", timestamp: true },
    dns: {
      servers: [
        { tag: "remote", type: "https", server: "1.1.1.1", path: "/dns-query", detour: "proxy" },
        { tag: "local", type: "local" },
      ],
      final: "remote",
    },
    inbounds: [
      {
        type: "tun",
        tag: "tun-in",
        interface_name: "redfin0",
        address: ["172.19.0.1/30"],
        mtu: 1400,
        auto_route: true,
        strict_route: false,
        stack: "mixed",
      },
    ],
    outbounds: [outbound, { type: "direct", tag: "direct" }],
    route: {
      rules: [
        { action: "sniff" },
        { protocol: "dns", action: "hijack-dns" },
        { ip_is_private: true, outbound: "direct" },
      ],
      final: "proxy",
      auto_detect_interface: true,
    },
  };
}

/* ---------------- state + UI ---------------- */

const $ = function (id) { return document.getElementById(id); };

let state = { profiles: [], selectedId: null };
let supStatus = null;
let filterText = "";
let busy = false;

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      if (data && Array.isArray(data.profiles)) {
        state = { profiles: data.profiles, selectedId: data.selectedId || null };
      }
    }
  } catch (e) { /* fresh state */ }
}

function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* storage unavailable */ }
}

function selectedProfile() {
  return state.profiles.find(function (p) { return p.id === state.selectedId; }) || null;
}

function switchTab(name) {
  document.querySelectorAll(".seg-btn").forEach(function (b) {
    b.classList.toggle("on", b.dataset.tab === name);
  });
  ["profiles", "import", "tools"].forEach(function (t) {
    const el = $("tab-" + t);
    if (el) el.hidden = t !== name;
  });
}

function setNotice(text, kind) {
  const n = $("notice");
  if (!n) return;
  if (!text) {
    n.hidden = true;
    n.textContent = "";
    n.dataset.kind = "";
    return;
  }
  n.hidden = false;
  n.dataset.kind = kind || "info";
  n.textContent = text;
}

function setBusy(b) {
  busy = b;
  const btn = $("connectBtn");
  if (!btn) return;
  btn.disabled = b;
  if (b) btn.textContent = supStatus && supStatus.running ? "Disconnecting…" : "Connecting…";
  else btn.textContent = supStatus && supStatus.running ? "Disconnect" : "Connect";
}

function updateSupervisorInfo() {
  const el = $("supInfo");
  if (!el) return;
  if (!supStatus) {
    el.textContent =
      "Supervisor: unreachable\n" +
      "The local proxy-supervisor service (127.0.0.1:17890) is not answering.\n" +
      "On device that usually means the module service is stopped —\n" +
      "restart the Proxy service, then tap Retry.";
    return;
  }
  const lines = [
    "Supervisor: " + (supStatus.running ? "running (pid " + supStatus.pid + ")" : "stopped"),
    "sing-box: " + (supStatus.singbox_present
      ? "present" + (supStatus.version ? " — " + supStatus.version : "")
      : "missing") +
      (supStatus.downloading ? " (downloading…)" : ""),
    "config: " + (supStatus.config_present ? "saved" : "none yet"),
  ];
  el.textContent = lines.join("\n");
}

function refreshSummary() {
  const nameEl = $("currentName");
  const addrEl = $("currentAddr");
  const hintEl = $("currentHint");
  if (!nameEl) return;
  const sel = selectedProfile();
  if (sel) {
    nameEl.textContent = sel.name;
    addrEl.textContent = sel.type.toUpperCase() + " · " + sel.server + ":" + sel.port;
  } else {
    nameEl.textContent = "No profile selected";
    addrEl.textContent = state.profiles.length
      ? "Tap a profile below to select it."
      : "Import a subscription or paste a share link to get started.";
  }
  if (hintEl) {
    if (!supStatus) hintEl.textContent = "Supervisor service unreachable — Connect won't work until it is running. Tap the status pill to retry.";
    else if (supStatus.downloading) hintEl.textContent = "First run: downloading sing-box… this can take a minute on slow Wi-Fi.";
    else hintEl.textContent = "";
  }
}

function setStatus(kind, text) {
  const dot = $("statusDot"); const label = $("statusText");
  if (dot) dot.dataset.state = kind;
  if (label) label.textContent = text;
  const btn = $("connectBtn");
  if (btn && !busy) btn.textContent = supStatus && supStatus.running ? "Disconnect" : "Connect";
  updateSupervisorInfo();
  refreshSummary();
}

function sup(path, opts) {
  opts = opts || {};
  const timeout = opts.timeout || 4000;
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, timeout);
  const init = { method: opts.method || "GET", signal: ctrl.signal };
  if (opts.body) {
    init.body = opts.body;
    init.headers = { "Content-Type": "application/json" };
  }
  return fetch(SUPERVISOR + path, init).then(function (r) {
    return r.text().then(function (txt) {
      let data = null;
      try { data = JSON.parse(txt); } catch (e) { data = { text: txt }; }
      if (!r.ok) throw new Error((data && data.error) || ("HTTP " + r.status));
      return data;
    });
  }).finally(function () { clearTimeout(timer); });
}

async function refreshStatus() {
  try {
    supStatus = await sup("/status");
    if (supStatus.downloading) setStatus("downloading", "Downloading…");
    else if (supStatus.running) setStatus("on", "Connected");
    else if (!supStatus.singbox_present) setStatus("downloading", "Installing…");
    else setStatus("off", "Disconnected");
  } catch (e) {
    supStatus = null;
    setStatus("err", "Offline");
  }
}

async function refreshLog() {
  const view = $("logView");
  if (!view) return;
  try {
    const r = await fetch(SUPERVISOR + "/log");
    view.textContent = (await r.text()).trim() || "(log is empty)";
  } catch (e) {
    view.textContent = "Supervisor unreachable — the sing-box log lives at /data/redfin/modules/org.redfin.mod.proxy/sing-box.log on device.";
  }
}

function profileMatches(p, q) {
  if (!q) return true;
  const hay = (p.name + " " + p.server + " " + p.type + " " + p.port).toLowerCase();
  return hay.indexOf(q.toLowerCase()) >= 0;
}

function renderProfiles() {
  const list = $("list");
  if (!list) return;
  list.textContent = "";
  const filtered = state.profiles.filter(function (p) { return profileMatches(p, filterText); });

  filtered.forEach(function (p) {
    const row = document.createElement("div");
    row.className = "profile" + (p.id === state.selectedId ? " selected" : "");
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");

    const selDot = document.createElement("span");
    selDot.className = "sel-dot";

    const chip = document.createElement("span");
    chip.className = "chip";
    chip.dataset.type = p.type === "shadowsocks" ? "shadowsocks" : p.type;
    chip.textContent = p.type === "shadowsocks" ? "SS" : p.type.toUpperCase();

    const meta = document.createElement("span");
    meta.className = "meta";
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = p.name;
    const addr = document.createElement("span");
    addr.className = "addr";
    addr.textContent = p.server + ":" + p.port;
    meta.appendChild(name);
    meta.appendChild(addr);

    const del = document.createElement("button");
    del.className = "del";
    del.type = "button";
    del.textContent = "×";
    del.setAttribute("aria-label", "Delete profile");
    del.addEventListener("click", function (ev) {
      ev.stopPropagation();
      state.profiles = state.profiles.filter(function (x) { return x.id !== p.id; });
      if (state.selectedId === p.id) {
        state.selectedId = state.profiles.length ? state.profiles[0].id : null;
      }
      saveState(); renderProfiles();
    });

    function select() {
      state.selectedId = p.id;
      saveState(); renderProfiles();
    }
    row.appendChild(selDot);
    row.appendChild(chip);
    row.appendChild(meta);
    row.appendChild(del);
    row.addEventListener("click", select);
    row.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); select(); }
    });
    list.appendChild(row);
  });

  if (state.profiles.length && filtered.length === 0) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "No profiles match \"" + filterText + "\".";
    list.appendChild(none);
  }

  const empty = $("emptyState");
  if (empty) empty.hidden = state.profiles.length > 0;

  const filterBox = $("filterBox");
  if (filterBox) filterBox.hidden = state.profiles.length <= 3 && !filterText;

  const count = $("count");
  if (count) {
    count.textContent = state.profiles.length
      ? (filtered.length !== state.profiles.length
          ? filtered.length + " of " + state.profiles.length
          : state.profiles.length + " profile(s)")
      : "";
  }

  const preview = $("configPreview");
  if (preview) {
    const sel = selectedProfile();
    preview.textContent = sel
      ? JSON.stringify(buildSingBoxConfig(sel), null, 2)
      : "(select a profile to preview its generated config)";
  }
  refreshSummary();
}

function importText(text, sourceLabel) {
  const result = parseSubscription(text);
  const seen = {};
  state.profiles.forEach(function (p) { seen[p.raw] = true; });
  const fresh = result.profiles.filter(function (p) { return !seen[p.raw]; });
  state.profiles = state.profiles.concat(fresh);
  if (fresh.length && !selectedProfile()) state.selectedId = fresh[0].id;
  saveState();
  renderProfiles();
  const msg =
    (sourceLabel ? sourceLabel + ": " : "") +
    "imported " + fresh.length + " profile(s)" +
    (result.profiles.length - fresh.length ? " (" + (result.profiles.length - fresh.length) + " already present)" : "") +
    (result.errors.length ? " · " + result.errors.length + " line(s) skipped: " + result.errors[0] : "");
  setNotice(msg, fresh.length ? (result.errors.length ? "warn" : "ok") : "err");
  if (fresh.length) switchTab("profiles");
  return fresh.length;
}

async function fetchSubscriptionText(url) {
  try {
    const d = await sup("/fetch", {
      method: "POST",
      body: JSON.stringify({ url: url }),
      timeout: 25000,
    });
    if (d && typeof d.text === "string" && d.text.trim()) return d.text;
    throw new Error("empty response from supervisor fetch");
  } catch (e) {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.text();
  }
}

function sampleLinks() {
  const vmessObj = {
    v: "2", ps: "Sample VMess WS", add: "example.com", port: "443",
    id: "b831381d-6324-4d53-ad4f-8cda48b30811", aid: "0", scy: "auto",
    net: "ws", type: "none", host: "cdn.example.com", path: "/ray",
    tls: "tls", sni: "example.com",
  };
  return [
    "vless://b831381d-6324-4d53-ad4f-8cda48b30811@example.com:443?encryption=none&security=reality&pbk=example-public-key&fp=chrome&sni=example.com&type=tcp&flow=xtls-rprx-vision#Sample%20VLESS%20Reality",
    "trojan://s3cret-pass@example.com:443?sni=example.com&fp=chrome#Sample%20Trojan",
    "ss://" + b64encodeUtf8("aes-128-gcm:s3cret-pass") + "@example.com:8388#Sample%20Shadowsocks",
    "vmess://" + b64encodeUtf8(JSON.stringify(vmessObj)),
    "hysteria2://s3cret-pass@example.com:443?sni=example.com&insecure=1#Sample%20Hysteria2",
  ].join("\n");
}

function loadSamples() {
  importText(sampleLinks(), "Samples");
}

async function onConnectToggle() {
  try {
    if (supStatus && supStatus.running) {
      setBusy(true);
      await sup("/stop", { method: "POST", body: "{}" });
      setNotice("Disconnected — sing-box stopped and system routes restored.", "ok");
    } else {
      const sel = selectedProfile();
      if (!sel) {
        setNotice("No profile selected — pick one in the Profiles tab first.", "err");
        switchTab("profiles");
        return;
      }
      setBusy(true);
      const config = buildSingBoxConfig(sel);
      await sup("/apply", { method: "POST", body: JSON.stringify(config), timeout: 15000 });
      setNotice("Connected to \"" + sel.name + "\" via sing-box TUN. If traffic doesn't flow, open Tools → sing-box log.", "ok");
      refreshLog();
    }
  } catch (e) {
    setNotice("Error: " + (e && e.message ? e.message : e) + " — is the proxy supervisor service running? See Tools → Supervisor.", "err");
  } finally {
    setBusy(false);
    refreshStatus();
  }
}

function init() {
  if (!$("connectBtn")) return;
  loadState();
  renderProfiles();
  refreshStatus();
  setInterval(refreshStatus, 3000);

  document.querySelectorAll(".seg-btn").forEach(function (b) {
    b.addEventListener("click", function () { switchTab(b.dataset.tab); });
  });

  $("statusPill").addEventListener("click", function () { refreshStatus(); });
  $("retryBtn").addEventListener("click", function () {
    setNotice("Checking supervisor…", "info");
    refreshStatus();
  });

  $("connectBtn").addEventListener("click", onConnectToggle);

  const filterBox = $("filterBox");
  if (filterBox) {
    filterBox.addEventListener("input", function () {
      filterText = filterBox.value.trim();
      renderProfiles();
    });
  }

  $("scanBtn").addEventListener("click", function () {
    setNotice("QR scanning needs a camera — Redfin has no camera service yet. Paste the link or subscription URL instead; it ends up in the same place.", "warn");
  });

  $("sampleBtn").addEventListener("click", loadSamples);
  const emptySample = $("emptySampleBtn");
  if (emptySample) emptySample.addEventListener("click", loadSamples);
  const emptyImport = $("emptyImportBtn");
  if (emptyImport) emptyImport.addEventListener("click", function () {
    switchTab("import");
    const u = $("subUrl");
    if (u && u.focus) u.focus();
  });

  $("addBtn").addEventListener("click", function () {
    const box = $("pasteBox");
    const text = box.value.trim();
    if (!text) {
      setNotice("Paste at least one share link first.", "warn");
      return;
    }
    importText(text, "Pasted links");
    box.value = "";
  });

  $("clearBtn").addEventListener("click", async function () {
    if (supStatus && supStatus.running) {
      try { await sup("/stop", { method: "POST", body: "{}" }); } catch (e) { /* ignore */ }
    }
    state = { profiles: [], selectedId: null };
    saveState();
    renderProfiles();
    setNotice("All profiles cleared.", "ok");
    refreshStatus();
  });

  $("subBtn").addEventListener("click", async function () {
    const url = $("subUrl").value.trim();
    if (!url) {
      setNotice("Paste a subscription URL first.", "warn");
      return;
    }
    setNotice("Fetching subscription…", "info");
    try {
      const text = await fetchSubscriptionText(url);
      importText(text, "Subscription");
    } catch (e) {
      setNotice("Fetch failed: " + (e && e.message ? e.message : e) + " — check the URL and connection, or paste the subscription contents instead.", "err");
    }
  });

  $("logBtn").addEventListener("click", refreshLog);

  $("copyCfgBtn").addEventListener("click", async function () {
    const text = $("configPreview").textContent || "";
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Config copied to clipboard.", "ok");
    } catch (e) {
      setNotice("Clipboard unavailable here — long-press the config text to copy it manually.", "warn");
    }
  });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
}

if (typeof window !== "undefined") {
  window.RedfinProxy = {
    SUPERVISOR: SUPERVISOR,
    parseShareLink: parseShareLink,
    parseSubscription: parseSubscription,
    buildSingBoxConfig: buildSingBoxConfig,
    sampleLinks: sampleLinks,
  };
}
