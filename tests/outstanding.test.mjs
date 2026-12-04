// Outstanding receivables: due dates, ageing, Tally-style import, reminders, Apps Script source.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as OS from "../js/outstanding.js";
import { scriptSource, SCRIPT_URL_RE } from "../js/mailer.js";

const T = "2026-12-04";

test("credit days from payment terms, dates and due dates", () => {
  assert.equal(OS.creditDays("After 60 days from the date of receipt of material"), 60);
  assert.equal(OS.creditDays("30 days from invoice"), 30);
  assert.equal(OS.creditDays("100% advance"), 0);
  assert.equal(OS.creditDays("as agreed"), null);
  assert.equal(OS.toIso("02-DEC-2026"), "2026-12-02");
  assert.equal(OS.toIso("01/12/26"), "2026-12-01");
  assert.equal(OS.toIso(46358), "2026-12-02"); // Excel serial
  const b = OS.newBill({ party: "Acme Lifesciences Ltd.", invoiceNo: "INV/1", invoiceDate: "2026-10-01", creditDays: 30, amount: 118000 });
  assert.equal(b.dueDate, "2026-10-31");
  assert.equal(b.partyKey, "acme lifesciences");
  assert.equal(OS.overdueDays(b, T), 34);
  assert.equal(OS.partyKey("ACME LIFESCIENCES LIMITED"), b.partyKey);
});

test("payments, ageing and party-wise totals", () => {
  const bills = {};
  const add = (o) => { const b = OS.newBill(o); bills[b.id] = b; return b; };
  const a = add({ party: "Acme Lifesciences Ltd", invoiceNo: "1", invoiceDate: "2026-09-01", creditDays: 30, amount: 100000 });
  add({ party: "ACME LIFESCIENCES LIMITED", invoiceNo: "2", invoiceDate: "2026-11-25", creditDays: 30, amount: 50000 });
  const c = add({ party: "Beta Pharma", invoiceNo: "9", invoiceDate: "2026-11-01", creditDays: 15, amount: 20000 });
  a.payments.push({ amount: 40000 });
  c.payments.push({ amount: 20000 });
  assert.equal(OS.balance(a), 60000);
  assert.equal(OS.isOpen(c), false);
  const t = OS.totals(bills, T);
  assert.equal(t.total, 110000);
  assert.equal(t.overdue, 60000);
  assert.equal(t.buckets.b90, 60000); // due 01-Oct-2026 → 64 days overdue → 61–90 bucket
  assert.equal(t.buckets.notdue, 50000);
  const ps = OS.partySummary(bills, {}, T);
  assert.equal(ps.length, 1);
  assert.equal(ps[0].bills.length, 2);
  assert.equal(ps[0].total, 110000);
  assert.equal(ps[0].maxOverdue, 64);
});

test("import a Tally Bills Receivable export and re-import it", () => {
  const rows = [
    ["Navkar Enterprise"], ["Bills Receivable"], [],
    ["Date", "Ref. No.", "Party's Name", "Opening Amount", "Pending Amount", "Due on", "Overdue by days"],
    ["1-Oct-2026", "INV/101", "Acme Lifesciences Ltd", "1,18,000.00 Dr", "1,18,000.00 Dr", "31-Oct-2026", 34],
    [46300, "INV/102", "Beta Pharma Pvt Ltd", 59000, 29000, 46330, 4],
    ["", "INV/103", "", 10000, 10000, "", ""],
    ["5-Nov-2026", "ADV/1", "Gamma Labs", "5,000.00 Cr", "5,000.00 Cr", "", ""],
    ["", "", "Grand Total", "", "1,57,000.00", "", ""],
  ];
  const r = OS.importRows(rows);
  assert.equal(r.bills.length, 3);
  assert.equal(r.skipped, 1); // credit balance
  assert.deepEqual([r.bills[0].invoiceDate, r.bills[0].dueDate, r.bills[0].amount, r.bills[0].pending], ["2026-10-01", "2026-10-31", 118000, 118000]);
  assert.equal(r.bills[1].invoiceDate, "2026-10-05");
  assert.equal(r.bills[2].party, "Beta Pharma Pvt Ltd"); // party printed once per group
  const bills = {};
  assert.deepEqual(OS.applyImport(bills, r.bills, { today: T }), { added: 3, updated: 0, cleared: 0 });
  const beta = Object.values(bills).find((b) => b.invoiceNo === "INV/102");
  assert.equal(OS.balance(beta), 29000);
  // second import: INV/101 part-paid, INV/103 gone (paid)
  const r2 = OS.importRows([rows[3], ["1-Oct-2026", "INV/101", "Acme Lifesciences Limited", 118000, 18000, "31-Oct-2026"], rows[5]]);
  assert.deepEqual(OS.applyImport(bills, r2.bills, { fullList: true, today: T }), { added: 0, updated: 1, cleared: 1 });
  assert.equal(OS.balance(Object.values(bills).find((b) => b.invoiceNo === "INV/101")), 18000);
  assert.equal(Object.values(bills).length, 3);
});

