import { auth, db, A, F } from "./firebase.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { BRANDS, DEFAULT_PASSWORD, firebaseConfig, MAIL } from "./config.js";
import { createEditor, sanitize, legacyToHtml } from "./richtext.js";
import { h, DAY, daysLeft, fmt, status, DURATIONS } from "./ui.js";

const app = document.querySelector("#app");
let users = [], pages = [], accessList = [], requests = [], tab = "new", showExpired = true, editing = null;

A.onAuthStateChanged(auth, async (u) => {
  if (!u) {
    app.replaceChildren(h("p", {}, "Please log in first. ", h("a", { href: "index.html" }, "Go to login")));
    return;
  }
  const a = await F.getDoc(F.doc(db, "admins", u.uid));
  if (!a.exists()) {
    app.replaceChildren(h("div", { class: "card" }, h("p", {}, "This account is not an admin."),
      h("p", { class: "muted" }, "Your user ID: " + u.uid)));
    return;
  }
  await loadAll(); render();
});

async function loadAll() {
  const us = await F.getDocs(F.collection(db, "users"));
  users = us.docs.map((d) => ({ id: d.id, ...d.data() })).filter((u) => u.email)
    .sort((a, b) => a.email.localeCompare(b.email));
  const ps = await F.getDocs(F.collection(db, "pages"));
  pages = ps.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order || 0) - (b.order || 0));
  const as = await F.getDocs(F.collection(db, "access"));
  accessList = as.docs.map((d) => ({ id: d.id, ...d.data(), exp: d.data().expiresAt.toDate() }))
    .sort((a, b) => a.exp - b.exp);
  const rs = await F.getDocs(F.collection(db, "requests"));
  requests = rs.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
}

// Adds time to each page. If the customer still has time left on that page, the new days are added on top.
async function grant(uid, email, items) {
  for (const it of items) {
    const ref = F.doc(db, "access", uid + "_" + it.pageId);
    const s = await F.getDoc(ref);
    const cur = s.exists() ? s.data().expiresAt.toDate() : new Date(0);
    const base = cur > new Date() ? cur : new Date();
    const exp = new Date(base.getTime() + it.days * DAY);
    await F.setDoc(ref, {
      uid, email, pageId: it.pageId, title: it.title || "",
      expiresAt: F.Timestamp.fromDate(exp), updatedAt: F.serverTimestamp()
    });
  }
}

async function setExpiry(uid, email, pageId, title, date) {
  await F.setDoc(F.doc(db, "access", uid + "_" + pageId), {
    uid, email, pageId, title: title || "",
    expiresAt: F.Timestamp.fromDate(date), updatedAt: F.serverTimestamp()
  });
}
const endOfDay = (v) => new Date(v + "T23:59:59");
const toInput = (d) => { const p = (n) => String(n).padStart(2, "0"); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; };

// Suggests customer emails while you type
const emailList = () => h("datalist", { id: "customer-emails" }, users.map((u) => h("option", { value: u.email }, u.name || "")));

async function refresh() { await loadAll(); render(); }

function render() {
  const tabs = [["new", "New customer"], ["access", "Who has access"], ["grant", "Manual grant"], ["bulk", "Bulk add"], ["pages", "Product name"]];
  const pend = requests.filter((r) => r.status === "pending").length;
  const bar = h("div", { class: "tabs" }, tabs.map(([k, l]) =>
    h("button", { class: tab === k ? "on" : "", onclick: () => { tab = k; editing = null; render(); } },
      l + (k === "requests" && pend ? ` (${pend})` : ""))));
  const view = { new: vNew, requests: vRequests, access: vAccess, grant: vGrant, bulk: vBulk, pages: vPages }[tab]();
  app.replaceChildren(bar, view);
}


