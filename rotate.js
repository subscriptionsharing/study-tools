import { chromium } from "playwright";
import admin from "firebase-admin";
import fs from "node:fs";
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { parseCreds, applyNewPassword, makePassword, mask, extractCode } from "./lib.js";

const DRY = process.env.DRY_RUN === "true";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
const sites = JSON.parse(fs.readFileSync(new URL("./sites.json", import.meta.url)));

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();
fs.mkdirSync("shots", { recursive: true });

const log = (...a) => console.log(...a);

// Emails the result to the owner (needs the GMAIL_USER and GMAIL_APP_PASSWORD secrets)
const MAIL_TO = "subscriptionsharing78@gmail.com";
async function notify(subject, text) {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) { log("(email skipped: GMAIL_USER / GMAIL_APP_PASSWORD secrets are not set)"); return; }
  try {
    const t = nodemailer.createTransport({ service: "gmail", auth: { user, pass } });
    await t.sendMail({ from: `Password robot <${user}>`, to: MAIL_TO, subject, text });
    log("email sent to " + MAIL_TO);
  } catch (e) { log("WARNING: could not send the email: " + e.message); }
}
// Where the login lives: the page's "creds" fields (new editor) or the plain text (older pages)
function readCreds(site, data) {
  const body = data?.body || "";
  if (data?.creds?.password) return { mode: "creds", email: site.email || data.creds.email, password: data.creds.password, body };
  const p = parseCreds(body);
  return { mode: "text", email: site.email || p.email, password: p.password, body };
}
async function saveNewPassword(ref, c, newPw) {
  if (c.mode === "creds") await ref.update({ "creds.password": newPw });
  else await ref.update({ body: applyNewPassword(c.body, newPw) });
}
const when = () => new Date().toLocaleString("en-GB", { timeZone: "Asia/Dhaka", dateStyle: "medium", timeStyle: "short" }) + " (Bangladesh time)";
const shot = async (page, name) => { try { await page.screenshot({ path: `shots/${name}.png`, fullPage: true }); } catch {} };

async function firstVisible(page, selectors) {
  for (const s of selectors) {
    const loc = page.locator(s);
    const n = await loc.count();
    for (let i = 0; i < n; i++) if (await loc.nth(i).isVisible()) return loc.nth(i);
  }
  return null;
}

// Prints what is on the page (field names, button labels, messages) - never the values typed in
async function describe(page, label) {
  try {
    const info = await page.evaluate(() => {
      const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
      const inputs = [...document.querySelectorAll("input,select,textarea")].filter(vis)
        .map((e) => `${e.tagName.toLowerCase()}[type=${e.type || ""} name=${e.name || ""} id=${e.id || ""} placeholder=${e.placeholder || ""} autocomplete=${e.autocomplete || ""}]`);
      const buttons = [...document.querySelectorAll("button,input[type=submit],input[type=button],a.btn,a[class*=button]")].filter(vis)
        .map((e) => (e.innerText || e.value || "").trim().slice(0, 40)).filter(Boolean);
      const msgs = [...document.querySelectorAll('[role=alert],.alert,.error,.errors,.flash,.notice,.field_with_errors,.help-block,.invalid-feedback,[class*=error],[class*=flash],[class*=alert]')]
        .filter(vis).map((e) => (e.innerText || "").trim().replace(/\s+/g, " ").slice(0, 200)).filter(Boolean);
      return { title: document.title, inputs, buttons: [...new Set(buttons)].slice(0, 25), msgs: [...new Set(msgs)].slice(0, 10) };
    });
    log(`[diag ${label}] url=${page.url()} title="${info.title}"`);
    log(`[diag ${label}] inputs: ${info.inputs.join(" | ")}`);
    log(`[diag ${label}] buttons: ${info.buttons.join(" | ")}`);
    log(`[diag ${label}] messages: ${info.msgs.join(" | ") || "(none)"}`);
  } catch (e) { log("[diag] could not describe page: " + e.message); }
}

// Text around a box (its label, name, placeholder...) so we know what the box is for
async function hintOf(el) {
  return el.evaluate((e) => {
    const parts = [];
    if (e.labels && e.labels.length) parts.push([...e.labels].map((l) => l.innerText).join(" "));
    parts.push(e.name || "", e.id || "", e.placeholder || "", e.getAttribute("aria-label") || "");
    const p = e.previousElementSibling;
    if (p) parts.push(p.innerText || "");
    if (e.parentElement) { const lab = e.parentElement.querySelector("label"); if (lab) parts.push(lab.innerText || ""); }
    return parts.join(" ").toLowerCase();
  });
}

