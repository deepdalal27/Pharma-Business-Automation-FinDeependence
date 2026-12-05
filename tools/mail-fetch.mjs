// Reads new RFQ / purchase-order emails from an IMAP mailbox (Yahoo by default) and drops each one, encrypted with
// the team passphrase, as inbox/<id>.enc.json on the workspace data branch. The app picks them up from there.
// Run by .github/workflows/mail-inbox.yml every 15 minutes. Free: GitHub Actions minutes are free for public repos.
//
// Environment (GitHub repository secrets):
//   INBOX_EMAIL          the mailbox address, e.g. someone@yahoo.co.in
//   INBOX_APP_PASSWORD   an app password for it (Yahoo: Account security → Generate app password)
//   WORKSPACE_PASSPHRASE the team passphrase used in the app's Team sharing
//   INBOX_IMAP_HOST      optional; worked out from the address (Yahoo, Gmail, Outlook, Rediffmail, Zoho)
//   INBOX_DAYS           optional; how far back to look on the first run (default 7)
// Provided by GitHub: GITHUB_TOKEN, GITHUB_REPOSITORY. DATA_BRANCH defaults to workspace-data.

import { encrypt, utf8, fromUtf8b64 } from "../js/cryptobox.js";
import { relevantMail, usefulAttachment, parseAddress } from "../js/inbox.js";

export const IMAP_HOSTS = {
  "yahoo.com": "imap.mail.yahoo.com", "yahoo.co.in": "imap.mail.yahoo.com", "yahoo.in": "imap.mail.yahoo.com", "ymail.com": "imap.mail.yahoo.com", "rocketmail.com": "imap.mail.yahoo.com",
  "gmail.com": "imap.gmail.com", "googlemail.com": "imap.gmail.com",
  "outlook.com": "outlook.office365.com", "hotmail.com": "outlook.office365.com", "live.com": "outlook.office365.com",
  "rediffmail.com": "imap.rediffmail.com", "zoho.com": "imap.zoho.com", "zohomail.in": "imap.zoho.in",
};
export function imapHost(email, override) {
  if (override) return override;
  const dom = String(email).toLowerCase().split("@")[1] || "";
  return IMAP_HOSTS[dom] || (dom.startsWith("yahoo.") ? "imap.mail.yahoo.com" : "imap." + dom);
}

/** short, non-reversible tag for the mailbox so the plain state file does not show the address */
export async function accountTag(email) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(email).toLowerCase())));
  return [...h.slice(0, 6)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Which UIDs to read this run: everything since N days on the first run (or after the mailbox was rebuilt), then only newer ones. */
export function pickUids(all, prev, uidValidity, max = 40) {
  const fresh = !prev || String(prev.uidValidity) !== String(uidValidity);
  const list = [...all].map(Number).filter((u) => fresh || u > (prev.lastUid || 0)).sort((a, b) => a - b);
  return { fresh, uids: list.slice(0, max), more: list.length > max };
}

/** Parsed mail (mailparser) → the message object the app reads. Returns null when it is not worth passing on. */
export function toItem(parsed, { id, via, account }) {
  const from = parsed.from?.text || "";
  const atts = (parsed.attachments || [])
    .filter((a) => a.contentDisposition !== "inline" || /pdf|sheet|excel|csv/i.test(a.contentType || ""))
    .filter((a) => usefulAttachment(a.filename || "", a.contentType || "", a.size || a.content?.length || 0))
    .map((a) => ({ name: a.filename || "attachment", type: a.contentType || "", base64: Buffer.from(a.content).toString("base64") }));
  let text = parsed.text || "";
  if (!text && parsed.html) text = String(parsed.html).replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, "  |  ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ");
  const item = {
    id, via, account, from, to: parsed.to?.text || "", subject: parsed.subject || "",
    date: (parsed.date || new Date()).toISOString(), text: text.slice(0, 60000), attachments: atts,
  };
  if (parseAddress(from).email === String(account).toLowerCase()) return null; // our own mail
  return relevantMail(item) ? item : null;
}

/* ---------------- GitHub contents API ---------------- */

