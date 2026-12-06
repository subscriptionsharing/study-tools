// Rich text for product pages:
//  - createEditor(): the editor in the admin panel (paste from Google Docs, insert pictures)
//  - renderRich(): shows a saved page safely to the customer
//  - legacyToHtml(): turns an old plain-text page into the new format
import { h } from "./ui.js";

/* ---------- safety filter (DOMPurify, loaded when first needed) ---------- */
const PURIFY_URL = "https://cdn.jsdelivr.net/npm/dompurify@3.1.6/+esm";
let _dp;
async function purify() {
  if (_dp === undefined) {
    try { _dp = (await import(PURIFY_URL)).default; } catch { _dp = null; }
  }
  return _dp;
}
const CFG = {
  FORBID_TAGS: ["style", "script", "iframe", "form", "input", "button", "textarea", "select", "object", "embed", "link", "meta", "base"],
  FORBID_ATTR: ["class", "id"],
  ADD_ATTR: ["target"]
};
const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// strict = true (saving): fail if the filter could not load. Otherwise fall back to plain text.
export async function sanitize(html, strict = false) {
  const dp = await purify();
  if (dp) return dp.sanitize(html, CFG);
  if (strict) throw new Error("The safety filter could not be loaded. Check your internet and try again.");
  const t = document.createElement("template");
  t.innerHTML = html;
  return escapeHtml(t.content.textContent || "").replace(/\n/g, "<br>");
}

/* ---------- images ---------- */
function loadImage(src, cors) {
  return new Promise((res, rej) => {
    const i = new Image();
    if (cors) i.crossOrigin = "anonymous";
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("image load failed"));
    i.src = src;
  });
}
// Shrinks a picture and returns it as a small JPEG "data URL" so it can be stored with the page
function toDataUrl(img, maxW = 900, q = 0.72) {
  const w = img.naturalWidth || img.width, hh = img.naturalHeight || img.height;
  const scale = Math.min(1, maxW / w);
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale)); c.height = Math.max(1, Math.round(hh * scale));
  const x = c.getContext("2d");
  x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", q);
}
export async function fileToDataUrl(file) {
  const url = URL.createObjectURL(file);
  try { return toDataUrl(await loadImage(url)); } finally { URL.revokeObjectURL(url); }
}
async function webImageToDataUrl(src) {
  try { return toDataUrl(await loadImage(src, true)); }          // works when the site allows it
  catch { const b = await (await fetch(src)).blob(); return await fileToDataUrl(b); }
}
// Replaces every picture in `root` by a small embedded copy. Returns how many could not be copied.
async function inlineImages(root) {
  let failed = 0;
  for (const img of [...root.querySelectorAll("img")]) {
    const src = img.getAttribute("src") || "";
    try {
      if (src.startsWith("data:")) {
        if (src.length < 150000) continue;
        img.setAttribute("src", toDataUrl(await loadImage(src)));
      } else if (/^https?:/i.test(src)) {
        img.setAttribute("src", await webImageToDataUrl(src));
      } else if (src.startsWith("blob:")) {
        img.setAttribute("src", toDataUrl(await loadImage(src)));
      } else { img.remove(); continue; }
      img.removeAttribute("srcset");
    } catch { failed++; }
  }
  return failed;
}

/* ---------- copy boxes: {{email}} {{password}} [[text]] ---------- */
function copyBox(val) {
  const btn = h("button", {
    type: "button",
    style: "margin-left:8px;padding:3px 10px;font-size:13px;border:0;border-radius:6px;background:#eef0ff;color:#4f46e5;cursor:pointer",
    onclick: async () => {
      try { await navigator.clipboard.writeText(val); }
      catch { const t = document.createElement("textarea"); t.value = val; document.body.append(t); t.select(); try { document.execCommand("copy"); } catch {} t.remove(); }
      btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = "Copy"), 1500);
    }
  }, "Copy");
  return h("span", { style: "display:inline-block;background:#f3f4f6;border-radius:8px;padding:2px 4px 2px 10px;margin:2px 0;font-size:16px;font-weight:normal;color:#111" }, val, btn);
}
function expand(text, creds) {
  const frag = document.createDocumentFragment();
  const re = /\{\{(email|password)\}\}|\[\[([^\]]+)\]\]/g;
  let last = 0, m;
  while ((m = re.exec(text))) {
    frag.append(text.slice(last, m.index));
    const val = m[1] ? String(creds[m[1]] ?? "") : m[2].trim();
    if (val) frag.append(copyBox(val));
    last = re.lastIndex;
  }
  frag.append(text.slice(last));
  return frag;
}

/* ---------- customer view ---------- */
export async function renderRich(html, creds = {}) {
  const clean = await sanitize(html);
  const tpl = document.createElement("template");
  tpl.innerHTML = clean;
  const root = tpl.content;
  root.querySelectorAll("img").forEach((i) => { i.style.maxWidth = "100%"; i.style.height = "auto"; });
  root.querySelectorAll("a").forEach((a) => { a.target = "_blank"; a.rel = "noopener noreferrer"; });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) if (/\{\{(email|password)\}\}|\[\[[^\]]+\]\]/.test(n.nodeValue)) n.replaceWith(expand(n.nodeValue, creds));
  return root;
}