// The submit button that belongs to the same form as the password boxes
async function findSubmit(page, field) {
  const form = field.locator("xpath=ancestor::form[1]");
  if (await form.count()) {
    const s = await firstVisible(form, ['button[type="submit"]', 'input[type="submit"]', 'button:not([type="button"])']);
    if (s) return s;
  }
  return firstVisible(page, ['button[type="submit"]', 'input[type="submit"]', 'button:has-text("Update")', 'button:has-text("Change")', 'button:has-text("Save")']);
}

// Logs in; returns { ctx, page, ok }
async function login(browser, site, email, password, tag) {
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: "en-US" });
  const page = await ctx.newPage();
  await page.goto(site.loginUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(2000);
  const emailBox = await firstVisible(page, ['input[type="email"]', 'input[name*="email" i]', 'input[id*="email" i]', 'input[name*="user" i]', 'input[type="text"]']);
  const passBox = await firstVisible(page, ['input[type="password"]']);
  if (!emailBox || !passBox) { await shot(page, `${tag}-login-form-not-found`); throw new Error("Could not find the login form on the login page."); }
  await emailBox.fill(email);
  await passBox.fill(password);
  const submit = await firstVisible(page, ['button[type="submit"]', 'input[type="submit"]', 'button:has-text("Log in")', 'button:has-text("Sign in")']);
  if (submit) await submit.click(); else await passBox.press("Enter");
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(3000);
  const stillOnLogin = /\/(login|sign_in)/.test(page.url()) || !!(await firstVisible(page, ['input[type="password"]']));
  if (stillOnLogin) await shot(page, `${tag}-login-failed`);
  return { ctx, page, ok: !stillOnLogin };
}

async function runChangePage(site) {
  const label = site.name;
  const tag = label.replace(/\W+/g, "-").toLowerCase();

  // 1) find the product and read the current login from its text
  const q = await db.collection("pages").where("title", "==", site.pageTitle).get();
  if (q.size !== 1) throw new Error(`Expected exactly 1 product titled "${site.pageTitle}", found ${q.size}.`);
  const pageId = q.docs[0].id;
  const contentRef = db.collection("pageContent").doc(pageId);
  const cr = readCreds(site, (await contentRef.get()).data());
  const { email, password: oldPw } = cr;
  if (!email) throw new Error("No login email found for this product (fill the login email box in Admin).");
  if (!oldPw) throw new Error("No password found for this product (fill the login password box in Admin).");
  log(`[${label}] product found; email ${mask(email)}; current password found (${oldPw.length} characters)`);

  const browser = await chromium.launch({ headless: true });
  try {
    // 2) log in with the current password
    const a = await login(browser, site, email, oldPw, tag + "-1");
    if (!a.ok) throw new Error("Login with the password in the product text FAILED. Nothing was changed. Check the email/password in the product text.");
    log(`[${label}] logged in OK`);

    // 3) open the change-password page
    await a.page.goto(site.changeUrl, { waitUntil: "domcontentloaded" });
    await a.page.waitForTimeout(2500);
    const fields = a.page.locator('input[type="password"]:visible');
    const n = await fields.count();
    log(`[${label}] change-password page shows ${n} password box(es)`);
    if (n < 2) { await shot(a.page, `${tag}-change-page`); throw new Error(`Expected 2 or 3 password boxes on the change page, found ${n}.`); }

    // decide what goes in each box: "current" = old password, "new" = new password (also for "confirm")
    const roles = [];
    for (let i = 0; i < n; i++) roles.push(/current|old|existing/.test(await hintOf(fields.nth(i))) ? "current" : "new");
    if (!roles.includes("current")) roles[0] = "current";
    log(`[${label}] box roles (top to bottom): ${roles.join(", ")}`);

    if (DRY) {
      await describe(a.page, "change-page");
      await shot(a.page, `${tag}-change-page`);
      log(`[${label}] DRY RUN: everything looks good. Nothing was changed.`);
      await notify(`Password robot: test OK (${label})`, `This is a test. The robot checked ${label} on ${when()} and changed nothing.\nEmail sending works.`);
      return;
    }

    // 4) keep the new password safe BEFORE changing it
    const newPw = makePassword(oldPw);
    const logRef = db.collection("robot_log").doc(tag);
    await logRef.set({ status: "pending", oldPassword: oldPw, newPassword: newPw, startedAt: admin.firestore.FieldValue.serverTimestamp() });

    // 5) change it on the site
    for (let i = 0; i < n; i++) await fields.nth(i).fill(roles[i] === "current" ? oldPw : newPw);
    await describe(a.page, "before-submit");
    await shot(a.page, `${tag}-before-submit`);
    const submit = await findSubmit(a.page, fields.nth(0));
    if (!submit) { await shot(a.page, `${tag}-no-submit`); await logRef.update({ status: "failed-no-submit-button" }); throw new Error("Could not find the submit button on the change page."); }
    await submit.click();
    await a.page.waitForLoadState("networkidle").catch(() => {});
    await a.page.waitForTimeout(3000);
    await describe(a.page, "after-submit");
    await shot(a.page, `${tag}-after-submit`);
    await a.ctx.close();

    // 6) prove it worked: log in again with the NEW password
    const b = await login(browser, site, email, newPw, tag + "-2");
    await b.ctx.close();
    if (b.ok) {
      await saveNewPassword(contentRef, cr, newPw);
      await logRef.update({ status: "done", finishedAt: admin.firestore.FieldValue.serverTimestamp() });
      log(`[${label}] SUCCESS: password changed and the product text is updated.`);
      await notify(`Password changed: ${label}`,
        `The password for ${label} was changed successfully.\n\nLogin: ${email}\nNew password: ${newPw}\nChanged: ${when()}\n\nThe product text has been updated too.`);
      return;
    }
    // new password did not work: is the old one still valid?
    const c = await login(browser, site, email, oldPw, tag + "-3");
    await c.ctx.close();
    if (c.ok) {
      await logRef.update({ status: "not-changed" });
      throw new Error("The site did NOT accept the change (old password still works). Product text left as it was.");
    }
    await logRef.update({ status: "NEEDS-MANUAL-CHECK" });
    await notify(`ACTION NEEDED: ${label} password`, `Neither the old nor the new password worked for ${label}.\n\nLogin: ${email}\nOld password: ${oldPw}\nNew password tried: ${newPw}\nTime: ${when()}\n\nPlease check the account by hand.`);
    throw new Error("Neither the old nor the new password worked. CHECK MANUALLY. The new password is saved in Firestore > robot_log > " + tag + ".");
  } finally {
    await browser.close();
  }
}