/* ---- Welcome email (through your Google Workspace) ---- */
const mailReady = () => !!MAIL.scriptUrl;
// Returns "" when sent, otherwise a short error text.
async function sendWelcome({ email, brandKey, products, password }) {
  const b = BRANDS[brandKey] || BRANDS.study;
  const link = location.href.replace(/admin\.html.*$/, "");
  const list = products.map((p) => `• ${p.title} (access until ${fmt(p.date)})`).join("\n");
  const message =
`Hello,

Thank you for choosing ${b.name}. Your access is ready.

What you purchased:
${list}

How to get in:
1. Open this link: ${link}
2. Log in with
   Email: ${email}
   Password: ${password || "your current password (the one you already use on our site)"}
3. On the page, press “Open” next to your product to see its login details.
${password ? "4. Please change your password from the “Change password” box on the page.\n" : ""}
IMPORTANT: our old system (access through Google Drive) will not be continued anymore. From now on, everything is on this website only.

Each product works until the date written above. You can see the days left on your page.
Please don't share your login. Shared accounts are suspended without a refund.

To renew or buy more, message us:
WhatsApp: ${b.whatsapp}
Facebook: ${b.facebook}

${b.name}`;
  try {
    const token = await auth.currentUser.getIdToken();
    const r = await fetch(MAIL.scriptUrl, {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ token, to: email, subject: `Your access is ready – ${b.name}`, message, fromName: b.name })
    });
    const j = await r.json();
    return j.ok ? "" : (j.error || "the mail script refused");
  } catch (x) { return (x.message || "network error") + " (check the Web app URL and that access is set to Anyone)"; }
}

/* ---- New customer ---- */
// A second, separate login session is used to create the account, so YOU stay logged in as admin.
let _creator;
const creatorAuth = () => (_creator ||= A.getAuth(initializeApp(firebaseConfig, "creator")));

function vNew() {
  const email = h("input", { type: "email", placeholder: "Customer email (existing customers show as suggestions)", required: true, list: "customer-emails", autocomplete: "off" });
  const brand = h("select", {}, Object.entries(BRANDS).map(([k, b]) => h("option", { value: k }, b.name)));
  const pw = h("input", { value: DEFAULT_PASSWORD, required: true, minlength: 6 });
  const pg = h("select", {}, h("option", { value: "" }, "— no page yet —"),
    pages.map((p) => h("option", { value: p.id }, p.title + (p.brand && p.brand !== "both" ? " (" + (BRANDS[p.brand]?.name || p.brand) + ")" : ""))));
  const days = h("select", {}, DURATIONS.map(([d, l]) => h("option", { value: d }, l)));
  const until = h("input", { type: "date" });
  const msg = h("p", { class: "muted" });
  const box = h("div");
  const mailChk = h("input", { type: "checkbox", checked: true });

  return h("form", { class: "card form-grid", onsubmit: async (e) => {
    e.preventDefault(); msg.className = "err"; msg.textContent = ""; box.replaceChildren();
    const em = email.value.trim().toLowerCase();
    let uid, existed = false;
    try {
      const c = await A.createUserWithEmailAndPassword(creatorAuth(), em, pw.value);
      uid = c.user.uid;
      await A.signOut(creatorAuth());
      await F.setDoc(F.doc(db, "users", uid), { email: em, name: "", brand: brand.value, needsPwChange: true, createdAt: F.serverTimestamp() });
    } catch (x) {
      if (x.code === "auth/email-already-in-use") {
        const q = await F.getDocs(F.query(F.collection(db, "users"), F.where("email", "==", em)));
        if (q.empty) { msg.textContent = "This email already has an account that isn't in your list. Ask the customer to use “Forgot password” on the login page."; return; }
        uid = q.docs[0].id; existed = true;
        await F.setDoc(F.doc(db, "users", uid), { brand: brand.value }, { merge: true });
      } else { msg.textContent = x.message.replace("Firebase: ", ""); return; }
    }
    if (pg.value) {
      const p = pages.find((x) => x.id === pg.value);
      if (until.value) await setExpiry(uid, em, p.id, p.title, endOfDay(until.value));
      else await grant(uid, em, [{ pageId: p.id, title: p.title, days: +days.value }]);
    }
    await loadAll();
    let mailNote = "";
    if (pg.value && mailChk.checked) {
      if (!mailReady()) mailNote = " (Email not sent: email service is not set up yet.)";
      else {
        const p = pages.find((x) => x.id === pg.value);
        const exp = until.value ? endOfDay(until.value) : new Date(Date.now() + (+days.value) * DAY);
        const er = await sendWelcome({ email: em, brandKey: brand.value, products: [{ title: p.title, date: exp }], password: existed ? "" : pw.value });
        mailNote = er ? " Email NOT sent: " + er : " Welcome email sent ✓";
      }
    }
    msg.className = "okmsg";
    msg.textContent = (existed ? "This customer already had an account. Their business and access were updated." : "Account created" + (pg.value ? " and access given." : ".")) + mailNote;
    const link = location.href.replace(/admin\.html.*$/, "");
    const text = `Login link: ${link}\nEmail: ${em}` + (existed ? "" : `\nPassword: ${pw.value}`);
    const ta = h("textarea", { readonly: true, style: "min-height:90px" }); ta.value = text;
    const cb = h("button", { type: "button", class: "btn sec sm", onclick: async () => {
      try { await navigator.clipboard.writeText(text); } catch { ta.select(); document.execCommand("copy"); }
      cb.textContent = "Copied ✓";
    } }, "Copy message to send to customer");
    box.replaceChildren(h("p", { class: "muted" }, "Send this to the customer:"), ta, cb);
    email.value = "";
  } },
    h("h2", {}, "Create a customer account"),
    h("p", { class: "muted" }, "Enter the email the customer gave you, choose which business they paid, and (optionally) give their first page now."),
    email, emailList(),
    h("label", { class: "muted" }, "Which business did they pay?"), brand,
    h("label", { class: "muted" }, "Password for them (they can change it later)"), pw,
    h("label", { class: "muted" }, "Give access to a page (optional)"), pg, days,
    h("p", { class: "muted" }, "Or pick an exact end date from the calendar (this overrides the duration above):"), until,
    h("label", { class: "muted" }, mailChk, " Send the customer a welcome email (product, link, login)"),
    msg, h("button", { class: "btn" }, "Create account"), box);
}


