// Outstanding receivables: bills, payments, ageing, party-wise totals, Excel/CSV import (Tally "Bills
// Receivable" and similar) and payment-reminder emails. Pure functions, so they run in node tests.
import { num, normText, parseDate } from "./reconcile.js";

/* ---------------- dates & money ---------------- */
const DAY = 86400000;
export const isoOf = (d) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
export const todayIso = (now = new Date()) => isoOf(new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())));
/** Any date as written ("02-DEC-2026", "01/12/26", 46000 Excel serial, Date) → "2026-12-02" or "". */
export function toIso(v) {
  if (v === null || v === undefined || v === "") return "";
  if (v instanceof Date && !isNaN(v)) return isoOf(new Date(Date.UTC(v.getFullYear(), v.getMonth(), v.getDate())));
  if (typeof v === "number" && v > 20000 && v < 80000) return isoOf(new Date(Date.UTC(1899, 11, 30) + Math.round(v) * DAY)); // Excel serial
  const d = parseDate(String(v).trim());
  return d ? isoOf(d) : "";
}
export const addDays = (iso, n) => (iso ? isoOf(new Date(Date.parse(iso + "T00:00:00Z") + (Number(n) || 0) * DAY)) : "");
export const daysBetween = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY);
export const showDate = (iso) => (iso ? iso.split("-").reverse().join("/") : "");
export const rupees = (v, cur = "INR") => (cur === "INR" ? "₹ " : cur + " ") + Number(v || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "After 60 days from the date of receipt of material" → 60; "100% advance" → 0; unknown → null */
export function creditDays(terms) {
  const t = String(terms || "").toLowerCase();
  if (!t.trim()) return null;
  const m = t.match(/(\d{1,3})\s*(?:days?|dys)\b/);
  if (m) return +m[1];
  if (/advance|immediate|against\s+(delivery|proforma|pi)|cash|on\s+receipt/.test(t)) return 0;
  return null;
}

/* ---------------- parties ---------------- */
const PARTY_NOISE = new Set(["m", "s", "ms", "the", "ltd", "limited", "pvt", "private", "co", "company", "llp", "inc"]);
export function partyKey(name) {
  return normText(String(name || "").replace(/_/g, " ")).split(" ").filter((w) => w && !PARTY_NOISE.has(w)).join(" ");
}
export const EMAIL_RE = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/;
export const splitEmails = (s) => [...new Set(String(s || "").split(/[,;\s]+/).map((x) => x.trim()).filter((x) => EMAIL_RE.test(x)))];

/* ---------------- bills ---------------- */
export const received = (b) => (b.payments || []).reduce((s, p) => s + (num(p.amount) || 0), 0);
export const balance = (b) => Math.round(((num(b.amount) || 0) - received(b)) * 100) / 100;
export const isOpen = (b) => !b.writtenOff && balance(b) > 0.5;
/** days past due (negative = not yet due) */
export function overdueDays(b, today = todayIso()) {
  const due = b.dueDate || addDays(b.invoiceDate, b.creditDays || 0);
  return due ? daysBetween(due, today) : 0;
}
export const BUCKETS = [
  { key: "notdue", label: "Not yet due", test: (d) => d <= 0 },
  { key: "b30", label: "1–30 days", test: (d) => d > 0 && d <= 30 },
  { key: "b60", label: "31–60 days", test: (d) => d > 30 && d <= 60 },
  { key: "b90", label: "61–90 days", test: (d) => d > 60 && d <= 90 },
  { key: "b90p", label: "Over 90 days", test: (d) => d > 90 },
];
export const bucketOf = (days) => BUCKETS.find((b) => b.test(days)).key;

export function newBill(o = {}) {
  const invoiceDate = toIso(o.invoiceDate) || todayIso();
  const cd = o.creditDays === "" || o.creditDays === undefined || o.creditDays === null ? null : Number(o.creditDays);
  return {
    id: o.id || Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
    party: String(o.party || "").trim(), partyKey: partyKey(o.party),
    invoiceNo: String(o.invoiceNo || "").trim(), invoiceDate,
    creditDays: cd, dueDate: toIso(o.dueDate) || (cd !== null ? addDays(invoiceDate, cd) : ""),
    amount: num(o.amount) || 0, currency: o.currency || "INR",
    payments: o.payments || [], reminders: o.reminders || [],
    dealId: o.dealId || "", notes: o.notes || "", source: o.source || "manual",
    createdAt: o.createdAt || Date.now(), updatedAt: Date.now(),
  };
}

/** Party-wise view of open bills, most overdue money first. */
export function partySummary(bills, parties = {}, today = todayIso()) {
  const map = new Map();
  for (const b of Object.values(bills)) {
    if (!isOpen(b)) continue;
    const k = b.partyKey || partyKey(b.party);
    if (!map.has(k)) map.set(k, { key: k, name: parties[k]?.name || b.party, bills: [], total: 0, overdue: 0, maxOverdue: -Infinity, lastReminder: 0, buckets: {} });
    const p = map.get(k);
    const bal = balance(b), od = overdueDays(b, today);
    p.bills.push(b); p.total += bal;
    if (od > 0) p.overdue += bal;
    p.maxOverdue = Math.max(p.maxOverdue, od);
    p.buckets[bucketOf(od)] = (p.buckets[bucketOf(od)] || 0) + bal;
    for (const r of b.reminders || []) p.lastReminder = Math.max(p.lastReminder, r.at || 0);
  }
  for (const p of map.values()) {
    const pm = parties[p.key] || {};
    p.emails = pm.emails || [];
    p.cc = pm.cc || "";
    p.contact = pm.contact || "";
    p.bills.sort((a, b) => (a.dueDate || a.invoiceDate).localeCompare(b.dueDate || b.invoiceDate));
    p.total = Math.round(p.total * 100) / 100; p.overdue = Math.round(p.overdue * 100) / 100;
  }
  return [...map.values()].sort((a, b) => b.overdue - a.overdue || b.total - a.total);
}

export function totals(bills, today = todayIso()) {
  const t = { total: 0, overdue: 0, dueSoon: 0, parties: new Set(), buckets: Object.fromEntries(BUCKETS.map((b) => [b.key, 0])) };
  for (const b of Object.values(bills)) {
    if (!isOpen(b)) continue;
    const bal = balance(b), od = overdueDays(b, today);
    t.total += bal; t.parties.add(b.partyKey);
    if (od > 0) t.overdue += bal; else if (od > -7) t.dueSoon += bal;
    t.buckets[bucketOf(od)] += bal;
  }
  return { ...t, parties: t.parties.size };
}

/* ---------------- import from Excel / CSV ---------------- */
const COLS = {
  party: ["party's name", "party name", "party", "customer name", "customer", "debtor", "name of party", "account name", "ledger name", "ledger", "particulars", "name", "buyer"],
  invoiceNo: ["ref. no.", "ref no", "ref. no", "bill no", "bill no.", "invoice no", "invoice no.", "invoice number", "inv no", "voucher no", "vch no", "vch no.", "bill ref", "reference", "document no", "doc no"],
  invoiceDate: ["date", "bill date", "invoice date", "inv date", "voucher date", "vch date", "doc date"],
  amount: ["opening amount", "bill amount", "invoice amount", "original amount", "inv amount", "invoice value", "amount", "total"],
  pending: ["pending amount", "pending", "balance", "balance amount", "outstanding", "outstanding amount", "due amount", "amount due", "closing balance", "net balance"],
  dueDate: ["due on", "due date", "due by", "payment due"],
  creditDays: ["credit days", "credit period", "terms (days)"],
  email: ["email", "e-mail", "email id", "mail", "email address"],
};
const norm = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9.'/ ]/g, " ").replace(/\s+/g, " ").trim();
function mapCols(row) {
  const map = {}, used = new Set();
  for (const field of ["pending", "amount", "dueDate", "creditDays", "invoiceNo", "invoiceDate", "email", "party"]) {
    let best = -1, len = 0;
    row.forEach((c, i) => {
      if (used.has(i)) return;
      const t = norm(c);
      for (const w of COLS[field]) if ((t === w || (w.length > 4 && t.startsWith(w))) && w.length > len) { best = i; len = w.length; }
    });
    if (best >= 0) { map[field] = best; used.add(best); }
  }
  return map;
}
const signedNum = (v) => { if (typeof v === "number") return v; const n = num(v); return n === null ? null : /\bcr\b/i.test(String(v)) ? -Math.abs(n) : n; };

/**
 * rows: array of arrays (raw cell values). Returns { bills: [partial bills], emails: {partyKey: [..]}, skipped }.
 */
export function importRows(rows) {
  let hi = -1, map = null;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const m = mapCols(rows[i] || []);
    if ("party" in m && ("pending" in m || "amount" in m)) { hi = i; map = m; break; }
  }
  if (hi < 0) throw new Error("Could not find the column headings (need at least Party name and Amount / Pending amount).");
  const out = [], emails = {};
  let skipped = 0, lastParty = "";
  for (const r of rows.slice(hi + 1)) {
    const cell = (f) => (map[f] === undefined ? "" : r[map[f]]);
    let party = String(cell("party") ?? "").trim();
    if (/^(grand\s+)?total\b|^sub\s*total/i.test(party)) continue;
    const pending = signedNum(cell("pending")), amount = signedNum(cell("amount"));
    const open = pending ?? amount;
    if (!party && open && lastParty) party = lastParty; // party name printed once per group
    if (!party || open === null || open <= 0.5) { if (party || open) skipped++; continue; }
    lastParty = party;
    const full = amount !== null && pending !== null && amount >= pending ? amount : open;
    const b = { party, invoiceNo: String(cell("invoiceNo") ?? "").trim(), invoiceDate: toIso(cell("invoiceDate")), dueDate: toIso(cell("dueDate")), amount: full, pending: open, source: "import" };
    const cd = num(cell("creditDays")); if (cd !== null) b.creditDays = cd;
    out.push(b);
    const em = splitEmails(cell("email"));
    if (em.length) emails[partyKey(party)] = em;
  }
  return { bills: out, emails, skipped };
}

