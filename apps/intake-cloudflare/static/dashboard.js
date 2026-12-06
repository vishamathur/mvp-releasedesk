// Public Release Desk live dashboard. Same-origin fetch only; renders with textContent and createElement (never HTML strings).
"use strict";
(function () {
  const REFRESH_MS = 60000;
  const STALE_MS = 30 * 60000;
  const RED_DAYS = 5;
  // Pipeline columns. Each lists the desk-summary stages it shows; "other" and "rejected" share the last column.
  const COLUMNS = [
    { title: "Intake", stages: ["intake"] },
    { title: "Discovery and scope", stages: ["discovery", "scope", "estimation"] },
    { title: "Proposal and finance", stages: ["proposal", "finance-approval"] },
    { title: "Security gate", stages: ["security-compliance-approval"] },
    { title: "Build and test", stages: ["repo-setup", "build", "test-gate"] },
    { title: "Release gate", stages: ["release-gate"] },
    { title: "Shipped or closed", stages: ["done", "rejected", "other"] },
  ];
  const STATUS_LABELS = {
    "in-progress": "In progress", "waiting-on-gate": "Waiting on a human decision", "waiting-on-requester": "Waiting on the requester",
    blocked: "Blocked", done: "Shipped", rejected: "Rejected",
  };
  const STAGE_NAMES = {
    intake: "Intake", discovery: "Discovery", scope: "Scope", estimation: "Estimation", proposal: "Proposal", "finance-approval": "Finance approval",
    "repo-setup": "Repo setup", "security-compliance-approval": "Security gate", build: "Build", "test-gate": "Test gate", "release-gate": "Release gate",
    done: "Done", rejected: "Rejected", other: "Other",
  };
  const DESK_ENTRY = "/desk#requests-h"; // the request's row on the public desk (the feed carries no PR or handover link)
  const UNNAMED = "Customer not named";
  const $ = (id) => document.getElementById(id);
  let lastGood = 0;

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  const days = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const dayText = (n) => (n === null ? "unknown time" : n === 0 ? "today" : n + (n === 1 ? " day" : " days"));

  function istStamp(ms) {
    const parts = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true })
      .formatToParts(new Date(ms)).forEach(function (p) { parts[p.type] = p.value; });
    return parts.day + " " + parts.month + ", " + parts.hour + ":" + parts.minute + " " + String(parts.dayPeriod || "").toUpperCase() + " IST";
  }
  function setState(text, warn) { const s = $("dash-state"); s.textContent = text; s.className = "live" + (warn ? " warn" : ""); }

  function colIndex(stage) {
    for (let i = 0; i < COLUMNS.length; i++) if (COLUMNS[i].stages.indexOf(stage) >= 0) return i;
    return COLUMNS.length - 1;
  }

  function card(r) {
    const closed = r.status === "done" || r.status === "rejected";
    const n = days(r.daysInStage);
    const tone = closed ? "green" : n !== null && n >= RED_DAYS ? "red" : "amber";
    const a = el("a", "card " + tone);
    a.href = DESK_ENTRY; a.target = "_blank"; a.rel = "noopener noreferrer";
    const t = el("div", "t"); t.appendChild(el("span", "", typeof r.label === "string" ? r.label : "Request"));
    t.appendChild(el("span", "badge", n === null ? "n/a" : n + " d"));
    a.appendChild(t);
    a.appendChild(el("div", "m", (r.type === "NC" ? "New customer" : r.type === "ER" ? "Enhancement" : "Request") + " · " + (typeof r.customer === "string" ? r.customer : UNNAMED)));
    const status = Object.prototype.hasOwnProperty.call(STATUS_LABELS, r.status) ? STATUS_LABELS[r.status] : "Unknown";
    const stage = Object.prototype.hasOwnProperty.call(STAGE_NAMES, r.stage) ? STAGE_NAMES[r.stage] : "Unknown";
    a.appendChild(el("div", "s", closed ? status + " · " + dayText(n) + (n === 0 ? "" : " ago") : status + " · " + stage + " · " + dayText(n)));
    if (!closed && Number.isInteger(r.openBlockers) && r.openBlockers > 0) a.appendChild(el("div", "m", r.openBlockers + " open release blocker" + (r.openBlockers === 1 ? "" : "s")));
    a.title = "Open the public desk";
    return a;
  }

  function render(d) {
    const reqs = Array.isArray(d.requests) ? d.requests : [];
    const t = d.totals || {};
    $("dash-summary").textContent = reqs.length + " request" + (reqs.length === 1 ? "" : "s") + " · " + (Number.isInteger(t.open) ? t.open : "?") + " open · " + (Number.isInteger(t.closed) ? t.closed : "?") + " closed";
    const board = $("dash-board"); clear(board);
    $("dash-empty").hidden = reqs.length > 0;
    if (reqs.length) {
      const head = el("div", "b-head"); head.setAttribute("role", "row");
      head.appendChild(el("div", "", ""));
      COLUMNS.forEach(function (c) { head.appendChild(el("div", "", c.title)); });
      board.appendChild(head);
      const lanes = []; const byName = Object.create(null);
      reqs.forEach(function (r) {
        const name = typeof r.customer === "string" && r.customer ? r.customer : UNNAMED;
        if (!byName[name]) { byName[name] = { name: name, rows: [] }; lanes.push(byName[name]); }
        byName[name].rows.push(r);
      });
      lanes.forEach(function (ln) {
        const lane = el("div", "lane"); lane.setAttribute("role", "row");
        const open = ln.rows.filter(function (r) { return r.status !== "done" && r.status !== "rejected"; }).length;
        const cust = el("div", "cust"); cust.setAttribute("role", "rowheader");
        cust.appendChild(el("b", "", ln.name)); cust.appendChild(el("span", "", open + " open · " + (ln.rows.length - open) + " closed"));
        lane.appendChild(cust);
        const cells = COLUMNS.map(function (c, i) { const x = el("div", "cell" + (i === COLUMNS.length - 1 ? " ship" : "")); x.setAttribute("role", "cell"); lane.appendChild(x); return x; });
        ln.rows.forEach(function (r) { cells[colIndex(r.stage)].appendChild(card(r)); });
        board.appendChild(lane);
      });
    }
    const gen = Date.parse(d.generatedAt);
    if (!Number.isFinite(gen)) { setState("Live · updated time unknown", true); return; }
    lastGood = Date.now();
    const stale = Date.now() - gen > STALE_MS;
    setState("Live · updated " + istStamp(gen) + (stale ? " · feed older than 30 minutes" : ""), stale);
  }

  async function load() {
    try {
      const res = await fetch("/api/desk-summary.json", { credentials: "omit", headers: { Accept: "application/json" } });
      if (res.status === 404) { setState("No summary has been published yet.", true); return; }
      if (!res.ok) { setState(lastGood ? "Reconnecting · showing the last update" : "The feed is unavailable right now. Retrying in a minute.", true); return; }
      const d = await res.json();
      if (!d || d.ok !== true || d.schema !== "desk-summary.v1") { setState("The feed is unavailable right now.", true); return; }
      render(d);
    } catch (_e) {
      setState(lastGood ? "Reconnecting · showing the last update" : "Could not reach the server. Retrying in a minute.", true);
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    load();
    setInterval(function () { if (!document.hidden) load(); }, REFRESH_MS);
    document.addEventListener("visibilitychange", function () { if (!document.hidden) load(); });
  });
})();
