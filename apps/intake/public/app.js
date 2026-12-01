// Public intake agent front end. No secrets. All AI calls go through same-origin api/*.php.
(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const inr = (n) => "₹" + Number(n).toLocaleString("en-IN");
  const usd = (n) => (n < 0.01 ? "$" + Number(n).toFixed(4) : "$" + Number(n).toFixed(2));
  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const post = async (url, body) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return [r, await r.json().catch(() => ({}))];
  };
  const LABELS = { contactName: "name", email: "email", company: "company", customerId: "customer ID (cust_1042)", projectRef: "project reference",
    changeType: "change type", legalName: "legal name", jurisdiction: "jurisdiction", intendedProduct: "intended product", sponsor: "sponsor",
    title: "title", description: "description (20+ characters)", urgency: "urgency", desiredBy: "needed-by date", customerBudgetInr: "budget",
    artifactLinks: "links (up to 5, https)", consent: "consent", route: "request type",
    siteName: "site or brand name", purpose: "purpose of the site", audience: "audience", pages: "pages needed", mustHaveFeatures: "must-have features",
    brandAssets: "content and brand assets", domainHosting: "domain and hosting notes", budgetBand: "budget band", inspirationStyle: "inspiration photo style (upload the photo again)",
    catalogueOptionId: "catalogue option", pid: "request type", addOns: "add-ons",
    hasRepo: "existing repository or codebase", repoHost: "code host", repo: "repository", repoDefaultBranch: "default branch",
    repoStack: "codebase description (10+ characters)", repoContact: "technical contact" };

  // Kept for the browser only. The server derives the abuse id from the network prefix and does not use this value.
  const sessionId = "s_" + crypto.randomUUID();

  // ---- route selection
  const TITLES = { website: "Website creation", er: "Enhance an existing service", new_customer: "New application" };
  const HELLO = {
    website: "Hi! Tell me about the website: what it is for, who it is for, the pages you need, any must-have features, your content and brand assets, and when you need it. I'll fill in the form as we go.",
    er: "Hi! First, does the application have an existing repository or codebase? An enhancement can't go ahead without one. Then pick the application and the change, and tell me anything the notes should say. I'll fill in the form as we go.",
    new_customer: "Hi! Pick a template and any add-ons, then tell me about your organisation. I'll fill in the form as we go.",
  };
  // Catalogue templates a website request may pick. Same ids as WEBSITE_TEMPLATE_IDS in private/lib/intake.php.
  const WEBSITE_TEMPLATES = ["NC-WEBSITE", "SX-LANDING-PAGE"];
  let route = null;
  const form = $("#intake-form");
  const setRoute = (r) => {
    route = r;
    $$(".option").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.route === r)));
    $("#start").hidden = false;
    // Blocks and fields name the routes they belong to. Hidden fields are never required.
    $$("[data-routes]").forEach((x) => (x.hidden = !x.dataset.routes.split(" ").includes(r)));
    $$("[data-required-for]").forEach((x) => (x.required = x.dataset.requiredFor.split(" ").includes(r)));
    const erApp = $("#er-app"); const erOpt = $("#er-option"); const ncTpl = $("#nc-template");
    if (erApp) erApp.required = r === "er";
    if (erOpt) erOpt.required = r === "er";
    if (ncTpl) ncTpl.required = r === "new_customer" || r === "website";
    $("#form-title").textContent = TITLES[r];
    $("#form-pid").textContent = r === "er" ? "PID-ER · Enhancement" : "PID-NC · New build";
    $("#description-label").textContent = r === "website" ? "Anything else we should know (optional)" : "Description";
    if (catalogue) fillTemplates();
    renderEstimate();
    applyRepoGate();
    if (!chat.length) say("assistant", HELLO[r]);
    $("#start").scrollIntoView({ behavior: "smooth" });
  };
  $$(".option").forEach((b) => b.addEventListener("click", () => setRoute(b.dataset.route)));

  // ---- assistant chat
  const chat = [];
  const say = (role, text) => {
    chat.push({ role, content: text });
    const m = el("div", text, "msg " + role);
    $("#chat-log").appendChild(m);
    $("#chat-empty").hidden = true;
    $("#chat-log").scrollTop = 1e9;
  };
  $("#chat-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = $("#chat-text"); const text = input.value.trim();
    if (!text) return;
    input.value = ""; say("user", text);
    const typing = el("div", "…", "msg assistant typing"); $("#chat-log").appendChild(typing);
    try {
      const [r, d] = await post("api/chat.php", { route, sessionId, messages: chat.slice(-12) });
      typing.remove();
      if (!r.ok) { say("assistant", d.message || "Sorry, I couldn't respond. Please use the form."); return; }
      say("assistant", d.reply);
      if (d.route && d.route !== "unknown" && d.route !== route) setRoute(d.route);
      let assistantFilled = false;
      for (const [k, v] of Object.entries(d.draft || {})) {
        if (form.elements[k] && (!form.elements[k].value || (k === "budgetBand" && form.elements[k].value === "not_sure"))) {
          form.elements[k].value = v;
          assistantFilled = true;
        }
      }
      const filled = $("#assistant-filled");
      if (filled) filled.hidden = !assistantFilled;
      if (d.suggestedServices?.length) say("assistant", "Possibly relevant services (EXAMPLE list prices): " + d.suggestedServices.map((s) => `${s.name} ${inr(s.unitPriceInr)}/${s.unit}`).join("; "));
    } catch { typing.remove(); say("assistant", "Network problem. Please try again or use the form."); }
  });

  // ---- inspiration photo (website route): the server asks Grok for the visual style; only the style text is submitted.
  const STYLE_TYPES = ["image/jpeg", "image/png", "image/webp"];
  const STYLE_MAX = 4 * 1024 * 1024;
  const clearStyle = () => {
    form.elements.inspirationStyle.value = ""; form.elements.inspirationStyleSig.value = "";
    $("#inspiration-result").hidden = true; $("#inspiration-swatches").replaceChildren(); $("#inspiration-text").textContent = "";
  };
  // Large photos are redrawn in the browser as a JPEG about 1600 px wide before upload: enough to read a style, and quick
  // for the server. If the browser cannot redraw it, the original file is sent (the server still enforces 4 MB).
  const shrinkPhoto = async (file) => {
    if (file.size <= 1024 * 1024 || typeof createImageBitmap !== "function") return file;
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const cv = document.createElement("canvas"); cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
      cv.getContext("2d").drawImage(bmp, 0, 0, cv.width, cv.height);
      const blob = await new Promise((res) => cv.toBlob(res, "image/jpeg", 0.85));
      return blob && blob.size < file.size ? blob : file;
    } catch { return file; }
  };
  const photo = $("#inspiration-photo");
  if (photo) {
    $("#inspiration-clear").addEventListener("click", () => { clearStyle(); photo.value = ""; $("#inspiration-status").textContent = ""; });
    photo.addEventListener("change", async () => {
      const st = $("#inspiration-status"); st.className = "hint"; clearStyle();
      const file = photo.files && photo.files[0];
      if (!file) { st.textContent = ""; return; }
      if (!STYLE_TYPES.includes(file.type)) { st.className = "hint error"; st.textContent = "Please choose a JPEG, PNG or WebP image."; photo.value = ""; return; }
      if (file.size > STYLE_MAX) { st.className = "hint error"; st.textContent = "That image is over 4 MB. Please choose a smaller one."; photo.value = ""; return; }
      st.textContent = "Reading the style of your photo…"; photo.disabled = true;
      try {
        const upload = await shrinkPhoto(file);
        const r = await fetch("api/style.php", { method: "POST", headers: { "content-type": upload.type, "x-session-id": sessionId }, body: upload });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) {
          st.className = "hint error";
          st.textContent = r.status === 429 ? "Too many requests. Please wait a few minutes and try again."
            : r.status === 413 ? "That image is over 4 MB." : r.status === 415 ? "Please choose a JPEG, PNG or WebP image."
            : (d.message || "Could not read the style of this photo.") + " You can still submit without it.";
          photo.value = ""; return;
        }
        form.elements.inspirationStyle.value = d.styleText; form.elements.inspirationStyleSig.value = d.styleSig;
        const sw = $("#inspiration-swatches");
        for (const c of d.style.palette) { const s = el("div", null, "swatch"); const chip = el("span"); chip.style.backgroundColor = c.hex; s.append(chip, el("small", `${c.hex} ${c.name}`)); sw.append(s); }
        $("#inspiration-text").textContent = d.styleText;
        $("#inspiration-result").hidden = false;
        st.textContent = "This style text will go with your request. Check it before you submit.";
      } catch { st.className = "hint error"; st.textContent = "Network error while reading the photo. You can still submit without it."; photo.value = ""; }
      finally { photo.disabled = false; }
    });
  }

  // ---- enhancement repository check: ask first, verify on the server, never submit without a verified repository
  const REPO_NONE = "An enhancement can't be acted on without an existing repository or codebase. If you are starting from scratch, choose New application or Website creation instead. Nothing was submitted.";
  const repoState = { verified: false, branchEdited: false };
  const repoPresence = () => (form.querySelector('input[name="repoPresence"]:checked') || {}).value || null;
  // Steps 2 to 4 stay hidden on the enhancement route until the visitor says a repository exists.
  const applyRepoGate = () => {
    const er = route === "er"; const presence = repoPresence();
    $("#repo-no").hidden = !(er && presence === "no");
    $("#repo-yes").hidden = !(er && presence === "yes");
    $$("#intake-form fieldset.step").slice(1).forEach((x) => (x.hidden = er && presence !== "yes"));
    syncRepoHost();
  };
  const syncRepoHost = () => {
    const host = form.elements.repoHost.value;
    $("#repo-label").textContent = host === "github" ? "Repository (owner/repo or GitHub address)" : "Repository address (https)";
    form.elements.repo.placeholder = host === "github" ? "e.g. your-org/your-app" : "https://host.example/your-org/your-app";
    $$("#repo-access-steps li").forEach((li) => (li.hidden = !li.dataset.host.split(" ").includes(host)));
  };
  const resetRepo = () => {
    repoState.verified = false;
    $("#repo-status").textContent = ""; $("#repo-status").className = "hint";
    $("#repo-access").hidden = true; $("#repo-recheck").hidden = true;
  };
  const showRepoPending = (message) => {
    const st = $("#repo-status"); st.className = "hint error"; st.textContent = message;
    syncRepoHost(); $("#repo-access").hidden = false; $("#repo-recheck").hidden = false;
  };
  const checkRepo = async (recheck) => {
    const st = $("#repo-status"); const f = form.elements;
    repoState.verified = false;
    if (document.body.classList.contains("submissions-paused")) { st.className = "hint error"; st.textContent = PAUSE_MSG; return; }
    if (!f.repo.value.trim()) { st.className = "hint error"; st.textContent = "Enter the repository first."; f.repo.focus(); return; }
    st.className = "hint"; st.textContent = "Checking the repository…";
    const btns = [$("#repo-check"), $("#repo-recheck")]; btns.forEach((b) => (b.disabled = true));
    try {
      const [r, d] = await post("api/repo-check.php", { repoHost: f.repoHost.value, repo: f.repo.value, recheck: !!recheck });
      if (r.ok && d.ok && d.canSubmit) {
        repoState.verified = true; $("#repo-access").hidden = true; $("#repo-recheck").hidden = true;
        if (d.defaultBranch && !repoState.branchEdited) f.repoDefaultBranch.value = d.defaultBranch;
        st.className = "hint ok"; st.textContent = d.message;
      } else if (r.ok && d.ok) showRepoPending(d.message);
      else if (d.error === "submissions_paused") { applyPause(true); st.className = "hint error"; st.textContent = d.message || PAUSE_MSG; }
      else { st.className = "hint error"; st.textContent = r.status === 429 ? "Too many checks. Please try again in a few minutes." : (d.message || "We couldn't check the repository. Please try again."); }
    } catch { st.className = "hint error"; st.textContent = "Network error. Please try again."; }
    finally { btns.forEach((b) => (b.disabled = false)); }
  };
  $$('input[name="repoPresence"]').forEach((x) => x.addEventListener("change", () => { applyRepoGate(); if (repoPresence() === "no") $("#repo-no").scrollIntoView({ block: "nearest" }); }));
  $$("[data-switch-route]").forEach((b) => b.addEventListener("click", () => setRoute(b.dataset.switchRoute)));
  form.elements.repoHost.addEventListener("change", () => { resetRepo(); syncRepoHost(); });
  form.elements.repo.addEventListener("input", resetRepo);
  form.elements.repoDefaultBranch.addEventListener("input", () => { repoState.branchEdited = true; });
  $("#repo-check").addEventListener("click", () => checkRepo(false));
  $("#repo-recheck").addEventListener("click", () => checkRepo(true));

