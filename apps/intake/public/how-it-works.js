// Public "How it works" page: team status (up/idle) and a request lookup by ID. No cookies, no third parties.
// The data file holds SHA-256 hashes of request IDs, so IDs cannot be listed from it.
(function () {
  "use strict";
  var data = null;
  var note = document.getElementById("snapshot-note");

  function fmt(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "unknown";
    return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST";
  }

  function hex(buf) {
    return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  function sha256(text) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(hex);
  }

  function paintTeam() {
    var items = document.querySelectorAll("#team-list li[data-bot]");
    Array.prototype.forEach.call(items, function (li) {
      var pill = li.querySelector("[data-status]");
      var s = data && data.bots && data.bots[li.getAttribute("data-bot")];
      pill.textContent = s === "up" ? "up" : "idle";
      pill.className = "pill" + (s === "up" ? " up" : "");
    });
    if (note && data) note.textContent = "Status snapshot from " + fmt(data.generatedAt) + ". It updates when the site is next published.";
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
    .then(function (j) { data = j; paintTeam(); })
    .catch(function () { if (note) note.textContent = "Live status is not available right now."; });
})();
