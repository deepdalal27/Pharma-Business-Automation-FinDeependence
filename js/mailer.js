// Free direct email sending: a tiny Google Apps Script web app, deployed by the user inside their own Gmail
// account, sends the mail through Gmail (and through any "Send mail as" address added to that Gmail, such as a
// Yahoo address). No paid service and no server: the browser posts the message to the script with a secret key.
// The same script also reads the Gmail inbox for RFQs and purchase orders and hands them to the app.
import { RELEVANT_SRC, DOC_EXT, IMG_EXT, MAX_ATTACHMENT } from "./inbox.js";

export const SCRIPT_VERSION = 2;

export const SCRIPT_URL_RE = /^https:\/\/script\.google(usercontent)?\.com\/macros\/s\/[\w-]+\/exec$/;

export function newSecret() {
  const a = crypto.getRandomValues(new Uint8Array(18));
  return [...a].map((x) => x.toString(36).padStart(2, "0")).join("").slice(0, 28);
}

/** Apps Script source with the secret filled in. Paste it into script.google.com while signed in to the Gmail. */
export function scriptSource(secret) {
  return `// Pharma Order Desk — email sender and inbox reader (free). Runs inside YOUR Gmail account.
// Deploy: Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
// After changing this code: Deploy > Manage deployments > Edit (pencil) > Version: New version > Deploy.
const SECRET = ${JSON.stringify(secret)};
const VERSION = ${SCRIPT_VERSION};
const MAX_RECIPIENTS = 10;
const RELEVANT = new RegExp(${JSON.stringify(RELEVANT_SRC)}, "i");
const DOC_EXT = ${JSON.stringify(DOC_EXT)};
const IMG_EXT = ${JSON.stringify(IMG_EXT)};
const MAX_ATTACHMENT = ${MAX_ATTACHMENT};
const LABEL = "Order Desk";

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: "Bad request" }); }
  if (!req || req.secret !== SECRET) return out({ ok: false, error: "Wrong secret key — copy it again from the app's Settings" });
  var me = Session.getEffectiveUser().getEmail();
  var aliases = GmailApp.getAliases();
  if (req.action === "test") return out({ ok: true, version: VERSION, account: me, aliases: aliases, quota: MailApp.getRemainingDailyQuota() });
  if (req.action === "inbox") return out(inbox(req, me, aliases));
  if (req.action !== "send") return out({ ok: false, error: "Unknown action" });
  var from = String(req.from || me).toLowerCase();
  var lower = aliases.map(function (a) { return a.toLowerCase(); });
  if (from !== me.toLowerCase() && lower.indexOf(from) < 0)
    return out({ ok: false, error: from + " is not added as a 'Send mail as' address in this Gmail account (Gmail > Settings > Accounts)" });
  var to = clean(req.to), cc = clean(req.cc);
  if (!to) return out({ ok: false, error: "No valid recipient email" });
  var opts = { htmlBody: String(req.html || ""), replyTo: from };
  if (req.fromName) opts.name = String(req.fromName).slice(0, 80);
  if (cc) opts.cc = cc;
  if (from !== me.toLowerCase()) opts.from = aliases[lower.indexOf(from)];
  GmailApp.sendEmail(to, String(req.subject || "").slice(0, 250), String(req.text || ""), opts);
  return out({ ok: true, from: from, to: to, sentAt: new Date().toISOString(), quota: MailApp.getRemainingDailyQuota() });
}

// New emails that look like an RFQ / PO (or carry a PDF / Excel file), each handed over once.
// Handed-over message ids are remembered in Script Properties; their threads get the label "Order Desk".
function inbox(req, me, aliases) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, error: "The inbox is being read by another device — try again in a minute" };
  try {
    var props = PropertiesService.getScriptProperties();
    var done = props.getProperties();
    var days = Math.min(Math.max(Number(req.days) || 7, 1), 60);
    var cutoff = Date.now() - days * 86400000;
    var mine = [me].concat(aliases).map(function (a) { return String(a).toLowerCase(); });
    var q = "newer_than:" + days + "d -in:sent -in:drafts -in:spam -in:trash -in:chats " +
      "{rfq enquiry inquiry quotation quote \\"purchase order\\" po indent requirement tender order has:attachment}";
    var threads = GmailApp.search(q, 0, 60);
    var list = [], size = 0, more = false, mark = {}, now = String(Date.now()), label = null;
    for (var t = 0; t < threads.length && !more; t++) {
      var msgs = threads[t].getMessages(), took = false;
      for (var i = 0; i < msgs.length; i++) {
        var m = msgs[i], id = m.getId();
        if ((done["m_" + id] && !req.again) || m.getDate().getTime() < cutoff || m.isInTrash() || m.isDraft()) continue;
        var fromRaw = m.getFrom(), addr = ((fromRaw.match(/<([^>]+)>/) || [0, fromRaw])[1] || "").trim().toLowerCase();
        if (mine.indexOf(addr) >= 0) { mark["m_" + id] = now; continue; }
        var atts = m.getAttachments({ includeInlineImages: false }).filter(function (a) { return useful(a.getName(), a.getContentType(), a.getSize()); });
        var subject = m.getSubject() || "", text = m.getPlainBody() || "";
        var names = atts.map(function (a) { return a.getName(); }).join(" ");
        var hasDoc = atts.some(function (a) { return DOC_EXT.indexOf(ext(a.getName())) >= 0 || a.getContentType() === "application/pdf"; });
        if (!RELEVANT.test(subject + "\\n" + names + "\\n" + text.slice(0, 6000)) && !hasDoc) { mark["m_" + id] = now; continue; }
        var bytes = atts.reduce(function (n, a) { return n + a.getSize(); }, 0) * 1.37 + text.length;
        if (list.length >= 6 || (list.length && size + bytes > 20 * 1024 * 1024)) { more = true; break; }
        size += bytes;
        list.push({
          id: "g-" + id, via: "gmail", account: me, from: fromRaw, to: m.getTo(), subject: subject,
          date: m.getDate().toISOString(), text: text.slice(0, 60000),
          attachments: atts.map(function (a) { return { name: a.getName(), type: a.getContentType(), base64: Utilities.base64Encode(a.getBytes()) }; })
        });
        mark["m_" + id] = now; took = true;
      }
      if (took) { label = label || GmailApp.getUserLabelByName(LABEL) || GmailApp.createLabel(LABEL); threads[t].addLabel(label); }
    }
    if (Object.keys(mark).length) props.setProperties(mark);
    prune(props, done);
    return { ok: true, messages: list, more: more, account: me };
  } finally { lock.releaseLock(); }
}

// forget handed-over ids after 90 days so the store stays small
function prune(props, done) {
  var old = Date.now() - 90 * 86400000;
  Object.keys(done).forEach(function (k) { if (k.indexOf("m_") === 0 && Number(done[k]) < old) props.deleteProperty(k); });
}
function ext(n) { var m = String(n || "").toLowerCase().match(/\\.([a-z0-9]+)$/); return m ? m[1] : ""; }
function useful(name, type, size) {
  if (size > MAX_ATTACHMENT) return false;
  if (DOC_EXT.indexOf(ext(name)) >= 0 || type === "application/pdf") return true;
  return (IMG_EXT.indexOf(ext(name)) >= 0 || /^image\\//.test(type || "")) && size > 40 * 1024;
}

function doGet() { return out({ ok: true, service: "pharma-order-desk-mailer", version: VERSION }); }

function clean(s) {
  return String(s || "").split(/[,;\\s]+/).filter(function (x) { return /^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(x); }).slice(0, MAX_RECIPIENTS).join(",");
}
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
`;
}