/* ---- Bulk add: paste a list of emails + expiry dates for one product ---- */
const MON = { jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11 };
function parseBulk(text) {
  const out = [], seen = new Set(), now = new Date();
  let email = null;
  for (const line of text.split(/\r?\n/)) {
    const em = line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    const dm = line.match(/expires\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/i);
    if (dm && email) {
      const mo = MON[dm[1].toLowerCase()];
      if (mo !== undefined) {
        let y = dm[3] ? +dm[3] : now.getFullYear();
        let d = new Date(y, mo, +dm[2], 23, 59, 59);
        if (!dm[3] && d < now) d = new Date(y + 1, mo, +dm[2], 23, 59, 59);
        if (!seen.has(email)) { seen.add(email); out.push({ email, date: d }); }
        email = null;
      }
    } else if (em && !dm) email = em[0].toLowerCase();
  }
  return out;
}

function vBulk() {
  const pg = h("select", {}, pages.map((p) => h("option", { value: p.id }, p.title)));
  const brand = h("select", {}, Object.entries(BRANDS).map(([k, b]) => h("option", { value: k }, b.name)));
  const pw = h("input", { value: DEFAULT_PASSWORD, minlength: 6 });
  const ta = h("textarea", { placeholder: "Paste the list here (emails with “Access expires …” lines)", style: "min-height:200px" });
  const preview = h("div"), log = h("div");
  const mailChk = h("input", { type: "checkbox", checked: true });
  let rows = [];
  const showPrev = () => {
    rows = parseBulk(ta.value);
    preview.replaceChildren(rows.length ? h("div", {},
      h("p", { class: "muted" }, `${rows.length} customers found. Check the dates, then press the button.`),
      h("table", {}, h("tr", {}, h("th", {}, "Email"), h("th", {}, "Access until")),
        rows.map((r) => h("tr", {}, h("td", {}, r.email), h("td", {}, fmt(r.date)))))) : h("p", { class: "muted" }, "Nothing found yet."));
  };
  ta.addEventListener("input", showPrev);
  const go = h("button", { class: "btn", type: "button", onclick: async () => {
    showPrev();
    if (!rows.length) return;
    const p = pages.find((x) => x.id === pg.value);
    if (!p) return;
    go.disabled = true; log.replaceChildren();
    const say = (t, cls) => log.append(h("div", { class: cls || "muted" }, t));
    for (const r of rows) {
      try {
        let uid, made = false, bk = brand.value;
        try {
          const c = await A.createUserWithEmailAndPassword(creatorAuth(), r.email, pw.value);
          uid = c.user.uid; made = true;
          await A.signOut(creatorAuth());
          await F.setDoc(F.doc(db, "users", uid), { email: r.email, name: "", brand: brand.value, needsPwChange: true, createdAt: F.serverTimestamp() });
        } catch (x) {
          if (x.code !== "auth/email-already-in-use") throw x;
          const q = await F.getDocs(F.query(F.collection(db, "users"), F.where("email", "==", r.email)));
          if (q.empty) { say(`⚠ ${r.email}: has an account that is not in your list (skipped).`, "err"); continue; }
          uid = q.docs[0].id; bk = q.docs[0].data().brand || bk;
        }
        await setExpiry(uid, r.email, p.id, p.title, r.date);
        let note = "";
        if (mailChk.checked) {
          if (!mailReady()) note = ", email not sent (service not set up)";
          else { const er = await sendWelcome({ email: r.email, brandKey: bk, products: [{ title: p.title, date: r.date }], password: made ? pw.value : "" }); note = er ? ", EMAIL FAILED: " + er : ", email sent ✓"; }
        }
        say(`✓ ${r.email}: ${made ? "new account" : "existing account"}, access until ${fmt(r.date)}${note}`, "okmsg");
      } catch (x) { say(`✗ ${r.email}: ${x.message.replace("Firebase: ", "")}`, "err"); }
    }
    go.disabled = false; await loadAll();
    say("Done. Check the “Who has access” tab.");
  } }, "Create accounts and give access");

  return h("div", { class: "card form-grid" },
    h("h2", {}, "Add many customers at once"),
    h("p", { class: "muted" }, "Pick the product, paste the list, check the preview. New emails get an account with the password below; existing customers keep their account and only get this product's access date."),
    h("label", { class: "muted" }, "Product"), pg,
    h("label", { class: "muted" }, "Business (for new accounts only)"), brand,
    h("label", { class: "muted" }, "Password for new accounts"), pw,
    ta, preview,
    h("label", { class: "muted" }, mailChk, " Send each customer a welcome email (product, link, login)"),
    go, log);
}