/** Merge imported rows into the bill book: same party + invoice no. is the same bill (balance brought in line). */
export function applyImport(bills, imported, { fullList = false, today = todayIso() } = {}) {
  const idx = new Map(Object.values(bills).map((b) => [b.partyKey + "|" + normText(b.invoiceNo || "") + (b.invoiceNo ? "" : "|" + b.invoiceDate + "|" + b.amount), b]));
  const seen = new Set();
  let added = 0, updated = 0, cleared = 0;
  for (const r of imported) {
    const k = partyKey(r.party) + "|" + normText(r.invoiceNo || "") + (r.invoiceNo ? "" : "|" + r.invoiceDate + "|" + r.amount);
    const ex = idx.get(k);
    if (ex) {
      seen.add(ex.id);
      const diff = Math.round((balance(ex) - r.pending) * 100) / 100;
      if (Math.abs(diff) > 0.5) {
        if (diff > 0) ex.payments.push({ id: "imp" + Date.now().toString(36), date: today, amount: diff, ref: "As per imported outstanding list" });
        else ex.amount = Math.round((ex.amount - diff) * 100) / 100;
        if (r.dueDate) ex.dueDate = r.dueDate;
        ex.updatedAt = Date.now(); updated++;
      }
      continue;
    }
    const b = newBill({ ...r, creditDays: r.creditDays ?? null });
    if (!b.dueDate) b.dueDate = b.invoiceDate;
    if (r.amount > r.pending) b.payments.push({ id: "imp0", date: today, amount: Math.round((r.amount - r.pending) * 100) / 100, ref: "Received before import" });
    bills[b.id] = b; seen.add(b.id); added++;
  }
  if (fullList) for (const b of Object.values(bills)) if (isOpen(b) && !seen.has(b.id) && b.source === "import") {
    b.payments.push({ id: "clr" + Date.now().toString(36), date: today, amount: balance(b), ref: "Not in latest outstanding list — treated as received" });
    b.updatedAt = Date.now(); cleared++;
  }
  return { added, updated, cleared };
}

