#!/usr/bin/env node
// Scripted E2E smoke for the public intake chat. No secrets: it only uses the public site API.
//   node scripts/smoke-intake.mjs https://<preview>.vishalmathur-intake.pages.dev [--freeze]
// Env: SMOKE_CUSTOMER (default: first listed customer). --freeze sends the final Confirm, which hands one
// frozen customer-conversation.v1 to FDE's webhook (a real FDE run); leave it off for routine checks.
const base = (process.argv[2] || process.env.SMOKE_BASE || "").replace(/\/+$/, "");
const freeze = process.argv.includes("--freeze");
if (!/^https:\/\//.test(base)) { console.error("usage: smoke-intake.mjs https://host [--freeze]"); process.exit(2); }

const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  (" + detail + ")" : ""}`); };
const api = async (path, body) => {
  const t0 = Date.now();
  const r = await fetch(base + "/" + path, body ? { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify(body) } : { headers: { origin: base } });
  const d = await r.json().catch(() => ({}));
  return { status: r.status, d, ms: Date.now() - t0 };
};

const fd = await api("api/front-door.php");
check("front door live", fd.d.fdeConversationLive === true, `status ${fd.status}`);
const dir = await api("api/fde-customers.php");
const customers = Array.isArray(dir.d.customers) ? dir.d.customers : [];
const cust = process.env.SMOKE_CUSTOMER || customers[0]?.customerId;
check("one customer directory lists the smoke customer", !!cust && customers.some((c) => c.customerId === cust), `${customers.length} listed`);
const unknown = await api("api/fde-conversation.php", { action: "start", customerId: "cust_smoke_unknown_zz", kind: "nc", text: "Smoke test: unknown customer must be refused.", consent: true });
check("unknown customer refused (403)", unknown.status === 403 && unknown.d.error === "not_current_customer", `status ${unknown.status}`);
const emptyKind = await api("api/fde-conversation.php", { action: "start", customerId: cust, kind: "", text: "Smoke test: empty kind must be refused.", consent: true });
check("empty kind refused locally (400)", emptyKind.status === 400 && (emptyKind.d.fields || []).includes("kind"), `status ${emptyKind.status}`);

const start = await api("api/fde-conversation.php", { action: "start", customerId: cust, kind: "nc", text: "SMOKE: a small Black Friday information website, no logins, just offers and store hours.", consent: true });
const fde1 = (start.d.turns || []).filter((t) => t.role === "fde");
check("start replies in under 10 s", start.status === 200 && fde1.length === 1 && start.ms < 10000, `${start.ms} ms, status ${start.status}`);
check("standards chips offered", fde1[0]?.chipKind === "standards" && (fde1[0]?.chips || []).some((c) => c.id === "standard-template"));
const sess = { requestId: start.d.requestId, token: start.d.token };
if (!sess.requestId || !sess.token) { console.log(JSON.stringify(results)); process.exit(1); }

const restore = await api(`api/fde-conversation.php?requestId=${encodeURIComponent(sess.requestId)}&token=${sess.token}&since=0`);
check("reload restores the conversation", restore.status === 200 && (restore.d.turns || []).length === 2 && restore.d.state === "clarifying");
const badTok = await api(`api/fde-conversation.php?requestId=${encodeURIComponent(sess.requestId)}&token=${"0".repeat(64)}&since=0`);
check("wrong token refused (403)", badTok.status === 403);

const t2 = await api("api/fde-conversation.php", { action: "turn", ...sess, choice: "standard-template" });
check("standards chip accepted", t2.status === 200 && t2.d.standards === "standard-template" && t2.ms < 10000, `${t2.ms} ms`);
const t3 = await api("api/fde-conversation.php", { action: "turn", ...sess, text: "Live by 20 December; shoppers on mobile." });
check("third turn shows the summary card", t3.status === 200 && !!t3.d.summary && t3.d.clarifyTurns === 3, `${t3.ms} ms`);

if (freeze) {
  const t4 = await api("api/fde-conversation.php", { action: "turn", ...sess, choice: "submit" });
  check("confirm freezes and hands off once", t4.status === 200 && t4.d.state === "handed_off", `state ${t4.d.state}, ${t4.ms} ms`);
  const again = await api("api/fde-conversation.php", { action: "turn", ...sess, choice: "submit" });
  check("repeat confirm is a no-op", again.status === 200 && again.d.state === "handed_off");
} else {
  console.log("SKIP  freeze/hand-off (pass --freeze to hand a frozen body to FDE)");
}
console.log(`requestId ${sess.requestId}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
