// Reading RFQs / POs from email: filtering rules, the decision to file or ask, the IMAP (Yahoo) reader, and the
// Gmail inbox action of the Apps Script, run here against simulated Google services.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as IN from "../js/inbox.js";
import { scriptSource, SCRIPT_VERSION } from "../js/mailer.js";
import { decrypt } from "../js/cryptobox.js";
import { run, pickUids, toItem, imapHost } from "../tools/mail-fetch.mjs";

const item = (o = {}) => ({ name: "Paracetamol IP", qty: 100, unit: "kg", rate: 10, amount: 1000, ...o });
const res = (kind, items = [item()]) => ({ doc: { kind: kind || "rfq", detectedKind: kind, items, terms: {} }, warnings: [] });

test("which emails are worth reading", () => {
  assert.ok(IN.relevantMail({ subject: "RFQ for API supply", text: "" }));
  assert.ok(IN.relevantMail({ subject: "Fwd: documents", text: "Please find our Purchase Order attached" }));
  assert.ok(IN.relevantMail({ subject: "Hello", text: "", attachments: [{ name: "4500123.pdf", type: "application/pdf" }] }));
  assert.ok(!IN.relevantMail({ subject: "Weekly offers", text: "Big sale this week", attachments: [{ name: "logo.png", type: "image/png" }] }));
  assert.ok(!IN.relevantMail({ subject: "Lunch?", text: "See you at 1" }));
  assert.ok(IN.usefulAttachment("po.xlsx", "", 20000));
  assert.ok(!IN.usefulAttachment("image001.png", "image/png", 6000)); // signature logo
  assert.ok(IN.usefulAttachment("scan.jpg", "image/jpeg", 400000));
  assert.ok(!IN.usefulAttachment("huge.pdf", "application/pdf", 20 * 1024 * 1024));
  assert.deepEqual(IN.parseAddress('"Ravi Shah" <Ravi@Acme.example>'), { name: "Ravi Shah", email: "ravi@acme.example" });
  assert.deepEqual(IN.parseAddress("buyer@sunrise.example"), { name: "", email: "buyer@sunrise.example" });
});

test("only recognised RFQs and POs with items are filed without asking", () => {
  assert.equal(IN.decide([res("rfq")]).status, "file");
  assert.equal(IN.decide([res("po"), res(null, [])]).status, "file"); // empty body next to a PO attachment is dropped
  const q = IN.decide([res("quotation")]);
  assert.equal(q.status, "review");
  assert.equal(q.reason, "unsure");
  assert.equal(IN.decide([res(null)]).status, "review"); // items but type unclear
  assert.equal(IN.decide([res("po", [])]).status, "review"); // says PO but no items read
  assert.equal(IN.decide([res(null, [])]).status, "ignore");
  assert.equal(IN.decide([]).status, "ignore");
  const d = IN.decide([res("po")]);
  assert.equal(d.docs[0].doc.kind, "po");
});

test("customer emails: asking for a price is an RFQ, statements are not orders", () => {
  // "Quotation require" is the customer asking for a quotation → RFQ, filed without asking
  const sugar = IN.decide([res("quotation", [item({ name: "Sugar", qty: 2000 })])], { subject: "Quotation require--Sugar-2000Kgs Dholka Unit.", text: "" });
  assert.equal(sugar.status, "file");
  assert.equal(sugar.docs[0].doc.kind, "rfq");
  assert.equal(IN.decide([res(null)], { subject: "RATE REQUIRED", text: "" }).guess, "rfq");
  // broker contract notes: items-like rows in a PDF, but the email is not about an order
  assert.equal(IN.decide([res(null)], { subject: "Transaction/Holding.", text: "Dear client, please find attached", names: "TRX10285888.PDF" }).status, "ignore");
  // a PO in an email body
  assert.equal(IN.decide([res(null)], { subject: "Purchase Order 4500123", text: "" }).status, "file");
  // unknown type but about an enquiry → ask
  const u = IN.decide([res(null)], { subject: "Tender documents", text: "" });
  assert.equal(u.status, "review");
});

