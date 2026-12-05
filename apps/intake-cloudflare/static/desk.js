// Public Release Desk summary page. Same-origin fetch only; renders with textContent and createElement (never HTML strings).
"use strict";
(function () {
  const REFRESH_MS = 60000;
  const STALE_MS = 30 * 60000;
  const STAGE_LABELS = {
    intake: "Intake", discovery: "Discovery", scope: "Scope", estimation: "Estimation", proposal: "Proposal",
    "finance-approval": "Finance approval", "repo-setup": "Repo setup", "security-compliance-approval": "Security and compliance approval",
    build: "Build", "test-gate": "Test gate", "release-gate": "Release gate", done: "Done", rejected: "Rejected", other: "Other",
  };
  const STATUS_LABELS = {
    "in-progress": "In progress", "waiting-on-gate": "Waiting on a human decision", "waiting-on-requester": "Waiting on the requester",
    blocked: "Blocked", done: "Done", rejected: "Rejected",
  };
  const label = (map, key) => (Object.prototype.hasOwnProperty.call(map, key) ? map[key] : "Unknown");
  const num = (v) => (Number.isInteger(v) && v >= 0 ? String(v) : "unknown");
  const $ = (id) => document.getElementById(id);

  function cell(tag, text, scope) {
    const el = document.createElement(tag);
    el.textContent = text;
    if (scope) el.setAttribute("scope", scope);
    return el;
  }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function setState(text, cls) { const s = $("desk-state"); s.textContent = text; s.className = "state" + (cls ? " " + cls : ""); }

  function render(d) {
    const t = d.totals || {};
    const dl = $("desk-totals"); clear(dl);
    [["Requests", t.requests], ["Open", t.open], ["Closed", t.closed], ["Open release blockers", t.openBlockers], ["Blocker count unknown", t.blockersUnknown]]
      .forEach(function (p) { dl.appendChild(cell("dt", p[0])); dl.appendChild(cell("dd", num(p[1]))); });

    const sb = $("desk-stages").tBodies[0]; clear(sb);
    Object.keys(STAGE_LABELS).forEach(function (k) {
      const n = t.byStage && Number.isInteger(t.byStage[k]) ? t.byStage[k] : 0;
      if (n === 0) return;
      const tr = document.createElement("tr");
      tr.appendChild(cell("th", STAGE_LABELS[k], "row")); tr.appendChild(cell("td", String(n)));
      sb.appendChild(tr);
    });

    const rb = $("desk-requests").tBodies[0]; clear(rb);
    (Array.isArray(d.requests) ? d.requests : []).forEach(function (r) {
      const tr = document.createElement("tr");
      tr.appendChild(cell("th", typeof r.label === "string" ? r.label : "Request", "row"));
      tr.appendChild(cell("td", r.type === "ER" || r.type === "NC" ? r.type : "?"));
      tr.appendChild(cell("td", label(STAGE_LABELS, r.stage)));
      tr.appendChild(cell("td", label(STATUS_LABELS, r.status)));
      tr.appendChild(cell("td", num(r.daysInStage)));
      tr.appendChild(cell("td", num(r.openBlockers)));
      rb.appendChild(tr);
    });

    const gen = Date.parse(d.generatedAt);
    if (!Number.isFinite(gen)) { setState("Last updated: unknown", "warn"); return; }
    const when = new Date(gen).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
    if (Date.now() - gen > STALE_MS) setState("Last updated " + when + ". This summary may be out of date.", "warn");
    else setState("Last updated " + when + ".");
  }

  async function load() {
    try {
      const res = await fetch("/api/desk-summary.json", { credentials: "omit", headers: { Accept: "application/json" } });
      if (res.status === 404) { setState("No summary has been published yet.", "warn"); return; }
      if (!res.ok) { setState("The summary is unavailable right now. Retrying in a minute.", "warn"); return; }
      const d = await res.json();
      if (!d || d.ok !== true || d.schema !== "desk-summary.v1") { setState("The summary is unavailable right now.", "warn"); return; }
      render(d);
    } catch (_e) {
      setState("Could not reach the server. Retrying in a minute.", "warn");
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    load();
    setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
  });
})();