/* ---- Requests ---- */
function vRequests() {
  const pending = requests.filter((r) => r.status === "pending");
  const done = requests.filter((r) => r.status !== "pending").slice(0, 15);
  const card = (r, actions) => h("div", { class: "row" },
    h("div", { class: "grow" }, h("b", {}, r.email),
      h("div", {}, r.items.map((i) => `${i.title} – ${i.days} day${i.days > 1 ? "s" : ""}`).join(" | ")),
      h("div", { class: "muted" }, `${r.method} · Trx: ${r.trxId}${r.createdAt ? " · " + fmt(r.createdAt.toDate()) : ""}`)),
    actions ? actions : h("span", { class: "badge " + r.status }, r.status));
  return h("div", {},
    h("div", { class: "card" }, h("h2", {}, "Pending (check your bKash/Nagad, then approve)"),
      pending.length ? pending.map((r) => { const dIn = h("input", { type: "date", style: "width:auto" }); return card(r, h("div", {},
        h("div", { class: "muted" }, "Optional: pick an exact end date instead of the chosen days"), dIn, h("div", { style: "height:8px" }),
        h("button", { class: "btn ok sm", onclick: async (e) => {
          e.target.disabled = true;
          if (dIn.value) { for (const it of r.items) await setExpiry(r.uid, r.email, it.pageId, it.title, endOfDay(dIn.value)); }
          else await grant(r.uid, r.email, r.items);
          await F.updateDoc(F.doc(db, "requests", r.id), { status: "approved", approvedAt: F.serverTimestamp() });
          refresh();
        } }, "Approve & give access"), " ",
        h("button", { class: "btn bad sm", onclick: async () => {
          if (!confirm("Reject this request?")) return;
          await F.updateDoc(F.doc(db, "requests", r.id), { status: "rejected" }); refresh();
        } }, "Reject"))); }) : h("p", { class: "muted" }, "No pending requests.")),
    h("div", { class: "card" }, h("h2", {}, "Recent history"), done.map((r) => card(r))));
}