/* ======================================================================
   Method 2: "Forgot your password" + a code sent to the Gmail inbox (US News)
   ====================================================================== */

async function loadProduct(site) {
  const q = await db.collection("pages").where("title", "==", site.pageTitle).get();
  if (q.size !== 1) throw new Error(`Expected exactly 1 product titled "${site.pageTitle}", found ${q.size}.`);
  const contentRef = db.collection("pageContent").doc(q.docs[0].id);
  const cr = readCreds(site, (await contentRef.get()).data());
  if (!cr.email) throw new Error("No login email found for this product (fill the login email box in Admin).");
  if (!cr.password) throw new Error("No password found for this product (fill the login password box in Admin).");
  return { contentRef, cr, email: cr.email, oldPw: cr.password };
}

// Reads the newest email from `fromPart` (sent after `sentAt`) in the Gmail inbox and returns its 6-digit code
async function waitForCode(sentAt, fromPart) {
  const user = process.env.GMAIL_USER, pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) throw new Error("The GMAIL_USER and GMAIL_APP_PASSWORD secrets are needed to read the verification code.");
  const deadline = Date.now() + 150000;
  while (Date.now() < deadline) {
    const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user, pass }, logger: false });
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        const uids = (await client.search({ from: fromPart, since: new Date(Date.now() - 36 * 3600 * 1000) }, { uid: true })) || [];
        for (const uid of uids.slice(-5).reverse()) {
          const msg = await client.fetchOne(uid, { source: true, internalDate: true }, { uid: true });
          if (!msg || new Date(msg.internalDate).getTime() < sentAt - 90000) continue;
          const parsed = await simpleParser(msg.source);
          const code = extractCode({ text: parsed.text, html: parsed.html });
          if (code) return code;
        }
      } finally { lock.release(); }
    } catch (e) { log("(still waiting for the code email: " + e.message + ")"); }
    finally { try { await client.logout(); } catch {} }
    await new Promise((r) => setTimeout(r, 6000));
  }
  throw new Error("The verification code email did not arrive within 2.5 minutes.");
}

async function buttonNamed(page, re) {
  const l = page.getByRole("button", { name: re });
  const n = await l.count();
  for (let i = 0; i < n; i++) if (await l.nth(i).isVisible()) return l.nth(i);
  return null;
}
// the k-th text box before a button in the page (1 = the nearest one above/before it)
const inputBefore = (btn, k) => btn.locator(`xpath=preceding::input[not(@type="hidden")][${k}]`);