test("reminder wording, table and compose links", () => {
  const b = OS.newBill({ party: "Acme Lifesciences Ltd", invoiceNo: "INV/101", invoiceDate: "2026-09-01", creditDays: 30, amount: 118000 });
  const d = OS.reminderDraft({ party: { contact: "Mr. Shah" }, bills: [b], profile: { name: "Sample Traders", bank: "HDFC Bank A/c 123" }, today: T });
  assert.equal(d.level, "final");
  assert.match(d.subject, /Final reminder.*1,18,000\.00/);
  assert.match(d.intro, /Dear Mr\. Shah/);
  assert.match(d.closing, /HDFC Bank A\/c 123/);
  const body = OS.reminderBody({ intro: d.intro, closing: d.closing, bills: [b], today: T });
  assert.match(body.text, /INV\/101 dated 01\/09\/2026 — due 01\/10\/2026 — balance ₹ 1,18,000\.00 \(64 days overdue\)/);
  assert.match(body.html, /<table/);
  assert.doesNotMatch(body.html, /<script/i);
  assert.equal(OS.levelFor(0), "courtesy");
  assert.equal(OS.levelFor(45), "firm");
  const m = { from: "a@gmail.com", to: "x@y.com", subject: "Hi & bye", text: "line1\nline2" };
  assert.match(OS.gmailComposeUrl(m), /^https:\/\/mail\.google\.com\/mail\/\?authuser=a%40gmail\.com&view=cm&fs=1&to=x%40y\.com&su=Hi%20%26%20bye&body=line1%0Aline2$/);
  assert.match(OS.yahooComposeUrl(m), /^https:\/\/compose\.mail\.yahoo\.com\/\?to=/);
  assert.deepEqual(OS.splitEmails("a@b.com; c@d.in, bad, a@b.com"), ["a@b.com", "c@d.in"]);
});

test("Apps Script source carries the secret and checks it", () => {
  const src = scriptSource("abc123secret");
  assert.match(src, /const SECRET = "abc123secret";/);
  assert.match(src, /req\.secret !== SECRET/);
  assert.match(src, /GmailApp\.getAliases\(\)/);
  new Function(src); // valid JavaScript
  assert.ok(SCRIPT_URL_RE.test("https://script.google.com/macros/s/AKfycbx-123_abc/exec"));
  assert.ok(!SCRIPT_URL_RE.test("https://evil.example/macros/s/x/exec"));
});

test("party names: legal suffixes alone never match", async () => {
  const { samePartyName } = await import("../js/reconcile.js");
  assert.ok(!samePartyName("Sunrise Healthcare Pvt Ltd (demo)", "Beta Pharma Pvt Ltd"));
  assert.ok(samePartyName("Sunrise Healthcare Pvt Ltd (demo)", "Sunrise Healthcare Pvt. Ltd."));
  assert.ok(samePartyName("INTAS_RM", "Intas Pharmaceuticals Limited"));
});
