// Layout-aware extraction. Works on positioned text (PDF words with x/y, spreadsheet cells, or plain text
// lines) instead of flattened text, so table columns, "Label : value" forms and address blocks are read
// the way a person reads them. Pure functions (no DOM) so they run in node tests.
import { TERMS, num } from "./reconcile.js";

/* ------------------------------------------------------------------ lines */

// pages: [{ height, items: [{ x, y, w, h, s }] }] (pdf.js coordinates, y up) → lines top-to-bottom
export function buildLines(pages) {
  const lines = [];
  pages.forEach((pg, pi) => {
    const rows = [];
    for (const it of pg.items) {
      if (!it.s || !it.s.trim()) continue;
      const y = pg.height - it.y;
      const h = it.h || 10;
      let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2.5, Math.min(r.h, h) * 0.35));
      if (!row) { row = { y, h, parts: [] }; rows.push(row); }
      row.parts.push(it);
      row.h = Math.max(row.h, h);
    }
    rows.sort((a, b) => a.y - b.y);
    for (const r of rows) {
      r.parts.sort((a, b) => a.x - b.x);
      const segs = [];
      let cur = null;
      for (const p of r.parts) {
        const h = p.h || 10;
        const gap = cur ? p.x - cur.x2 : Infinity;
        if (cur && gap <= Math.max(3.5, h * 0.55)) {
          cur.t += (gap > h * 0.12 && !/\s$/.test(cur.t) && !/^\s/.test(p.s) ? " " : "") + p.s;
          cur.x2 = Math.max(cur.x2, p.x + (p.w || p.s.length * h * 0.5));
        } else {
          cur = { x: p.x, x2: p.x + (p.w || p.s.length * h * 0.5), t: p.s };
          segs.push(cur);
        }
      }
      const clean = segs.map((s) => ({ ...s, t: s.t.replace(/\s+/g, " ").trim() })).filter((s) => s.t);
      if (clean.length) lines.push({ page: pi, y: r.y, h: r.h, segs: clean });
    }
  });
  lines.forEach((l, i) => (l.idx = i));
  return lines;
}

// Plain text (pasted, email body, .txt): columns are runs separated by 2+ spaces, tabs or " | ".
export function textToLines(text) {
  const out = [];
  String(text || "").replace(/\r/g, "").split("\n").forEach((raw, i) => {
    const segs = [];
    // pipe / tab tables: column index is the position (cell widths vary from row to row)
    if (/\t|\s\|\s|^\s*\|/.test(raw)) {
      const cells = raw.includes("|") ? raw.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|") : raw.split("\t");
      cells.forEach((c, j) => { const t = c.replace(/\s+/g, " ").trim(); if (t) segs.push({ x: j * 120, x2: j * 120 + 110, t }); });
      if (segs.length) out.push({ page: 0, y: i * 14, h: 10, segs });
      return;
    }
    const re = /[^\s|\t](?:[^\t|]*?[^\s|\t])?(?=\s{2,}|\t|\s*\|\s*|\s*$)/g;
    let m;
    while ((m = re.exec(raw))) segs.push({ x: m.index * 6, x2: (m.index + m[0].length) * 6, t: m[0].replace(/\s+/g, " ") });
    if (segs.length) out.push({ page: 0, y: i * 14, h: 10, segs });
  });
  out.forEach((l, i) => (l.idx = i));
  return out;
}

// Spreadsheet rows: every non-empty cell becomes a segment at its column position.
export function rowsToLines(rows) {
  const out = [];
  rows.forEach((r, i) => {
    const segs = [];
    r.forEach((c, j) => { const t = String(c ?? "").replace(/\s+/g, " ").trim(); if (t) segs.push({ x: j * 120, x2: j * 120 + 110, t }); });
    if (segs.length) out.push({ page: 0, y: i * 14, h: 10, segs });
  });
  out.forEach((l, i) => (l.idx = i));
  return out;
}

export const linesToText = (lines) => lines.map((l) => l.segs.map((s) => s.t).join("   ")).join("\n");

/* ------------------------------------------------------------------ labels */