test("customer company from the email, not the person or address", () => {
  assert.equal(IN.companyFromDomain("purchase01@concordbiotech.com"), "Concord Biotech");
  assert.equal(IN.companyFromDomain("x@shamrockindia.com"), "Shamrock India");
  assert.equal(IN.companyFromDomain("x@gmail.com"), "");
  assert.equal(IN.companyFromMail({ from: "DIGITAL VISION <digitalpurchase30@gmail.com>" }), "Digital Vision");
  assert.equal(IN.companyFromMail({ from: "Geeta V <purchase8@shamrockindia.com>", text: "Please quote\n\nRegards\nGeeta V\nShamrock Pharmachemi Pvt. Ltd.\nMumbai 400001" }), "Shamrock Pharmachemi Pvt. Ltd");
  assert.equal(IN.companyFromMail({ from: "Vishal Patel <purchase01@concordbiotech.com>", text: "Thanks" }), "Concord Biotech");
  assert.ok(IN.notACompany("Geeta Vishwakarma <purchase8@shamrockindia.com>", "Geeta Vishwakarma <purchase8@shamrockindia.com>"));
  assert.ok(IN.notACompany("Geeta Vishwakarma", "Geeta Vishwakarma <purchase8@shamrockindia.com>"));
  assert.ok(IN.notACompany("", ""));
  assert.ok(!IN.notACompany("Sunrise Healthcare Pvt Ltd", "Ravi <r@sunrise.example>"));
  assert.deepEqual(IN.brief({ kind: "rfq", items: [item({ name: "Sugar", qty: 2000, unit: "kg" })] }).items[0], { name: "Sugar", qty: 2000, unit: "kg" });
});

test("IMAP reader helpers", () => {
  assert.equal(imapHost("someone@yahoo.co.in"), "imap.mail.yahoo.com");
  assert.equal(imapHost("x@gmail.com"), "imap.gmail.com");
  assert.equal(imapHost("x@acme.example", "mail.acme.example"), "mail.acme.example");
  assert.deepEqual(pickUids([5, 6, 7], { uidValidity: "9", lastUid: 6 }, "9"), { fresh: false, uids: [7], more: false });
  assert.deepEqual(pickUids([7], { uidValidity: "9", lastUid: 7 }, "9").uids, []); // "8:*" returns the last message again
  assert.equal(pickUids([1, 2], { uidValidity: "8", lastUid: 50 }, "9").fresh, true); // mailbox rebuilt
  assert.equal(pickUids(Array.from({ length: 50 }, (_, i) => i + 1), null, "1").more, true);
  const parsed = { from: { text: "Buyer <buyer@acme.example>" }, subject: "Purchase Order 4500123", text: "Attached.", date: new Date("2026-12-01"),
    attachments: [{ filename: "po.csv", contentType: "text/csv", size: 10, content: Buffer.from("a,b") }, { filename: "logo.png", contentType: "image/png", size: 3000, content: Buffer.from("x") }] };
  const it = toItem(parsed, { id: "y-1", via: "yahoo", account: "me@yahoo.co.in" });
  assert.equal(it.attachments.length, 1);
  assert.equal(it.attachments[0].base64, Buffer.from("a,b").toString("base64"));
  assert.equal(toItem({ ...parsed, from: { text: "Me <me@yahoo.co.in>" } }, { id: "y-2", via: "yahoo", account: "me@yahoo.co.in" }), null);
  assert.equal(toItem({ from: { text: "n@shop.example" }, subject: "Sale", text: "50% off", attachments: [] }, { id: "y-3", via: "yahoo", account: "me@yahoo.co.in" }), null);
});

test("IMAP reader: encrypted drop files and state, nothing twice", async () => {
  const box = [
    { uid: 11, from: "Buyer <buyer@acme.example>", subject: "Purchase Order 4500123", text: "Please find attached." },
    { uid: 12, from: "News <news@shop.example>", subject: "Weekly offers", text: "Sale" },
    { uid: 13, from: "Ravi <ravi@sun.example>", subject: "RFQ for Paracetamol", text: "Kindly quote 2000 kg" },
  ];
  class FakeImap {
    constructor(o) { this.o = o; this.mailbox = { uidValidity: 77n }; }
    async connect() {} async logout() {}
    async getMailboxLock() { return { release() {} }; }
    async search(q) { return q.uid ? box.map((m) => m.uid).filter((u) => u >= +q.uid.split(":")[0]).concat([13]) : box.map((m) => m.uid); }
    async fetchOne(uid) { return { source: box.find((m) => m.uid === +uid) }; }
  }
  const simpleParser = async (m) => ({ from: { text: m.from }, subject: m.subject, text: m.text, date: new Date(), attachments: [] });
  const files = {};
  const gh = { branchExists: async () => true, get: async (p) => (files[p] ? { sha: "x", text: files[p] } : null), put: async (p, t) => { files[p] = t; } };
  const env = { INBOX_EMAIL: "me@yahoo.co.in", INBOX_APP_PASSWORD: "abcd efgh", WORKSPACE_PASSPHRASE: "team" };
  const r1 = await run(env, { gh, ImapFlow: FakeImap, simpleParser });
  assert.deepEqual(r1, { scanned: 3, saved: 2, more: false });
  const drops = Object.keys(files).filter((k) => k.endsWith(".enc.json"));
  assert.equal(drops.length, 2);
  assert.ok(!files[drops[0]].includes("Purchase Order")); // encrypted
  const m = await decrypt(files[drops.find((k) => k.endsWith("-11.enc.json"))], "team");
  assert.equal(m.subject, "Purchase Order 4500123");
  assert.equal(m.via, "yahoo");
  const st = JSON.parse(files["inbox/state.json"]);
  assert.equal(Object.values(st.accounts)[0].lastUid, 13);
  assert.ok(!files["inbox/state.json"].includes("yahoo.co.in")); // the address is not in the plain file
  const r2 = await run(env, { gh, ImapFlow: FakeImap, simpleParser });
  assert.equal(r2.saved, 0);
  assert.deepEqual(await run({}, {}), { skipped: true }); // not set up: does nothing
  // secrets missing: tells the app, and a run started by hand fails so it is not mistaken for success
  const f2 = {};
  const gh2 = { branchExists: async () => true, get: async (p) => (f2[p] ? { sha: "x", text: f2[p] } : null), put: async (p, t) => { f2[p] = t; } };
  assert.deepEqual(await run({ INBOX_EMAIL: "me@yahoo.co.in" }, { gh: gh2 }), { skipped: true });
  assert.equal(JSON.parse(f2["inbox/state.json"]).status, "missing-secrets");
  await assert.rejects(run({ GITHUB_EVENT_NAME: "workflow_dispatch" }, { gh: gh2 }), /add these repository secrets/);
  // a refused login is reported to the app
  class BadImap extends FakeImap { async connect() { throw new Error("Command failed: AUTHENTICATIONFAILED Invalid credentials"); } }
  await assert.rejects(run(env, { gh: gh2, ImapFlow: BadImap, simpleParser }));
  assert.match(JSON.parse(f2["inbox/state.json"]).message, /refused the login/);
  // after a good run the status is "ok"
  const good = JSON.parse(files["inbox/state.json"]);
  assert.equal(good.status, "ok");
});

