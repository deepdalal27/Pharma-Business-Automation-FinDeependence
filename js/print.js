// Customer-facing print layouts. The quotation follows the buyer-portal (Vend-X style) "label | value" layout and
// the sales order follows the customer's purchase-order layout (letterhead, three address boxes, conditions table,
// amount in words, terms page), so the customer sees their own format mirrored back. Pure string builders.
import { num, fmtNum, docTotal, TERMS } from "./reconcile.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const money = (v, dp = 2) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? "" : Number(v).toLocaleString("en-IN", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
const intl = (v, dp = 2) => (v === null || v === undefined || v === "" ? "" : Number(v).toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp }));
const lines = (v) => (Array.isArray(v) ? v : String(v || "").split(/\n/)).map((s) => String(s).trim()).filter(Boolean);

/* ---------------- amount in words (Indian system) ---------------- */
const ONES = "ZERO ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN".split(" ");
const TENS = "  TWENTY THIRTY FORTY FIFTY SIXTY SEVENTY EIGHTY NINETY".split(" ");
function upto99(n) { return n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : ""); }
function upto999(n) { const h = Math.floor(n / 100), r = n % 100; return [h ? ONES[h] + " HUNDRED" : "", r ? upto99(r) : ""].filter(Boolean).join(" "); }
export function inWordsIndian(n) {
  n = Math.floor(n);
  if (n === 0) return "ZERO";
  const parts = [];
  const crore = Math.floor(n / 1e7); n %= 1e7;
  const lakh = Math.floor(n / 1e5); n %= 1e5;
  const thou = Math.floor(n / 1e3); n %= 1e3;
  if (crore) parts.push((crore > 999 ? inWordsIndian(crore) : upto999(crore)) + " CRORE");
  if (lakh) parts.push(upto99(lakh) + " LAKH");
  if (thou) parts.push(upto99(thou) + " THOUSAND");
  if (n) parts.push(upto999(n));
  return parts.join(" ");
}
/** 2024906.56 → "INR TWENTY LAKH TWENTY FOUR THOUSAND NINE HUNDRED SIX And FIFTY SIX Paise" */
export function amountInWords(v, currency = "INR") {
  const x = r2(Math.abs(Number(v) || 0));
  const whole = Math.floor(x), paise = Math.round((x - whole) * 100);
  const sub = currency === "INR" ? "Paise" : "Cents";
  return `${currency} ${inWordsIndian(whole)}${paise ? ` And ${upto99(paise)} ${sub}` : ""} Only`;
}