export const nlab = (s) => String(s || "").toLowerCase()
  .replace(/\(if applicable\)/g, " ").replace(/[.*#₹]/g, " ").replace(/\s*[:\-–]\s*$/, "").replace(/\s+/g, " ").trim();

const DEFS = [];
const L = (key, phrases, o = {}) => phrases.forEach((p) => DEFS.push({ key, p: nlab(p), ...o }));
L("no.quotation", ["quotation no", "quotation number", "quote no", "quote number", "offer no", "offer number", "proforma no", "proforma invoice no", "pi no", "quotation ref no", "our ref no"]);
L("no.po", ["po number", "po no", "p o no", "p o number", "purchase order no", "purchase order number", "order no", "order number", "indent no", "po #"]);
L("no.so", ["so number", "so no", "s o no", "sales order no", "sales order number", "order acknowledgement no", "order confirmation no", "oa no"]);
L("no.rfq", ["rfq no", "rfq number", "rfq ref no", "rfq ref", "rfq reference", "rfq reference no", "enquiry no", "enquiry number", "enquiry ref", "enquiry ref no", "inquiry no", "inquiry number", "your rfq", "your enquiry", "your enquiry no"]);
L("ref.quotation", ["quotation ref", "your quotation", "your quotation no", "quote ref", "offer ref", "your offer", "ref quotation", "against quotation", "quotation reference"]);
L("ref.po", ["customer po", "customer po no", "your po", "your po no", "po ref", "against po", "buyer po no", "customer po number", "your order no"]);
L("date.quotation", ["quotation date", "quote date", "offer date"]);
L("date.po", ["po date", "p o date", "purchase order date", "order date", "customer po date"]);
L("date.so", ["so date", "sales order date"]);
L("date.rfq", ["date of rfq", "rfq date", "enquiry date", "inquiry date"]);
L("date", ["date", "dated", "doc date", "document date"]);
L("validity", ["validity", "valid till", "valid until", "valid upto", "quote validity", "offer validity", "validity of offer", "quotation validity"]);
L("currency", ["currency"]);
L("party", ["customer", "customer name", "buyer", "buyer name", "company", "company name", "party name", "sold to", "client", "m/s"]);
L("vendor", ["vendor", "supplier", "vendor name", "supplier name", "vendor details"], { block: true });
L("vendorCode", ["vendor code", "supplier code", "vendor no", "vendor id", "vendor number"]);
L("billTo", ["bill to", "billing address", "invoice to", "buyer address", "bill to party"], { block: true });
L("shipTo", ["ship to", "consignee", "deliver to", "delivery address", "shipping address", "ship to party"], { block: true });
L("destination", ["destination", "place of delivery", "port of discharge", "delivery location", "delivery place"]);
L("deliveryState", ["delivery state", "place of supply", "state of supply"]);
L("remarks", ["remarks", "remark", "delivery remarks", "notes", "special instructions"]);
L("contact", ["kind attn", "kind attention", "attn", "contact person"]);
L("gstin", ["gst", "gst no", "gstin", "gst number", "gstin no", "gst reg no", "gstin/uin"], { inBlock: true });
L("pan", ["pan", "pan no"], { inBlock: true });
L("total.basic", ["total basic value", "basic value", "total taxable value", "taxable value", "taxable amount", "total before tax", "sub total", "subtotal", "basic amount"]);
L("total.grand", ["total value", "grand total", "total amount", "net amount", "total cost (all", "total cost all quoted items", "net total", "order value", "total order value", "net payable", "total"]);
L("gstType", ["gst transition type", "tax type", "gst type", "supply type"]);
L("i.name", ["item", "item name", "material", "material name", "material description", "product", "product name", "item description", "description of goods"]);
L("i.code", ["item code", "material code", "product code", "part no", "sku", "mat code"]);
L("i.hsn", ["hsn/sac code", "hsn code", "hsn", "hsn/sac", "sac code", "hsn no"]);
L("i.specNo", ["spec no", "spec number", "specification no", "spec ref", "specification number"]);
L("i.qty", ["required quantity", "quantity", "qty", "order quantity", "required qty", "quantity required", "order qty"]);
L("i.unit", ["uom", "unit of measure", "unit"]);
L("i.rate", ["basic price", "unit price", "rate", "basic rate", "price per unit", "rate per unit", "price", "unit rate", "offered price", "quoted price"]);
L("i.gst", ["gst %", "gst rate", "gst%", "tax rate", "igst %", "tax %"]);
L("i.discount", ["discount %", "discount % (before tax)", "discount"]);
L("i.schedule", ["required delivery schedule", "delivery schedule", "schedule date", "delivery date", "required by", "required date"]);
L("i.make", ["make or manufacturer", "make", "manufacturer", "approved manufacturer", "manufacturer name"]);
L("i.unitCost", ["total cost"]);
L("i.pack", ["pack size", "packing size"]);
L("ignore", ["specifications", "material specification", "item text", "po text / long text", "delivery schedule (confirmed", "supplier remarks", "storage condition",
  "category code", "category name", "time", "attachment", "packing instruction", "freight value", "packing value", "no of items in rfq", "no of quoted", "account",
  "account code", "recipient", "designation", "sender", "industry type", "terms and conditions", "subject", "cc", "approved site", "cep no", "dmf no", "asmf no", "others no",
  "if any query pl contact to", "page", "freight (if applicable)", "packing charges"]);
// contact lines that may sit inside an address block without ending it
L("ignore", ["address", "phone", "phone no", "mobile", "email", "e-mail", "country", "drug lic no", "cin", "iec no", "tin(cst)", "tin(gst)", "website", "fax", "tel", "state", "state code", "pin code", "contact no"], { inBlock: true });
L("to", ["to"]);
L("from", ["from"]);
for (const t of TERMS) L("t." + t.key, t.syn.filter((s) => s.length > 3));
L("t.shipment", ["inco terms", "inco term", "inco terms/price", "inco terms/price basis", "price basis", "delivery terms", "terms of delivery"]);
L("t.dispatch", ["mode of dispatch", "dispatch mode", "mode of transport", "transport mode", "despatch mode", "mode of despatch", "dispatch through", "despatch through"]);

const LABELS = new Map();
for (const d of DEFS) if (!LABELS.has(d.p)) LABELS.set(d.p, d);
const MULTI = [...LABELS.values()].filter((d) => d.p.includes(" ")).sort((a, b) => b.p.length - a.p.length);

export function matchLabel(text, firstSeg = true) {
  const s = String(text).replace(/^[\s→•▪►\-*]+/, "");
  const ci = s.indexOf(":");
  if (ci > 0 && ci < 60) {
    const d = LABELS.get(nlab(s.slice(0, ci)));
    if (d) return { def: d, inline: s.slice(ci + 1).replace(/^[\s:]+/, "").trim() };
  }
  const n = nlab(s);
  const d = LABELS.get(n);
  if (d) return { def: d, inline: "" };
  if (firstSeg) {
    for (const def of MULTI) {
      if (n.startsWith(def.p + " ")) {
        const words = def.p.split(" ").length;
        const rest = s.replace(/[*#]/g, " ").trim().split(/\s+/).slice(words).join(" ").replace(/^[:\-–\s]+/, "");
        if (rest && rest.length <= 160) return { def, inline: rest };
      }
    }
  }
  return null;
}

/* ------------------------------------------------------------------ boilerplate */

// General terms pages ("Terms and conditions :" heading, QC specification sheets) are not commercial facts
// of this order; reading them produced garbage terms such as "Delivery: time is the essence of this contract".
export function boilerplateStart(lines) {
  for (const ln of lines) {
    if (ln.segs.length !== 1) continue;
    const t = ln.segs[0].t.trim();
    if (/^(general\s+)?terms\s*(and|&)\s*conditions\s*:?$/i.test(t) || /^(quality control department|material specification|standard terms)/i.test(t)) return ln.idx;
  }
  return Infinity;
}

/* ------------------------------------------------------------------ key / value */

export function extractKV(lines, skip = new Set()) {
  const labels = [];
  const segLabel = new Map();
  for (const ln of lines) {
    if (skip.has(ln.idx)) continue;
    ln.segs.forEach((sg, si) => {
      const m = matchLabel(sg.t, si === 0);
      if (m) { const lab = { ln, sg, si, def: m.def, key: m.def.key, inline: m.inline, vals: [] }; labels.push(lab); segLabel.set(sg, lab); }
    });
  }
  const used = new Set();
  // 1. values on the same line, to the right of the label
  for (const lab of labels) {
    if (lab.inline) lab.vals.push({ t: lab.inline, y: lab.ln.y, x: lab.sg.x });
    const segs = lab.ln.segs;
    let prevX2 = lab.sg.x2, first = !lab.inline;
    for (let j = lab.si + 1; j < segs.length; j++) {
      const s = segs[j];
      if (segLabel.has(s)) break;
      if (/^[*₹:]+$/.test(s.t)) { used.add(s); if (s.t === "₹") lab.rupee = true; continue; }
      if (/^\([^)]*$/.test(s.t)) { used.add(s); break; } // "(Select IntraState when…" help text, not a value
      if (!first && s.x - prevX2 > lab.ln.h * 5) break;
      if (lab.def.block && j > lab.si + 1) break;
      lab.vals.push({ t: s.t.replace(/^[:\s]+/, ""), y: lab.ln.y, x: s.x });
      used.add(s); prevX2 = s.x2; first = false;
    }
  }
  // 2. address blocks under "Bill to / Ship to / Vendor" headings, column-bounded
  for (const lab of labels.filter((l) => l.def.block && !(l.vals.length && !l.inline))) {
    const peers = labels.filter((o) => o.ln === lab.ln && o.sg.x > lab.sg.x).map((o) => o.sg.x);
    const right = peers.length ? Math.min(...peers) - 4 : lab.sg.x + 330;
    const out = [];
    let lastY = lab.ln.y;
    for (let k = lab.ln.idx + 1; k < lines.length && out.length < 14; k++) {
      const ln = lines[k];
      if (ln.page !== lab.ln.page || skip.has(k) || ln.y - lastY > ln.h * 2.6) break;
      const inCol = ln.segs.filter((s) => s.x >= lab.sg.x - Math.max(8, ln.h) && s.x < right);
      if (!inCol.length || Math.abs(inCol[0].x - lab.sg.x) > Math.max(10, ln.h * 1.2)) break;
      const l0 = segLabel.get(inCol[0]);
      if (l0 && !l0.def.inBlock) break;
      inCol.forEach((s) => { used.add(s); const l = segLabel.get(s); if (l) l.inBlockOf = lab; });
      out.push(inCol.map((s) => s.t).join(" ").replace(/\s+/g, " "));
      lastY = ln.y;
    }
    lab.block = out;
  }
  // 3. values that sit above/below their label in a right-hand column (vertically centred form cells)
  const open = labels.filter((l) => !l.vals.length && !l.def.block && !l.inBlockOf);
  for (const ln of lines) {
    if (skip.has(ln.idx)) continue;
    for (const s of ln.segs) {
      if (used.has(s) || segLabel.has(s)) continue;
      let best = null, bestD = Infinity;
      for (const lab of labels) {
        if (lab.ln.page !== ln.page || lab.sg.x2 > s.x + 2 || s.x - lab.sg.x2 > 420 || lab.inBlockOf) continue;
        const dy = s.y === undefined ? ln.y - lab.ln.y : 0;
        const d = Math.abs(dy) + (dy < 0 ? 0.25 * ln.h : 0);
        if (d < bestD) { bestD = d; best = lab; }
      }
      if (!best || bestD > ln.h * 7 || !open.includes(best)) continue;
      best.vals.push({ t: s.t, y: ln.y, x: s.x });
      used.add(s);
    }
  }
  for (const lab of labels) {
    lab.vals.sort((a, b) => a.y - b.y || a.x - b.x);
    lab.value = lab.vals.map((v) => v.t).join(" ").replace(/\s+/g, " ").trim();
  }
  return labels;
}

/* ------------------------------------------------------------------ item table */

const HEAD = {
  no: ["no", "sr no", "sr", "s no", "sl no", "sno", "item no", "line no", "line", "#"],
  code: ["item code", "product code", "material code", "code", "sku", "part no", "cat no"],
  hsn: ["hsn", "hsn code", "hsn/sac", "hsn/sac code"],
  gst: ["gst %", "gst", "tax %", "igst %", "gst rate"],
  spec: ["specification", "spec", "grade", "quality", "pharmacopoeia", "standard"],
  pack: ["pack size", "packing", "pack"],
  qty: ["quantity", "qty", "required qty", "order qty", "quantity required", "qnty", "qty ordered"],
  unit: ["uom", "unit", "units", "u/m", "unit of measure"],
  rate: ["unit price", "rate", "price", "unit rate", "price per unit", "rate per unit", "basic rate", "target price", "price/unit", "rate/unit", "basic price"],
  amount: ["total amount", "amount", "value", "total value", "line total", "net amount", "total", "basic amount", "taxable value"],
  cond: ["conditions", "condition", "price details", "pricing", "tax details"],
  sched: ["delivery date", "schedule date", "delivery schedule", "required date"],
  name: ["description of goods", "item description", "material description", "product name", "description", "details", "item details", "product", "item name", "particulars", "material", "item", "name of product", "molecule", "goods"],
};
const HEAD_ORDER = ["no", "code", "hsn", "gst", "sched", "spec", "pack", "qty", "unit", "rate", "amount", "cond", "name"];

export function mapHeaderCells(cells) {
  const map = {};
  const used = new Set();
  for (const field of HEAD_ORDER) {
    let bestIdx = -1, bestLen = 0;
    cells.forEach((c, i) => {
      if (used.has(i)) return;
      const t = String(c || "").toLowerCase().replace(/[^a-z/%# ]/g, " ").replace(/\s+/g, " ").trim();
      if (!t || t.length > 40) return;
      for (const w of HEAD[field]) {
        const hit = t === w || (w.length > 2 && (t.startsWith(w + " ") || t.endsWith(" " + w))) || (w.length > 4 && t.includes(w));
        if (hit && w.length > bestLen) { bestIdx = i; bestLen = w.length; }
      }
    });
    if (bestIdx >= 0) { map[field] = bestIdx; used.add(bestIdx); }
  }
  return map;
}

function headerLine(lines, skip) {
  let best = null, bestScore = 0;
  for (const ln of lines) {
    if (skip.has(ln.idx) || ln.segs.length < 3) continue;
    const m = mapHeaderCells(ln.segs.map((s) => s.t));
    if (!("name" in m) || !("qty" in m || "amount" in m)) continue;
    const score = Object.keys(m).length + ("qty" in m ? 2 : 0) + ("rate" in m || "cond" in m ? 1 : 0);
    if (score > bestScore) { bestScore = score; best = { ln, map: m }; }
  }
  return bestScore >= 4 ? best : null;
}

const NUM_RE = /^[(]?[-₹$€£]?\s*\d[\d,]*(\.\d+)?\s*(inr|usd|eur|rs\.?|%)?\s*[)]?$/i;
const UNIT_WORDS = "nos?|pcs?|kgs?|kg|g|gm|gms|grams?|mt|ltrs?|l|lit|ml|box(?:es)?|strips?|bottles?|btls?|vials?|amps?|ampoules?|packs?|pkts?|units?|drums?|bags?|cartons?|ctns?|tabs?|tablets?|caps?|capsules?|each|ea|set|sets|rolls?|mtr|meters?|sqm|cases?|bundles?|ton|tons|tonnes?";
export const UNIT_ONLY = new RegExp(`^(${UNIT_WORDS})\\.?$`, "i");
const QTY_UNIT = new RegExp(`^(\\d[\\d,]*(?:\\.\\d+)?)\\s*(${UNIT_WORDS})\\.?$`, "i");
const PER_UNIT = new RegExp(`^(?:per\\s+)?(\\d[\\d,]*(?:\\.\\d+)?)?\\s*(${UNIT_WORDS})\\.?$`, "i");
const COND_RE = /^(basic\s+price|basic\s+rate|unit\s+price|net\s+price|price|rate|state\s+gst|sgst|central\s+gst|cgst|integrated\s+gst|igst|utgst|ugst|gst|discount|disc\.?|freight|p\s*&\s*f|packing(?:\s+charges)?|insurance|tcs|cess)\b\.?\s*(?:%|\(%\))?\s*[:\-]?\s*(.*)$/i;
const STACK_RE = /^(schedule\s+qty\.?|schedule\s+date|sub\s*total|delivery\s+date|due\s+date|batch(?:\s+no)?\.?)$/i;
const DETAIL_KEY = /^(material\s+code|item\s+code|product\s+code|mat\.?\s*code|code|hsn(?:\/sac)?(?:\s+code)?|spec(?:ification)?\.?\s*no\.?|approved\s+manufacturer|manufacturer|make|approved\s+site|remaining\s+shelf\s+life|shelf\s+life|cep\s+no|dmf\s+no|asmf\s+no|others\s+no|cas\s+no\.?|pack(?:ing)?\s+size|grade|quality|specification)\s*[:\-]\s*(.*)$/i;
const LONG_KEYS = /shelf|approved|manufacturer|make|remarks/i;
const TABLE_END = /^(total\s+amount|total\s+value|amount\s+in\s+words|total\s*\(in\s+words\)|grand\s+total|terms\s*(and|&)\s*conditions|authori[sz]ed\s+signatory|for\s+and\s+on\s+behalf|e\.?\s*&\s*o\.?\s*e)/i;

const isNum = (t) => NUM_RE.test(String(t).trim());

export function extractTable(lines, skip = new Set()) {
  const hdr = headerLine(lines, skip);
  if (!hdr) return null;
  const cols = Object.entries(hdr.map).map(([field, i]) => { const s = hdr.ln.segs[i]; return { field, x: s.x, x2: s.x2, c: (s.x + s.x2) / 2 }; });
  const col = (f) => cols.find((c) => c.field === f);
  const nearest = (s, allowed) => {
    const c = (s.x + s.x2) / 2;
    let best = null, bd = Infinity;
    for (const k of cols) {
      if (allowed && !allowed.includes(k.field)) continue;
      // distance to the column's span, not just its centre: left-aligned text starts under the heading
      const d = Math.min(Math.abs(c - k.c), Math.abs(s.x - k.x), Math.abs(s.x2 - k.x2));
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  };
  const tableLines = new Set([hdr.ln.idx]);
  const body = [];
  const leftX = Math.min(...cols.map((c) => c.x));
  let prevLn = hdr.ln;
  for (let k = hdr.ln.idx + 1; k < lines.length; k++) {
    const ln = lines[k];
    if (skip.has(k) || ln.page !== hdr.ln.page) break;
    if (ln.segs.some((s) => TABLE_END.test(s.t))) { tableLines.add(k); body.push({ ln, end: true }); break; }
    // a blank line / wide gap, or a "Payment terms: …" line at the left margin, ends the table
    if (ln.y - prevLn.y > 2.4 * Math.max(ln.h, prevLn.h)) break;
    const lab0 = matchLabel(ln.segs[0].t);
    if (lab0 && !lab0.def.key.startsWith("i.") && lab0.def.key !== "ignore" && ln.segs[0].x <= leftX + 3) break;
    prevLn = ln;
    // a repeated header row continuation such as "(INR)"
    if (body.length === 0 && ln.segs.every((s) => /^\(?[a-z ]{1,12}\)?$/i.test(s.t) && !isNum(s.t)) && ln.y - hdr.ln.y < hdr.ln.h * 2.2) { tableLines.add(k); continue; }
    tableLines.add(k);
    body.push({ ln });
  }

  const items = [];
  let cur = null;
  const totals = {};
  const newItem = () => ({ detail: [], conds: {}, amounts: [], qty: null, unit: "", rateText: "", perUnit: "", extra: {} });
  const NUMERIC = ["no", "qty", "rate", "amount", "gst", "hsn", "code"].filter((f) => col(f));
  const TEXT = ["name", "spec", "pack", "unit", "cond", "code", "sched"].filter((f) => col(f));

  let stop = false;
  for (let bi = 0; bi < body.length && !stop; bi++) {
    const { ln, end } = body[bi];
    if (end) {
      ln.segs.forEach((s, j) => { if (/total/i.test(s.t)) { const v = ln.segs.slice(j + 1).find((x) => isNum(x.t)) || (s.t.match(/[\d,]+\.\d+/) || [])[0]; if (v) totals.grand = num(v.t || v); } });
      break;
    }
    const taken = new Set();
    const noCol = col("no"), qtyCol = col("qty");
    // does this line start a new item?
    let starts = false;
    if (noCol) starts = ln.segs.some((s) => /^\d{1,4}\.?$/.test(s.t) && nearest(s, NUMERIC)?.field === "no" && Math.abs(s.x - noCol.x) < 60);
    else if (qtyCol) starts = ln.segs.some((s) => (isNum(s.t) || QTY_UNIT.test(s.t)) && nearest(s, NUMERIC)?.field === "qty") && (!cur || cur.qty !== null);
    if (!cur || starts) { cur = newItem(); items.push(cur); }
    const lineCond = [];
    ln.segs.forEach((s, j) => {
      if (taken.has(j)) return;
      const t = s.t.trim();
      const owner = nearest(s);
      // a summary row inside the table ("Total", "Sub Total" in the description column)
      if (/^(sub\s*total|total|grand\s+total|net\s+total)\b/i.test(t) && owner && owner.field !== "amount") {
        const v = ln.segs.slice(j + 1).find((x) => isNum(x.t));
        if (v) { totals[/sub/i.test(t) ? "sub" : "grand"] = num(v.t); taken.add(ln.segs.indexOf(v)); }
        if (!/sub/i.test(t)) stop = true;
        taken.add(j); return;
      }
      // price conditions: "Basic Price 156.50 INR", "State GST 9.00"
      const cm = owner && owner.field !== "name" ? t.match(COND_RE) : null;
      if (cm && (col("cond") ? ["cond", "rate", "gst", "qty", "unit"].includes(owner.field) : true) && !isNum(t)) {
        let v = cm[2];
        if (!v || !/\d/.test(v)) { const nx = ln.segs[j + 1]; if (nx && isNum(nx.t.replace(/\s*(inr|usd|eur|%|rs\.?)\s*$/i, "")) && !taken.has(j + 1)) { v = nx.t; taken.add(j + 1); } }
        if (v && /\d/.test(v)) { const key = cm[1].toLowerCase().replace(/\s+/g, " "); cur.conds[key] = num(v); lineCond.push(key); }
        taken.add(j); return;
      }
      // stacked label with its value on the next line: "Schedule Qty." / "Schedule Date" / "Sub Total"
      if (STACK_RE.test(t) && body[bi + 1] && !body[bi + 1].end) {
        const nx = body[bi + 1].ln.segs.find((x) => !x._taken && x.x < s.x2 + 20 && x.x2 > s.x - 20);
        if (nx) {
          nx._taken = true;
          const k = t.toLowerCase();
          if (/sub\s*total/.test(k)) totals.sub = num(nx.t);
          else if (/date/.test(k)) cur.schedule = nx.t;
          else if (/qty/.test(k)) cur.extra.scheduleQty = num(nx.t);
          else cur.extra.batch = nx.t;
        }
        taken.add(j); return;
      }
      if (s._taken) { taken.add(j); return; }
      if (isNum(t) || QTY_UNIT.test(t)) {
        const o = nearest(s, NUMERIC.length ? NUMERIC : undefined) || owner;
        if (!o) return;
        if (o.field === "no") cur.no = t;
        else if (o.field === "qty") { if (cur.qty === null) { const m = t.match(QTY_UNIT); cur.qty = num(m ? m[1] : t); if (m) cur.unit = cur.unit || m[2]; } }
        else if (o.field === "rate") { if (!cur.rateText) cur.rateText = t; }
        else if (o.field === "amount") cur.amounts.push({ v: num(t), cond: lineCond.slice() , line: ln.idx });
        else if (o.field === "gst") cur.gstCol = num(t);
        else if (o.field === "hsn") cur.hsn = t;
        else if (o.field === "code") cur.code = t;
        taken.add(j); return;
      }
      // "1 KG" / "Per KG" in a rate column = price unit, not a quantity
      if (PER_UNIT.test(t) && owner && ["rate", "unit", "qty", "cond"].includes(owner.field)) {
        const o = nearest(s, ["rate", "unit", "qty"].filter((f) => col(f)));
        if (o && o.field === "unit" || UNIT_ONLY.test(t) && col("unit") && nearest(s, ["unit", "rate"].filter((f) => col(f)))?.field === "unit") cur.unit = cur.unit || t.replace(/^per\s+/i, "");
        else cur.perUnit = t;
        taken.add(j); return;
      }
      const o = nearest(s, TEXT.length ? TEXT : undefined) || owner;
      if (!o) return;
      if (o.field === "name") cur.detail.push({ t, y: ln.y, x: s.x });
      else if (o.field === "spec") cur.spec = [cur.spec, t].filter(Boolean).join(" ");
      else if (o.field === "pack") cur.pack = [cur.pack, t].filter(Boolean).join(" ");
      else if (o.field === "unit") cur.unit = cur.unit || t;
      else if (o.field === "code") cur.code = cur.code || t;
      else if (o.field === "sched") cur.schedule = cur.schedule || t;
      else cur.detail.push({ t, y: ln.y, x: s.x, side: true });
      taken.add(j);
    });
  }

  const out = items.map(finishTableItem).filter((it) => it && (it.name || it.qty !== null));
  return { items: out, totals, lines: tableLines, header: hdr };
}

function joinWrapped(parts) {
  let s = "";
  for (const p of parts) {
    if (!s) { s = p; continue; }
    // "Ph.Eu" + "r, BP & IP" → a word broken across lines
    if (/[a-z]$/i.test(s) && /^[a-z]{1,3}\b[,.)]/.test(p)) s += p;
    else s += " " + p;
  }
  return s;
}

function finishTableItem(c) {
  const it = { name: "", spec: c.spec || "", code: c.code || "", hsn: c.hsn || "", pack: c.pack || "", qty: c.qty, unit: (c.unit || "").replace(/\.$/, ""), rate: null, amount: null, gst: null, schedule: c.schedule || "", specNo: "", make: "", shelfLife: "", flags: [] };
  const nameParts = [];
  let lastKey = null;
  for (const d of c.detail.filter((x) => !x.side)) {
    const m = d.t.match(DETAIL_KEY);
    if (m) {
      const k = m[1].toLowerCase(), v = m[2].trim();
      lastKey = LONG_KEYS.test(k) ? k : null;
      if (/code/.test(k) && !/hsn/.test(k)) it.code = it.code || v;
      else if (/hsn/.test(k)) it.hsn = it.hsn || v;
      else if (/spec/.test(k) && /no/.test(k)) it.specNo = v;
      else if (/shelf/.test(k)) it.shelfLife = v;
      else if (/manufacturer|make/.test(k)) it.make = v;
      else if (/grade|quality|specification/.test(k)) it.spec = it.spec || v;
      continue;
    }
    if (lastKey) {
      if (/shelf/.test(lastKey)) it.shelfLife = (it.shelfLife + " " + d.t).trim();
      else if (/manufacturer|make/.test(lastKey)) it.make = (it.make + " " + d.t).trim();
      continue;
    }
    if (/^(sub\s*total|total)\b/i.test(d.t)) continue;
    nameParts.push(d.t);
  }
  it.name = joinWrapped(nameParts);
  const cond = c.conds;
  const basicKey = Object.keys(cond).find((k) => /basic|unit price|net price|^price$|^rate$/.test(k));
  it.rate = basicKey ? cond[basicKey] : num(c.rateText);
  if (it.rate === null && c.rateText) it.rate = num(c.rateText);
  const sg = cond["state gst"] ?? cond.sgst ?? cond.utgst ?? cond.ugst, cg = cond["central gst"] ?? cond.cgst, ig = cond["integrated gst"] ?? cond.igst;
  if (sg != null && cg != null && sg <= 28 && cg <= 28) { it.gst = sg + cg; it.gstSplit = "intra"; }
  else if (ig != null && ig <= 28) { it.gst = ig; it.gstSplit = "inter"; }
  else if (cond.gst != null && cond.gst <= 28) it.gst = cond.gst;
  else if (c.gstCol != null && c.gstCol <= 28) it.gst = c.gstCol;
  if (cond.discount != null || cond["disc."] != null) it.discount = cond.discount ?? cond["disc."];
  // the line amount is the one not sitting on a tax-condition line
  const basicAmt = c.amounts.find((a) => !a.cond.some((k) => /gst|tax|cess|tcs|freight|insurance|packing|p\s*&\s*f/.test(k)));
  it.amount = basicAmt ? basicAmt.v : null;
  if (c.perUnit) { it.priceUnit = c.perUnit.replace(/^per\s+/i, ""); const pm = it.priceUnit.match(/^(\d[\d,.]*)/); if (pm && num(pm[1]) > 1) it.per = num(pm[1]); if (!it.unit) { const um = it.priceUnit.match(/[a-z]+/i); if (um) it.unit = um[0]; } }
  if (c.extra.scheduleQty && it.qty === null) it.qty = c.extra.scheduleQty;
  if (!it.name && !it.code && it.qty === null) return null;
  return it;
}

/* ------------------------------------------------------------------ form-style items (portals) */

// Portals such as Vend-X / Ariba print each item as a block of "Label   value" rows.
export function formItems(labels, lines) {
  const items = [];
  let cur = null;
  const ordered = labels.filter((l) => l.key.startsWith("i.") && !l.inBlockOf).sort((a, b) => a.ln.idx - b.ln.idx || a.sg.x - b.sg.x);
  const take = () => { cur = { name: "", spec: "", code: "", hsn: "", qty: null, unit: "", rate: null, amount: null, gst: null, schedule: "", specNo: "", make: "", flags: [] }; items.push(cur); };
  for (const lab of ordered) {
    const v = lab.value;
    switch (lab.key) {
      case "i.name": {
        let name = v;
        if (!name) {
          // the item name printed as a bold heading below the "Item" label
          const parts = [];
          for (let k = lab.ln.idx + 1; k < Math.min(lines.length, lab.ln.idx + 4); k++) {
            const ln = lines[k];
            if (ln.segs.some((s) => matchLabel(s.t))) break;
            if (Math.abs(ln.segs[0].x - lab.sg.x) > Math.max(30, ln.h * 3)) break;
            parts.push(ln.segs.map((s) => s.t).join(" "));
          }
          name = joinWrapped(parts);
        }
        if (!name) break;
        if (!cur || cur.name || cur.qty !== null) take();
        cur.name = name;
        break;
      }
      case "i.qty": {
        if (!v || !/\d/.test(v)) break;
        if (!cur || cur.qty !== null) take();
        const m = v.match(/(\d[\d,]*(?:\.\d+)?)\s*([a-z]+)?/i);
        cur.qty = num(m[1]);
        if (m[2] && UNIT_ONLY.test(m[2])) cur.unit = m[2];
        break;
      }
      default: {
        if (!cur) take();
        if (!v) break;
        if (lab.key === "i.code") cur.code = cur.code || v;
        else if (lab.key === "i.hsn") cur.hsn = cur.hsn || v.replace(/\s.*$/, "");
        else if (lab.key === "i.specNo") cur.specNo = v;
        else if (lab.key === "i.unit") cur.unit = cur.unit || v;
        else if (lab.key === "i.rate" && /\d/.test(v)) {
          cur.rate = num(v);
          const pm = v.match(/per\s+(\d[\d,.]*)?\s*([a-z]+)/i);
          if (pm) { if (!cur.unit && UNIT_ONLY.test(pm[2])) cur.unit = pm[2]; if (pm[1] && num(pm[1]) > 1) cur.per = num(pm[1]); }
        } else if (lab.key === "i.gst" && /\d/.test(v) && num(v) <= 28) cur.gst = num(v);
        else if (lab.key === "i.discount" && /\d/.test(v)) cur.discount = num(v);
        else if (lab.key === "i.schedule") cur.schedule = cur.schedule || (v.match(/\d{1,2}[./-](?:\d{1,2}|[a-z]{3})[./-]\d{2,4}|\d{4}-\d{2}-\d{2}/i) || [v])[0];
        else if (lab.key === "i.make") cur.make = v;
        else if (lab.key === "i.unitCost" && /\d/.test(v) && /per/i.test(v)) cur.unitCost = num(v);
      }
    }
  }
  return items.filter((it) => it.name && (it.qty !== null || it.rate !== null));
}

/* ------------------------------------------------------------------ grade / pharmacopoeia */

const GRADE_RE = /(?:\bPh\.?\s?Eur\.?|\bPh\.?\s?Eu\.?\b|\bEur\.?\s?Ph\.?|\bI\.P\.?|\bIP\b|\bB\.P\.?|\bBP\b|\bU\.S\.P\.?|\bUSP\b|\bEP\b|\bJ\.P\.?|\bJP\b|\bNF\b|\bIn[-\s]?house\b|\bIHS\b)(?:\s*['’]?\s*(?:19|20)?\d{2}\b)?/gi;
const GRADE_CASE = /^(ph|eur|in|ihs)/i; // 2–3 letter codes must be capitals (avoid "ep" inside ordinary words)

/** "Propylene Glycol #Ph.Eur, BP & IP" → { name: "Propylene Glycol", spec: "Ph.Eur, BP & IP" } */
export function extractGrade(name, spec = "") {
  const src = String(name || "");
  const hits = [];
  let m;
  GRADE_RE.lastIndex = 0;
  while ((m = GRADE_RE.exec(src))) {
    if (!GRADE_CASE.test(m[0]) && m[0].replace(/[.\s\d'’]/g, "") !== m[0].replace(/[.\s\d'’]/g, "").toUpperCase()) continue;
    hits.push({ i: m.index, t: m[0] });
  }
  if (!hits.length) return { name: src.replace(/\s+/g, " ").trim(), spec: String(spec || "").trim() };
  const tail = src.slice(hits[0].i);
  let rest = tail;
  hits.forEach((h) => (rest = rest.replace(h.t, " ")));
  let outName, outSpec;
  if (/^[\s,&/+.\-]*(and[\s,&/+.\-]*)*$/i.test(rest.replace(/\band\b/gi, " "))) {
    // grade list at the end of the name: keep it as written
    outSpec = tail.replace(/\s+/g, " ").replace(/[\s,&/.\-]+$/, (x) => (x.includes(".") ? "." : "")).trim();
    outName = src.slice(0, hits[0].i);
  } else {
    outSpec = hits.map((h) => h.t.trim()).join(", ");
    outName = src;
    hits.forEach((h) => (outName = outName.replace(h.t, " ")));
  }
  outName = outName.replace(/[#(\[]\s*$/, "").replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").replace(/[\s,#\-–:/(]+$/, "").replace(/^[\s,#\-–:]+/, "").trim();
  outSpec = outSpec.replace(/^#\s*/, "").replace(/\bPh\.?\s?Eu\.?(?!r)\b/i, "Ph.Eur");
  return { name: outName || src.trim(), spec: String(spec || "").trim() || outSpec };
}

/* ------------------------------------------------------------------ validation & repair */

export const GSTIN_RE = /\b\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]\b/;
const close = (a, b, tol = 0.006) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * tol);
const UNIT_TAIL = new RegExp(`\\s+(\\d[\\d,]*(?:\\.\\d+)?)\\s*(${UNIT_WORDS})\\.?\\s*$`, "i");

/**
 * Clean every item and check the arithmetic, so a misread is caught here rather than reported later as a
 * commercial mismatch. Adds human-readable item.flags / doc.flags. Works for any extraction path.
 */
export function validateDoc(doc) {
  doc.flags = [];
  for (const it of doc.items || []) {
    const flags = [];
    it.name = String(it.name || "").replace(/\s+/g, " ").trim();
    // leading serial numbers and "Material Code : 31610" stuck to the name
    it.name = it.name.replace(/^(?:sr\.?\s*no\.?\s*)?\d{1,3}[.)]\s+(?=\D)/i, "");
    const mc = it.name.match(/^(?:material|item|product)\s*code\s*[:\-]?\s*([A-Z0-9\-/]+)\s*/i);
    if (mc) { it.code = it.code || mc[1]; it.name = it.name.slice(mc[0].length); }
    // a quantity/unit printed at the end of the name ("Lactose 500 KG")
    const ut = it.name.match(UNIT_TAIL);
    if (ut && /[a-z]{3}/i.test(it.name.slice(0, ut.index))) {
      const q = num(ut[1]);
      if (it.qty == null || close(num(it.qty), q, 0)) { it.qty = q; it.unit = it.unit || ut[2]; it.name = it.name.slice(0, ut.index).trim(); }
    }
    // qty given as "10965 KG"
    if (typeof it.qty === "string") {
      const m = it.qty.match(/^\s*([\d,]+(?:\.\d+)?)\s*([a-z]+)?/i);
      if (m) { if (m[2] && UNIT_ONLY.test(m[2])) it.unit = it.unit || m[2]; it.qty = num(m[1]); } else it.qty = num(it.qty);
    }
    if (it.unit && (/^[\d.,\s]+$/.test(it.unit) || String(it.unit).length > 12)) it.unit = "";
    it.unit = String(it.unit || "").replace(/\.$/, "").trim();
    const g = extractGrade(it.name, it.spec);
    it.name = g.name; it.spec = g.spec;
    for (const k of ["qty", "rate", "amount", "gst", "discount"]) if (it[k] !== null && it[k] !== undefined && it[k] !== "") it[k] = num(it[k]); else it[k] = null;
    if (it.gst !== null && (it.gst < 0 || it.gst > 28)) { flags.push(`GST ${it.gst}% looks wrong — removed`); it.gst = null; }
    const per = num(it.per) > 1 ? num(it.per) : 1;
    let q = it.qty, r = it.rate, a = it.amount;
    if (q !== null && r !== null && a !== null) {
      const exp = (q * r) / per;
      if (!close(exp, a)) {
        if (q > 1 && close(r, a) ) { it.rate = r = a / q * per; flags.push("Rate looked like the line amount — corrected to amount ÷ qty"); }
        else if (q > 1 && r > a && close((q * a) / per, r)) { it.rate = a; it.amount = r; flags.push("Rate and amount were swapped — corrected"); }
        else if (it.gst !== null && close(exp * (1 + it.gst / 100), a)) { it.amount = Math.round(exp * 100) / 100; flags.push(`Amount included ${it.gst}% GST — basic amount used`); }
        else if (close(r, q) && a / q > 0) { it.rate = a / q * per; flags.push("Rate equalled qty — corrected to amount ÷ qty"); }
        else flags.push(`Check: qty × rate (${fmt(q)} × ${fmt(r)}${per > 1 ? " ÷ " + per : ""} = ${fmt(exp)}) ≠ amount ${fmt(a)}`);
      }
    } else if (q !== null && r !== null && a === null) { it.amount = Math.round((q * r / per) * 100) / 100; it.computed = "amount"; }
    else if (q !== null && a !== null && r === null && q > 0) { it.rate = Math.round((a / q) * per * 10000) / 10000; it.computed = "rate"; flags.push("Rate not printed — worked out as amount ÷ qty"); }
    if (!it.name) flags.push("Item name missing");
    if (it.qty === null) flags.push("Quantity not found");
    it.flags = flags;
  }
  // document totals vs the items
  const sum = (doc.items || []).reduce((s, it) => s + (it.amount || 0), 0);
  const t = doc.totals || {};
  if (sum && t.basic && !close(sum, t.basic)) doc.flags.push(`Items add up to ${fmt(sum)} but the document's basic total says ${fmt(t.basic)}`);
  if (sum && t.grand) {
    const taxed = (doc.items || []).reduce((s, it) => s + (it.amount || 0) * (1 + (it.gst || 0) / 100), 0);
    if (!close(t.grand, sum) && !close(t.grand, taxed, 0.002) && !(t.basic && t.grand > t.basic)) doc.flags.push(`Items add up to ${fmt(sum)} (${fmt(taxed)} with GST) but the document total says ${fmt(t.grand)}`);
  }
  cleanTerms(doc);
  return doc;
}
const fmt = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("en-IN", { maximumFractionDigits: 4 }));

export function gstLabel(items, split) {
  const rates = [...new Set((items || []).map((i) => i.gst).filter((g) => g !== null && g !== undefined))];
  if (!rates.length) return "";
  const r = rates.map((g) => `${+g}%`).join(" / ");
  return `GST ${r}${split === "intra" ? " — CGST + SGST (intra-state)" : split === "inter" ? " — IGST (inter-state)" : ""}`;
}

function cleanTerms(doc) {
  const terms = doc.terms || (doc.terms = {});
  for (const [k, v] of Object.entries(terms)) {
    let s = String(v ?? "").replace(/\s+/g, " ").trim().replace(/^[:\-–\s]+/, "");
    if (!s || s.length > 220 || /^[*:\-–.]+$/.test(s)) { delete terms[k]; continue; }
    terms[k] = s;
  }
  if (terms.taxes && GSTIN_RE.test(terms.taxes.toUpperCase()) && !/%/.test(terms.taxes)) { doc.partyGstin = doc.partyGstin || terms.taxes.match(GSTIN_RE)?.[0]; delete terms.taxes; }
  const split = doc.gstSplit || (doc.items || []).map((i) => i.gstSplit).find(Boolean);
  if (split) doc.gstSplit = split;
  const g = gstLabel(doc.items, split);
  if (g && (!terms.taxes || /^(gst|igst|cgst|sgst)?\s*\d+(\.\d+)?\s*%?$/i.test(terms.taxes))) terms.taxes = g;
  const sl = (doc.items || []).map((i) => i.shelfLife).find(Boolean);
  if (sl && !terms.shelfLife) terms.shelfLife = sl;
}

/* ------------------------------------------------------------------ whole document */

const COMPANYISH = /\b(ltd|limited|pvt|private|llp|inc|corp|corporation|pharma|pharmaceuticals?|industries|laborator(y|ies)|labs?|healthcare|life\s*sciences|chemicals?|enterprises?|traders|company|co\.)\b/i;
const DATE_IN = /\d{1,2}[./-](?:\d{1,2}|[a-z]{3,9})[./-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9},?\s+\d{4}|[a-z]{3,9}\s+\d{1,2},?\s+\d{4}/i;
const pickDate = (v) => (String(v || "").match(DATE_IN) || [""])[0];

export function detectKindLayout(lines, labels, textKind) {
  const has = (k) => labels.some((l) => l.key === k && l.value);
  const score = { rfq: 0, quotation: 0, po: 0, so: 0, ...(textKind?.score || {}) };
  if (has("no.so")) score.so += 10;
  if (has("no.quotation")) score.quotation += 10;
  if (has("no.po") && !has("no.so")) score.po += 10;
  if (has("no.rfq") && !has("no.quotation") && !has("no.po") && !has("no.so")) score.rfq += 6;
  const best = Object.entries(score).sort((a, b) => b[1] - a[1]);
  return best[0][1] > 0 ? best[0][0] : null;
}

/**
 * Positioned lines → order document. ctx.ourNames: our own company names (never taken as the customer).
 * ctx.textKind: detectKind() result for the flat text.
 */
export function parseLayout(lines, hintKind, ctx = {}) {
  const cut = boilerplateStart(lines);
  const skip = new Set(lines.filter((l) => l.idx >= cut).map((l) => l.idx));
  const table = extractTable(lines, skip);
  const kvSkip = new Set([...skip, ...(table ? table.lines : [])]);
  const labels = extractKV(lines, kvSkip);
  const kind = hintKind || detectKindLayout(lines, labels, ctx.textKind) || "rfq";
  const first = (key, test = () => true) => { const l = labels.find((x) => x.key === key && x.value && test(x.value)); return l ? l.value : ""; };
  const all = (key) => labels.filter((x) => x.key === key && x.value).map((x) => x.value);
  const ours = (s) => (ctx.ourNames || []).some((n) => n && s && (s.toLowerCase().includes(n.toLowerCase()) || n.toLowerCase().includes(s.toLowerCase().replace(/\s*\(.*$/, ""))));
  const noEmail = (v) => !/@/.test(v);
  const blockOf = (key) => (labels.find((l) => l.key === key && l.block && l.block.length) || {}).block || [];

  const doc = { kind, detectedKind: detectKindLayout(lines, labels, ctx.textKind), terms: {}, items: [], totals: {} };
  const firstWord = (v) => String(v).split(/\s+(?:dated?|dt\.?)\b/i)[0].replace(/[,;]$/, "").trim();
  doc.docNo = firstWord(first("no." + kind) || (kind === "so" ? "" : first("no." + (kind === "quotation" ? "quotation" : kind))));
  doc.rfqRef = firstWord(first("no.rfq"));
  if (kind === "rfq") { doc.docNo = doc.docNo || doc.rfqRef; doc.rfqRef = ""; }
  doc.ref = firstWord(kind === "quotation" ? doc.rfqRef : kind === "po" ? first("ref.quotation") : kind === "so" ? first("ref.po") || (first("no.po")) : "");
  if (kind === "quotation") doc.rfqRef = doc.ref;
  const dates = [first("date." + kind, pickDate), ...all("date").filter((v) => /\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}-[a-z]{3}-\d{2,4}/i.test(v)), ...all("date")].map(pickDate).filter(Boolean);
  doc.date = dates[0] || "";
  doc.rfqDate = pickDate(first("date.rfq"));
  if (kind === "so") doc.poDate = pickDate(first("date.po"));
  doc.currency = (first("currency").match(/\b[A-Z]{3}\b/) || [""])[0] || "";
  doc.vendorCode = (first("vendorCode") || (labels.find((l) => l.key === "vendor" && /^\d[\w-]*$/.test(l.inline)) || {}).inline || "").split(/\s/)[0];
  doc.remarks = first("remarks");
  doc.contact = first("contact");
  doc.deliveryState = first("deliveryState");
  doc.gstType = first("gstType");
  if (/intra|within\s+state/i.test(doc.gstType)) doc.gstSplit = "intra"; else if (/inter|outside|igst/i.test(doc.gstType)) doc.gstSplit = "inter";
  doc.billTo = blockOf("billTo");
  doc.shipTo = blockOf("shipTo");
  const vendorLab = labels.find((l) => l.key === "vendor" && ((l.block && l.block.length) || (l.value && !/^\d[\w-]*$/.test(l.value))));
  if (vendorLab) {
    const vb = vendorLab.block && vendorLab.block.length ? vendorLab.block : [];
    const nm = vendorLab.value && !/^\d[\w-]*$/.test(vendorLab.value) ? vendorLab.value : vb[0] || "";
    const text = vb.join("\n");
    doc.vendor = { name: nm.replace(/\s*\([A-Z]\)$/, ""), address: vb.filter((l) => l !== nm && !GSTIN_RE.test(l) && !/^(gst|pan)\b/i.test(l)), gstin: (text.match(GSTIN_RE) || [""])[0], code: doc.vendorCode };
  }
  const gstins = (arr) => (arr.join(" ").match(GSTIN_RE) || [""])[0];
  doc.partyGstin = gstins(doc.billTo) || gstins(doc.shipTo) || (kind === "rfq" || kind === "po" ? "" : first("gstin", (v) => GSTIN_RE.test(v)).match(GSTIN_RE)?.[0] || "");

  // party (the customer)
  const letterhead = lines.find((l) => l.page === 0 && l.idx < 4 && l.segs.length === 1 && COMPANYISH.test(l.segs[0].t) && l.segs[0].t.length < 70 && !matchLabel(l.segs[0].t));
  const mLine = lines.find((l) => /^m\/s\.?\s+\S/i.test(l.segs[0].t));
  const cands = [];
  const lab = all("party").filter(noEmail);
  if (kind === "rfq" || kind === "po") cands.push(letterhead?.segs[0].t, ...lab, doc.billTo[0], first("from", noEmail));
  else cands.push(...lab, first("to", noEmail), mLine?.segs[0].t, doc.billTo[0], doc.shipTo[0]);
  doc.party = (cands.filter(Boolean).map((v) => v.replace(/^m\/s\.?\s*/i, "").replace(/[,;:]\s*$/, "").trim()).find((v) => v && !ours(v)) || "");

  // terms
  for (const l of labels) {
    if (!l.key.startsWith("t.") || !l.value) continue;
    const k = l.key.slice(2);
    if (!doc.terms[k]) doc.terms[k] = l.value;
  }
  if (!doc.terms.validity) { const v = first("validity"); if (v) doc.terms.validity = v.replace(/\s+IST$/i, ""); }
  else doc.terms.validity = doc.terms.validity.replace(/\s+IST$/i, "");
  const dest = first("destination") || (kind === "po" || kind === "so" ? (doc.shipTo[0] || "").replace(/[,\s]+$/, "") : "");
  if (dest && !doc.terms.destination) doc.terms.destination = dest;
  const gstVal = first("gstin", (v) => !GSTIN_RE.test(v) && /\d\s*%|\bgst\b|extra|inclusive|applicable/i.test(v));
  if (gstVal && !doc.terms.taxes) doc.terms.taxes = gstVal;

  // totals
  doc.totals = { ...(table?.totals.sub ? { grand: table.totals.sub } : {}), ...(table?.totals.grand ? { grand: table.totals.grand } : {}) };
  const tb = num(first("total.basic", (v) => !/per\b/i.test(v))), tg = num(first("total.grand", (v) => !/per\b/i.test(v) && /\d/.test(v)));
  if (tb) doc.totals.basic = tb;
  if (tg && !doc.totals.grand) doc.totals.grand = tg;

  // items: a positioned table wins; otherwise portal-style "Label value" item blocks
  const fItems = formItems(labels, lines);
  doc.items = table && table.items.length ? table.items : fItems;
  if (doc.gstSplit) doc.items.forEach((it) => (it.gstSplit = it.gstSplit || doc.gstSplit));
  // schedule labels that did not belong to an item form describe delivery for the whole order
  if (!fItems.length && !doc.terms.delivery) { const sch = first("i.schedule"); if (sch) doc.terms.delivery = sch; }
  doc.rawText = linesToText(lines.filter((l) => l.idx < cut));
  doc.tnc = cut < Infinity ? linesToText(lines.filter((l) => l.idx >= cut)) : "";
  return doc;
}

// Quality score of an extraction: complete, arithmetically consistent items score higher.
export function itemsScore(items) {
  let s = 0;
  for (const it of items || []) {
    let v = (it.name ? 2 : -3) + (it.qty !== null && it.qty !== undefined ? 2 : -3) + (it.rate !== null && it.rate !== undefined ? 1 : 0) + (it.unit ? 1 : 0);
    v -= (it.flags || []).filter((f) => /^Check|swapped|looked like|equalled/.test(f)).length * 3;
    const n = String(it.name || "");
    if (n.length > 90) v -= 3;
    if (/\d[\d,]*\.\d{2}\b/.test(n)) v -= 5; // money leaked into the name
    if (/\b(state|central|integrated)\s+gst\b|\b[cs]gst\b|\bigst\b|basic\s+price|material\s+code|sub\s*total|^total\b|\bno\s*:/i.test(n)) v -= 6; // labels read as items
    s += v;
  }
  return s;
}