test("Apps Script inbox action against simulated Gmail", () => {
  const props = {};
  const labels = [];
  const msg = (id, from, subject, body, atts = [], daysAgo = 1) => ({
    getId: () => id, getFrom: () => from, getTo: () => "me@gmail.example", getSubject: () => subject, getPlainBody: () => body,
    getDate: () => new Date(Date.now() - daysAgo * 86400000), isInTrash: () => false, isDraft: () => false,
    getAttachments: () => atts.map((a) => ({ getName: () => a.name, getContentType: () => a.type, getSize: () => a.size, getBytes: () => [104, 105] })),
  });
  const threads = [
    { msgs: [msg("m1", "Buyer <buyer@acme.example>", "Purchase Order 4500123", "Attached", [{ name: "PO.pdf", type: "application/pdf", size: 5000 }, { name: "image001.png", type: "image/png", size: 4000 }]),
      msg("m2", "Me <me@gmail.example>", "Re: Purchase Order 4500123", "Thanks, received")] },
    { msgs: [msg("m3", "news@shop.example", "Weekly offers", "Sale")] },
    { msgs: [msg("m4", "Ravi <ravi@sun.example>", "RFQ for Paracetamol", "Kindly quote 2000 kg")] },
    { msgs: [msg("m5", "Old <old@x.example>", "RFQ old", "quote", [], 40)] },
  ].map((t) => ({ getMessages: () => t.msgs, addLabel: (l) => labels.push(l) }));
  const G = {
    Session: { getEffectiveUser: () => ({ getEmail: () => "me@gmail.example" }) },
    GmailApp: { getAliases: () => ["me@yahoo.example"], search: () => threads, getUserLabelByName: () => null, createLabel: (n) => n, sendEmail() {} },
    MailApp: { getRemainingDailyQuota: () => 99 },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperties: () => ({ ...props }), setProperties: (o) => Object.assign(props, o), deleteProperty: (k) => delete props[k] }) },
    Utilities: { base64Encode: (b) => Buffer.from(b).toString("base64") },
    ContentService: { MimeType: { JSON: "json" }, createTextOutput: (t) => ({ setMimeType: () => JSON.parse(t) }) },
  };
  const app = new Function(...Object.keys(G), scriptSource("s3cret") + "\nreturn { doPost, doGet };")(...Object.values(G));
  const post = (body) => app.doPost({ postData: { contents: JSON.stringify({ secret: "s3cret", ...body }) } });
  assert.equal(post({ action: "test" }).version, SCRIPT_VERSION);
  assert.equal(app.doPost({ postData: { contents: JSON.stringify({ secret: "nope", action: "inbox" }) } }).ok, false);
  const r = post({ action: "inbox", days: 7 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.messages.map((m) => m.id), ["g-m1", "g-m4"]); // own reply, newsletter and old mail left out
  assert.deepEqual(r.messages[0].attachments.map((a) => a.name), ["PO.pdf"]);
  assert.equal(r.messages[0].attachments[0].base64, Buffer.from("hi").toString("base64"));
  assert.equal(labels.length, 2);
  assert.equal(post({ action: "inbox", days: 7 }).messages.length, 0); // handed over once
  assert.equal(post({ action: "inbox", days: 7, again: true }).messages.length, 2); // re-read on request
});