/* ---------------- reminder emails ---------------- */
export const LEVELS = {
  courtesy: { label: "Courtesy (before due date)", subject: "Payment due shortly" },
  gentle: { label: "Reminder (1–30 days overdue)", subject: "Payment reminder" },
  firm: { label: "Second reminder (31–60 days)", subject: "Second reminder — overdue payment" },
  final: { label: "Final reminder (over 60 days)", subject: "Final reminder — overdue payment" },
};
export const levelFor = (maxOverdue) => (maxOverdue <= 0 ? "courtesy" : maxOverdue <= 30 ? "gentle" : maxOverdue <= 60 ? "firm" : "final");

export function reminderDraft({ party, bills, profile = {}, company = "", level, today = todayIso() }) {
  const total = bills.reduce((s, b) => s + balance(b), 0);
  const maxOd = Math.max(...bills.map((b) => overdueDays(b, today)));
  const lv = level || levelFor(maxOd);
  const us = profile.name || company || "";
  const cur = bills[0]?.currency || "INR";
  const dear = `Dear ${party.contact || "Sir / Madam"},`;
  const intro = {
    courtesy: `${dear}\n\nGreetings${us ? " from " + us : ""}. This is a courteous reminder that the invoice(s) listed below will fall due shortly. We request you to kindly arrange the payment on or before the due date.`,
    gentle: `${dear}\n\nGreetings${us ? " from " + us : ""}. As per our records, the invoice(s) listed below are due for payment. We request you to kindly arrange to release the outstanding amount of ${rupees(total, cur)} at the earliest.`,
    firm: `${dear}\n\nThis is a second reminder${us ? " from " + us : ""}. The invoice(s) listed below remain unpaid and are overdue by up to ${maxOd} days. We request you to clear the outstanding amount of ${rupees(total, cur)} within 7 days.`,
    final: `${dear}\n\nDespite our earlier reminders, the invoice(s) listed below remain unpaid and are overdue by more than 60 days. Please treat this as a final reminder and release the outstanding amount of ${rupees(total, cur)} within 7 days, failing which we may have to hold further supplies.`,
  }[lv];
  const closing = [
    "If the payment has already been made, please share the payment details (UTR / cheque no. and date) so that we can update our records.",
    profile.bank ? `Our bank details for payment:\n${profile.bank}` : "",
    "Thank you for your continued cooperation.",
    ["Regards,", profile.contact, us, profile.phone && `Phone: ${profile.phone}`].filter(Boolean).join("\n"),
  ].filter(Boolean).join("\n\n");
  const subject = `${LEVELS[lv].subject}: ${rupees(total, cur)} outstanding${us ? " — " + us : ""}`;
  return { level: lv, subject, intro, closing, total };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Final email (plain text + HTML) with the bill table between the editable intro and closing. */
export function reminderBody({ intro, closing, bills, today = todayIso() }) {
  const cur = bills[0]?.currency || "INR";
  const rows = bills.map((b) => ({ no: b.invoiceNo || "—", date: showDate(b.invoiceDate), due: showDate(b.dueDate), amt: rupees(b.amount, cur), rec: rupees(received(b), cur), bal: rupees(balance(b), cur), od: overdueDays(b, today) }));
  const total = rupees(bills.reduce((s, b) => s + balance(b), 0), cur);
  const odTxt = (d) => (d > 0 ? `${d} days overdue` : d === 0 ? "due today" : `due in ${-d} days`);
  const text = `${intro}\n\n${rows.map((r, i) => `${i + 1}. Invoice ${r.no} dated ${r.date} — due ${r.due || "—"} — balance ${r.bal} (${odTxt(r.od)})`).join("\n")}\nTotal outstanding: ${total}\n\n${closing}`;
  const td = "padding:6px 9px;border:1px solid #cfd6de;";
  const html = `<div style="font:14px/1.5 Arial,Helvetica,sans-serif;color:#14273D">${esc(intro).replace(/\n/g, "<br>")}<br><br>
<table style="border-collapse:collapse;font-size:13px"><thead><tr style="background:#0E2740;color:#fff">${["Invoice No.", "Invoice Date", "Due Date", "Invoice Amount", "Received", "Balance", "Status"].map((h) => `<th style="${td}text-align:left">${h}</th>`).join("")}</tr></thead><tbody>
${rows.map((r) => `<tr><td style="${td}">${esc(r.no)}</td><td style="${td}">${esc(r.date)}</td><td style="${td}">${esc(r.due)}</td><td style="${td}text-align:right">${esc(r.amt)}</td><td style="${td}text-align:right">${esc(r.rec)}</td><td style="${td}text-align:right"><b>${esc(r.bal)}</b></td><td style="${td}${r.od > 0 ? "color:#B3261E" : ""}">${esc(odTxt(r.od))}</td></tr>`).join("")}
<tr style="background:#EAE3D2"><td style="${td}" colspan="5"><b>Total outstanding</b></td><td style="${td}text-align:right"><b>${esc(total)}</b></td><td style="${td}"></td></tr></tbody></table><br>
${esc(closing).replace(/\n/g, "<br>")}</div>`;
  return { text, html };
}

/* ---------------- no-setup fallbacks: open a prefilled compose window ---------------- */
const q = encodeURIComponent;
export const gmailComposeUrl = ({ from, to, cc, subject, text }) => `https://mail.google.com/mail/?${from ? "authuser=" + q(from) + "&" : ""}view=cm&fs=1&to=${q(to)}${cc ? "&cc=" + q(cc) : ""}&su=${q(subject)}&body=${q(text)}`;
export const yahooComposeUrl = ({ to, cc, subject, text }) => `https://compose.mail.yahoo.com/?to=${q(to)}${cc ? "&cc=" + q(cc) : ""}&subject=${q(subject)}&body=${q(text)}`;
export const mailtoUrl = ({ to, cc, subject, text }) => `mailto:${to}?${cc ? "cc=" + q(cc) + "&" : ""}subject=${q(subject)}&body=${q(text)}`;
export const isYahoo = (e) => /@(yahoo|ymail|rocketmail)\./i.test(e || "");