/* ---- Access overview ---- */
let accessBrand = "all";
const brandOf = (uid) => BRANDS[users.find((u) => u.id === uid)?.brand]?.name || "—";
function vAccess() {
  const soon = accessList.filter((a) => status(a.exp).k === "soon");
  const rows = accessList.filter((a) => (showExpired || status(a.exp).k !== "expired")
    && (accessBrand === "all" || users.find((u) => u.id === a.uid)?.brand === accessBrand));
  const brandSel = h("select", { style: "width:auto;margin:8px 0", onchange: (e) => { accessBrand = e.target.value; render(); } },
    h("option", { value: "all" }, "All businesses"),
    Object.entries(BRANDS).map(([k, b]) => h("option", { value: k, selected: accessBrand === k }, b.name)));
  return h("div", {},
    soon.length ? h("div", { class: "alert" }, h("b", {}, `${soon.length} access(es) expire within 3 days: `),
      soon.map((a) => h("div", {}, `${a.email} – ${a.title} (${fmt(a.exp)})`))) : null,
    h("div", { class: "card" }, h("h2", {}, "All access (soonest expiry first)"),
      h("label", { class: "muted" }, h("input", { type: "checkbox", style: "width:auto", checked: showExpired,
        onchange: (e) => { showExpired = e.target.checked; render(); } }), " show expired"),
      h("div", {}, brandSel),
      h("table", {}, h("tr", {}, ["Customer", "Business", "Product", "Expires", "Status", ""].map((t) => h("th", {}, t))),
        rows.map((a) => { const s = status(a.exp); const dEdit = h("input", { type: "date", value: toInput(a.exp), style: "width:auto" }); return h("tr", {},
          h("td", {}, a.email), h("td", {}, brandOf(a.uid)), h("td", {}, a.title || a.pageId), h("td", {}, fmt(a.exp)),
          h("td", {}, h("span", { class: "badge " + s.k }, s.t)),
          h("td", {}, dEdit, " ", h("button", { class: "btn sec sm", onclick: async () => {
            if (!dEdit.value) return;
            await setExpiry(a.uid, a.email, a.pageId, a.title, endOfDay(dEdit.value)); refresh();
          } }, "Save date"), " ", h("button", { class: "btn bad sm", onclick: async () => {
            if (!confirm("Remove this access?")) return;
            await F.deleteDoc(F.doc(db, "access", a.id)); refresh();
          } }, "Remove"))); }))));
}

/* ---- Manual grant ---- */
function vGrant() {
  const email = h("input", { type: "email", placeholder: "Customer email (start typing to see suggestions)", required: true, list: "customer-emails", autocomplete: "off" });
  const pg = h("select", {}, pages.map((p) => h("option", { value: p.id }, p.title)));
  const days = h("select", {}, DURATIONS.map(([d, l]) => h("option", { value: d }, l)));
  const until = h("input", { type: "date" });
  const msg = h("p", { class: "muted" });
  return h("form", { class: "card form-grid", onsubmit: async (e) => {
    e.preventDefault(); msg.className = "err"; msg.textContent = "";
    const q = await F.getDocs(F.query(F.collection(db, "users"), F.where("email", "==", email.value.trim().toLowerCase())));
    if (q.empty) { msg.textContent = "No user with that email."; return; }
    const p = pages.find((x) => x.id === pg.value);
    if (until.value) await setExpiry(q.docs[0].id, q.docs[0].data().email, p.id, p.title, endOfDay(until.value));
    else await grant(q.docs[0].id, q.docs[0].data().email, [{ pageId: p.id, title: p.title, days: +days.value }]);
    await loadAll(); msg.className = "okmsg"; msg.textContent = "Access added."; 
  } }, h("h2", {}, "Give access manually"), email, emailList(), pg, days,
    h("p", { class: "muted" }, "Or pick an exact end date from the calendar (this overrides the duration above):"), until,
    msg, h("button", { class: "btn" }, "Add access"));
}