function ghClient(repo, token, branch, fetchImpl = fetch) {
  const api = (path, opts = {}) => fetchImpl(`https://api.github.com/repos/${repo}${path}`, {
    ...opts, headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "order-desk-inbox", ...(opts.headers || {}) },
  });
  return {
    async branchExists() { return (await api(`/git/ref/heads/${encodeURIComponent(branch)}`)).ok; },
    async get(path) {
      const r = await api(`/contents/${path}?ref=${encodeURIComponent(branch)}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`GitHub ${r.status} reading ${path}`);
      const j = await r.json();
      return { sha: j.sha, text: fromUtf8b64(j.content || "") };
    },
    async put(path, text, message, sha) {
      for (let i = 0; i < 3; i++) {
        const r = await api(`/contents/${path}`, { method: "PUT", body: JSON.stringify({ message, content: utf8(text), branch, ...(sha ? { sha } : {}) }) });
        if (r.ok) return;
        if (r.status === 409 || r.status === 422) { const cur = await this.get(path); sha = cur?.sha; continue; }
        throw new Error(`GitHub ${r.status} writing ${path}: ${(await r.text()).slice(0, 200)}`);
      }
      throw new Error(`Could not write ${path}`);
    },
  };
}

/* ---------------- main ---------------- */

export const friendlyError = (e) => {
  const msg = String(e?.responseText || e?.response || e?.message || e);
  return /auth|login|credential|invalid|LOGIN/i.test(msg) ? "the mailbox refused the login — check INBOX_EMAIL and INBOX_APP_PASSWORD (use an app password, not the normal password)" : msg.slice(0, 300);
};

export async function run(env = process.env, deps = {}) {
  const email = (env.INBOX_EMAIL || "").trim(), pass = (env.INBOX_APP_PASSWORD || "").replace(/\s+/g, ""), team = env.WORKSPACE_PASSPHRASE || "";
  const manual = env.GITHUB_EVENT_NAME === "workflow_dispatch";
  const branch = env.DATA_BRANCH || "workspace-data";
  const gh = deps.gh || (env.GITHUB_TOKEN && env.GITHUB_REPOSITORY ? ghClient(env.GITHUB_REPOSITORY, env.GITHUB_TOKEN, branch) : null);
  const branchOk = gh ? await gh.branchExists() : false;
  const stFile = branchOk ? await gh.get("inbox/state.json") : null;
  const st = stFile ? JSON.parse(stFile.text) : { accounts: {} };
  st.accounts = st.accounts || {};
  let stSha = stFile?.sha;
  // the state file tells the app how the Yahoo connection is doing; it is only rewritten when something changed
  const save = async (why) => { await gh.put("inbox/state.json", JSON.stringify(st, null, 1), why, stSha); stSha = (await gh.get("inbox/state.json"))?.sha; };
  const setStatus = async (status, message = "") => {
    if (!branchOk || (st.status === status && (st.message || "") === message)) return;
    Object.assign(st, { status, message, statusAt: new Date().toISOString() });
    await save("Inbox: status");
  };

  const missing = [!email && "INBOX_EMAIL", !pass && "INBOX_APP_PASSWORD", !team && "WORKSPACE_PASSPHRASE"].filter(Boolean);
  if (missing.length) {
    const msg = `Yahoo reading is not set up yet — add these repository secrets: ${missing.join(", ")}.`;
    console.log(msg);
    await setStatus("missing-secrets", missing.join(", "));
    if (manual) throw new Error(msg);
    return { skipped: true };
  }
  if (!branchOk) {
    const msg = `The ${branch} branch does not exist yet — switch on Team sharing in the app (Settings) first.`;
    console.log(msg);
    if (manual) throw new Error(msg);
    return { skipped: true };
  }

  const { ImapFlow } = deps.ImapFlow ? { ImapFlow: deps.ImapFlow } : await import("imapflow");
  const { simpleParser } = deps.simpleParser ? { simpleParser: deps.simpleParser } : await import("mailparser");
  const tag = await accountTag(email);
  const via = /yahoo|ymail|rocketmail/i.test(email) ? "yahoo" : "imap";
  const prev = st.accounts[tag];

  const host = imapHost(email, env.INBOX_IMAP_HOST);
  const client = new ImapFlow({ host, port: Number(env.INBOX_IMAP_PORT) || 993, secure: true, auth: { user: email, pass }, logger: false, ...(deps.imapOptions || {}) });
  let saved = 0, scanned = 0, more = false, uidValidity, lastUid = prev?.lastUid || 0;
  try {
    await client.connect();
    try {
      const lock = await client.getMailboxLock("INBOX");
      try {
        uidValidity = String(client.mailbox.uidValidity);
        const days = Math.min(Math.max(Number(env.INBOX_DAYS) || 7, 1), 60);
        const fresh = !prev || String(prev.uidValidity) !== uidValidity;
        const all = fresh
          ? await client.search({ since: new Date(Date.now() - days * 86400000) }, { uid: true })
          : await client.search({ uid: `${(prev.lastUid || 0) + 1}:*` }, { uid: true });
        const pick = pickUids(all || [], prev, uidValidity);
        more = pick.more;
        if (pick.fresh) lastUid = 0;
        for (const uid of pick.uids) {
          scanned++;
          const msg = await client.fetchOne(String(uid), { source: true }, { uid: true }); // BODY.PEEK: stays unread
          if (msg && msg.source) {
            const parsed = await simpleParser(msg.source);
            const item = toItem(parsed, { id: `${via === "yahoo" ? "y" : "i"}-${tag}-${uidValidity}-${uid}`, via, account: email });
            if (item) {
              await gh.put(`inbox/${item.id}.enc.json`, await encrypt(item, team), "Inbox: new email");
              saved++;
            }
          }
          lastUid = Math.max(lastUid, uid);
        }
      } finally { lock.release(); }
    } finally { await client.logout().catch(() => {}); }
  } catch (e) {
    await setStatus("error", friendlyError(e)).catch(() => {});
    throw e;
  }

  if (!prev || prev.lastUid !== lastUid || String(prev.uidValidity) !== uidValidity || st.status !== "ok") {
    st.accounts[tag] = { via, uidValidity, lastUid, lastRun: new Date().toISOString(), lastSaved: saved };
    st.lastRun = new Date().toISOString();
    Object.assign(st, { status: "ok", message: "", statusAt: new Date().toISOString() });
    await save("Inbox: checked");
  }
  console.log(`Checked ${scanned} new email(s); ${saved} passed on to the app${more ? " — more next run" : ""}.`);
  return { scanned, saved, more };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().catch((e) => {
    console.error("Inbox reading failed:", friendlyError(e));
    process.exit(1);
  });
}
