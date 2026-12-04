// Free direct email sending: a tiny Google Apps Script web app, deployed by the user inside their own Gmail
// account, sends the mail through Gmail (and through any "Send mail as" address added to that Gmail, such as a
// Yahoo address). No paid service and no server: the browser posts the message to the script with a secret key.

export const SCRIPT_URL_RE = /^https:\/\/script\.google(usercontent)?\.com\/macros\/s\/[\w-]+\/exec$/;

export function newSecret() {
  const a = crypto.getRandomValues(new Uint8Array(18));
  return [...a].map((x) => x.toString(36).padStart(2, "0")).join("").slice(0, 28);
}

/** Apps Script source with the secret filled in. Paste it into script.google.com while signed in to the Gmail. */
export function scriptSource(secret) {
  return `// Pharma Order Desk — email sender (free). Runs inside YOUR Gmail account.
// Deploy: Deploy > New deployment > Web app > Execute as: Me > Who has access: Anyone.
const SECRET = ${JSON.stringify(secret)};
const MAX_RECIPIENTS = 10;

function doPost(e) {
  var req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: "Bad request" }); }
  if (!req || req.secret !== SECRET) return out({ ok: false, error: "Wrong secret key — copy it again from the app's Settings" });
  var me = Session.getEffectiveUser().getEmail();
  var aliases = GmailApp.getAliases();
  if (req.action === "test") return out({ ok: true, account: me, aliases: aliases, quota: MailApp.getRemainingDailyQuota() });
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

function doGet() { return out({ ok: true, service: "pharma-order-desk-mailer" }); }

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
export const mailerReady = (cfg) => !!(cfg && cfg.url && SCRIPT_URL_RE.test(cfg.url) && cfg.secret && (cfg.senders || []).length);