async function newPage(browser) {
  const ctx = await browser.newContext({ userAgent: UA, viewport: { width: 1280, height: 900 }, locale: "en-US" });
  return { ctx, page: await ctx.newPage() };
}

async function openSignIn(page, site, tag) {
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try { await page.goto(site.url, { waitUntil: "domcontentloaded", timeout: 45000 }); lastErr = null; break; }
    catch (e) { lastErr = e; log(`(could not open ${site.url}, attempt ${attempt}: ${e.message.split("\n")[0]})`); await page.waitForTimeout(3000); }
  }
  if (lastErr) throw new Error(`${site.name} refused the connection from the robot (${lastErr.message.split("\n")[0]}). The site is probably blocking automated visitors.`);
  await page.waitForTimeout(4000);
  const title = (await page.title()) || "";
  if (/access denied|blocked|captcha|just a moment|attention required/i.test(title)) {
    await shot(page, `${tag}-blocked`);
    throw new Error(`${site.name} blocked the robot (page title: "${title}").`);
  }
  const accept = await buttonNamed(page, /^(accept( all)?|i accept|agree)$/i);
  if (accept) await accept.click().catch(() => {});
  const btn = (await buttonNamed(page, /^sign in$/i)) || (await firstVisible(page, ['header a:has-text("Sign In")', 'a:has-text("Sign In")']));
  if (!btn) { await shot(page, `${tag}-no-signin`); await describe(page, tag + "-home"); throw new Error('Could not find the "Sign In" button on the site.'); }
  await btn.click();
  await page.waitForTimeout(2000);
}

// Signs in with email + password; returns { ctx, page, ok }
async function emailCodeLogin(browser, site, email, password, tag) {
  const { ctx, page } = await newPage(browser);
  await openSignIn(page, site, tag);
  const go = await buttonNamed(page, /^continue$/i);
  if (!go) { await shot(page, `${tag}-signin-form`); await describe(page, tag + "-signin"); throw new Error("Could not find the sign-in form."); }
  await inputBefore(go, 2).fill(email);
  await inputBefore(go, 1).fill(password);
  await go.click();
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForTimeout(5000);
  const stillPw = !!(await firstVisible(page, ['input[type="password"]']));
  const stillSignIn = !!(await buttonNamed(page, /^sign in$/i));
  const ok = !stillPw && !stillSignIn;
  if (!ok) { await describe(page, tag + "-after-login"); await shot(page, `${tag}-login-failed`); }
  return { ctx, page, ok };
}

// Steps: Sign In > Forgot your password? > email > Reset Password > read the code from Gmail
async function requestCode(browser, site, email, tag) {
  const { ctx, page } = await newPage(browser);
  await openSignIn(page, site, tag);
  const forgot = page.getByText(/forgot your password/i).first();
  if (!(await forgot.count())) { await shot(page, `${tag}-no-forgot`); await describe(page, tag + "-signin"); throw new Error('Could not find "Forgot your password?".'); }
  await forgot.click();
  await page.waitForTimeout(1500);
  const reset = await buttonNamed(page, /^reset password$/i);
  if (!reset) { await shot(page, `${tag}-no-reset`); await describe(page, tag + "-forgot"); throw new Error('Could not find the "Reset Password" button.'); }
  await inputBefore(reset, 1).fill(email);
  const sentAt = Date.now();
  await reset.click();
  await page.waitForTimeout(2500);
  const code = await waitForCode(sentAt, "usnews.com");
  log(`[${site.name}] verification code received (${code.length} digits)`);
  const change = await buttonNamed(page, /^change password$/i);
  if (!change) { await shot(page, `${tag}-no-change`); await describe(page, tag + "-code-page"); throw new Error('Could not find the "Change Password" button after the code was sent.'); }
  return { ctx, page, code, change };
}