/* ---------- old plain-text pages -> new format ---------- */
const PW_RE = /^(\s*password\s*[-:–]?\s*)(\[\[)?([^\s\[\]]+)(\]\])?/im;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
export function legacyToHtml(body) {
  const email = (body.match(EMAIL_RE) || [])[0] || "";
  const pm = body.match(PW_RE);
  const password = pm ? pm[3] : "";
  let b = body;
  if (password) b = b.replace(PW_RE, (_m, pre) => pre + "{{password}}");
  if (email) b = b.replace(new RegExp("(\\[\\[)?" + email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\]\\])?"), "{{email}}");
  const t = escapeHtml(b).replace(/\[\[([^\]]+)\]\]|\[([^\]]+)\]\s*\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<]+)/g, (m, copy, label, url, bare) => {
    if (copy) return m;
    if (label) return `<a href="${url}">${label}</a>`;
    const u = bare.replace(/[.,;:!?)]+$/, ""), tail = bare.slice(u.length);
    return `<a href="${u}">${u}</a>${tail}`;
  });
  return { html: `<div>${t.replace(/\n/g, "<br>")}</div>`, creds: { email, password } };
}

/* ---------- the editor (admin) ---------- */
export const MAX_BYTES = 950000;   // a database record can hold about 1 MB

export function createEditor() {
  const status = h("div", { class: "muted" });
  const area = h("div", {
    contenteditable: "true",
    style: "min-height:280px;max-height:560px;overflow:auto;border:1px solid #e5e7eb;border-radius:8px;padding:14px;background:#fff;line-height:1.6;font-size:16px"
  });
  const run = (c, v) => { area.focus(); document.execCommand(c, false, v); update(0); };
  const tb = (label, fn, title) => h("button", { type: "button", class: "btn sec sm", title: title || label, onmousedown: (e) => e.preventDefault(), onclick: fn }, label);
  const insertText = (t) => { area.focus(); document.execCommand("insertText", false, t); update(0); };

  const fileIn = h("input", {
    type: "file", accept: "image/*", multiple: true, style: "display:none",
    onchange: async () => { for (const f of [...fileIn.files]) await insertFile(f); fileIn.value = ""; }
  });
  async function insertFile(f) {
    try { const url = await fileToDataUrl(f); area.focus(); document.execCommand("insertImage", false, url); update(0); }
    catch { status.textContent = "Could not read that picture. Try a JPG or PNG."; }
  }

  function update(failed) {
    const kb = Math.round(new Blob([area.innerHTML]).size / 1024);
    const over = new Blob([area.innerHTML]).size > MAX_BYTES;
    status.className = over ? "err" : "muted";
    status.textContent = `Size: ${kb} KB of about ${Math.round(MAX_BYTES / 1024)} KB allowed.` +
      (over ? " Too big: remove or shrink some pictures." : "") +
      (failed ? ` ${failed} picture(s) could not be copied and may disappear later. Add them with the Picture button instead.` : "");
  }
  area.addEventListener("input", () => update(0));

  area.addEventListener("paste", (e) => {
    const cd = e.clipboardData;
    if (!cd) return;
    const files = [...cd.files].filter((f) => f.type.startsWith("image/"));
    const html = cd.getData("text/html");
    if (!html && !files.length) return;               // normal text paste
    e.preventDefault();
    const sel = getSelection();
    const range = sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
    (async () => {
      status.className = "muted"; status.textContent = "Processing what you pasted…";
      let out = "", failed = 0;
      if (html) {
        const tpl = document.createElement("template");
        tpl.innerHTML = await sanitize(html, true);
        const imageOnly = !tpl.content.textContent.trim() && files.length;
        if (imageOnly) { for (const f of files) out += `<img src="${await fileToDataUrl(f)}">`; }
        else { failed = await inlineImages(tpl.content); out = tpl.innerHTML; }
      } else {
        for (const f of files) out += `<img src="${await fileToDataUrl(f)}">`;
      }
      area.focus();
      if (range) { sel.removeAllRanges(); sel.addRange(range); }
      document.execCommand("insertHTML", false, out);
      update(failed);
    })().catch((err) => { status.className = "err"; status.textContent = err.message; });
  });
  area.addEventListener("drop", async (e) => {
    const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    for (const f of files) await insertFile(f);
  });

  const el = h("div", {},
    h("div", { style: "display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px" },
      tb("B", () => run("bold"), "Bold"), tb("I", () => run("italic"), "Italic"), tb("U", () => run("underline"), "Underline"),
      tb("• List", () => run("insertUnorderedList")),
      tb("Link", () => { const u = prompt("Paste the link (https://...)"); if (u) run("createLink", u); }),
      tb("Picture", () => fileIn.click(), "Insert a picture from your computer"),
      tb("Clear format", () => run("removeFormat")),
      tb("{{email}}", () => insertText("{{email}}"), "Shows the login email with a Copy button"),
      tb("{{password}}", () => insertText("{{password}}"), "Shows the password with a Copy button")),
    fileIn, area, status);

  return {
    el,
    getHtml: () => area.innerHTML,
    setHtml: async (html) => { area.innerHTML = await sanitize(html); update(0); },
    tooBig: () => new Blob([area.innerHTML]).size > MAX_BYTES
  };
}
