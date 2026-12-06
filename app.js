import { auth, db, A, F } from "./firebase.js";
import { BRANDS, DEFAULT_BRAND } from "./config.js";
import { h, fmt, status } from "./ui.js";
import { renderRich } from "./richtext.js";

const $ = (s) => document.querySelector(s);
const app = $("#app"), nav = $("#nav");
$("#closeReader").onclick = () => $("#reader").classList.add("hidden");
$("#reader").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.add("hidden"); });
let isAdmin = false;

let user = null, me = {}, pages = [], access = {};
let brandKey = DEFAULT_BRAND, BRAND = BRANDS[DEFAULT_BRAND];

function titleFor(name) { $("#brand").textContent = name; document.title = name; }
titleFor("Member Login");

A.onAuthStateChanged(auth, async (u) => {
  user = u;
  renderNav();
  if (u) { await load(); renderDash(); }
  else { me = {}; titleFor("Member Login"); renderLogin(); }
});

function renderNav() {
  nav.replaceChildren();
  if (!user) return;
  nav.append(...[
    h("span", { class: "muted" }, user.email),
    isAdmin ? h("a", { href: "admin.html" }, "Admin") : null,
    h("button", { class: "btn sec sm", onclick: () => A.signOut(auth) }, "Log out")
  ].filter(Boolean));
}

async function load() {
  // The business (brand) is set on the customer's account by you in the admin panel
  const us = await F.getDoc(F.doc(db, "users", user.uid));
  me = us.exists() ? us.data() : {};
  brandKey = BRANDS[me.brand] ? me.brand : DEFAULT_BRAND;
  BRAND = BRANDS[brandKey];
  titleFor(BRAND.name);

  try { isAdmin = (await F.getDoc(F.doc(db, "admins", user.uid))).exists(); } catch { isAdmin = false; }
  renderNav();

  const ps = await F.getDocs(F.collection(db, "pages"));
  pages = ps.docs.map((d) => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (a.order || 0) - (b.order || 0))
    .filter((p) => !p.brand || p.brand === "both" || p.brand === brandKey);

  const as = await F.getDocs(F.query(F.collection(db, "access"), F.where("uid", "==", user.uid)));
  access = {};
  as.forEach((d) => { const x = d.data(); access[x.pageId] = x.expiresAt.toDate(); });
}

function niceErr(x) {
  const c = (x && x.code) || "";
  if (/invalid-credential|wrong-password|user-not-found|invalid-email/.test(c)) return "Wrong email or password.";
  if (c.includes("too-many-requests")) return "Too many attempts. Please wait a few minutes and try again.";
  if (c.includes("requires-recent-login")) return "For security, please log out, log in again, then change your password.";
  if (c.includes("weak-password")) return "Password must be at least 6 characters.";
  return ((x && x.message) || "Something went wrong.").replace("Firebase: ", "");
}

/* ---------- Login ---------- */
function renderLogin() {
  const err = h("p", { class: "err" });
  const info = h("p", { class: "okmsg" });
  const email = h("input", { type: "email", placeholder: "Email", required: true, autocomplete: "username" });
  const pass = h("input", { type: "password", placeholder: "Password", required: true, autocomplete: "current-password" });
  const form = h("form", {
    class: "card auth",
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; info.textContent = "";
      try { await A.signInWithEmailAndPassword(auth, email.value.trim(), pass.value); }
      catch (x) { err.textContent = niceErr(x); }
    }
  },
    h("h2", {}, "Log in"), email, pass, err, info,
    h("button", { class: "btn" }, "Log in"),
    h("p", { class: "muted" }, h("a", { href: "#", onclick: (e) => { e.preventDefault(); renderReset(); } }, "Forgot password?"))
  );
  app.replaceChildren(
    h("div", { class: "hero" }, h("h2", {}, "Welcome"), h("p", { class: "muted" }, "Log in with the email and password we gave you.")),
    form
  );
}

