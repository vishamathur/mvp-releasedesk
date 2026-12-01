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
  const FDE_NOT_LIVE_MSG = "The FDE conversation front door is not live. This site still posts to Intake's webhook. Use the request form.";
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
  const fdeKindSelect = $("#fde-kind");
  const fdeWork = $("#fde-customer-work");
  const selectedIsCurrent = () => {
    const id = fdeCustomerSelect && fdeCustomerSelect.value;
    return !!(id && currentCustomers.some((c) => c.customerId === id));
  };
  const populateCustomers = (list) => {
    currentCustomers = Array.isArray(list) ? list.filter((c) => c && c.customerId) : [];
    if (!fdeCustomerSelect) return;
    const prev = fdeCustomerSelect.value;
    fdeCustomerSelect.replaceChildren();
    const ph = document.createElement("option");
    ph.value = "";
    ph.textContent = currentCustomers.length ? "Select a current customer" : "No current customers";
    fdeCustomerSelect.appendChild(ph);
    for (const c of currentCustomers) {
      const o = document.createElement("option");
      o.value = c.customerId;
      o.textContent = c.name && c.name !== c.customerId ? (c.customerId + " — " + c.name) : c.customerId;
      fdeCustomerSelect.appendChild(o);
    }
    if (prev && currentCustomers.some((c) => c.customerId === prev)) fdeCustomerSelect.value = prev;
  };
  const renderCustomerWork = (requests) => {
    if (!fdeWork) return;
    fdeWork.replaceChildren();
    if (!selectedIsCurrent()) { fdeWork.hidden = true; return; }
    const items = Array.isArray(requests) ? requests : [];
    fdeWork.hidden = false;
    fdeWork.appendChild(el("p", items.length ? "Your items" : "No items for this customer.", "hint"));
    if (!items.length) return;
    const ul = document.createElement("ul");
    ul.className = "fde-customer-items";
    for (const item of items) {
      const li = document.createElement("li");
      li.append(el("strong", item.id || ""), el("span", item.title ? " — " + item.title : ""), el("p", item.summary || "", "hint"));
      ul.appendChild(li);
    }
    fdeWork.appendChild(ul);
  };
  const loadCustomerWork = async () => {
    const id = fdeCustomerSelect && fdeCustomerSelect.value;
    if (!id || !selectedIsCurrent()) { renderCustomerWork([]); return; }
    try {
      const d = await (await fetch("api/fde-customers.php?customerId=" + encodeURIComponent(id))).json();
      renderCustomerWork(d && d.current === true && Array.isArray(d.requests) ? d.requests : []);
    } catch { renderCustomerWork([]); }
  };
  const setFrontDoorLive = (live) => {
    const btn = $("#fde-conversation-submit");
    const note = $("#front-door-live-note");
    const hintEl = $("#fde-conversation-hint");
    document.body.classList.toggle("fde-live", !!live);
    if (document.body.classList.contains("submissions-paused")) return;
    if (!btn) return;
    const kind = fdeKindSelect && fdeKindSelect.value;
    const canCreate = !!live && selectedIsCurrent() && (kind === "er" || kind === "nc");
    const signupBtn = $("#fde-signup-submit");
    const signupHint = $("#fde-signup-hint");
    if (live) {
      btn.classList.remove("not-live");
      if (signupBtn) { signupBtn.classList.remove("not-live"); signupBtn.disabled = false; signupBtn.textContent = "Submit for review"; }
      if (signupHint) signupHint.textContent = "A person reviews this request. You will only see a confirmation, not whether a name is already listed.";
      if (!currentCustomers.length) {
        btn.disabled = true;
        btn.textContent = "Start an ER or application (no current customers)";
        if (note) note.textContent = "Live destination is FDE. Listed current customers can start an ER or a new application. New organisations can use New customer.";
        if (hintEl) hintEl.textContent = FDE_NO_CUSTOMER_MSG + " Use New customer to request to be listed.";
      } else if (!canCreate) {
        btn.disabled = true;
        btn.textContent = "Select a customer and ER or new application";
        if (note) note.textContent = "Live: choose your customer and whether this is an enhancement request or a new application, or use New customer.";
        if (hintEl) hintEl.textContent = "You will only see your own items. FDE turns your message into a hashed requirements baseline. A person approves every gate.";
      } else {
        btn.disabled = false;
        btn.textContent = "Send";
        if (note) note.textContent = "Live: your message goes to FDE's conversation endpoint.";
        if (hintEl) hintEl.textContent = "Chat with FDE here. At most three clarifying questions, then FDE freezes the requirements once and Lead opens the request. A person approves every gate.";
      }
    } else {
      btn.disabled = true;
      btn.classList.add("not-live");
      btn.textContent = "Start with FDE (not live)";
      if (signupBtn) { signupBtn.disabled = true; signupBtn.classList.add("not-live"); signupBtn.textContent = "Submit for review (not live)"; }
      if (signupHint) signupHint.textContent = "This form posts only to /api/fde-signup.php. It is not live until the FDE front door is live.";
      if (note) note.textContent = "This path is not live. The site's destination is still Intake's webhook. Use the request form below.";
      if (hintEl) hintEl.textContent = "This form is wired only to " + frontDoor.fdeConversationPath + ", which is not live and is not the site's destination. It will not send a request until that endpoint exists, is reviewed, and the front-door switch is changed from intake-webhook.";
    }
  };
  const fdeThread = $("#fde-chat-thread");
  const fdeChat = $("#fde-chat");
  const fdeTyping = $("#fde-typing");
  const chatKey = (id) => "rd-fde-chat:" + id;
  const loadChatSession = (id) => {
    try { return JSON.parse(sessionStorage.getItem(chatKey(id)) || "null"); } catch { return null; }
  };
  const saveChatSession = (id, rec) => {
    try { sessionStorage.setItem(chatKey(id), JSON.stringify(rec)); } catch { /* ignore */ }
  };
  const appendTurn = (role, text) => {
    if (!fdeThread || !text) return;
    if (fdeChat) fdeChat.hidden = false;
    const li = el("li", text, role === "fde" ? "fde" : "customer");
    fdeThread.appendChild(li);
    li.scrollIntoView({ block: "nearest" });
  };
  const resetThread = () => { if (fdeThread) fdeThread.replaceChildren(); if (fdeTyping) fdeTyping.hidden = true; };
  const setTyping = (on) => { if (fdeTyping) fdeTyping.hidden = !on; };
  const showTurns = (turns, fromId) => {
    const seen = fromId || 0;
    let max = seen;
    for (const t of Array.isArray(turns) ? turns : []) {
      if (!t || t.id <= seen) continue;
      appendTurn(t.role, t.text);
      if (t.id > max) max = t.id;
    }
    return max;
  };
  const pollPath = (sess, since) => "api/fde-conversation.php?requestId=" + encodeURIComponent(sess.requestId) + "&token=" + encodeURIComponent(sess.token) + "&since=" + encodeURIComponent(since != null ? since : (sess.cursor || 0));
  const fdeReplyForm = $("#fde-chat-reply");
  const fdeReplyInput = $("#fde-chat-reply-input");
  const persistSession = (customerId, sess) => {
    const kind = (sess && sess.kind) || (fdeKindSelect && fdeKindSelect.value) || "";
    const next = { ...sess, kind, customerId };
    saveChatSession(customerId, next);
    return next;
  };
  const sessionForActiveChat = () => {
    const selected = (fdeCustomerSelect && fdeCustomerSelect.value || "").trim();
    if (selected) {
      const s = loadChatSession(selected);
      if (s && s.requestId && s.token) return { customerId: s.customerId || selected, sess: s };
    }
    for (const c of currentCustomers) {
      const s = loadChatSession(c.customerId);
      if (s && s.requestId && s.token) return { customerId: s.customerId || c.customerId, sess: s };
    }
    return null;
  };

  const STD_CATS = [
    { key: "engineering", label: "Engineering", binding: "RD-ENG-001_engineering-and-code-quality.txt", supporting: ["conventional-commits-1.0.0.md", "google-eng-practices-standard-of-code-review.md", "google-eng-practices-what-to-look-for-in-code-review.md", "scrum-guide-2020.txt"] },
    { key: "architecture", label: "Architecture", binding: "RD-ARC-001_architecture-and-infrastructure.txt", supporting: ["twelve-factor-app.md"] },
    { key: "application-security", label: "Application security", binding: "RD-SEC-001_application-and-api-security.txt", supporting: ["owasp-asvs-5.0.0.md", "owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt", "nist-csf-2.0.txt", "owasp-authentication-cheat-sheet.md", "owasp-secure-code-review-cheat-sheet.md"] },
    { key: "data-protection", label: "Data protection", binding: "RD-DATA-001_data-protection-and-retention.txt", supporting: ["nist-privacy-framework-1.0.txt"] },
    { key: "ai-governance", label: "AI governance", binding: "RD-AI-001_ai-and-agent-governance.txt", supporting: ["nist-ai-rmf-1.0.txt"] },
    { key: "testing", label: "Testing", binding: "RD-TST-001_testing-and-acceptance.txt", supporting: ["owasp-wstg-v4.2.txt"] },
    { key: "release-governance", label: "Release governance", binding: "RD-REL-001_release-governance-and-remediation.txt", supporting: ["slsa-spec-v1.2.md", "keep-a-changelog-1.1.0.md", "semver-2.0.0.md", "releasedesk-previous-releases-policy.md"] },
    { key: "ux-accessibility", label: "UX and accessibility", binding: "RD-UX-001_user-experience-and-accessibility.txt", supporting: ["wcag-2.2.txt"] },
  ];
  const STD_TEMPLATES = [
    { id: "standard", label: "Use standard template", environment: "", extras: {} },
    { id: "banking-fintech", label: "Banking/fintech", environment: "banking-fintech", extras: {
      engineering: ["google-eng-practices-standard-of-code-review.md", "google-eng-practices-what-to-look-for-in-code-review.md"],
      "application-security": ["owasp-asvs-5.0.0.md", "owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt", "nist-csf-2.0.txt", "owasp-authentication-cheat-sheet.md", "owasp-secure-code-review-cheat-sheet.md"],
      "data-protection": ["nist-privacy-framework-1.0.txt"],
      "release-governance": ["semver-2.0.0.md", "keep-a-changelog-1.1.0.md"],
    } },
    { id: "saas-cloud", label: "SaaS/cloud", environment: "saas-cloud", extras: Object.fromEntries(STD_CATS.map((c) => [c.key, c.supporting.slice()])) },
    { id: "internal-tool", label: "Internal tool", environment: "internal-tool", extras: {
      engineering: ["conventional-commits-1.0.0.md", "scrum-guide-2020.txt"],
      architecture: ["twelve-factor-app.md"],
      "application-security": ["owasp-top10-2025.md", "nist-sp-800-218-ssdf-1.1.txt"],
      "release-governance": ["semver-2.0.0.md"],
    } },
  ];
  const fdeStdPicker = $("#fde-standards-picker");
  const emptyStdSel = () => Object.fromEntries(STD_CATS.map((c) => [c.key, []]));
  let stdSel = emptyStdSel();
  let stdTemplate = "standard";
  let stdCustom = false;
  const applyStdTemplate = (id) => {
    const t = STD_TEMPLATES.find((x) => x.id === id) || STD_TEMPLATES[0];
    stdTemplate = t.id;
    stdCustom = false;
    stdSel = emptyStdSel();
    STD_CATS.forEach((c) => { stdSel[c.key] = (t.extras[c.key] || []).slice(); });
  };
  const matchStdTemplate = () => {
    if (stdCustom) return "";
    return (STD_TEMPLATES.find((t) => STD_CATS.every((c) => {
      const a = (stdSel[c.key] || []).slice().sort().join("\n");
      const b = (t.extras[c.key] || []).slice().sort().join("\n");
      return a === b;
    })) || { id: "mixed" }).id;
  };
  const formatStdChoice = () => {
    if (stdCustom) return "Standards: I'll share our own documents; standards: custom-pending";
    const tid = matchStdTemplate();
    const t = STD_TEMPLATES.find((x) => x.id === tid);
    const name = t ? t.label : "mixed";
    const env = t && t.environment ? t.environment : (tid === "mixed" ? "mixed" : "");
    const refs = STD_CATS.map((c) => c.label + ": " + [c.binding].concat(stdSel[c.key] || []).join(", ")).join("; ");
    return "Standards: template " + name + (env ? "; environment: " + env : "") + "; refs: " + refs;
  };
  const turnsHaveStandards = (turns) => (Array.isArray(turns) ? turns : []).some((t) => t && t.role === "customer" && /^Standards:/i.test(String(t.text || "").trim()));
  const paintStdPicker = () => {
    if (!fdeStdPicker) return;
    fdeStdPicker.replaceChildren();
    const title = el("h3", "Standards set");
    const hint = el("p", "Choose a template, or toggle supporting documents in each category. Binding Release Desk policy is required and already selected.", "hint");
    const trow = document.createElement("div"); trow.className = "fde-std-templates";
    STD_TEMPLATES.forEach((t) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = t.label; b.setAttribute("aria-pressed", stdTemplate === t.id && !stdCustom ? "true" : "false");
      b.addEventListener("click", () => { applyStdTemplate(t.id); paintStdPicker(); });
      trow.appendChild(b);
    });
    fdeStdPicker.append(title, hint, trow);
    STD_CATS.forEach((c) => {
      const block = document.createElement("section"); block.className = "fde-std-cat";
      block.appendChild(el("h4", c.label));
      const chips = document.createElement("div"); chips.className = "fde-std-chips";
      const bind = document.createElement("button");
      bind.type = "button"; bind.className = "fde-std-chip"; bind.textContent = c.binding;
      bind.setAttribute("aria-pressed", "true"); bind.setAttribute("aria-disabled", "true"); bind.disabled = true;
      chips.appendChild(bind);
      (c.supporting || []).forEach((name) => {
        const on = (stdSel[c.key] || []).includes(name);
        const chip = document.createElement("button");
        chip.type = "button"; chip.className = "fde-std-chip"; chip.textContent = name;
        chip.setAttribute("aria-pressed", on ? "true" : "false");
        chip.addEventListener("click", () => {
          const cur = new Set(stdSel[c.key] || []);
          if (cur.has(name)) cur.delete(name); else cur.add(name);
          stdSel[c.key] = c.supporting.filter((n) => cur.has(n));
          stdCustom = false;
          stdTemplate = matchStdTemplate() || "mixed";
          paintStdPicker();
        });
        chips.appendChild(chip);
      });
      block.appendChild(chips);
      fdeStdPicker.appendChild(block);
    });
    const actions = document.createElement("div"); actions.className = "fde-std-actions";
    const customBtn = document.createElement("button");
    customBtn.type = "button"; customBtn.className = "fde-std-custom"; customBtn.textContent = "I'll share our own documents";
    customBtn.setAttribute("aria-pressed", stdCustom ? "true" : "false");
    customBtn.addEventListener("click", () => { stdCustom = !stdCustom; if (stdCustom) stdTemplate = ""; paintStdPicker(); });
    const confirm = document.createElement("button");
    confirm.type = "button"; confirm.className = "fde-std-confirm"; confirm.id = "fde-std-confirm"; confirm.textContent = "Confirm";
    confirm.addEventListener("click", () => sendChatFollowUp(formatStdChoice()));
    actions.append(customBtn, confirm);
    fdeStdPicker.appendChild(actions);
  };
  const syncStdPicker = (sess, turns) => {
    if (!fdeStdPicker) return;
    const chosen = !!(sess && sess.standards) || turnsHaveStandards(turns);
    if (sess && chosen && !sess.standards) { sess.standards = "selected"; }
    if (chosen || !sess || !sess.requestId) { fdeStdPicker.hidden = true; return; }
    if (!fdeStdPicker.hidden && fdeStdPicker.childElementCount) return;
    if (!stdTemplate || stdTemplate === "mixed") { /* keep current chip state */ }
    else applyStdTemplate(stdTemplate);
    paintStdPicker();
    fdeStdPicker.hidden = false;
  };

  const enterChatMode = (customerId, sess) => {
    if (fdeChat) fdeChat.hidden = false;
    if (fdeConversationForm) fdeConversationForm.classList.add("in-chat");
    if (fdeReplyForm) fdeReplyForm.hidden = false;
    if (sess && sess.kind && fdeKindSelect && !fdeKindSelect.value) fdeKindSelect.value = sess.kind;
    persistSession(customerId, sess);
    syncStdPicker(sess);
  };
  let pollTimer = 0;
  let pollTick = null;
  const stopPoll = () => { if (pollTimer) { clearInterval(pollTimer); pollTimer = 0; } };
  document.addEventListener("visibilitychange", () => { if (!document.hidden && pollTick) pollTick(); });
  const startPoll = (customerId, sess) => {
    stopPoll();
    if (!sess || !sess.requestId || !sess.token) return;
    enterChatMode(customerId, sess);
    const tick = async () => {
      if (document.hidden) return;
      try {
        const d = await (await fetch(pollPath(sess))).json();
        if (!d || d.ok !== true) return;
        const before = sess.cursor || 0;
        sess.cursor = showTurns(d.turns, sess.cursor);
        persistSession(customerId, sess);
        if ((d.turns || []).some((t) => t.role === "fde" && t.id > before)) setTyping(false);
      } catch { /* next tick */ }
    };
    pollTick = tick;
    pollTimer = setInterval(tick, 3000);
    tick();
  };
  const restoreChat = async (customerId, sess) => {
    if (!sess || !sess.requestId || !sess.token) return;
    enterChatMode(customerId, sess);
    try {
      const d = await (await fetch(pollPath(sess, 0))).json();
      if (d && d.ok === true) {
        resetThread();
        sess.cursor = showTurns(d.turns, 0);
        persistSession(customerId, sess);
        const turns = Array.isArray(d.turns) ? d.turns : [];
        const last = turns.length ? turns[turns.length - 1] : null;
        setTyping(!last || last.role !== "fde");
        syncStdPicker(sess, turns);
      }
    } catch { /* startPoll will retry */ }
    startPoll(customerId, sess);
  };
  const showAdvisory = (advisory) => {
    if (advisory && advisory.text) {
      if (fdeChat) fdeChat.hidden = false;
      if (fdeThread && !fdeThread.children.length) appendTurn("fde", advisory.text);
    }
  };

  if (fdeCustomerSelect) fdeCustomerSelect.addEventListener("change", async () => {
    stopPoll();
    resetThread();
    if (fdeChat) fdeChat.hidden = true;
    if (fdeConversationForm) fdeConversationForm.classList.remove("in-chat");
    if (fdeReplyForm) fdeReplyForm.hidden = true;
    if (fdeStdPicker) fdeStdPicker.hidden = true;
    await loadCustomerWork();
    const id = fdeCustomerSelect.value;
    if (id && selectedIsCurrent()) {
      try {
        const d = await (await fetch("api/fde-customers.php?customerId=" + encodeURIComponent(id))).json();
        if (d && d.current === true) {
          renderCustomerWork(Array.isArray(d.requests) ? d.requests : []);
          showAdvisory(d.advisory);
        }
      } catch { /* keep work from loadCustomerWork */ }
      const sess = loadChatSession(id);
      if (sess && sess.requestId && sess.token) restoreChat(id, sess);
    }
    setFrontDoorLive(frontDoor.fdeConversationLive);
  });
  if (fdeKindSelect) fdeKindSelect.addEventListener("change", () => setFrontDoorLive(frontDoor.fdeConversationLive));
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
  $("#fde-conversation-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const st = $("#fde-conversation-status"); st.textContent = ""; st.className = "";
    if (document.body.classList.contains("submissions-paused")) { st.className = "error"; st.textContent = PAUSE_MSG; return; }
    if (!frontDoor.fdeConversationLive) { st.className = "error"; st.textContent = FDE_NOT_LIVE_MSG; return; }
    const f = e.target.elements;
    const customerId = (f.customerId && f.customerId.value || "").trim();
    const kind = (f.kind && f.kind.value || "").trim();
    if (!selectedIsCurrent() || (kind !== "er" && kind !== "nc")) {
      st.className = "error"; st.textContent = FDE_NO_CUSTOMER_MSG; return;
    }
    if (!f.contactName.value.trim() || !f.email.value.trim() || !f.need.value.trim() || !f.consent.checked) {
      st.className = "error"; st.textContent = "Please add your name, email, what you need, and consent first."; return;
    }
    const need = f.need.value;
    const btn = $("#fde-conversation-submit"); btn.disabled = true; btn.textContent = "Sending…";
    try {
      const path = String(frontDoor.fdeConversationPath || "/api/fde-conversation.php").replace(/^\//, "");
      const sess = loadChatSession(customerId) || {};
      const payload = { customerId, kind, contactName: f.contactName.value, email: f.email.value, company: f.company.value, need, consent: f.consent.checked };
      if (sess.requestId && sess.token) { payload.requestId = sess.requestId; payload.token = sess.token; }
      const [r, d] = await post(path, payload);
      if (d.error === "submissions_paused") { applyPause(true); st.className = "error"; st.textContent = d.message || PAUSE_MSG; return; }
      if (r.ok && d.ok) {
        appendTurn("customer", need);
        f.need.value = "";
        const prev = sess.cursor || 0;
        const shownCustomer = (d.turns || []).find((t) => t && t.role === "customer" && t.id > prev);
        const next = { requestId: d.requestId, token: d.token || sess.token, cursor: prev, kind };
        next.cursor = showTurns(d.turns, shownCustomer ? shownCustomer.id : prev);
        persistSession(customerId, next);
        st.className = ""; st.textContent = d.message || ("Sent to FDE. Your reference is " + d.requestId + ".");
        setTyping(!(d.turns || []).some((t) => t.role === "fde"));
        startPoll(customerId, next);
        return;
      }
      if (d.error === "fde_conversation_not_live") { setFrontDoorLive(false); st.className = "error"; st.textContent = d.message || FDE_NOT_LIVE_MSG; return; }
      if (d.error === "not_current_customer") { st.className = "error"; st.textContent = d.message || FDE_NO_CUSTOMER_MSG; return; }
      if (d.error === "validation") { st.className = "error"; st.textContent = "Please check: " + (d.fields || []).join(", ") + "."; return; }
      st.className = "error";
      st.textContent = r.status === 429 ? "Too many submissions. Please try again later." : (d.message || "The FDE conversation front door is not live. Use the request form.");
    } catch { st.className = "error"; st.textContent = "Network error. Please try again."; }
    finally { if (!document.body.classList.contains("submissions-paused")) setFrontDoorLive(frontDoor.fdeConversationLive); }
  });
  const sendChatFollowUp = async (preset) => {
    const st = $("#fde-conversation-status"); st.textContent = ""; st.className = "";
    if (document.body.classList.contains("submissions-paused")) { st.className = "error"; st.textContent = PAUSE_MSG; return; }
    if (!frontDoor.fdeConversationLive) { st.className = "error"; st.textContent = FDE_NOT_LIVE_MSG; return; }
    const text = (typeof preset === "string" && preset.trim() ? preset.trim() : (fdeReplyInput && fdeReplyInput.value || "")).trim();
    if (!text) return;
    const active = sessionForActiveChat();
    const customerId = active && (active.customerId || (active.sess && active.sess.customerId));
    const sess = active && active.sess || {};
    if (!customerId || !sess.requestId || !sess.token) {
      st.className = "error"; st.textContent = FDE_NO_CUSTOMER_MSG; return;
    }
    const kind = (sess.kind || (fdeKindSelect && fdeKindSelect.value) || "").trim();
    const path = String(frontDoor.fdeConversationPath || "/api/fde-conversation.php").replace(/^\//, "");
    const btn = $("#fde-chat-reply-send"); if (btn) btn.disabled = true;
    setTyping(true);
    try {
      const payload = {
        requestId: sess.requestId,
        token: sess.token,
        customerId,
        kind,
        messages: [{ role: "customer", text, at: new Date().toISOString() }],
      };
      const [r, d] = await post(path, payload);
      if (d.error === "submissions_paused") { applyPause(true); st.className = "error"; st.textContent = d.message || PAUSE_MSG; return; }
      if (r.ok && d.ok) {
        appendTurn("customer", text);
        if (fdeReplyInput) fdeReplyInput.value = "";
        const prev = sess.cursor || 0;
        const shownCustomer = (d.turns || []).find((t) => t && t.role === "customer" && t.id > prev);
        sess.cursor = showTurns(d.turns, shownCustomer ? shownCustomer.id : prev);
        if (/^Standards:/i.test(text)) {
          sess.standards = /custom-pending/i.test(text) ? "custom-pending" : "selected";
          if (fdeStdPicker) fdeStdPicker.hidden = true;
        }
        persistSession(customerId, sess);
        setTyping(!(d.turns || []).some((t) => t.role === "fde"));
        startPoll(customerId, sess);
        if (fdeCustomerSelect && !fdeCustomerSelect.value) fdeCustomerSelect.value = customerId;
        return;
      }
      if (d.error === "not_current_customer") { st.className = "error"; st.textContent = d.message || FDE_NO_CUSTOMER_MSG; return; }
      st.className = "error";
      st.textContent = r.status === 429 ? "Too many submissions. Please try again later." : (d.message || "FDE did not accept the message. Please try again shortly.");
    } catch { st.className = "error"; st.textContent = "Network error. Please try again."; }
    finally { if (btn) btn.disabled = false; }
  };
  const fdeReplySend = $("#fde-chat-reply-send");
  if (fdeReplySend) fdeReplySend.addEventListener("click", (e) => { e.preventDefault(); sendChatFollowUp(); });
  if (fdeReplyInput) fdeReplyInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); sendChatFollowUp(); }
  });
  if (fdeConversationForm) fdeConversationForm.addEventListener("submit", (e) => {
    if (fdeConversationForm.classList.contains("in-chat")) {
      e.preventDefault();
      sendChatFollowUp();
    }
  }, true);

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
    const resume = currentCustomers.find((c) => {
      const s = loadChatSession(c.customerId);
      return s && s.requestId && s.token;
    });
    if (resume && fdeCustomerSelect) {
      fdeCustomerSelect.value = resume.customerId;
      setFrontDoorLive(frontDoor.fdeConversationLive);
      await loadCustomerWork();
      const sess = loadChatSession(resume.customerId);
      if (sess) restoreChat(resume.customerId, sess);
    }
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