async function call(cfg, body) {
  if (!cfg?.url || !SCRIPT_URL_RE.test(cfg.url)) throw new Error("Email sending is not set up (Settings → Email sending)");
  let r;
  // text/plain keeps this a "simple" request (no CORS preflight), which Apps Script web apps accept
  try { r = await fetch(cfg.url, { method: "POST", body: JSON.stringify({ secret: cfg.secret, ...body }), redirect: "follow" }); }
  catch { throw new Error("Could not reach the Google script — check the web app URL and that access is set to “Anyone”"); }
  let j;
  try { j = await r.json(); } catch { throw new Error("The Google script did not answer properly — redeploy it as a Web app with access “Anyone”"); }
  if (!j.ok) throw new Error(j.error || "Sending failed");
  return j;
}

export const testMailer = (cfg) => call(cfg, { action: "test" });
export const sendMail = (cfg, msg) => call(cfg, { action: "send", ...msg });
/** Fetch new RFQ / PO emails from Gmail (each message is handed over once). */
export const fetchInbox = (cfg, opts = {}) => call(cfg, { action: "inbox", days: opts.days || 7, again: !!opts.again });
export const canReadInbox = (cfg) => !!(cfg && cfg.url && SCRIPT_URL_RE.test(cfg.url) && cfg.secret && (cfg.version || 0) >= SCRIPT_VERSION);
export const mailerReady = (cfg) => !!(cfg && cfg.url && SCRIPT_URL_RE.test(cfg.url) && cfg.secret && (cfg.senders || []).length);
