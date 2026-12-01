// Static checks on the shared front end (apps/intake/public). No network, no browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const pub = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "intake", "public");
const html = readFileSync(join(pub, "index.html"), "utf8");
const js = readFileSync(join(pub, "app.js"), "utf8");
const css = readFileSync(join(pub, "styles.css"), "utf8");

test("front end: every #id that app.js looks up exists in index.html", () => {
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...js.matchAll(/\$\("#([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
  const missing = [...used].filter((id) => !ids.has(id));
  assert.deepEqual(missing, []);
});

test("front end: every form field app.js reads by name exists in index.html", () => {
  const names = new Set([...html.matchAll(/\bname="([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...js.matchAll(/\b(?:f|form\.elements|e\.target\.elements)\.([A-Za-z]+)\.(?:value|checked)/g)].map((m) => m[1]));
  const missing = [...used].filter((n) => !names.has(n));
  assert.deepEqual(missing, []);
});

test("front end: example-data labelling is kept on the page and on every catalogue card", () => {
  assert.ok(html.includes("EXAMPLE DATA"), "page badge");
  assert.ok(html.includes("Service names and prices on this page are EXAMPLE data"), "footer notice");
  assert.ok(js.includes('el("span", "EXAMPLE DATA", "badge")'), "card badge");
  assert.ok(js.includes('el("dt", "Example price")'), "card price label");
});

test("front end: CSP-safe (no inline scripts, inline styles or external assets)", () => {
  assert.equal(/<script(?![^>]*\bsrc=)/i.test(html), false, "inline script");
  assert.equal(/\sstyle="/i.test(html), false, "inline style attribute");
  assert.equal(/\son[a-z]+="/i.test(html), false, "inline event handler");
  assert.equal(/(?:src|href)="(?:https?:)?\/\//i.test(html), false, "external asset");
  assert.equal(/@import|url\(\s*["']?https?:/i.test(css), false, "external CSS");
  assert.equal(/setAttribute\(\s*["']style/.test(js), false, "style attribute from script");
});

test("front end: the three request types and their PIDs are offered", () => {
  for (const r of ["website", "er", "new_customer"]) assert.ok(html.includes(`data-route="${r}"`), r);
  assert.ok(html.includes("PID-ER") && html.includes("PID-NC"));
});

// WCAG 2.x relative luminance and contrast ratio
const lum = (hex) => {
  const c = hex.replace("#", "").match(/../g).map((x) => parseInt(x, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test("front end: palette text pairs meet WCAG 2.2 AA (4.5:1)", () => {
  const v = Object.fromEntries([...css.matchAll(/--([a-z0-9-]+):(#[0-9a-f]{6})/gi)].map((m) => [m[1], m[2]]));
  const pairs = [["ink", "surface"], ["ink", "bg"], ["muted", "surface"], ["muted", "bg"], ["accent", "surface"], ["accent", "accent-soft"],
    ["surface", "accent"], ["surface", "accent-hover"], ["surface", "brand"], ["surface", "brand-2"], ["warn-ink", "warn-bg"],
    ["ok", "ok-soft"], ["err", "surface"], ["accent-hover", "accent-soft"]];
  for (const [fg, bg] of pairs) {
    assert.ok(v[fg] && v[bg], `${fg}/${bg} defined`);
    const r = ratio(v[fg], v[bg]);
    assert.ok(r >= 4.5, `${fg} on ${bg} is ${r.toFixed(2)}:1`);
  }
  assert.ok(ratio(v.muted, "#eef1f5") >= 4.5, "muted on step pill");
  assert.ok(ratio(v.muted, "#eef2f7") >= 4.5, "muted on table head");
  assert.ok(ratio("#dbe6f3", v.brand) >= 4.5 && ratio("#dbe6f3", v["brand-2"]) >= 4.5, "hero lede");
  assert.ok(ratio("#a9cdf2", v["brand"]) >= 4.5, "hero eyebrow");
});

test("front end: submissions-paused banner and disable path are present", () => {
  assert.ok(html.includes("New requests are paused for a short upgrade. Please check back soon."));
  assert.ok(html.includes('id="pause-banner"') && html.includes("hidden") && html.includes('id="reply-send"'));
  assert.ok(js.includes("applyPause") && js.includes("submissionsPaused") && js.includes("submissions-paused"));
  assert.ok(css.includes(".pause-banner") && css.includes("body.submissions-paused"));
});

test("front end: intended FDE front door is present and not claimed live", () => {
  assert.ok(html.includes('id="front-door"') && html.includes('id="fde-conversation-form"'));
  assert.ok(html.includes('id="fde-conversation-submit"') && html.includes("not live"));
  assert.ok(html.includes("Intake's webhook"));
  assert.ok(html.includes("hashed seven-area"));
  assert.ok(html.includes("FDE to Lead") && html.includes("Change Analyst"));
  assert.ok(html.includes("/api/fde-conversation.php"));
  assert.ok(js.includes("fdeConversationLive") && js.includes("api/front-door.php"));
  assert.ok(js.includes('post(path') || js.includes("fdeConversationPath"));
  assert.ok(!html.includes("Submit to Release Desk Lead"));
  assert.ok(html.includes("Submit request"));
  assert.ok(js.includes('textContent = "Submit request"'));
  assert.ok(js.includes("It will not send a request until") || html.includes("which is not live and is not the site's destination"));
  assert.ok(html.includes("It is not the FDE conversation front door"));
  assert.ok(css.includes(".front-door-card") && css.includes("button.not-live:disabled"));
  assert.ok(html.includes('id="fde-customer"') && html.includes('id="fde-kind"') && html.includes('id="fde-customer-work"'));
  assert.ok(html.includes('value="er"') && html.includes('value="nc"'));
  assert.ok(js.includes("api/fde-customers.php") && js.includes("not_current_customer"));
  assert.ok(js.includes("no current customers") || js.includes("No current customers"));
  assert.ok(js.includes("customerId, kind") || js.includes("customerId: f.customerId") || js.includes("customerId, kind, contactName") || js.includes("customerId, kind,"));
  assert.ok(html.includes('id="fde-signup-form"') && html.includes('id="fde-signup-open"') && html.includes("New customer"));
  assert.ok(html.includes("/api/fde-signup.php") && js.includes("api/fde-signup.php"));
  assert.ok(js.includes("received, pending review"));
  assert.ok(html.includes('name="legalName"') && !html.includes('name="keyPerson"'));
  assert.ok(html.includes('name="keyName"') && html.includes('name="financeEmail"') && html.includes('name="signupConsent"'));
});

test("front end: FDE chat thread, typing indicator, poll and textContent-only turns", () => {
  assert.ok(html.includes('id="fde-chat"') && html.includes('id="fde-chat-thread"') && html.includes('id="fde-typing"'));
  assert.ok(html.includes("FDE is typing"));
  assert.ok(js.includes("startPoll") && js.includes("api/fde-conversation.php?requestId="));
  assert.ok(js.includes("&token=") && js.includes("&since="));
  assert.ok(js.includes("FDE is typing") || html.includes("FDE is typing"));
  assert.ok(js.includes('appendTurn("fde"') || js.includes("appendTurn(t.role"));
  assert.ok(js.includes("el(\"li\", text") || js.includes("el('li', text") || js.includes('el("li", text, role'));
  assert.ok(!js.includes("innerHTML"), "turns must not use innerHTML");
  assert.ok(css.includes(".fde-chat-thread") && css.includes(".fde-typing"));
  assert.ok(js.includes("d.advisory") || js.includes("showAdvisory"));
  assert.ok(js.includes("at most three") || js.includes("At most three"));
  assert.ok(html.includes('id="fde-chat-reply"') && html.includes('id="fde-chat-reply-input"'));
  assert.ok(js.includes("restoreChat") && js.includes("pollPath(sess, 0)"));
  assert.ok(!js.includes("ticks > 45"), "poll must keep running so late FDE replies appear");
  assert.ok(js.includes("messages: [{ role: \"customer\"") || js.includes("role: \"customer\", text"));
  assert.ok(css.includes("in-chat") && css.includes("fde-intake-only"));
});

test("front end: follow-up composer is not a nested form and sends session customerId", () => {
  const start = html.indexOf('<form id="fde-conversation-form"');
  const end = html.indexOf('<form id="fde-signup-form"');
  assert.ok(start >= 0 && end > start);
  const block = html.slice(start, end);
  assert.equal((block.match(/<form/g) || []).length, 1, "reply composer must not be a nested form");
  assert.ok(block.includes('<div id="fde-chat-reply"'));
  assert.ok(block.includes('id="fde-chat-reply-send"') && block.includes('type="button"'));
  assert.ok(js.includes("sessionForActiveChat") && js.includes("sendChatFollowUp"));
  assert.ok(js.includes("customerId,") && js.includes("sess.customerId"));
});

test("front end: standards picker templates, locked binding chips, and confirm path", () => {
  assert.ok(html.includes('id="fde-standards-picker"'));
  assert.ok(css.includes(".fde-std") && css.includes(".fde-std-chip") && css.includes(".fde-std-confirm"));
  assert.ok(js.includes("Use standard template") && js.includes("Banking/fintech") && js.includes("SaaS/cloud") && js.includes("Internal tool"));
  assert.ok(js.includes("I'll share our own documents"));
  assert.ok(js.includes("RD-ENG-001_engineering-and-code-quality.txt") && js.includes("RD-UX-001_user-experience-and-accessibility.txt"));
  assert.ok(js.includes("aria-disabled") && js.includes("formatStdChoice") && js.includes("sendChatFollowUp(formatStdChoice())"));
  assert.ok(js.includes("Standards: template") && js.includes("custom-pending"));
  assert.ok(!js.includes("innerHTML"), "picker must not use innerHTML");
});