/* ---- Pages & content ---- */
function vPages() {
  const f = {
    id: h("input", { placeholder: "short-id (letters/numbers/dashes), e.g. page-1", required: true, disabled: !!editing?.id }),
    title: h("input", { placeholder: "Title", required: true }),
    order: h("input", { type: "number", placeholder: "Order (1, 2, 3…)" }),
    summary: h("input", { placeholder: "Short description shown before purchase" }),
    brand: h("select", {}, h("option", { value: "both" }, "Show on: both websites"), Object.entries(BRANDS).map(([k, b]) => h("option", { value: k }, "Show only on: " + b.name))),
    cemail: h("input", { placeholder: "Login email (optional) - shown where you put {{email}}" }),
    cpass: h("input", { placeholder: "Login password (optional) - shown where you put {{password}}" })
  };
  const editor = createEditor();
  if (editing) { f.id.value = editing.id; f.title.value = editing.title || ""; f.order.value = editing.order ?? ""; f.summary.value = editing.summary || ""; f.brand.value = editing.brand || "both";
    if (editing.html) {
      editor.setHtml(editing.html);
      f.cemail.value = editing.creds?.email || ""; f.cpass.value = editing.creds?.password || "";
    } else {
      // an older plain-text page: convert it, and move the login into the two boxes
      const lg = legacyToHtml(editing.body || "");
      editor.setHtml(lg.html);
      f.cemail.value = lg.creds.email; f.cpass.value = lg.creds.password;
    }
  }
  const msg = h("p", { class: "muted" });
  const form = h("form", { class: "card form-grid", onsubmit: async (e) => {
    e.preventDefault(); msg.className = "err"; msg.textContent = "";
    try {
      const id = f.id.value.trim().toLowerCase().replace(/[^a-z0-9-_]/g, "-");
      const html = await sanitize(editor.getHtml(), true);
      if (new Blob([html]).size > 950000) { msg.textContent = "The page is too big. Remove or shrink some pictures."; return; }
      const creds = {};
      if (f.cemail.value.trim()) creds.email = f.cemail.value.trim();
      if (f.cpass.value.trim()) creds.password = f.cpass.value.trim();
      await F.setDoc(F.doc(db, "pages", id), { title: f.title.value.trim(), summary: f.summary.value.trim(), order: +f.order.value || 0, brand: f.brand.value });
      await F.setDoc(F.doc(db, "pageContent", id), Object.keys(creds).length ? { html, creds } : { html });
      editing = null; refresh();
    } catch (x) { msg.textContent = x.message; }
  } }, h("h2", {}, editing ? "Edit page" : "Add a page"), f.id, f.title, f.order, f.summary, f.brand,
    h("p", { class: "muted" }, "Paste your text and pictures from Google Docs below, or use the buttons. To show a login with Copy buttons, put {{email}} and {{password}} in the text and fill the two boxes."),
    editor.el, f.cemail, f.cpass, msg,
    h("button", { class: "btn" }, "Save page"),
    editing ? h("button", { type: "button", class: "btn sec", onclick: () => { editing = null; render(); } }, "Cancel") : null);
  const list = h("div", { class: "card" }, h("h2", {}, "Your pages"),
    pages.map((p) => h("div", { class: "row" }, h("div", { class: "grow" }, h("b", {}, p.title), h("div", { class: "muted" }, p.id + " · " + (p.brand && p.brand !== "both" ? (BRANDS[p.brand]?.name || p.brand) : "both websites"))),
      h("button", { class: "btn sec sm", onclick: async () => {
        const c = await F.getDoc(F.doc(db, "pageContent", p.id));
        editing = { ...p, ...(c.exists() ? c.data() : {}) }; render(); window.scrollTo(0, 0);
      } }, "Edit"), " ",
      h("button", { class: "btn bad sm", onclick: async () => {
        if (!confirm("Delete this page and its content?")) return;
        await F.deleteDoc(F.doc(db, "pages", p.id)); await F.deleteDoc(F.doc(db, "pageContent", p.id)); refresh();
      } }, "Delete"))));
  return h("div", {}, form, list);
}