/* ---------- Forgot password ---------- */
function renderReset() {
  const err = h("p", { class: "err" });
  const info = h("p", { class: "okmsg" });
  const email = h("input", { type: "email", placeholder: "Your email", required: true, autocomplete: "username" });
  const form = h("form", {
    class: "card auth",
    onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ""; info.textContent = "";
      try {
        await A.sendPasswordResetEmail(auth, email.value.trim(), { url: location.href.split(/[?#]/)[0].replace(/index\.html$/, "") });
        info.textContent = "We sent a password reset link to your email. Check your inbox and spam folder.";
      } catch (x) { err.textContent = niceErr(x); }
    }
  },
    h("h2", {}, "Forgot password"),
    h("p", { class: "muted" }, "Enter your email and we will send you a link to set a new password."),
    email, err, info,
    h("button", { class: "btn" }, "Send reset link"),
    h("p", { class: "muted" }, h("a", { href: "#", onclick: (e) => { e.preventDefault(); renderLogin(); } }, "← Back to login"))
  );
  app.replaceChildren(form);
}

/* ---------- Dashboard ---------- */
function renderDash() {
  const mine = pages.filter((p) => access[p.id]);
  const soon = mine.filter((p) => ["soon", "expired"].includes(status(access[p.id]).k));

  const alerts = soon.length
    ? h("div", { class: "alert" }, h("b", {}, "Heads up: "),
        soon.map((p) => h("div", {}, `“${p.title}” – ${status(access[p.id]).t}. Contact us to renew.`)))
    : null;

  const myList = h("div", { class: "card" }, h("h2", {}, "My products"),
    mine.length ? mine.map((p) => {
      const s = status(access[p.id]);
      return h("div", { class: "row" },
        h("div", { class: "grow" }, h("b", {}, p.title),
          h("div", { class: "muted" }, `${s.k === "expired" ? "Expired on" : "Access until"} ${fmt(access[p.id])}`)),
        h("span", { class: "badge " + s.k }, s.t),
        h("button", { class: "btn sm", disabled: s.k === "expired", onclick: () => openPage(p) }, "Open"));
    }) : h("p", { class: "muted" }, "You don't have access to any product yet. Contact us below."));

  const aBtn = "display:inline-block;text-decoration:none;";
  const waLink = (text) => "https://wa.me/" + BRAND.whatsapp.replace(/\D/g, "").replace(/^0/, "880") + (text ? "?text=" + encodeURIComponent(text) : "");
  const contact = h("div", { class: "card" }, h("h2", {}, "Want to buy or renew?"),
    h("p", { class: "muted" }, "Message us on WhatsApp or our Facebook page. Tell us which products and how long you need, and the email you log in with: ", h("b", {}, user.email)),
    h("div", { class: "row" },
      h("div", { class: "grow" }, h("b", {}, BRAND.name), h("div", { class: "muted" }, BRAND.whatsapp)),
      h("a", { class: "btn sm", style: aBtn, target: "_blank", rel: "noopener noreferrer",
        href: "https://wa.me/" + BRAND.whatsapp.replace(/\D/g, "").replace(/^0/, "880") }, "WhatsApp"),
      h("a", { class: "btn sec sm", style: aBtn, target: "_blank", rel: "noopener noreferrer", href: BRAND.facebook }, "Facebook page")));

  const others = pages.filter((p) => !access[p.id] || status(access[p.id]).k === "expired");
  const catalog = h("div", { class: "card" }, h("h2", {}, "Products you can get"),
    others.length ? others.map((p) => h("div", { class: "row" },
      h("div", { class: "grow" }, h("b", {}, p.title), h("div", { class: "muted" }, p.summary || "")),
      h("a", { class: "btn sm", style: aBtn, target: "_blank", rel: "noopener noreferrer",
        href: waLink(`Hello, I want to ${access[p.id] ? "renew" : "buy"} "${p.title}".`) },
        access[p.id] ? "Renew on WhatsApp" : "Buy on WhatsApp"),
      h("a", { class: "btn sec sm", style: aBtn, target: "_blank", rel: "noopener noreferrer", href: BRAND.facebook }, "Facebook page")))
      : h("p", { class: "muted" }, pages.length ? "You have access to every product." : "No products published yet."));

  const np = h("input", { type: "password", placeholder: "New password (min 6 characters)", minlength: 6, required: true, autocomplete: "new-password" });
  const np2 = h("input", { type: "password", placeholder: "Type the new password again", minlength: 6, required: true, autocomplete: "new-password" });
  const pmsg = h("p", { class: "muted" });
  const pwCard = h("form", {
    class: "card",
    onsubmit: async (e) => {
      e.preventDefault(); pmsg.className = "err"; pmsg.textContent = "";
      if (np.value !== np2.value) { pmsg.textContent = "The two passwords don't match."; return; }
      try {
        await A.updatePassword(auth.currentUser, np.value);
        try { await F.updateDoc(F.doc(db, "users", user.uid), { needsPwChange: false }); me.needsPwChange = false; } catch {}
        pmsg.className = "okmsg"; pmsg.textContent = "Password changed. Use the new password next time you log in.";
        np.value = ""; np2.value = "";
      } catch (x) { pmsg.textContent = niceErr(x); }
    }
  },
    h("h2", {}, "Change password"),
    h("div", { class: "form-grid" }, np, np2, pmsg, h("button", { class: "btn" }, "Change password")));

  app.replaceChildren(...[alerts, myList, contact, catalog, pwCard].filter(Boolean));
}

async function openPage(p) {
  try {
    const s = await F.getDoc(F.doc(db, "pageContent", p.id));
    $("#rTitle").textContent = p.title;
    const d = s.data();
    if (d.html) {                                   // new rich pages
      $("#rBody").style.whiteSpace = "normal";
      $("#rBody").replaceChildren(await renderRich(d.html, d.creds || {}));
    } else {                                        // older plain-text pages
      $("#rBody").style.whiteSpace = "pre-wrap";
      $("#rBody").replaceChildren(linkify(d.body || ""));
    }
    $("#reader").classList.remove("hidden");
  } catch {
    alert("Your access to this product has expired or isn't active.");
    await load(); renderDash();
  }
}

// Makes content interactive:
//  [[text]]            -> text with a Copy button
//  [label](https://..) -> clickable link
//  https://...         -> clickable link
function copyText(text, btn) {
  const done = () => { btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = "Copy"), 1500); };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const t = document.createElement("textarea");
  t.value = text; document.body.append(t); t.select();
  try { document.execCommand("copy"); done(); } catch {}
  t.remove();
}
function linkify(text) {
  const frag = document.createDocumentFragment();
  const re = /\[\[([^\]]+)\]\]|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+)/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) frag.append(text.slice(last, m.index));
    if (m[1]) {
      const val = m[1].trim();
      const btn = h("button", {
        type: "button",
        style: "margin-left:8px;padding:3px 10px;font-size:13px;border:0;border-radius:6px;background:#eef0ff;color:#4f46e5;cursor:pointer",
        onclick: () => copyText(val, btn)
      }, "Copy");
      frag.append(h("span", { style: "display:inline-block;background:#f3f4f6;border-radius:8px;padding:2px 4px 2px 10px;margin:2px 0" }, val, btn));
    } else if (m[2]) {
      frag.append(h("a", { href: m[3], target: "_blank", rel: "noopener noreferrer" }, m[2]));
    } else {
      let url = m[4];
      const t = url.match(/[.,;:!?)]+$/);
      if (t) { url = url.slice(0, -t[0].length); re.lastIndex -= t[0].length; }
      frag.append(h("a", { href: url, target: "_blank", rel: "noopener noreferrer" }, url));
    }
    last = re.lastIndex;
  }
  frag.append(text.slice(last));
  return frag;
}
