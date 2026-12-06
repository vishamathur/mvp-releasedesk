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
  const BOT_NAMES = { lead: "Lead", fde: "FDE", "change-analyst": "Change Analyst", standards: "Standards", security: "Security", builder: "Builder", log: "Log", human: "Human", other: "Other" };
  const KIND_NAMES = { "stage-handoff": "Stage handoff", "stage-return": "Stage return", consult: "Consult", "consult-return": "Consult return", "build-result": "Build result", reject: "Rejected" };
  const GATE_NAMES = { proposal: "Proposal", "finance-approval": "Finance approval", "security-compliance-approval": "Security gate", "release-gate": "Release gate", combined: "Finance and security (combined)", other: "Other gate" };
  const DECISION_NAMES = { approved: "Approved", rejected: "Rejected", waived: "Waived", withdrawn: "Withdrawn", other: "Recorded" };
  const name = (map, k, d) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : d);
  let openCard = null; // label of the request whose own timeline is expanded under its lane
  let lastReqs = [];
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
  function istShort(iso) {
    if (typeof iso !== "string") return "time not logged";
    const ms = Date.parse(iso.replace("Z", ":00Z"));
    if (!Number.isFinite(ms)) return "time not logged";
    const p = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(ms)).forEach(function (x) { p[x.type] = x.value; });
    return p.day + " " + p.month + ", " + p.hour + ":" + p.minute + " " + String(p.dayPeriod || "").toUpperCase();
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
    const a = el("button", "card " + tone + (openCard === r.label ? " sel" : ""));
    a.type = "button"; a.setAttribute("aria-expanded", openCard === r.label ? "true" : "false");
    a.addEventListener("click", function () { openCard = openCard === r.label ? null : r.label; render(lastD, true); const p = document.querySelector(".lane-panel"); if (openCard && p && p.scrollIntoView) p.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
    const t = el("div", "t"); t.appendChild(el("span", "", typeof r.label === "string" ? r.label : "Request"));
    t.appendChild(el("span", "badge", n === null ? "n/a" : n + " d"));
    a.appendChild(t);
    a.appendChild(el("div", "m", (r.type === "NC" ? "New customer" : r.type === "ER" ? "Enhancement" : "Request") + " · " + (typeof r.customer === "string" ? r.customer : UNNAMED)));
    const status = Object.prototype.hasOwnProperty.call(STATUS_LABELS, r.status) ? STATUS_LABELS[r.status] : "Unknown";
    const stage = Object.prototype.hasOwnProperty.call(STAGE_NAMES, r.stage) ? STAGE_NAMES[r.stage] : "Unknown";
    a.appendChild(el("div", "s", closed ? status + " · " + dayText(n) + (n === 0 ? "" : " ago") : status + " · " + stage + " · " + dayText(n)));
    const tl = r.timeline;
    if (tl && Number.isInteger(tl.handoverCount)) {
      const g = Array.isArray(tl.gates) ? tl.gates.length : 0;
      const last = g ? tl.gates[g - 1] : null;
      a.appendChild(el("div", "m", tl.handoverCount + " handovers · " + g + " gate decision" + (g === 1 ? "" : "s")));
      if (last) a.appendChild(el("div", "m", name(GATE_NAMES, last[1], "Gate") + " " + name(DECISION_NAMES, last[2], "recorded").toLowerCase() + " by " + (last[3] === "Vishal" ? "Vishal" : last[3].indexOf("rule:") === 0 ? last[3] : "a person")));
    }
    if (!closed && Number.isInteger(r.openBlockers) && r.openBlockers > 0) a.appendChild(el("div", "m", r.openBlockers + " open release blocker" + (r.openBlockers === 1 ? "" : "s")));
    a.appendChild(el("div", "more", openCard === r.label ? "Hide timeline" : "Show timeline"));
    return a;
  }

  function th(row, texts) { texts.forEach(function (t) { row.appendChild(el("th", "", t)); }); return row; }
  function td(row, texts) { texts.forEach(function (t) { row.appendChild(el("td", "", t)); }); return row; }
  function table(cap, heads, rows) {
    const t = el("table", "tlt"); t.appendChild(el("caption", "sr", cap));
    const hd = el("thead"); hd.appendChild(th(el("tr"), heads)); t.appendChild(hd);
    const b = el("tbody"); rows.forEach(function (r) { b.appendChild(td(el("tr"), r)); }); t.appendChild(b);
    return t;
  }
  function renderTimelines(reqs) {
    const host = $("dash-handovers"); clear(host);
    const withTl = reqs.filter(function (r) { return r.timeline && Array.isArray(r.timeline.handovers); });
    let openIdx = -1;
    withTl.forEach(function (r, i) { if (r.timeline.gates.length > 0) openIdx = i; });
    withTl.forEach(function (r, i) {
      const tl = r.timeline;
      const d = el("details", "tl"); if (i === openIdx) d.open = true;
      const sm = el("summary", "", r.label + " · " + (typeof r.customer === "string" ? r.customer : UNNAMED) + " · " + tl.handoverCount + " handovers · " + tl.gates.length + " gate decisions" + (tl.events.length ? " · " + tl.events.length + " merge or deploy" : "") + " · " + tl.anomalies + " log flag" + (tl.anomalies === 1 ? "" : "s"));
      d.appendChild(sm);
      d.appendChild(timelineBody(r)); host.appendChild(d);
    });
    if (!withTl.length) host.appendChild(el("p", "empty", "Handover history appears here once the feed carries it."));
  }
  function timelineBody(r) {
      const tl = r.timeline;
      const body = el("div", "tlb");
      body.appendChild(el("h4", "", "Handovers, each distinct hop at its first appearance"));
      body.appendChild(table("Handovers for " + r.label, ["First seen (IST)", "From", "To", "Kind", "Stage", "Times"],
        tl.handovers.map(function (h) { return [istShort(h[0]), name(BOT_NAMES, h[1], "Other"), name(BOT_NAMES, h[2], "Other"), name(KIND_NAMES, h[3], "Handover"), h[4] ? name(STAGE_NAMES, h[4], "Other") : "n/a", String(h[5])]; })));
      if (tl.gates.length) {
        body.appendChild(el("h4", "", "Gate decisions"));
        body.appendChild(table("Gate decisions for " + r.label, ["When (IST)", "Gate", "Decision", "Decided by"],
          tl.gates.map(function (g) { return [istShort(g[0]), name(GATE_NAMES, g[1], "Gate"), name(DECISION_NAMES, g[2], "Recorded"), g[3] === "Vishal" ? "Vishal" : g[3].indexOf("rule:") === 0 ? g[3] : "A person"]; })));
      }
      if (tl.events.length) {
        body.appendChild(el("h4", "", "Merges and deploys"));
        body.appendChild(table("Merges and deploys for " + r.label, ["When (IST)", "Event"], tl.events.map(function (e) { return [istShort(e[0]), e[1] === "deploy" ? "Deploy" : "Merge"]; })));
      }
      return body;
  }

  // ---- visuals built from the feed (DOM only) ----
  const SPEC_NAMES = { "change-analyst": "Change Analyst", standards: "Standards", security: "Security" };
  const isoMs = (iso) => (typeof iso === "string" ? Date.parse(iso.replace("Z", ":00Z")) : NaN);
  const hhmm = (ms) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(ms)).toUpperCase();
  const cost = (micro) => { const v = micro / 1e6; return "$" + (v < 0.01 ? v.toFixed(4) : v.toFixed(2)); };
  const kfmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
  function bar(label, sub, pct, tone, valueText) {
    const row = el("div", "hb");
    const l = el("div", "hl"); l.appendChild(el("b", "", label)); if (sub) l.appendChild(el("span", "", sub)); row.appendChild(l);
    const tr = el("div", "ht"); const f = el("div", "hf " + (tone || "")); f.style.width = Math.max(2, Math.min(100, pct)) + "%"; tr.appendChild(f); row.appendChild(tr);
    row.appendChild(el("div", "hv", valueText)); return row;
  }
  function put(id, nodes) { const h = $(id); if (!h) return; clear(h); nodes.forEach(function (n) { h.appendChild(n); }); }
  function visProblem(reqs) {
    const w = reqs.filter(function (r) { return r.status !== "done" && r.status !== "rejected" && days(r.daysInStage) !== null; });
    const max = Math.max.apply(null, w.map(function (r) { return r.daysInStage; }).concat([1]));
    const nodes = [el("h4", "", "Open requests, days in their current stage")];
    w.forEach(function (r) { nodes.push(bar(r.label + " · " + (typeof r.customer === "string" ? r.customer : UNNAMED), name(STAGE_NAMES, r.stage, "Stage") + " · " + name(STATUS_LABELS, r.status, ""), (r.daysInStage / max) * 100, r.daysInStage >= RED_DAYS ? "red" : "amber", dayText(r.daysInStage))); });
    const closed = reqs.length - w.length;
    nodes.push(el("p", "small", closed + " of " + reqs.length + " requests are shipped or closed. Each bar is the time since that request last moved."));
    put("vis-problem", nodes);
  }
  function visConsults(reqs) {
    let best = null;
    reqs.forEach(function (r) {
      const c = r.timeline && Array.isArray(r.timeline.consults) ? r.timeline.consults : [];
      if (!c.length) return;
      const t0 = isoMs(c[0][1]); if (!Number.isFinite(t0)) return;
      const wave = c.filter(function (x) { const s = isoMs(x[1]); return Number.isFinite(s) && s - t0 <= 3600000; });
      const closed = wave.filter(function (x) { return Number.isFinite(isoMs(x[2])); }).length;
      const score = new Set(wave.map(function (x) { return x[0]; })).size * 10 + closed;
      if (!best || score >= best.score) best = { r: r, wave: wave, score: score, t0: t0 };
    });
    if (!best) { put("vis-consults", [el("p", "empty", "Consult timings appear here once the feed carries them.")]); return; }
    const ends = best.wave.map(function (x) { const e = isoMs(x[2]); return Number.isFinite(e) ? e : isoMs(x[1]); });
    const t1 = Math.max.apply(null, ends.concat([best.t0 + 60000])); const span = t1 - best.t0;
    const nodes = [el("h4", "", best.r.label + ": Lead's consults to specialists, from the audit log (" + istShort(best.wave[0][1]).split(",")[0] + ", IST)")];
    const axis = el("div", "ax"); axis.appendChild(el("span", "", hhmm(best.t0))); axis.appendChild(el("span", "", hhmm(t1))); nodes.push(axis);
    let overlap = false;
    best.wave.forEach(function (x, i) {
      const s = isoMs(x[1]), e = isoMs(x[2]); const open = !Number.isFinite(e);
      best.wave.forEach(function (y, j) { if (j > i && y[0] !== x[0]) { const s2 = isoMs(y[1]), e2 = isoMs(y[2]); if (s2 < (open ? t1 : e) && s < (Number.isFinite(e2) ? e2 : t1)) overlap = true; } });
      const row = el("div", "gl"); row.appendChild(el("b", "", name(SPEC_NAMES, x[0], "Specialist")));
      const tr = el("div", "gt2"); const f = el("div", "gb " + x[0] + (open ? " open" : ""));
      f.style.left = ((s - best.t0) / span) * 100 + "%"; f.style.width = Math.max(1.5, (((open ? t1 : e) - s) / span) * 100) + "%";
      f.title = hhmm(s) + (open ? " · return not logged in the first-seen hops" : " to " + hhmm(e));
      tr.appendChild(f); row.appendChild(tr); row.appendChild(el("span", "hv", open ? "return not logged" : hhmm(s) + " to " + hhmm(e))); nodes.push(row);
    });
    nodes.push(el("p", "small", overlap ? "Bars that overlap in time ran at the same time: Lead did not wait for one specialist before asking the next." : "Specialists were consulted close together in time."));
    put("vis-consults", nodes);
  }
  function visGates(reqs) {
    let v = 0, rule = 0, other = 0, n = 0;
    reqs.forEach(function (r) { if (r.timeline && Array.isArray(r.timeline.gates)) r.timeline.gates.forEach(function (g) { n++; if (g[3] === "Vishal") v++; else if (typeof g[3] === "string" && g[3].indexOf("rule:") === 0) rule++; else other++; }); });
    const p = $("vis-gates-live"); if (!p) return;
    p.textContent = "Real runs in the feed: " + n + " gate decisions. Recorded by Vishal: " + v + (rule ? ". By rule: " + rule + "." : ". By rule: 0. No rule-based gate has fired on a real run yet; every gate so far was human-approved.") + (other ? " Other deciders: " + other + "." : "");
  }
  function visEconomics(reqs) {
    const u = reqs.filter(function (r) { return Array.isArray(r.usage); });
    if (!u.length) { put("vis-economics", [el("p", "empty", "Usage appears here once the feed carries it.")]); return; }
    const max = Math.max.apply(null, u.map(function (r) { return r.usage[0]; }).concat([1]));
    const nodes = [el("h4", "", "Grok tokens and cost per request (usage.v1 rollup)")];
    let tt = 0, tc = 0;
    u.forEach(function (r) { tt += r.usage[0]; tc += r.usage[1]; nodes.push(bar(r.label, r.type === "NC" ? "New customer" : "Enhancement", (r.usage[0] / max) * 100, "blue", kfmt(r.usage[0]) + " tokens · " + cost(r.usage[1]))); });
    nodes.push(el("p", "small", "Across " + u.length + " requests: " + kfmt(tt) + " tokens, " + cost(tc) + " billed."));
    put("vis-economics", nodes);
  }
  function visRounds(reqs) {
    const nodes = [el("h4", "", "Repair rounds used per request (3 boxes = hard ceiling)")];
    reqs.filter(function (r) { return r.timeline && Number.isInteger(r.timeline.remediationRounds); }).forEach(function (r) {
      const row = el("div", "rd"); row.appendChild(el("b", "", r.label));
      const bx = el("span", "bx"); for (let i = 1; i <= 3; i++) bx.appendChild(el("i", i <= r.timeline.remediationRounds ? "on" : "")); row.appendChild(bx);
      row.appendChild(el("span", "hv", r.timeline.remediationRounds + (r.timeline.remediationRounds === 1 ? " round" : " rounds"))); nodes.push(row);
    });
    put("vis-rounds", nodes);
  }
  function visRelease(reqs) {
    const hasRel = function (x) { return x.timeline && Array.isArray(x.timeline.gates) && x.timeline.gates.some(function (g) { return g[1] === "release-gate"; }); };
    let r = null, closedEr = null;
    reqs.forEach(function (x) { if (x.type !== "ER") return; if (hasRel(x)) r = x; if (x.status === "done") closedEr = x; });
    if (!r) r = closedEr;
    if (!r) { put("vis-release", [el("p", "empty", "No enhancement request in the feed yet.")]); return; }
    const tl = r.timeline; const gates = tl && Array.isArray(tl.gates) ? tl.gates : [];
    const waived = gates.some(function (g) { return g[2] === "waived"; });
    const rel = gates.filter(function (g) { return g[1] === "release-gate"; }).pop();
    const items = [
      ["Tests are green", "na", "Not in the public feed"],
      ["No open security blockers or mediums", Number.isInteger(r.openBlockers) ? (r.openBlockers === 0 ? "ok" : "no") : "na", Number.isInteger(r.openBlockers) ? r.openBlockers + " open" : "Not recorded for this request"],
      ["No waiver on the request", tl ? (waived ? "no" : "ok") : "na", tl ? (waived ? "A waiver was recorded" : "No waiver in the log") : "Not in the feed"],
      ["No auth or data-model change", "na", "Not in the public feed"],
      ["Not a first deploy", "na", "Not in the public feed"],
    ];
    const nodes = [el("h4", "", "Rule er-release-auto, checked against " + r.label + " (latest completed enhancement)")];
    const ul = el("ul", "ck"); items.forEach(function (i) { const li = el("li", i[1]); li.appendChild(el("i", "", i[1] === "ok" ? "✔" : i[1] === "no" ? "✖" : "–")); li.appendChild(el("b", "", i[0])); li.appendChild(el("span", "", i[2])); ul.appendChild(li); });
    nodes.push(ul);
    nodes.push(el("p", "callout", "Release decision on " + r.label + ": " + (rel ? name(DECISION_NAMES, rel[2], "recorded") + " by " + (rel[3] === "Vishal" ? "Vishal (a person)" : rel[3].indexOf("rule:") === 0 ? rel[3] : "a person") : "no release-gate decision in the feed") + ". The rule has not fired on a real run yet."));
    put("vis-release", nodes);
  }
  function visLog(reqs) {
    let h = 0, g = 0, e = 0, a = 0, n = 0;
    reqs.forEach(function (r) { const t = r.timeline; if (!t || !Number.isInteger(t.handoverCount)) return; n++; h += t.handoverCount; g += t.gates.length; e += t.events.length; a += Number.isInteger(t.anomalies) ? t.anomalies : 0; });
    const grid = el("div", "stat4");
    [[n, "requests with an audit log"], [h, "handover log lines"], [g, "gate decisions"], [e, "merges and deploys"]].forEach(function (x) { const s = el("div", "stat"); s.appendChild(el("b", "", String(x[0]))); s.appendChild(el("span", "", x[1])); grid.appendChild(s); });
    put("vis-log", [grid, el("p", "small", a + " log lines carry an anomaly flag. The feed shows the count only; the details stay in the internal log.")]);
  }

  let lastD = null;
  function render(d, quick) {
    lastD = d;
    const reqs = Array.isArray(d.requests) ? d.requests : [];
    lastReqs = reqs;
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
        ln.rows.forEach(function (r) {
          if (openCard !== r.label || !r.timeline || !Array.isArray(r.timeline.handovers)) return;
          const pn = el("div", "lane-panel"); pn.setAttribute("role", "row");
          pn.appendChild(el("h3", "", r.label + " · " + (typeof r.customer === "string" ? r.customer : UNNAMED) + ": its own timeline"));
          pn.appendChild(timelineBody(r)); board.appendChild(pn);
        });
      });
    }
    renderTimelines(reqs);
    [visProblem, visConsults, visGates, visEconomics, visRounds, visRelease, visLog].forEach(function (f) { try { f(reqs); } catch (_e) { /* a visual must never break the board */ } });
    if (quick) return;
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

/* eof */