/* ---------------- GST: intra-state (CGST + SGST) or inter-state (IGST) ---------------- */
const stateCode = (s) => (String(s || "").match(/^\s*(\d{2})/) || [])[1] || "";
export function gstMode(doc, profile = {}) {
  const ours = stateCode(profile.gstin) || stateCode(profile.stateCode);
  const theirs = stateCode(doc.partyGstin) || stateCode(doc.deliveryState) || (lines(doc.shipTo).join(" ").match(/\b(\d{2})[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/) || [])[1] || "";
  if (ours && theirs) return ours === theirs ? "intra" : "inter";
  return doc.gstSplit || (doc.items || []).map((i) => i.gstSplit).find(Boolean) || "intra";
}

export function lineCalc(it, mode) {
  const qty = num(it.qty), rate = num(it.rate), per = num(it.per) > 1 ? num(it.per) : 1;
  const basic = num(it.amount) ?? (qty !== null && rate !== null ? r2((qty * rate) / per) : null);
  const g = num(it.gst);
  const taxes = [];
  if (basic !== null && g) {
    if (mode === "inter") taxes.push({ label: "IGST", pct: g, amt: r2((basic * g) / 100) });
    else { const h = g / 2; taxes.push({ label: "State GST", pct: h, amt: r2((basic * h) / 100) }, { label: "Central GST", pct: h, amt: r2((basic * h) / 100) }); }
  }
  const tax = taxes.reduce((s, t) => s + t.amt, 0);
  return { qty, rate, basic, taxes, tax, total: basic !== null ? r2(basic + tax) : null, unitCost: rate !== null ? r2(rate * (1 + (g || 0) / 100)) : null };
}

/* ---------------- shared page shell ---------------- */
const BASE_CSS = `
*{box-sizing:border-box}body{margin:0;color:#111;font:11px/1.4 Arial,Helvetica,sans-serif;background:#fff}
.page{width:100%;max-width:800px;margin:0 auto;padding:18px 20px}
.lh{text-align:center;border-bottom:1.5px solid #111;padding-bottom:6px;margin-bottom:8px}
.lh .co{font-size:17px;font-weight:700;letter-spacing:.02em}.lh .ad{font-size:9.5px}.lh .id{font-size:9.5px;margin-top:1px}
table{border-collapse:collapse;width:100%}td,th{vertical-align:top}
.n{text-align:right;white-space:nowrap}.b{font-weight:700}.mut{color:#444}.small{font-size:9.5px}
.sign{margin-top:26px;display:flex;justify-content:space-between;align-items:flex-end;font-size:10.5px}
.sign .box{text-align:center;min-width:200px}.sign .box .line{border-top:1px solid #111;margin-top:38px;padding-top:3px}
.tnc{page-break-before:always}.tnc h3{text-align:center;font-size:13px;margin:0 0 8px}.tnc p{margin:0 0 9px;text-align:justify}
.noprint{position:fixed;top:8px;right:8px}.noprint button{font:600 12px Arial;padding:6px 12px;cursor:pointer}
@media print{.noprint{display:none}.page{padding:0}@page{size:A4;margin:12mm 10mm}}`;

function openPrint(title, css, body) {
  const w = window.open("", "_blank");
  if (!w) return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>${BASE_CSS}${css}</style></head><body>
<div class="noprint"><button onclick="window.print()">Print / Save as PDF</button></div>${body}
<script>setTimeout(function(){window.print()},450)<\/script></body></html>`);
  w.document.close();
  return true;
}

function letterhead(p, company) {
  const name = p.name || company || "";
  const ids = [p.pan && `PAN No: ${p.pan}`, p.gstin && `GSTIN: ${p.gstin}`, p.cin && `CIN: ${p.cin}`, p.drugLic && `Drug Lic. No.: ${p.drugLic}`].filter(Boolean).join("   ");
  const contact = [p.phone && `Tel: ${p.phone}`, p.email, p.website].filter(Boolean).join("  ·  ");
  return `<div class="lh"><div class="co">${esc(name)}</div><div class="ad">${esc(lines(p.address).join(", "))}${contact ? " &nbsp; " + esc(contact) : ""}</div>${ids ? `<div class="id">${esc(ids)}</div>` : ""}</div>`;
}

function termsPage(text, title = "Terms and conditions :") {
  const paras = String(text || "").split(/\n\s*\n|\n(?=\s*(?:\d+[.)]|[-•]))/).map((s) => s.trim()).filter(Boolean);
  if (!paras.length) return "";
  return `<div class="tnc"><h3>${esc(title)}</h3>${paras.map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`).join("")}</div>`;
}

/* ---------------- Quotation: portal-style label | value layout ---------------- */
const Q_CSS = `
.title{font-size:15px;font-weight:700;margin:6px 0 2px}.sub{margin-bottom:10px}
.kv{border:1px solid #bbb;margin:8px 0}.kv td{border-bottom:1px solid #ddd;padding:5px 8px}.kv td.k{width:34%;color:#333;background:#f6f6f6;font-weight:600}
.kv tr:last-child td{border-bottom:0}.kv .req{color:#c00}.sect{background:#e9eef5;font-weight:700;font-size:12px;padding:6px 8px;border:1px solid #bbb;border-bottom:0;margin-top:12px}
.sect+.kv{margin-top:0}.itemname{font-weight:700;font-size:12.5px}.foot2 td{padding:2px 8px 2px 0;font-size:10.5px}.foot2 td.b{white-space:nowrap}`;

export function quotationHtml({ doc, rfq, profile = {}, company = "" }) {
  const p = profile, cur = doc.currency || "INR", sym = cur === "INR" ? "₹" : cur;
  const mode = gstMode(doc, p);
  const calc = (doc.items || []).map((it) => ({ it, c: lineCalc(it, mode) }));
  const basicTotal = r2(calc.reduce((s, x) => s + (x.c.basic || 0), 0));
  const grand = r2(calc.reduce((s, x) => s + (x.c.total || 0), 0));
  const T = doc.terms || {};
  const vendorName = p.name || company;
  const req = `<span class="req">*</span>`;
  const row = (k, v, star) => (v === undefined ? "" : `<tr><td class="k">${esc(k)} ${star ? req : ""}</td><td>${v}</td></tr>`);
  const rfqNo = doc.rfqRef || doc.ref || rfq?.docNo || "";
  const names = (doc.items || []).map((i) => [i.name, i.spec].filter(Boolean).join(" ")).join(", ");
  const gstType = mode === "inter" ? "Inter State (Outside State)" : "Within State (Intra State)";

  let h = `<div class="page">${letterhead(p, company)}
  <div class="title">Quotation${rfqNo ? ` for RFQ (${esc(rfqNo)})` : ""}${doc.party ? ` sent to ${esc(doc.party)}` : ""}${names ? ` of ${esc(names)}` : ""}</div>
  <div class="sub">To: <b>${esc(doc.party || "")}</b>${doc.contact ? ` &nbsp; Kind Attn. ${esc(doc.contact)}` : ""}${lines(doc.billTo).length ? `<div class="small mut">${esc(lines(doc.billTo).slice(0, 6).join(", "))}</div>` : ""}</div>

  <div class="sect">Summarized Quotation Details</div><table class="kv">
  ${row("Vendor Name", esc(vendorName))}${row("No. of Items in RFQ", esc(rfq?.items?.length ?? doc.items.length))}${row("No. of Quoted Items", esc(doc.items.filter((i) => num(i.rate) !== null).length))}
  ${row("Total Basic Value (All Quoted Items)", `${sym} ${money(basicTotal, 3)}`)}${row("Total Cost (All Quoted Items)", `${sym} ${money(grand, 3)}`)}
  ${row("INCO Terms/Price Basis", esc(T.shipment || ""))}${row("Payment Terms", esc(T.payment || ""))}</table>

  <div class="sect">Quotation - Details</div><table class="kv">
  ${row("Quotation No.", `<b>${esc(doc.docNo || "")}</b>`)}${row("RFQ Ref. No.", esc(rfqNo))}${row("Date", esc(doc.date || ""))}${row("Date of RFQ", esc(doc.rfqDate || rfq?.date || ""))}
  ${row("Validity", esc(T.validity || ""))}${row("Delivery State", esc(doc.deliveryState || ""))}${row("Destination", esc(T.destination || lines(doc.shipTo)[0] || ""))}
  ${row("Price Basis", esc(T.shipment || ""), true)}${row("Delivery Remarks", esc(doc.remarks || T.delivery || ""))}</table>`;

  calc.forEach(({ it, c }, i) => {
    h += `<div class="sect">Item ${calc.length > 1 ? i + 1 : ""}</div><table class="kv">
    <tr><td colspan="2"><div class="itemname">${esc([it.name, it.spec].filter(Boolean).join(" "))}</div></td></tr>
    ${row("HSN/SAC Code", esc(it.hsn || ""), true)}${row("Item Code", esc(it.code || ""))}
    ${row("Material Specification", esc([it.spec, it.specNo && `Spec no: ${it.specNo}`].filter(Boolean).join(" · ")))}
    ${row("Required Delivery Schedule", esc([it.schedule, it.qty != null ? fmtNum(it.qty, 3) : ""].filter(Boolean).join(", ")))}
    ${row("Make or manufacturer", esc(it.make || ""))}
    ${row("Required Quantity", `${esc(fmtNum(it.qty, 3))} ${esc(it.unit || "")}`, true)}
    ${row("Basic Price", c.rate !== null ? `${sym} ${esc(money(c.rate, 2))} per ${num(it.per) > 1 ? fmtNum(it.per) + " " : ""}${esc(it.unit || "unit")}` : "", true)}
    ${row("Discount % (Before Tax)", esc(it.discount ?? ""))}
    ${row("GST Transition Type", esc(gstType), true)}
    ${row("GST %", esc(it.gst ?? ""), true)}
    ${row("Total Cost", c.unitCost !== null ? `${sym} ${esc(money(c.unitCost, 3))} per ${esc(it.unit || "unit")}` : "")}
    ${row("Freight (If Applicable)", esc(T.freight || ""))}${row("Packing Charges (If Applicable)", esc(T.packing || ""))}
    ${row("Payment Terms", esc(T.payment || ""), true)}
    ${row("Line Value (Basic)", c.basic !== null ? `${sym} ${esc(money(c.basic))}` : "")}${row("Line Value (with GST)", c.total !== null ? `${sym} ${esc(money(c.total))}` : "")}
    ${row("Remark", esc(it.remark || ""))}</table>`;
  });

  const other = TERMS.filter((t) => !["payment", "shipment", "validity", "destination", "freight", "packing"].includes(t.key) && T[t.key]);
  if (other.length) h += `<div class="sect">Terms and conditions</div><table class="kv">${other.map((t) => row(t.label, esc(T[t.key]))).join("")}</table>`;
  h += `<table class="foot2" style="margin-top:12px;width:auto"><tr><td class="b">Vendor:</td><td>${esc(vendorName)}</td><td class="b" style="padding-left:24px">Address:</td><td>${esc(lines(p.address).join(", "))}</td></tr>
  <tr><td class="b">Vendor Code:</td><td>${esc(doc.vendorCode || "")}</td><td class="b" style="padding-left:24px">Phone:</td><td>${esc(p.phone || "")}</td></tr>
  <tr><td class="b">Sender:</td><td>${esc(p.contact || "")}</td><td class="b" style="padding-left:24px">Email:</td><td>${esc(p.email || "")}</td></tr>
  <tr><td class="b">GSTIN:</td><td>${esc(p.gstin || "")}</td><td class="b" style="padding-left:24px">Country:</td><td>${esc(p.country || "India")}</td></tr></table>
  <div class="sign"><div class="small mut">This quotation is subject to the terms above and to mutual consent.</div><div class="box">For ${esc(vendorName)}<div class="line">Authorised Signatory</div></div></div>
  ${termsPage(p.quoteTnc)}</div>`;
  return h;
}

/* ---------------- Sales order: purchase-order style ---------------- */
const SO_CSS = `
.doc-title{text-align:center;font-size:13px;font-weight:700;letter-spacing:.12em;margin:2px 0 6px}
.box3{display:grid;grid-template-columns:1fr 1fr 1fr;border:1px solid #111}.box3>div{padding:5px 7px;border-right:1px solid #111;min-height:120px}.box3>div:last-child{border-right:0}
.box3 .h{font-weight:700;font-size:11.5px;margin-bottom:2px}
.box2{display:grid;grid-template-columns:1.25fr 1fr;border:1px solid #111;border-top:0}.box2>div{padding:5px 7px}.box2>div:first-child{border-right:1px solid #111}
.kv2{width:auto}.kv2 td{padding:1px 0;font-size:11px}.kv2 td.k{font-weight:700;padding-right:6px;white-space:nowrap}
.items{border:1px solid #111;border-top:0}.items th{border-bottom:1px solid #111;padding:5px 5px;text-align:left;font-size:10.5px}
.items th.n{text-align:right}.items td{padding:2px 5px;font-size:10.5px}.items .det{padding-left:14px}.items tr.sep td{border-top:1px solid #999}
.totrow{display:grid;grid-template-columns:1fr auto;border:1px solid #111;border-top:0}.totrow>div{padding:6px 7px}.totrow>div:last-child{border-left:1px solid #111;white-space:nowrap;font-weight:700}`;

export function salesOrderHtml({ doc, po, profile = {}, company = "" }) {
  const p = profile, cur = doc.currency || "INR";
  const mode = gstMode(doc, p);
  const T = doc.terms || {};
  const ourName = p.name || company;
  const custLines = lines(doc.billTo).length ? lines(doc.billTo) : [doc.party];
  const shipLines = lines(doc.shipTo).length ? lines(doc.shipTo) : custLines;
  // short postal address for the customer box (the full blocks follow in Bill to / Ship to)
  const custAddr = custLines.filter((l) => l !== doc.party && !/^(gst|pan|tin|drug|cin|fssai)/i.test(l) && !/^[A-Z0-9 .,&()-]*(LTD|LIMITED)\.?,?$/i.test(l)).slice(0, 5);
  const kv = (rows) => `<table class="kv2">${rows.filter(([, v]) => v !== undefined).map(([k, v]) => `<tr><td class="k">${esc(k)}:</td><td>${esc(v || "")}</td></tr>`).join("")}</table>`;

  let rowsHtml = "", grand = 0;
  (doc.items || []).forEach((it, i) => {
    const c = lineCalc(it, mode);
    grand += c.total || 0;
    const unit = esc(it.unit || "");
    const perTxt = `${num(it.per) > 1 ? fmtNum(it.per) : 1} ${unit}`;
    const name = [it.name, it.spec].filter(Boolean).join(" #");
    const det = [
      it.hsn && `HSN : ${it.hsn}`, it.specNo && `Spec no: ${it.specNo}`, it.make && `Approved Manufacturer: ${it.make}`,
      (it.shelfLife || T.shelfLife) && `Remaining Shelf Life : ${it.shelfLife || T.shelfLife}`, it.pack && `Pack size : ${it.pack}`,
    ].filter(Boolean);
    const condRows = [{ label: "Basic Price", val: c.rate !== null ? `${intl(c.rate)} ${cur}` : "", per: perTxt, amt: c.basic }, ...c.taxes.map((t) => ({ label: t.label, val: intl(t.pct), per: "", amt: t.amt }))];
    const left = [it.code ? `Material Code : ${it.code}` : "", name];
    const n = Math.max(condRows.length, left.length);
    for (let k = 0; k < n; k++) {
      const cr = condRows[k];
      rowsHtml += `<tr class="${k === 0 && i > 0 ? "sep" : ""}"><td>${k === 0 ? (i + 1) * 10 : ""}</td><td>${k < left.length ? esc(left[k]) : ""}</td>
        <td>${k === 0 ? unit : ""}</td><td class="n">${k === 0 && c.qty !== null ? intl(c.qty) : ""}</td>
        <td>${cr ? esc(cr.label) : ""}</td><td class="n">${cr ? esc(cr.val) : ""}</td><td class="n">${cr ? esc(cr.per) : ""}</td><td class="n">${cr && cr.amt !== null ? intl(cr.amt) : ""}</td></tr>`;
    }
    det.forEach((d) => (rowsHtml += `<tr><td></td><td class="det" colspan="3">${esc(d)}</td><td colspan="4"></td></tr>`));
    rowsHtml += `<tr><td></td><td colspan="3"></td><td class="b">Schedule Qty.</td><td class="b">Schedule Date</td><td></td><td class="n b">Sub Total</td></tr>
      <tr><td></td><td colspan="3"></td><td>${c.qty !== null ? intl(c.qty, 3) : ""}</td><td>${esc(it.schedule || T.delivery || "")}</td><td></td><td class="n">${c.total !== null ? intl(c.total) : ""}</td></tr>`;
  });
  grand = r2(grand);

  const h = `<div class="page">${letterhead(p, company)}
  <div class="doc-title">SALES ORDER</div>
  <div class="box3">
    <div><div class="h">Customer${doc.customerCode ? " : " + esc(doc.customerCode) : ""}</div><b>${esc(doc.party || "")}</b><br>${custAddr.map(esc).join("<br>")}${doc.partyGstin ? `<br><b>GST</b> : ${esc(doc.partyGstin)}` : ""}${doc.vendorCode ? `<br><b>Our vendor code</b> : ${esc(doc.vendorCode)}` : ""}</div>
    <div><div class="h">Bill to</div>${custLines.slice(0, 10).map(esc).join("<br>")}</div>
    <div><div class="h">Ship To</div>${shipLines.slice(0, 10).map(esc).join("<br>")}</div>
  </div>
  <div class="box2"><div>${kv([["Payment Terms", T.payment], ["Inco Terms", T.shipment], ["Currency", cur], ["Mode of Dispatch", T.dispatch]])}</div>
    <div>${kv([["SO Number", doc.docNo], ["SO Date", doc.date], ["Customer PO No", doc.ref || po?.docNo], ["PO Date", doc.poDate || po?.date], ["RFQ No", doc.rfqRef || po?.rfqRef]])}</div></div>
  <div class="box2"><div>${kv([["Remarks", doc.remarks || T.other || ""]])}</div><div class="small">If any query pl. contact to -<br>${p.contact ? esc(p.contact) + "<br>" : ""}${p.phone ? "Phone No: " + esc(p.phone) + "<br>" : ""}${p.email ? "E-Mail: " + esc(p.email) : ""}</div></div>
  <table class="items"><thead><tr><th style="width:34px">No.</th><th>Details</th><th>UOM</th><th class="n">QTY</th><th>Conditions</th><th class="n"></th><th class="n">Rate/Unit</th><th class="n">Amount<br>(${esc(cur)})</th></tr></thead><tbody>${rowsHtml}</tbody></table>
  <div class="totrow"><div><b>Total Amount (in words) :</b> ${esc(amountInWords(grand, cur))}</div><div>Total Value : ${intl(grand)}</div></div>
  ${TERMS.filter((t) => !["payment", "shipment", "dispatch", "shelfLife", "other"].includes(t.key) && T[t.key]).length ? `<table class="kv2" style="margin-top:8px">${TERMS.filter((t) => !["payment", "shipment", "dispatch", "shelfLife", "other"].includes(t.key) && T[t.key]).map((t) => `<tr><td class="k">${esc(t.label)}:</td><td>${esc(T[t.key])}</td></tr>`).join("")}</table>` : ""}
  <div class="sign"><div class="small mut">Order accepted against your PO ${esc(doc.ref || po?.docNo || "")}${doc.poDate || po?.date ? " dated " + esc(doc.poDate || po?.date) : ""}.</div><div class="box">For ${esc(ourName)}<div class="line">Authorised Signatory</div></div></div>
  ${termsPage(p.soTnc)}</div>`;
  return { html: h, grand };
}

export function printQuotation(args) {
  return openPrint(`Quotation ${args.doc.docNo || ""}`, Q_CSS, quotationHtml(args));
}
export function printSalesOrder(args) {
  return openPrint(`Sales Order ${args.doc.docNo || ""}`, SO_CSS, salesOrderHtml(args).html);
}
export { docTotal };
