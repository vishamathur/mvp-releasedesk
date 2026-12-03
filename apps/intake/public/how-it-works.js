// Public status and "How it works" page. No cookies, no third parties.
// Request lookup uses SHA-256 hashes. Recent runs may list public request IDs. No names or summaries.
(function () {
  "use strict";
  var data = null;
  var note = document.getElementById("snapshot-note");
  var PROCESS = { "PID-NC": "New build", "PID-ER": "Change to an existing service" };

  function fmt(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "unknown";
    return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST";
  }

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  function sha256(text) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(hex);
  }

  function setPill(el, kind, text) {
    if (!el) return;
    el.textContent = text;
    el.className = "pill is-" + kind;
  }

  function serviceKind(s) {
    if (s === "up") return "up";
    if (s === "down") return "down";
    return "unknown";
  }

  function serviceText(s) {
    if (s === "up") return "Up";
    if (s === "down") return "Down";
    return "Not checked yet";
  }

  function healthFrom(services) {
    var vals = [];
    Object.keys(services || {}).forEach(function (k) { vals.push(services[k] && services[k].status); });
    if (vals.indexOf("down") >= 0) return { health: "attention", healthLabel: "Attention needed" };
    if (vals.length && vals.every(function (s) { return s === "up"; })) return { health: "ok", healthLabel: "All services are up" };
    return { health: "unknown", healthLabel: "Status not fully checked" };
  }

  function paintHealth(services) {
    var card = document.getElementById("health-card");
    var label = document.getElementById("health-label");
    var h = healthFrom(services);
    if (data && data.healthLabel && !services) {
      h = { health: data.health || "unknown", healthLabel: data.healthLabel };
    }
    if (card) card.setAttribute("data-health", h.health);
    if (label) label.textContent = h.healthLabel;
    if (note && data) note.textContent = "As of " + fmt(data.generatedAt) + ". This snapshot is published with the site.";
  }

  function paintServices(services) {
    var items = document.querySelectorAll("#service-list li[data-service]");
    Array.prototype.forEach.call(items, function (li) {
      var id = li.getAttribute("data-service");
      var s = services && services[id] && services[id].status;
      setPill(li.querySelector("[data-status]"), serviceKind(s), serviceText(s));
    });
  }

  function paintTeam() {
    var items = document.querySelectorAll("#team-list li[data-bot]");
    Array.prototype.forEach.call(items, function (li) {
      var s = data && data.bots && data.bots[li.getAttribute("data-bot")];
      setPill(li.querySelector("[data-status]"), s === "up" ? "up" : "idle", s === "up" ? "Active" : "Waiting");
    });
  }

  function paintGates() {
    var items = document.querySelectorAll("#gate-list li[data-gate]");
    Array.prototype.forEach.call(items, function (li) {
      var g = data && data.gates && data.gates[li.getAttribute("data-gate")];
      var n = g && typeof g.waiting === "number" ? g.waiting : 0;
      var text = n === 0 ? "None waiting" : (n === 1 ? "1 request waiting" : String(n) + " requests waiting");
      setPill(li.querySelector("[data-status]"), n > 0 ? "wait" : "idle", text);
    });
  }

  function addRunRow(dl, k, v) {
    var dt = document.createElement("dt"); dt.textContent = k;
    var dd = document.createElement("dd"); dd.textContent = v;
    dl.appendChild(dt); dl.appendChild(dd);
  }

  function paintRuns() {
    var list = document.getElementById("run-list");
    if (!list) return;
    list.textContent = "";
    var rows = (data && data.recent) || [];
    if (!rows.length) {
      var empty = document.createElement("li");
      empty.className = "hiw-run-empty";
      empty.textContent = "No recent runs in the latest snapshot.";
      list.appendChild(empty);
      return;
    }
    rows.forEach(function (r) {
      var li = document.createElement("li");
      var h = document.createElement("h3");
      h.className = "hiw-run-id";
      h.textContent = r.id || "Unknown ID";
      var typ = document.createElement("p");
      typ.className = "hiw-run-type";
      typ.textContent = PROCESS[r.process] || r.process || "";
      var dl = document.createElement("dl");
      addRunRow(dl, "Stage", r.stage || "Unknown");
      addRunRow(dl, "Next approval", r.nextGate || "None");
      addRunRow(dl, "Outcome", r.status || "Unknown");
      addRunRow(dl, "Last update", fmt(r.updated));
      li.appendChild(h); li.appendChild(typ); li.appendChild(dl);
      list.appendChild(li);
    });
  }

  function row(dl, k, v) {
    var dt = document.createElement("dt"); dt.textContent = k;
    var dd = document.createElement("dd"); dd.textContent = v;
    dl.appendChild(dt); dl.appendChild(dd);
  }

  function show(result, entry) {
    var box = document.getElementById("req-result");
    box.textContent = "";
    box.hidden = false;
    if (!entry) { box.textContent = "No request with that ID in the latest snapshot. Check the ID, or ask FDE."; return; }
    var dl = document.createElement("dl");
    row(dl, "Status", entry.status);
    row(dl, "Current stage", entry.stage);
    row(dl, "Next approval", entry.nextGate || "None, this request is delivered");
    row(dl, "Last update", fmt(entry.updated));
    box.appendChild(dl);
  }

  function lookup() {
    var id = document.getElementById("req-id").value.trim().toUpperCase();
    var box = document.getElementById("req-result");
    if (!/^REQ-[A-Z0-9-]{4,60}$/.test(id)) { box.hidden = false; box.textContent = "Enter an ID that starts with REQ-."; return; }
    if (!data) { box.hidden = false; box.textContent = "Status is not available right now."; return; }
    sha256(id).then(function (h) { show(box, data.requests && data.requests[h]); });
  }

  document.getElementById("req-go").addEventListener("click", lookup);
  document.getElementById("req-id").addEventListener("keydown", function (e) { if (e.key === "Enter") lookup(); });

  fetch("how-it-works-data.json", { cache: "no-cache" })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (j) {
      data = j;
      var services = (data && data.services) ? Object.assign({}, data.services) : {};
      // This page and its data loaded, so the public site is up right now.
      services["intake-site"] = { status: "up", label: "Public site" };
      paintServices(services);
      paintHealth(services);
      paintTeam();
      paintGates();
      paintRuns();
    })
    .catch(function () {
      if (note) note.textContent = "Status is not available right now.";
      var card = document.getElementById("health-card");
      var label = document.getElementById("health-label");
      if (card) card.setAttribute("data-health", "attention");
      if (label) label.textContent = "Status data could not be loaded";
    });
})();