async function runEmailCode(site) {
  const label = site.name;
  const tag = label.replace(/\W+/g, "-").toLowerCase();
  const { contentRef, cr, email, oldPw } = await loadProduct(site);
  log(`[${label}] product found; email ${mask(email)}; current password found (${oldPw.length} characters)`);
  const inbox = (process.env.GMAIL_USER || "").toLowerCase();
  if (email.toLowerCase() !== inbox) {
    throw new Error(`The login email (${mask(email)}) is not the Gmail inbox the robot can read (${mask(inbox)}). This method only works when they are the same.`);
  }

  const browser = await chromium.launch({ headless: true, args: ["--disable-http2"] });
  try {
    if (DRY) {
      // check 1: does signing in with the current password work (and does our login check recognise it)?
      const t = await emailCodeLogin(browser, site, email, oldPw, tag + "-dry");
      await t.ctx.close();
      log(`[${label}] sign-in with the current password: ${t.ok ? "OK" : "NOT recognised as logged in (see the diag lines above)"}`);
      // check 2: can we reach the code step and read the code from Gmail? (nothing is changed)
      const r = await requestCode(browser, site, email, tag + "-dry");
      await describe(r.page, "code-page");
      await shot(r.page, `${tag}-code-page`);
      await r.ctx.close();
      log(`[${label}] DRY RUN: reached the code step and read the code. Nothing was changed.`);
      await notify(`Password robot: test OK (${label})`, `This is a test. The robot checked ${label} on ${when()} and changed nothing.\nSign-in check: ${t.ok ? "OK" : "not recognised"}.\nVerification code read from Gmail: OK.`);
      return;
    }

    // keep the new password safe BEFORE changing it
    const newPw = makePassword(oldPw);
    const logRef = db.collection("robot_log").doc(tag);
    await logRef.set({ status: "pending", oldPassword: oldPw, newPassword: newPw, startedAt: admin.firestore.FieldValue.serverTimestamp() });

    const r = await requestCode(browser, site, email, tag);
    await inputBefore(r.change, 1).fill(newPw);   // New Password box
    await inputBefore(r.change, 2).fill(r.code);  // Verification Code box
    await describe(r.page, "before-submit");
    await shot(r.page, `${tag}-before-submit`);
    await r.change.click();
    await r.page.waitForLoadState("networkidle").catch(() => {});
    await r.page.waitForTimeout(4000);
    await describe(r.page, "after-submit");
    await shot(r.page, `${tag}-after-submit`);
    await r.ctx.close();

    // prove it worked: sign in with the NEW password
    const b = await emailCodeLogin(browser, site, email, newPw, tag + "-2");
    await b.ctx.close();
    if (b.ok) {
      await saveNewPassword(contentRef, cr, newPw);
      await logRef.update({ status: "done", finishedAt: admin.firestore.FieldValue.serverTimestamp() });
      log(`[${label}] SUCCESS: password changed and the product text is updated.`);
      await notify(`Password changed: ${label}`,
        `The password for ${label} was changed successfully.\n\nLogin: ${email}\nNew password: ${newPw}\nChanged: ${when()}\n\nThe product text has been updated too.`);
      return;
    }
    const c = await emailCodeLogin(browser, site, email, oldPw, tag + "-3");
    await c.ctx.close();
    if (c.ok) {
      await logRef.update({ status: "not-changed" });
      throw new Error("The site did NOT accept the change (old password still works). Product text left as it was.");
    }
    await logRef.update({ status: "NEEDS-MANUAL-CHECK" });
    await notify(`ACTION NEEDED: ${label} password`, `Neither the old nor the new password was recognised for ${label}.\n\nLogin: ${email}\nOld password: ${oldPw}\nNew password tried: ${newPw}\nTime: ${when()}\n\nPlease check the account by hand. (If the new password works, update the product text.)`);
    throw new Error("Neither the old nor the new password was recognised. CHECK MANUALLY. The new password is saved in Firestore > robot_log > " + tag + " and in the email.");
  } finally {
    await browser.close();
  }
}

const run = (site) => (site.flow === "email-code" ? runEmailCode(site) : runChangePage(site));

// Optional: run only one product (type its name in the "Run workflow" box)
const ONLY = (process.env.ONLY || "").trim().toLowerCase();
const list = ONLY ? sites.filter((x) => x.name.toLowerCase() === ONLY || x.pageTitle.toLowerCase() === ONLY) : sites;
if (!list.length) { console.error(`No product matches "${process.env.ONLY}". Use a name from sites.json (for example: US News).`); process.exit(1); }
log(`Products in this run: ${list.map((x) => x.name).join(", ")}${DRY ? " (DRY RUN)" : ""}`);

let failed = false;
for (const site of list) {
  try { await run(site); }
  catch (e) {
    failed = true; console.error(`[${site.name}] ERROR: ${e.message}`);
    if (!DRY) await notify(`Password robot ERROR: ${site.name}`, `${e.message}\n\nTime: ${when()}`);
  }
}
process.exit(failed ? 1 : 0);