const PAUSE_MSG = "New requests are paused for a short upgrade. Please check back soon.";
  const applyPause = (paused) => {
    if (!paused) return;
    document.body.classList.add("submissions-paused");
    const banner = $("#pause-banner"); if (banner) banner.hidden = false;
    const submit = $("#submit"); if (submit) { submit.disabled = true; submit.textContent = "Submissions paused"; }
    const reply = $("#reply-send"); if (reply) reply.disabled = true;
    const fde = $("#fde-conversation-submit"); if (fde) { fde.disabled = true; fde.textContent = "Submissions paused"; }
    const signup = $("#fde-signup-submit"); if (signup) { signup.disabled = true; signup.textContent = "Submissions paused"; }
  };

  // ---- submit
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const st = $("#form-status"); st.textContent = ""; st.className = "";
    if (document.body.classList.contains("submissions-paused")) { st.className = "error"; st.textContent = PAUSE_MSG; return; }
    if (!route) { st.textContent = "Choose an option first."; return; }
    if (route === "er" && repoPresence() !== "yes") { st.className = "error"; st.textContent = repoPresence() === "no" ? REPO_NONE : "Tell us first whether the application has an existing repository or codebase."; return; }
    if (!form.reportValidity()) return;
    if (route === "er" && !repoState.verified) { st.className = "error"; st.textContent = "Check your repository first. A request can only be submitted once access is verified."; $("#repo-check").focus(); return; }
    const f = form.elements;
    const picked = selectedOption();
    if (!picked) { st.className = "error"; st.textContent = "Choose a catalogue option first."; return; }
    const body = { route, pid: route === "er" ? "PID-ER" : "PID-NC", catalogueOptionId: picked.id, addOns: selectedAddOns(),
      contactName: f.contactName.value, email: f.email.value, company: f.company.value, urgency: f.urgency.value,
      title: f.title.value, description: f.description.value, customerBudgetInr: route === "website" ? null : (f.customerBudgetInr.value || null),
      artifactLinks: f.artifactLinks.value.split(/\s+/).filter(Boolean), website: f.website.value, consent: f.consent.checked };
    if (route === "er") Object.assign(body, { customerId: f.customerId.value, projectRef: f.projectRef.value, changeType: f.changeType.value, desiredBy: f.desiredBy.value,
      hasRepo: true, repoHost: f.repoHost.value, repo: f.repo.value, repoDefaultBranch: f.repoDefaultBranch.value, repoStack: f.repoStack.value, repoContact: f.repoContact.value });
    else if (route === "website") Object.assign(body, { legalName: f.legalName.value, jurisdiction: f.jurisdiction.value, sponsor: f.sponsor.value, desiredBy: f.desiredBy.value,
      siteName: f.siteName.value, purpose: f.purpose.value, audience: f.audience.value, pages: f.pages.value, mustHaveFeatures: f.mustHaveFeatures.value,
      brandAssets: f.brandAssets.value, domainHosting: f.domainHosting.value, budgetBand: f.budgetBand.value,
      inspirationStyle: f.inspirationStyle.value, inspirationStyleSig: f.inspirationStyleSig.value });
    else Object.assign(body, { legalName: f.legalName.value, jurisdiction: f.jurisdiction.value, intendedProduct: f.intendedProduct.value, sponsor: f.sponsor.value });
    const btn = $("#submit"); btn.disabled = true; btn.textContent = "Sending…";
    try {
      const [r, d] = await post("api/intake.php", body);
      if (r.ok && d.ok) {
        location.hash = `status=${d.referenceId}&token=${d.statusToken}`;
        st.textContent = d.message + " Bookmark this page: the link now includes your status key.";
        say("assistant", `Submitted. Your reference is ${d.referenceId}. You can track it below. A signed notice was sent to Intake's webhook.`);
        loadStatusFromHash();
        return;
      }
      if (d.error === "submissions_paused") { applyPause(true); st.className = "error"; st.textContent = d.message || PAUSE_MSG; return; }
      st.className = "error";
      if (d.error === "repo_required" || d.error === "repo_not_verified" || d.error === "repo_check_unavailable") {
        st.textContent = d.message;
        if (d.error === "repo_not_verified") { repoState.verified = false; showRepoPending(d.message); }
        return;
      }
      st.textContent = r.status === 429 ? "Too many submissions. Please try again later."
        : d.error === "validation" ? "Please check: " + d.fields.map((k) => LABELS[k] || k).join(", ") + "." : "Something went wrong. Please try again later.";
    } catch { st.className = "error"; st.textContent = "Network error. Please try again."; }
    finally { if (!document.body.classList.contains("submissions-paused")) { btn.disabled = false; btn.textContent = "Submit request"; } }
  });

  // ---- catalogue
  let catalogue = null;
  const selectedOption = () => {
    if (!catalogue || !route) return null;
    if (route === "er") {
      const id = $("#er-option").value;
      for (const app of catalogue.enhancements) {
        const opt = app.options.find((o) => o.id === id);
        if (opt) return opt;
      }
      return null;
    }
    return catalogue.newApplications.find((a) => a.id === $("#nc-template").value) || null;
  };
  const selectedAddOns = () => (route === "new_customer" || route === "website")
    ? $$("#nc-addons input:checked").map((i) => i.value) : [];
  const priceLines = (lines, urgency) => {
    const p = catalogue.pricing;
    let sub = 0; let maxRisk = 1;
    for (const l of lines) {
      sub += l.unitPriceInr * l.qty * l.riskMultiplier;
      maxRisk = Math.max(maxRisk, l.riskMultiplier);
    }
    const urg = p.urgency[urgency] ?? p.urgency.standard;
    let pct = p.contingencyBasePct;
    if (maxRisk >= p.highRiskThreshold) pct += p.contingencyHighRiskPct;
    if (urgency === "critical") pct += p.contingencyCriticalPct;
    const after = sub * urg;
    const total = Math.round(after + after * pct / 100);
    const roundTo = (v) => Math.round(v / p.roundToInr) * p.roundToInr;
    return { total, low: roundTo(total * p.bandLowPct / 100), expected: roundTo(total), high: roundTo(total * p.bandHighPct / 100) };
  };
  const renderEstimate = () => {
    const box = $("#example-estimate");
    const opt = selectedOption();
    if (!catalogue || !opt) { box.hidden = true; return; }
    const urgency = form.elements.urgency.value || "standard";
    const addIds = new Set(selectedAddOns());
    const useServer = urgency === "standard" && addIds.size === 0 && opt.exampleEstimate;
    const priced = useServer ? opt.exampleEstimate : priceLines([
      ...opt.lines,
      ...(opt.addOns || []).filter((a) => addIds.has(a.id)).flatMap((a) => a.lines),
    ], urgency);
    const bands = priced.budgetBandsInr || priced;
    box.hidden = false;
    box.textContent = `${catalogue.label}. Example estimate ${inr(priced.totalInr || priced.total)} (range ${inr(bands.low)}–${inr(bands.high)}, excl. GST). The submitted price is calculated on the server.`;
  };
  const optionLabel = (o) => o.showcase45 ? `${o.name} (Showcase)` : o.name;
  const paintOption = (box, opt) => {
    box.replaceChildren();
    if (!opt) return;
    if (opt.showcase45) box.append(el("span", "Showcase", "badge showcase"), document.createTextNode(" "));
    box.append(document.createTextNode(opt.description || ""));
    if (opt.demoScript) box.append(el("div", opt.demoScript));
  };
  const fillErOptions = () => {
    const appId = $("#er-app").value;
    const app = catalogue.enhancements.find((a) => a.id === appId) || catalogue.enhancements[0];
    const sel = $("#er-option");
    sel.replaceChildren(...app.options.map((o) => { const opt = el("option", optionLabel(o)); opt.value = o.id; return opt; }));
    const chosen = app.options.find((o) => o.id === sel.value) || app.options[0];
    paintOption($("#er-option-desc"), chosen);
    renderEstimate();
  };
  const templatesFor = () => catalogue.newApplications.filter((a) => route === "website" ? WEBSITE_TEMPLATES.includes(a.id) : a.id !== "NC-WEBSITE");
  const fillTemplates = () => {
    const sel = $("#nc-template");
    const keep = sel.value;
    const list = templatesFor();
    sel.replaceChildren(...list.map((a) => { const o = el("option", optionLabel(a)); o.value = a.id; return o; }));
    if (list.some((a) => a.id === keep)) sel.value = keep;
    fillAddOns();
  };
  const fillAddOns = () => {
    const app = catalogue.newApplications.find((a) => a.id === $("#nc-template").value) || templatesFor()[0];
    paintOption($("#nc-template-desc"), app);
    const box = $("#nc-addons");
    box.replaceChildren(el("legend", "Add-ons"));
    for (const add of app?.addOns || []) {
      const label = el("label");
      const input = document.createElement("input");
      input.type = "checkbox"; input.value = add.id;
      input.addEventListener("change", renderEstimate);
      label.append(input, el("span", `${add.name}. ${add.description}`));
      box.appendChild(label);
    }
    if (!(app?.addOns || []).length) box.appendChild(el("p", "No add-ons for this template.", "hint"));
    renderEstimate();
  };
  // ---- catalogue cards: grouped by application, searchable, "Select" pre-fills the request form
  const days = (n) => `${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 1 })} days`;
  const routeForTemplate = (id) => id === "NC-WEBSITE" ? "website" : "new_customer";
  const selectItem = (kind, id) => {
    if (kind === "er") {
      const app = catalogue.enhancements.find((a) => a.options.some((o) => o.id === id));
      if (!app) return;
      $("#er-app").value = app.id; fillErOptions();
      $("#er-option").value = id; paintOption($("#er-option-desc"), selectedOption());
      setRoute("er");
    } else {
      setRoute(routeForTemplate(id));
      $("#nc-template").value = id; fillAddOns();
    }
    renderEstimate();
    $$(".item").forEach((c) => c.classList.toggle("is-selected", c.dataset.id === id));
    $$(".item [data-select]").forEach((btn) => btn.setAttribute("aria-pressed", String(btn.dataset.select === id)));
    $("#intake-form").querySelector(kind === "er" ? "#er-option" : "#nc-template").focus({ preventScroll: true });
  };
  const facts = (est) => {
    const dl = el("dl", null, "facts");
    const eff = el("div"); eff.append(el("dt", "Effort"), el("dd", days(est.effortDays)));
    const pr = el("div"); const dd = el("dd", inr(est.totalInr));
    dd.append(el("small", `range ${inr(est.budgetBandsInr.low)}–${inr(est.budgetBandsInr.high)}, ${est.taxNote}`));
    pr.append(el("dt", "Example price"), dd);
    dl.append(eff, pr); return dl;
  };
  const card = (kind, o, groupName) => {
    const c = el("article", null, "item"); c.dataset.id = o.id; c.dataset.kind = kind;
    const est = o.exampleEstimate;
    c.dataset.search = [o.name, o.description, groupName, ...(est.lines || []).map((l) => l.name), ...(o.addOns || []).map((x) => x.name)].join(" ").toLowerCase();
    const h = el("h4"); if (o.showcase45) h.append(el("span", "Showcase", "badge showcase")); h.append(document.createTextNode(o.name));
    c.append(h, el("p", o.description || "", "item-desc"));
    c.append(el("p", "What you get", "item-sub"));
    const inc = el("ul", null, "includes");
    for (const l of est.lines) inc.append(el("li", l.qty > 1 ? `${l.name} × ${l.qty}` : l.name));
    c.append(inc);
    if (o.addOns?.length) {
      c.append(el("p", "Optional add-ons", "item-sub"));
      const ul = el("ul", null, "addon-list");
      for (const x of o.addOns) {
        const li = el("li"); li.append(el("strong", x.name), document.createTextNode(". " + x.description + " "));
        const sub = x.lines.reduce((t, l) => t + l.unitPriceInr * l.qty, 0);
        li.append(el("span", `(from ${inr(sub)} list, ${days(x.lines.reduce((t, l) => t + l.effortDays * l.qty, 0))})`, "addon-price"));
        ul.append(li);
      }
      c.append(ul);
    }
    c.append(facts(est));
    const foot = el("div", null, "item-foot");
    const btn = el("button", "Select"); btn.type = "button"; btn.dataset.select = o.id; btn.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-label", `Select ${o.name}${groupName ? " (" + groupName + ")" : ""}`);
    btn.addEventListener("click", () => selectItem(kind, o.id));
    foot.append(btn, el("span", "EXAMPLE DATA", "badge"));
    c.append(foot);
    return c;
  };
  const group = (filter, title, kindLabel, desc) => {
    const g = el("section", null, "cat-group"); g.dataset.filter = filter;
    const head = el("div", null, "group-head");
    head.append(el("h3", title), el("span", kindLabel, "kind"));
    if (desc) head.append(el("p", desc));
    g.append(head); return g;
  };
  const renderCatalogue = (d) => {
    const list = $("#cat-options"); list.replaceChildren();
    for (const app of d.enhancements) {
      const g = group("er", app.name, "PID-ER · Enhance", app.description);
      const cards = el("div", null, "cards");
      for (const o of app.options) cards.append(card("er", o, app.name));
      g.append(cards); list.append(g);
    }
    const ng = group("nc", "New applications and websites", "PID-NC · New build", "Start from a template. Add-ons can be chosen on the request form.");
    const ncards = el("div", null, "cards");
    for (const a of d.newApplications) ncards.append(card("nc", a, ""));
    ng.append(ncards); list.append(ng);
    const sg = group("svc", "Rate card", "Building blocks", "The individual services every option above is priced from. Select an option above to request work.");
    const t = el("table", null, "rate-table");
    const th = el("thead"); const hr = el("tr");
    for (const [txt, cls] of [["Service"], ["Unit"], ["List price", "num"], ["Typical effort", "num"], ["Risk factor", "num"]]) hr.append(el("th", txt, cls));
    th.append(hr); t.append(th);
    const tb = el("tbody");
    for (const sv of d.services) {
      const tr = el("tr"); tr.className = "item-row"; tr.dataset.search = (sv.name + " " + sv.description + " rate card").toLowerCase();
      const name = el("td"); name.append(el("strong", sv.name), el("div", sv.description, "hint"));
      const cell = (k, v, cls) => { const td = el("td", v, cls); td.dataset.k = k; return td; };
      tr.append(name, cell("Unit", "per " + sv.unit), cell("List price", inr(sv.unitPriceInr), "num"), cell("Typical effort", days(sv.effortDays), "num"), cell("Risk factor", "×" + sv.riskMultiplier, "num"));
      tb.append(tr);
    }
    t.append(tb); sg.append(t); list.append(sg);
    applyFilter();
  };
  let catFilter = "all";
  const applyFilter = () => {
    const q = $("#cat-search").value.trim().toLowerCase();
    let shown = 0;
    for (const g of $$(".cat-group")) {
      const groupOn = catFilter === "all" || g.dataset.filter === catFilter;
      let n = 0;
      for (const it of $$(".item, .item-row", g)) { const on = groupOn && (!q || it.dataset.search.includes(q)); it.hidden = !on; if (on) n++; }
      g.hidden = n === 0; shown += g.dataset.filter === "svc" ? 0 : n;
    }
    const anyVisible = $$(".cat-group").some((g) => !g.hidden);
    $("#cat-empty").hidden = anyVisible;
    $("#cat-count").textContent = catFilter === "svc" ? "" : `${shown} option${shown === 1 ? "" : "s"} shown`;
  };
  $("#cat-search").addEventListener("input", applyFilter);
  $$(".chip[data-filter]").forEach((b) => b.addEventListener("click", () => {
    catFilter = b.dataset.filter;
    $$(".chip[data-filter]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    applyFilter();
  }));

  // ---- assistant drawer (non-modal; Escape closes and focus returns to the button that opened it)
  const drawer = $("#assistant"); let opener = null;
  const openAssistant = (from) => {
    opener = from || null; drawer.hidden = false;
    $$("[aria-controls=assistant]").forEach((b) => b.setAttribute("aria-expanded", "true"));
    $("#assistant-open").hidden = true; $("#chat-text").focus();
  };
  const closeAssistant = () => {
    drawer.hidden = true;
    $$("[aria-controls=assistant]").forEach((b) => b.setAttribute("aria-expanded", "false"));
    $("#assistant-open").hidden = false; (opener || $("#assistant-open")).focus();
  };
  $("#assistant-open").addEventListener("click", (e) => openAssistant(e.currentTarget));
  $("#assistant-open-2").addEventListener("click", (e) => openAssistant(e.currentTarget));
  $("#assistant-close").addEventListener("click", closeAssistant);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !drawer.hidden) closeAssistant(); });


  // ---- FDE front door (current-customer conversation + public new-customer signup)
  const FDE_NOT_LIVE_MSG = "The chat is unavailable right now. Please try again later.";
  const FDE_NO_CUSTOMER_MSG = "Only a listed current customer can start an enhancement request or a new application.";
  const FDE_SIGNUP_PATH = "api/fde-signup.php";
  const FDE_SIGNUP_OK_MSG = "received, pending review";
  const FDE_SIGNUP_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const fdeSignupForm = $("#fde-signup-form");
  const fdeConversationForm = $("#fde-conversation-form");
  let fdeSignupMode = false;
  const setFdeSignupMode = (on) => {
    fdeSignupMode = !!on;
    if (fdeConversationForm) fdeConversationForm.hidden = fdeSignupMode;
    if (fdeSignupForm) fdeSignupForm.hidden = !fdeSignupMode;
    const st = $("#fde-signup-status"); if (st && fdeSignupMode) { st.textContent = ""; st.className = ""; }
  };
  const signupVal = (form, name, max) => {
    const el = form && form.elements[name];
    const v = el && typeof el.value === "string" ? el.value.trim() : "";
    return max ? v.slice(0, max) : v;
  };
  const validateSignupForm = (form) => {
    const fields = [];
    const legalName = signupVal(form, "legalName", 200);
    const line1 = signupVal(form, "line1", 200);
    const line2 = signupVal(form, "line2", 200);
    const city = signupVal(form, "city", 120);
    const region = signupVal(form, "region", 120);
    const postalCode = signupVal(form, "postalCode", 32);
    const country = signupVal(form, "country", 80);
    const keyName = signupVal(form, "keyName", 120);
    const keyRole = signupVal(form, "keyRole", 80);
    const keyEmail = signupVal(form, "keyEmail", 200);
    const keyPhone = signupVal(form, "keyPhone", 40);
    const financeName = signupVal(form, "financeName", 120);
    const financeEmail = signupVal(form, "financeEmail", 200);
    const consent = !!(form.elements.signupConsent && form.elements.signupConsent.checked);
    if (!legalName) fields.push("legalName");
    if (!line1) fields.push("line1");
    if (!city) fields.push("city");
    if (!postalCode) fields.push("postalCode");
    if (!country) fields.push("country");
    if (!keyName) fields.push("keyName");
    if (!keyRole) fields.push("keyRole");
    if (!FDE_SIGNUP_EMAIL_RE.test(keyEmail)) fields.push("keyEmail");
    if (!financeName) fields.push("financeName");
    if (!FDE_SIGNUP_EMAIL_RE.test(financeEmail)) fields.push("financeEmail");
    if (!consent) fields.push("signupConsent");
    if (fields.length) return { ok: false, fields };
    const body = { legalName, line1, city, postalCode, country, keyName, keyRole, keyEmail, financeName, financeEmail, signupConsent: true };
    if (line2) body.line2 = line2;
    if (region) body.region = region;
    if (keyPhone) body.keyPhone = keyPhone;
    return { ok: true, body };
  };
  let frontDoor = { mode: "intake-webhook", liveDestination: "intake-webhook", fdeConversationPath: "/api/fde-conversation.php", fdeConversationLive: false };
  let currentCustomers = [];
  const fdeCustomerSelect = $("#fde-customer");
  const populateCustomers = (list) => {
    currentCustomers = Array.isArray(list) ? list.filter((c) => c && c.customerId) : [];
    if (!fdeCustomerSelect) return;
    const prev = fdeCustomerSelect.value;
    fdeCustomerSelect.replaceChildren();
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = currentCustomers.length ? "Select your organisation" : "No current customers";
    fdeCustomerSelect.appendChild(ph);
    for (const c of currentCustomers) {
      const o = document.createElement("option");
      o.value = c.customerId;
      o.textContent = c.name || c.customerId;
      fdeCustomerSelect.appendChild(o);
    }
    if (prev && currentCustomers.some((c) => c.customerId === prev)) fdeCustomerSelect.value = prev;
  };
  const setFrontDoorLive = (live) => {
    document.body.classList.toggle("fde-live", !!live);
    if (document.body.classList.contains("submissions-paused")) return;
    const btn = $("#fde-conversation-submit");
    if (btn) { btn.disabled = !live; btn.textContent = live ? "Start chat" : "Chat unavailable"; }
    const note = $("#front-door-live-note");
    if (note) note.textContent = live ? "Three quick steps. A person approves every gate." : "The chat is unavailable right now. Please try again later.";
    const signupBtn = $("#fde-signup-submit");
    const signupHint = $("#fde-signup-hint");
    if (signupBtn) { signupBtn.classList.toggle("not-live", !live); signupBtn.disabled = !live; signupBtn.textContent = live ? "Submit for review" : "Submit for review (not live)"; }
    if (signupHint) signupHint.textContent = live ? "A person reviews every request." : "Not live yet.";
  };
  const fdeSignupOpen = $("#fde-signup-open");
  if (fdeSignupOpen) fdeSignupOpen.addEventListener("click", () => { setFdeSignupMode(true); setFrontDoorLive(frontDoor.fdeConversationLive); });
  const fdeSignupBack = $("#fde-signup-back");
  if (fdeSignupBack) fdeSignupBack.addEventListener("click", () => { setFdeSignupMode(false); setFrontDoorLive(frontDoor.fdeConversationLive); });
  if (fdeSignupForm) fdeSignupForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const st = $("#fde-signup-status"); if (st) { st.textContent = ""; st.className = ""; }
    if (document.body.classList.contains("submissions-paused")) { if (st) { st.className = "error"; st.textContent = PAUSE_MSG; } return; }
    if (!frontDoor.fdeConversationLive) { if (st) { st.className = "error"; st.textContent = FDE_NOT_LIVE_MSG; } return; }
    const checked = validateSignupForm(e.target);
    if (!checked.ok) {
      if (st) { st.className = "error"; st.textContent = "Please check: " + checked.fields.join(", ") + "."; }
      return;
    }
    const btn = $("#fde-signup-submit"); if (btn) { btn.disabled = true; btn.textContent = "Sending…"; }
    try {
      const [r, d] = await post(FDE_SIGNUP_PATH, checked.body);
      if (d.error === "submissions_paused") { applyPause(true); if (st) { st.className = "error"; st.textContent = d.message || PAUSE_MSG; } return; }
      if (d.error === "fde_conversation_not_live") { setFrontDoorLive(false); if (st) { st.className = "error"; st.textContent = d.message || FDE_NOT_LIVE_MSG; } return; }
      if (d.error === "validation") { if (st) { st.className = "error"; st.textContent = "Please check: " + (d.fields || []).join(", ") + "."; } return; }
      if (r.ok && d.ok) {
        if (st) { st.className = ""; st.textContent = FDE_SIGNUP_OK_MSG; }
        e.target.reset();
        return;
      }
      if (st) {
        st.className = "error";
        st.textContent = r.status === 429 ? "Too many submissions. Please try again later." : "We could not complete this just now. Please try again later.";
      }
    } catch { if (st) { st.className = "error"; st.textContent = "Network error. Please try again."; } }
    finally { if (!document.body.classList.contains("submissions-paused")) setFrontDoorLive(frontDoor.fdeConversationLive); }
  });

  // ---- FDE chat: 3 steps (choose, fchat, done). The relay owns the conversation state; this page only renders it.
  const CHAT_PATH = "api/fde-conversation.php";
  const SESSION_KEY = "rd-fde-chat-v2";
  const fdeThread = $("#fde-chat-thread");
  const fdeChat = $("#fde-chat");
  const fdeTyping = $("#fde-typing");
  const fdeChips = $("#fde-chips");
  const fdeSummary = $("#fde-summary");
  const fdeReplyForm = $("#fde-chat-reply");
  const fdeReplyInput = $("#fde-chat-reply-input");
  const fdeReplySend = $("#fde-chat-reply-send");
  const fdeDone = $("#fde-done");
  const chatErr = $("#fde-chat-error");
  let fchat = null; // { requestId, token, cursor, state }
  let pending = false;
  const loadSession = () => { try { return JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch { return null; } };
  const saveSession = (s) => { try { if (s) localStorage.setItem(SESSION_KEY, JSON.stringify(s)); else localStorage.removeItem(SESSION_KEY); } catch { /* private mode */ } };
  const setStep = (n) => {
    $$("#fde-steps li").forEach((li) => { if (Number(li.dataset.step) === n) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current"); li.classList.toggle("done", Number(li.dataset.step) < n); });
    if (fdeConversationForm) fdeConversationForm.hidden = n !== 1 || fdeSignupMode;
    if (fdeChat) fdeChat.hidden = n !== 2;
    if (fdeDone) fdeDone.hidden = n !== 3;
  };
  const fieldError = (id, msg) => { const e = $("#" + id); if (!e) return; e.textContent = msg || ""; e.hidden = !msg; };
  const showChatError = (msg) => { if (!chatErr) return; chatErr.textContent = msg || ""; chatErr.hidden = !msg; };
  const setPending = (on) => {
    pending = on;
    if (fdeTyping) fdeTyping.hidden = !on;
    if (fdeReplySend) fdeReplySend.disabled = on;
    if (fdeReplyInput) fdeReplyInput.setAttribute("aria-busy", String(on));
    $$("button", fdeChips || document.createElement("div")).forEach((b) => { b.disabled = on; });
    const confirm = $("#fde-summary-confirm"); if (confirm) confirm.disabled = on;
  };
  const appendTurn = (role, text) => {
    if (!fdeThread || !text) return;
    const li = el("li", null, role === "fde" ? "fde" : "customer");
    li.append(el("span", role === "fde" ? "FDE" : "You", "who sr-only"), el("p", text));
    fdeThread.appendChild(li);
    li.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };
  const renderChips = (turn) => {
    if (!fdeChips) return;
    fdeChips.replaceChildren();
    const chips = turn && Array.isArray(turn.chips) ? turn.chips : [];
    const visible = chips.filter((c) => !(fdeSummary && !fdeSummary.hidden && (c.id === "submit" || c.label === "Add one more detail")));
    fdeChips.hidden = !visible.length;
    fdeChips.classList.toggle("standards", turn && turn.chipKind === "standards");
    for (const c of visible) {
      const b = el("button", null, "chip" + (c.id === "standard-template" ? " primary-chip" : ""));
      b.type = "button";
      b.append(el("strong", c.label));
      if (c.note) b.append(el("small", c.note));
      b.addEventListener("click", () => {
        if (c.id) sendTurn({ choice: c.id }, c.label);
        else if (fdeReplyInput) { fdeReplyInput.value = c.label === "Add one more detail" ? "" : c.label; fdeReplyInput.focus(); }
      });
      fdeChips.appendChild(b);
    }
  };
  const renderSummary = (s) => {
    if (!fdeSummary) return;
    fdeSummary.hidden = !s;
    if (!s) return;
    const dl = $("#fde-summary-list"); dl.replaceChildren();
    const rows = [["Type", s.kind], ["Need", s.need], ["Standards", s.standards], ["Details", (s.details || []).join(" · ") || "None"]];
    for (const [k, v] of rows) dl.append(el("dt", k), el("dd", v));
  };
  const showDone = (view) => {
    const ref = $("#fde-done-ref"); if (ref) ref.textContent = view.requestId;
    const track = $("#fde-done-track");
    if (track) track.href = "#chat=" + encodeURIComponent(view.requestId) + "&t=" + encodeURIComponent(fchat.token);
    setStep(3);
    if (fdeDone) fdeDone.focus();
  };
  const applyView = (view, opts = {}) => {
    if (!view || !view.requestId) return;
    fchat = { requestId: view.requestId, token: view.token || (fchat && fchat.token), cursor: view.cursor || 0, state: view.state };
    saveSession(fchat);
    let lastFde = null;
    for (const t of view.turns || []) {
      if (opts.skipCustomerUpTo != null && t.role === "customer" && t.id <= opts.skipCustomerUpTo) continue;
      if (opts.skipEcho && t.role === "customer") continue;
      appendTurn(t.role, t.text);
      if (t.role === "fde") lastFde = t;
    }
    renderSummary(view.summary);
    renderChips(lastFde);
    if (view.state === "handed_off") { showDone(view); return; }
    if (view.state === "frozen") {
      showChatError("Your requirements are saved. Sending them to Release Desk is taking longer than usual.");
      renderChips({ chips: [{ id: "submit", label: "Try sending again" }] });
    }
    setStep(2);
  };
  const sendTurn = async (extra, echo) => {
    if (pending || !fchat) return;
    showChatError("");
    appendTurn("customer", echo);
    setPending(true);
    try {
      const [r, d] = await post(CHAT_PATH, { action: "turn", requestId: fchat.requestId, token: fchat.token, ...extra });
      if (d.error === "submissions_paused") { applyPause(true); showChatError(d.message || PAUSE_MSG); return; }
      if (r.ok && d.ok) { applyView(d, { skipEcho: true }); return; }
      if (d.error === "invalid_token" || d.error === "unknown_request") { saveSession(null); showChatError(d.message || "This conversation has expired. Please start again."); return; }
      showChatError(r.status === 429 ? "You're sending messages quickly. Please wait a moment." : (d.message || "That didn't go through. Please try again."));
    } catch { showChatError("Network problem. Check your connection and try again."); }
    finally { setPending(false); if (fdeReplyInput && !fdeChat.hidden) fdeReplyInput.focus(); }
  };
  if (fdeReplyForm) fdeReplyForm.addEventListener("submit", (e) => {
    e.preventDefault();
    if (pending) return;
    if (fchat && fchat.draft) { startChat(); return; }
    const text = (fdeReplyInput.value || "").trim();
    if (!text) { showChatError("Type a message first."); fdeReplyInput.focus(); return; }
    fdeReplyInput.value = "";
    sendTurn({ text }, text);
  });
  if (fdeReplyInput) fdeReplyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); fdeReplyForm.requestSubmit(); }
  });
  const editBtn = $("#fde-summary-edit");
  if (editBtn) editBtn.addEventListener("click", () => { if (fdeReplyInput) { fdeReplyInput.placeholder = "What should change?"; fdeReplyInput.focus(); } });
  const confirmBtn = $("#fde-summary-confirm");
  if (confirmBtn) confirmBtn.addEventListener("click", () => sendTurn({ choice: "submit" }, "Confirmed"));
  const newBtn = $("#fde-done-new");
  if (newBtn) newBtn.addEventListener("click", () => { saveSession(null); fchat = null; if (fdeThread) fdeThread.replaceChildren(); renderSummary(null); renderChips(null); setStep(1); if (fdeCustomerSelect) fdeCustomerSelect.focus(); });

  // Step 1: inline validation, then the first message opens the fchat.
  if (fdeConversationForm) fdeConversationForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const f = fdeConversationForm.elements;
    const customerId = (f.customerId.value || "").trim();
    const kindEl = fdeConversationForm.querySelector('input[name="kind"]:checked');
    const errs = [];
    fieldError("fde-customer-err", customerId ? "" : "Choose your organisation."); if (!customerId) errs.push(f.customerId);
    fieldError("fde-kind-err", kindEl ? "" : "Choose one."); if (!kindEl) errs.push(fdeConversationForm.querySelector('input[name="kind"]'));
    fieldError("fde-consent-err", f.consent.checked ? "" : "Please agree to continue."); if (!f.consent.checked) errs.push(f.consent);
    if (errs.length) { errs[0].focus(); return; }
    if (!frontDoor.fdeConversationLive) { const st = $("#fde-conversation-status"); st.className = "error"; st.textContent = FDE_NOT_LIVE_MSG; return; }
    fchat = { draft: { customerId, kind: kindEl.value } };
    if (fdeThread) fdeThread.replaceChildren();
    appendTurn("fde", kindEl.value === "er" ? "Hi! Which application should change, and what should it do differently?" : "Hi! What should the new application do, and who is it for?");
    setStep(2);
    if (fdeReplyInput) { fdeReplyInput.placeholder = "Describe what you need"; fdeReplyInput.focus(); }
  });
  // The first chat message is the start turn.
  const startChat = async () => {
    const text = (fdeReplyInput.value || "").trim();
    if (text.length < 10) { showChatError("A sentence or two helps FDE (10+ characters)."); fdeReplyInput.focus(); return; }
    showChatError("");
    fdeReplyInput.value = "";
    appendTurn("customer", text);
    setPending(true);
    try {
      const [r, d] = await post(CHAT_PATH, { action: "start", customerId: fchat.draft.customerId, kind: fchat.draft.kind, text, consent: true });
      if (d.error === "submissions_paused") { applyPause(true); showChatError(d.message || PAUSE_MSG); return; }
      if (r.ok && d.ok) { fchat = null; applyView(d, { skipEcho: true }); fdeReplyInput.placeholder = "Type your message"; return; }
      if (d.error === "not_current_customer") { showChatError(d.message || FDE_NO_CUSTOMER_MSG); return; }
      if (d.error === "validation") { showChatError("Please check your message and try again."); return; }
      showChatError(r.status === 429 ? "Too many new chats. Please try again in a few minutes." : (d.message || "That didn't go through. Please try again."));
    } catch { showChatError("Network problem. Check your connection and try again."); }
    finally { setPending(false); fdeReplyInput.focus(); }
  };

  const restoreFrom = async (s) => {
    if (!s || !s.requestId || !s.token) return false;
    try {
      const r = await fetch(CHAT_PATH + "?requestId=" + encodeURIComponent(s.requestId) + "&token=" + encodeURIComponent(s.token) + "&since=0");
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) { if (r.status === 403 || r.status === 404) saveSession(null); return false; }
      fchat = { requestId: s.requestId, token: s.token };
      if (fdeThread) fdeThread.replaceChildren();
      applyView({ ...d, token: s.token });
      return true;
    } catch { return false; }
  };
  const sessionFromHash = () => {
    const m = /^#chat=([^&]+)&t=([0-9a-f]{32,128})$/i.exec(location.hash || "");
    return m ? { requestId: decodeURIComponent(m[1]), token: m[2] } : null;
  };

  (async () => {
    try {
      const d = await (await fetch("api/front-door.php")).json();
      if (d && d.ok) {
        frontDoor = { mode: d.mode, liveDestination: d.liveDestination, fdeConversationPath: d.fdeConversationPath, fdeConversationLive: d.fdeConversationLive === true };
        applyPause(d.submissionsPaused === true);
      }
    } catch { frontDoor.fdeConversationLive = false; }
    try {
      const c = await (await fetch("api/fde-customers.php")).json();
      populateCustomers(c && c.ok && Array.isArray(c.customers) ? c.customers : []);
    } catch { populateCustomers([]); }
    setFrontDoorLive(frontDoor.fdeConversationLive);
    if (frontDoor.fdeConversationLive && !currentCustomers.length) setFdeSignupMode(true);
    if (!(await restoreFrom(sessionFromHash()))) await restoreFrom(loadSession());
  })();

  (async () => {
    try {
      const d = await (await fetch("api/catalogue.php")).json();
      catalogue = d;
      applyPause(d.submissionsPaused === true);
      $("#cat-label").textContent = `${d.label}. ${d.taxNote}`;
      renderCatalogue(d);
      $("#er-app").replaceChildren(...d.enhancements.map((a) => { const o = el("option", a.name); o.value = a.id; return o; }));
      $("#er-app").addEventListener("change", fillErOptions);
      $("#er-option").addEventListener("change", () => {
        paintOption($("#er-option-desc"), selectedOption());
        renderEstimate();
      });
      $("#nc-template").addEventListener("change", fillAddOns);
      form.elements.urgency.addEventListener("change", renderEstimate);
      fillErOptions();
      fillTemplates();
    } catch { $("#cat-label").textContent = "The catalogue is unavailable right now. Please try again later."; }
  })();

  // ---- status (key kept in the URL fragment, which is never sent to the server logs)
  let current = null;
  const renderStatus = (d) => {
    $("#status-view").hidden = false;
    $("#st-label").textContent = `${d.requestId}: ${d.statusLabel}`;
    $("#st-gate").textContent = d.nextGate ? `Next approval: ${d.nextGate.gate} (held by ${d.nextGate.owner}; a person decides)` : "";
    const ol = $("#st-steps"); ol.replaceChildren(...d.steps.map((s) => el("li", s.label, s.state)));
    if (d.status === "rejected") ol.appendChild(el("li", "Closed - not going ahead", "current"));
    const q = d.quote; $("#st-quote").hidden = !q;
    if (q) {
      $("#st-quote-lines").replaceChildren(...(q.lines || []).map((l) => { const tr = document.createElement("tr"); tr.append(el("td", `${l.name || l.serviceId} × ${l.qty}`), el("td", inr(l.lineTotalInr), "num")); return tr; }),
        (() => { const tr = document.createElement("tr"); tr.append(el("th", "Total (expected)"), el("th", inr(q.totalInr), "num")); return tr; })());
      $("#st-quote-note").textContent = `Range ${inr(q.budgetBandsInr.low)} – ${inr(q.budgetBandsInr.high)}. ${q.note || ""}`;
      const g = q.grokCost; const grokBox = $("#st-quote-grok");
      if (grokBox) grokBox.hidden = !g;
      if (g && $("#st-quote-grok-lines")) {
        const rows = (g.steps || []).map((s) => {
          const tr = document.createElement("tr");
          const amount = s.status === "not-run" ? "not run"
            : s.status === "price-unknown" && s.billedUsd == null && s.estUsd == null ? `${Number(s.tokens || 0).toLocaleString("en-IN")} tokens, price unknown`
            : [s.billedUsd != null ? `billed ${usd(s.billedUsd)}` : "", s.estUsd != null && s.status !== "billed" ? `estimate ${usd(s.estUsd)} (not a bill)` : ""].filter(Boolean).join(", ") || `${Number(s.tokens || 0).toLocaleString("en-IN")} tokens`;
          tr.append(el("td", s.label || s.id), el("td", amount, "num"));
          return tr;
        });
        const totalTr = document.createElement("tr");
        const totalLabel = g.totalKind === "none" ? "none (no priced steps)" : `${g.totalUsd == null ? "n/a" : usd(g.totalUsd)} (${g.totalKind})`;
        totalTr.append(el("th", "Total (USD)"), el("th", totalLabel, "num"));
        $("#st-quote-grok-lines").replaceChildren(...rows, totalTr);
        $("#st-quote-grok-note").textContent = `Prices: ${g.priceTableSource || ""} (checked ${g.priceTableChecked || ""}). ${g.note || "Estimates are not a bill."}`;
      }
    }
    $("#st-messages").replaceChildren(...d.messages.slice().reverse().map((m) => {
      const li = el("li"); li.append(el("span", new Date(m.at).toLocaleString(), "hint"), el("strong", m.from === "lead" ? " Release Desk Lead: " : " "), el("span", m.message)); return li;
    }));
  };
  const loadStatus = async (ref, token) => {
    const r = await fetch("api/status.php", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ref, token }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { $("#status-view").hidden = true; alert("No request found for that reference and key."); return; }
    current = { ref, token }; renderStatus(d);
  };
  const loadStatusFromHash = () => {
    const p = new URLSearchParams(location.hash.slice(1));
    if (p.get("status") && p.get("token")) { $("#track-form").elements.ref.value = p.get("status"); $("#track-form").elements.token.value = p.get("token"); loadStatus(p.get("status"), p.get("token")); }
  };
  $("#track-form").addEventListener("submit", (e) => { e.preventDefault(); const f = e.target.elements; location.hash = `status=${f.ref.value}&token=${f.token.value}`; loadStatus(f.ref.value, f.token.value); });
  $("#reply-form").addEventListener("submit", async (e) => {
    e.preventDefault(); if (!current) return;
    if (document.body.classList.contains("submissions-paused")) { $("#reply-status").textContent = PAUSE_MSG; return; }
    const input = e.target.elements.message;
    const [r, d] = await post("api/status.php", { ref: current.ref, token: current.token, message: input.value });
    if (d.error === "submissions_paused") { applyPause(true); $("#reply-status").textContent = d.message || PAUSE_MSG; return; }
    $("#reply-status").textContent = r.ok ? d.message : (r.status === 429 ? "Too many messages, try later." : "Could not send.");
    if (r.ok) input.value = "";
  });
  loadStatusFromHash();
})();
