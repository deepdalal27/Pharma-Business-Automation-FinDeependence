import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseText, parseRows, parseEml, detectKind } from "../js/parse.js";
import { reconcileDeal, reconcileStage, STAGES, num, matchItems, signature } from "../js/reconcile.js";

const sample = (f) => fs.readFileSync(new URL("../samples/" + f, import.meta.url), "utf8");
const csvRows = (t) => t.trim().split("\n").map((l) => l.split(","));

const docs = () => ({
  rfq: parseText(sample("1-rfq-email.txt")),
  quotation: parseText(sample("2-quotation.txt")),
  po: parseRows(csvRows(sample("3-purchase-order.csv"))),
  so: parseText(sample("4-sales-order.txt")),
});

test("detects document types", () => {
  const d = docs();
  assert.equal(d.rfq.kind, "rfq");
  assert.equal(d.quotation.kind, "quotation");
  assert.equal(d.po.kind, "po");
  assert.equal(d.so.kind, "so");
  assert.equal(detectKind("Order Acknowledgement\nSO No: 5\nYour PO No: 9").kind, "so");
});

test("extracts header, items and terms", () => {
  const { quotation, po } = docs();
  assert.equal(quotation.docNo, "FD/Q/2026/0457");
  assert.equal(quotation.party, "Sunrise Healthcare Pvt Ltd");
  assert.equal(quotation.items.length, 3);
  assert.deepEqual([quotation.items[0].qty, quotation.items[0].rate, quotation.items[0].spec], [2000, 450, "IP"]);
  assert.equal(quotation.terms.payment, "30 days from invoice");
  assert.equal(quotation.terms.validity, "15 days");
  assert.equal(po.ref, "FD/Q/2026/0457");
  assert.equal(po.terms.payment, "45 days from invoice");
});

test("RFQ ↔ Quotation matches", () => {
  const r = reconcileDeal({ docs: docs() });
  assert.equal(r.quotation.status, "matched");
});

test("Quotation ↔ PO flags rate, qty, grade, value and payment term", () => {
  const r = reconcileDeal({ docs: docs() }).po;
  const crit = r.issues.filter((i) => i.sev === "crit").map((i) => i.field).sort();
  assert.deepEqual(crit, ["qty", "rate", "spec", "term", "total"]);
  assert.equal(r.status, "mismatch");
});

test("PO ↔ SO flags the changed rate", () => {
  const r = reconcileDeal({ docs: docs() }).so;
  assert.ok(r.issues.some((i) => i.sev === "crit" && i.field === "rate" && /380.*385/.test(i.msg)));
});

test("missing and extra items, strength clash", () => {
  const st = STAGES[1];
  const q = { kind: "quotation", items: [{ name: "Paracetamol 500mg", qty: 10, rate: 1 }, { name: "Ibuprofen 400mg", qty: 5, rate: 2 }], terms: {} };
  const p = { kind: "po", items: [{ name: "Paracetamol 650mg", qty: 10, rate: 1 }, { name: "Cetirizine 10mg", qty: 1, rate: 1 }], terms: {} };
  const r = reconcileStage(st, q, p);
  const fields = r.issues.map((i) => i.field);
  assert.ok(fields.includes("strength"));
  assert.ok(fields.includes("missing"));
  assert.ok(fields.includes("extra"));
});

test("PO after quotation validity is flagged", () => {
  const q = { kind: "quotation", docNo: "Q1", date: "01/12/2026", items: [], terms: { validity: "7 days" } };
  const p = { kind: "po", date: "20/12/2026", items: [], terms: {} };
  assert.ok(reconcileStage(STAGES[1], q, p).issues.some((i) => i.field === "validity"));
});

test("fuzzy item matching tolerates spelling and abbreviations", () => {
  const m = matchItems([{ name: "Amoxicillin Trihydrate" }, { name: "Metformin Hydrochloride" }], [{ name: "Metformin HCl" }, { name: "Amoxycillin Trihydrate" }]);
  assert.equal(m.filter((x) => x.left && x.right).length, 2);
});

test("numbers", () => {
  assert.equal(num("Rs. 6,10,000.50"), 610000.5);
  assert.equal(num("610 610000"), 610);
  assert.equal(num(""), null);
});

test("free-text RFQ lines", () => {
  const d = parseText("Enquiry\nPlease quote:\n1. Paracetamol IP 500mg - 2000 kg\n2. Ibuprofen BP 400mg, qty: 500 kg\nPayment: 30 days");
  assert.equal(d.kind, "rfq");
  assert.equal(d.items.length, 2);
  assert.equal(d.items[0].spec, "IP");
  assert.equal(d.items[1].qty, 500);
});

test("signature changes when a document changes", () => {
  const { quotation, po } = docs();
  const a = signature(quotation, po);
  po.items[0].rate = 999;
  assert.notEqual(a, signature(quotation, po));
});

test("email with attachment", () => {
  const eml = [
    "From: Buyer <b@x.example>", "Subject: Purchase Order 42", "Content-Type: multipart/mixed; boundary=\"XX\"", "",
    "--XX", "Content-Type: text/plain", "", "Please find our PO attached.", "--XX",
    "Content-Type: text/csv; name=\"po.csv\"", "Content-Disposition: attachment; filename=\"po.csv\"", "Content-Transfer-Encoding: base64", "",
    Buffer.from("Item,Qty\nA,1").toString("base64"), "--XX--",
  ].join("\r\n");
  const m = parseEml(eml);
  assert.equal(m.subject, "Purchase Order 42");
  assert.match(m.text, /PO attached/);
  assert.equal(m.attachments[0].name, "po.csv");
});
