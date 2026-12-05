// Rule-based extraction: turns text (from PDF, email, pasted text) or spreadsheet rows into a structured
// order document { kind, docNo, date, party, ref, currency, items[], terms{} }. Pure functions; node-testable.
import { TERMS, num, parseDate } from "./reconcile.js";
import { parseLayout, validateDoc, itemsScore, textToLines, rowsToLines, linesToText, boilerplateStart } from "./layout.js";

const KIND_WORDS = {
  rfq: [/(quotation|quote|rates?|prices?|offer)\s*(is\s+|are\s+)?(require|request|need|want)/, /\b(send|share|give)\s+(us\s+)?(your\s+)?(best\s+|lowest\s+)?(quotation|quote|rates?|prices?|offer)/, /\bbest\s+(rates?|prices?)\b/, /request\s+for\s+(quotation|quote|proposal)/, /\brfq\b/, /\benquiry\b/, /\binquiry\b/, /please\s+(quote|send.*(quote|quotation|offer))/, /\bkindly\s+quote\b/, /requirement/],
  quotation: [/\bquotation\b/, /\bquote\s*(no|number|ref|#)/, /\bproforma\b/, /\bour\s+offer\b/, /\boffer\s*(no|ref)/, /we\s+are\s+pleased\s+to\s+(quote|offer)/, /\bprice\s+quote\b/],
  po: [/purchase\s+order/, /\bp\.?\s?o\.?\s*(no|number|#|date)/, /\bpo\s*(no|number|#)/, /please\s+supply/, /we\s+are\s+pleased\s+to\s+place/, /order\s+(is\s+)?placed/],
  so: [/sales\s+order/, /\bs\.?\s?o\.?\s*(no|number|#)/, /order\s+(acknowledg|confirm)/, /\bsales\s+confirmation\b/],
};

export function detectKind(text) {
  const lines = String(text || "").toLowerCase().split(/\n/);
  const head = lines.slice(0, 15).join("\n"), all = lines.join("\n");
  const title = lines.filter((l) => l.trim() && !/^(from|to|subject|date|cc)\s*:/.test(l.trim()))[0] || "";
  const score = {};
  // the kind named first in the title wins: "Quotation for RFQ …" is a quotation, "Sales Order against PO …" an SO
  let titleKind = null, titlePos = Infinity;
  for (const [k, res] of Object.entries(KIND_WORDS)) for (const re of res) { const m = title.match(re); if (m && m.index < titlePos) { titlePos = m.index; titleKind = k; } }
  for (const [k, res] of Object.entries(KIND_WORDS)) {
    score[k] = k === titleKind ? 8 : 0;
    for (const re of res) {
      if (re.test(head)) score[k] += 3;
      const g = new RegExp(re.source, "g");
      score[k] += Math.min(3, (all.match(g) || []).length);
    }
  }
  // A quotation often says "with reference to your RFQ", and an SO quotes the PO; the title wins.
  const best = Object.entries(score).sort((a, b) => b[1] - a[1]);
  return { kind: best[0][1] > 0 ? best[0][0] : null, score };
}

const ESC = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function lineValue(lines, labels) {
  // labels are in priority order: the first label found anywhere wins
  for (const lab of labels) {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i];
      const low = raw.toLowerCase();
      const re = new RegExp("(^|[\\s|•*\\-\\d.)(])" + ESC(lab) + "\\s*(of\\s+\\w+\\s*)?[:\\-–=]\\s*(.*)$", "i");
      const m = raw.match(re);
      if (m) {
        let v = m[3].replace(/^[|\s:]+/, "").trim();
        // value can sit on the next line when the label stands alone
        if (!v && lines[i + 1]) v = lines[i + 1].replace(/^[|\s]+/, "").trim();
        // cut off a second "Label: value" pair on the same line (two-column PDF layouts)
        v = v.split(/\s{3,}|\t|\s\|\s/)[0].replace(/[|\s]+$/, "").trim();
        if (v) return v;
      }
      if (low.trim() === lab && lines[i + 1]) return lines[i + 1].trim();
    }
  }
  return "";
}

const DOCNO_LABELS = {
  rfq: ["rfq no", "rfq number", "rfq ref", "enquiry no", "enquiry ref", "inquiry no", "ref no", "reference no"],
  quotation: ["quotation no", "quotation number", "quote no", "quote number", "quotation ref", "offer no", "offer ref", "proforma no", "pi no", "ref no"],
  po: ["purchase order no", "purchase order number", "po number", "po no", "p.o. no", "p.o no", "order no", "order number"],
  so: ["sales order no", "sales order number", "so number", "so no", "s.o. no", "order acknowledgement no", "order confirmation no", "order no"],
};
const REF_LABELS = {
  quotation: ["your rfq", "your enquiry", "your ref", "rfq ref", "enquiry ref", "against rfq", "against enquiry"],
  po: ["quotation ref", "your quotation", "your quotation no", "quotation no", "quote ref", "your offer", "offer ref", "against quotation", "ref quotation"],
  so: ["po ref", "your po", "your po no", "po no", "purchase order no", "customer po", "customer po no", "against po"],
};
const PARTY_LABELS = {
  rfq: ["customer", "buyer", "company", "m/s", "from"],
  quotation: ["to", "customer", "buyer", "m/s", "kind attn", "attention"],
  po: ["buyer", "customer", "company", "bill to", "invoice to", "from"],
  so: ["customer", "buyer", "bill to", "sold to", "to", "m/s"],
};

const CURRENCIES = [["INR", /₹|\binr\b|\brs\.?\b|rupees/i], ["USD", /\$|\busd\b|us\s?dollars?/i], ["EUR", /€|\beur\b|euro/i], ["GBP", /£|\bgbp\b/i], ["AED", /\baed\b|dirham/i]];

export function detectCurrency(text) {
  let best = "", n = 0;
  for (const [c, re] of CURRENCIES) {
    const k = (String(text).match(new RegExp(re.source, "gi")) || []).length;
    if (k > n) { best = c; n = k; }
  }
  return best;
}

function findDate(lines, kind) {
  const labs = { rfq: ["rfq date", "enquiry date", "date"], quotation: ["quotation date", "quote date", "offer date", "date"], po: ["po date", "order date", "p.o. date", "date"], so: ["so date", "order date", "date"] }[kind] || ["date"];
  const v = lineValue(lines, labs);
  const m = v.match(/\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(st|nd|rd|th)?[\s-]*[a-z]{3,9}[\s,-]*\d{2,4}|[a-z]{3,9}\s+\d{1,2},?\s+\d{4}/i);
  if (m) return m[0];
  for (const l of lines.slice(0, 25)) {
    const d = l.match(/\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}(st|nd|rd|th)?[\s-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+\d{4}\b/i);
    if (d && parseDate(d[0])) return d[0];
  }
  return "";
}

/* ---------------- items ---------------- */

const HEAD_WORDS = {
  name: ["description of goods", "item description", "product name", "description", "product", "item name", "particulars", "material", "item", "name of product", "molecule", "drug", "goods"],
  code: ["item code", "product code", "code", "sku", "part no", "cat no"],
  spec: ["specification", "spec", "grade", "quality", "pharmacopoeia", "standard", "pharmacopeia"],
  pack: ["pack size", "packing", "pack"],
  qty: ["quantity", "qty", "required qty", "order qty", "quantity required", "qnty", "quan"],
  unit: ["uom", "unit", "units", "u/m"],
  rate: ["unit price", "rate", "price", "unit rate", "price per unit", "rate per unit", "basic rate", "target price", "price/unit", "rate/unit"],
  amount: ["total amount", "amount", "value", "total value", "line total", "net amount", "total"],
  hsn: ["hsn", "hsn code", "hsn/sac"],
  gst: ["gst %", "gst", "tax %", "igst"],
};

export function mapHeader(cells) {
  const map = {};
  const used = new Set();
  const order = ["code", "hsn", "gst", "spec", "pack", "qty", "unit", "rate", "amount", "name"];
  for (const field of order) {
    let bestIdx = -1, bestLen = 0;
    cells.forEach((c, i) => {
      if (used.has(i)) return;
      const t = String(c || "").toLowerCase().replace(/[^a-z/% ]/g, " ").replace(/\s+/g, " ").trim();
      if (!t) return;
      for (const w of HEAD_WORDS[field]) {
        const hit = t === w || t.startsWith(w + " ") || t.endsWith(" " + w) || (w.length > 3 && t.includes(w));
        if (hit && w.length > bestLen) { bestIdx = i; bestLen = w.length; }
      }
    });
    if (bestIdx >= 0) { map[field] = bestIdx; used.add(bestIdx); }
  }
  return map;
}

function headerScore(cells) {
  const m = mapHeader(cells);
  return ("name" in m ? 2 : 0) + ("qty" in m ? 2 : 0) + ("rate" in m ? 1 : 0) + ("amount" in m ? 1 : 0) + ("unit" in m ? 1 : 0) + ("spec" in m ? 1 : 0);
}

const SPEC_RE = /\b(I\.?P\.?|B\.?P\.?|U\.?S\.?P\.?|E\.?P\.?|J\.?P\.?|Ph\.?\s?Eur\.?|NF|in[-\s]?house)(\s*\d{2,4})?\b/;
const UNIT_RE = /^(nos?|pcs?|kgs?|kg|g|gms?|grams?|mt|ltrs?|l|ml|box(es)?|strips?|bottles?|vials?|amps?|ampoules?|packs?|units?|drums?|bags?|cartons?|tabs?|tablets?|caps?|capsules?|each|ea)\.?$/i;

function splitSpec(name, spec) {
  if (spec) return { name: name.trim(), spec: String(spec).trim() };
  const m = name.match(SPEC_RE);
  if (m) return { name: name.replace(m[0], " ").replace(/\s+/g, " ").replace(/[\s,-]+$/, "").trim(), spec: m[0].replace(/\./g, "").toUpperCase().replace("PH EUR", "Ph.Eur") };
  return { name: name.trim(), spec: "" };
}

export function rowsToItems(rows) {
  // rows: array of arrays (spreadsheet or split text table)
  let hi = -1, best = 0;
  rows.slice(0, 60).forEach((r, i) => { const s = headerScore(r); if (s > best) { best = s; hi = i; } });
  if (hi < 0 || best < 3) return { items: [], headerRow: -1 };
  const map = mapHeader(rows[hi]);
  const items = [];
  for (let i = hi + 1; i < rows.length; i++) {
    const r = rows[i];
    const nameCell = r[map.name];
    const name = String(nameCell ?? "").trim();
    const joined = r.map((c) => String(c ?? "")).join(" ").toLowerCase();
    if (!name) { if (items.length && r.every((c) => String(c ?? "").trim() === "")) break; continue; }
    if (/^(sub\s*total|total|grand total|net total|amount in words|terms|gst|igst|cgst|sgst|freight|round)/i.test(name) || /^\s*(grand\s+)?total\b/.test(joined)) break;
    const qty = num(r[map.qty]);
    if (qty === null && num(r[map.rate]) === null && num(r[map.amount]) === null) continue;
    const { name: nm, spec } = splitSpec(name, map.spec !== undefined ? r[map.spec] : "");
    let unit = map.unit !== undefined ? String(r[map.unit] ?? "").trim() : "";
    if (/^[\d.,\s]+$/.test(unit)) unit = "";
    if (!unit && map.qty !== undefined) { const um = String(r[map.qty] ?? "").match(/[a-z]+\.?$/i); if (um && UNIT_RE.test(um[0])) unit = um[0]; }
    items.push({
      name: nm, spec, qty, unit,
      code: map.code !== undefined ? String(r[map.code] ?? "").trim() : "",
      pack: map.pack !== undefined ? String(r[map.pack] ?? "").trim() : "",
      rate: num(r[map.rate]), amount: num(r[map.amount]),
      hsn: map.hsn !== undefined ? String(r[map.hsn] ?? "").trim() : "",
    });
  }
  return { items, headerRow: hi };
}

function splitColumns(line) {
  if (line.includes("|")) return line.split("|").map((s) => s.trim()).filter((s, i, a) => !(s === "" && (i === 0 || i === a.length - 1)));
  if (line.includes("\t")) return line.split("\t").map((s) => s.trim());
  return line.split(/\s{2,}/).map((s) => s.trim());
}

// Free-text rows such as "1. Paracetamol IP 500mg - 10,000 kg @ Rs 450/kg" or "Amoxicillin Trihydrate BP 2000 kg 1850 3700000"
function freeLineItem(line) {
  const l = line.replace(/^\s*(\d{1,3}[.)]|[-•*])\s+/, "").trim();
  if (l.length < 4 || !/[a-z]{3}/i.test(l)) return null;
  if (/^(total|sub\s*total|grand|gst|igst|cgst|sgst|freight|payment|delivery|validity|terms|dear|thank|regards|date|ref|to|from|subject|po|rfq|quotation|order)\b/i.test(l)) return null;
  // labelled form
  const qm = l.match(/(?:qty|quantity)\s*[:\-]?\s*([\d,.]+)\s*([a-z]+)?/i);
  const rm = l.match(/(?:rate|price|@)\s*[:\-]?\s*(?:rs\.?|inr|usd|\$|₹)?\s*([\d,.]+)/i);
  if (qm) {
    const name = l.split(/[,;]?\s*(?:qty|quantity)\b/i)[0].replace(/[-:–,]+\s*$/, "").trim();
    const { name: nm, spec } = splitSpec(name, (l.match(/(?:grade|spec|quality)\s*[:\-]\s*([^,;]+)/i) || [])[1]);
    const unit = qm[2] && UNIT_RE.test(qm[2]) ? qm[2] : "";
    return { name: nm, spec, qty: num(qm[1]), unit, rate: rm ? num(rm[1]) : null, amount: null };
  }
  // "name … 10,000 kg @ 450" form
  const m = l.match(/^(.*?[a-z].*?)\s*[-–:]?\s+([\d,]+(?:\.\d+)?)\s*([a-z]{1,9}\.?)?\s*(?:@|x|at|rate|price)\s*(?:rs\.?|inr|usd|\$|₹)?\s*([\d,]+(?:\.\d+)?)/i);
  if (m && (!m[3] || UNIT_RE.test(m[3]))) {
    const { name: nm, spec } = splitSpec(m[1], "");
    return { name: nm, spec, qty: num(m[2]), unit: m[3] || "", rate: num(m[4]), amount: null };
  }
  // "name  qty unit  rate  amount" — trailing numbers
  const tm = l.match(/^(.*?[a-z][^\d]*?(?:\d+(?:\.\d+)?\s?(?:mg|mcg|ml|g|iu|%)[^\d]*?)?)\s+([\d,]+(?:\.\d+)?)\s*([a-z]{1,9}\.?)?\s+([\d,]+(?:\.\d+)?)(?:\s+([\d,]+(?:\.\d+)?))?\s*$/i);
  if (tm && (!tm[3] || UNIT_RE.test(tm[3]))) {
    const { name: nm, spec } = splitSpec(tm[1], "");
    return { name: nm, spec, qty: num(tm[2]), unit: tm[3] || "", rate: num(tm[4]), amount: tm[5] ? num(tm[5]) : null };
  }
  // "name - qty unit" (RFQ without rates)
  const qm2 = l.match(/^(.*?[a-z].*?)\s*[-–:]\s*([\d,]+(?:\.\d+)?)\s*([a-z]{1,9}\.?)\s*$/i);
  if (qm2 && UNIT_RE.test(qm2[3])) {
    const { name: nm, spec } = splitSpec(qm2[1], "");
    return { name: nm, spec, qty: num(qm2[2]), unit: qm2[3], rate: null, amount: null };
  }
  return null;
}

export function textToItems(text) {
  const lines = String(text || "").split(/\n/);
  const rows = lines.map(splitColumns);
  const viaTable = rowsToItems(rows);
  if (viaTable.items.length) return viaTable.items;
  const items = [];
  for (const l of lines) { const it = freeLineItem(l); if (it && it.name) items.push(it); }
  return items;
}

/* ---------------- terms ---------------- */

export function extractTerms(text) {
  const lines = String(text || "").split(/\n/);
  const terms = {};
  for (const t of TERMS) {
    const v = lineValue(lines, t.syn);
    if (v && v.length < 400) terms[t.key] = v.replace(/\s+/g, " ").trim();
  }
  // Incoterms written without a label, e.g. "Price: CIF Mumbai"
  if (!terms.shipment) {
    const m = String(text).match(/\b(EXW|FCA|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP|Ex[-\s]?works)\b[^\n,.;]{0,30}/i);
    if (m) terms.shipment = m[0].trim();
  }
  return terms;
}

export function rowsToTerms(rows) {
  const lines = rows.map((r) => r.filter((c) => String(c ?? "").trim() !== "").map((c, i) => (i === 0 ? String(c).trim().replace(/[:\s]*$/, ":") : String(c).trim())).join(" "));
  return extractTerms(lines.join("\n"));
}

/* ---------------- whole document ---------------- */

export function parseText(text, hintKind) {
  const clean = String(text || "").replace(/\r/g, "").replace(/ /g, " ");
  const lines = clean.split("\n").map((l) => l.replace(/\s+$/, ""));
  const det = detectKind(clean);
  const kind = hintKind || det.kind || "rfq";
  const doc = {
    kind,
    detectedKind: det.kind,
    docNo: lineValue(lines, DOCNO_LABELS[kind] || []).split(/\s+dated?\b/i)[0].replace(/[,;]$/, ""),
    date: findDate(lines, kind),
    party: lineValue(lines, PARTY_LABELS[kind] || []).replace(/^m\/s\.?\s*/i, ""),
    ref: lineValue(lines, REF_LABELS[kind] || []),
    currency: detectCurrency(clean),
    items: textToItems(clean),
    terms: extractTerms(clean),
    rawText: clean,
  };
  if (doc.ref && doc.ref === doc.docNo) doc.ref = "";
  return doc;
}

export function parseRows(rows, hintKind, sheetText) {
  const text = sheetText || rows.map((r) => r.map((c) => String(c ?? "")).join("  |  ")).join("\n");
  const base = parseText(text, hintKind);
  const { items } = rowsToItems(rows);
  if (items.length) base.items = items;
  const t = rowsToTerms(rows);
  base.terms = { ...base.terms, ...t };
  return base;
}

// Minimal RFC 822 / MIME parser for .eml files: headers, plain-text body and base64 attachments.
export function parseEml(raw) {
  const s = String(raw).replace(/\r\n/g, "\n");
  const split = s.indexOf("\n\n");
  const head = s.slice(0, split), body = s.slice(split + 2);
  const headers = {};
  head.replace(/\n[ \t]+/g, " ").split("\n").forEach((l) => { const i = l.indexOf(":"); if (i > 0) headers[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); });
  const out = { subject: decodeWords(headers.subject || ""), from: decodeWords(headers.from || ""), date: headers.date || "", text: "", attachments: [] };
  walk(headers["content-type"] || "text/plain", headers["content-transfer-encoding"] || "", body, out);
  return out;
}
function walk(ctype, enc, body, out) {
  const bm = ctype.match(/boundary="?([^";]+)"?/i);
  if (/multipart\//i.test(ctype) && bm) {
    const parts = body.split("--" + bm[1]).slice(1);
    for (const p of parts) {
      if (p.startsWith("--")) break;
      const i = p.indexOf("\n\n");
      const h = {};
      p.slice(0, i).replace(/\n[ \t]+/g, " ").split("\n").forEach((l) => { const k = l.indexOf(":"); if (k > 0) h[l.slice(0, k).trim().toLowerCase()] = l.slice(k + 1).trim(); });
      walk(h["content-type"] || "text/plain", h["content-transfer-encoding"] || "", p.slice(i + 2), out, h);
    }
    return;
  }
  const h = arguments[4] || {};
  const disp = h["content-disposition"] || "";
  const fname = (disp.match(/filename="?([^";]+)"?/i) || ctype.match(/name="?([^";]+)"?/i) || [])[1];
  if (fname || /attachment/i.test(disp)) {
    out.attachments.push({ name: decodeWords(fname || "attachment"), type: ctype.split(";")[0].trim(), base64: /base64/i.test(enc) ? body.replace(/\s+/g, "") : null, text: /base64/i.test(enc) ? null : body });
    return;
  }
  if (/text\/plain/i.test(ctype) || (/text\/html/i.test(ctype) && !out.text)) {
    let t = body;
    if (/quoted-printable/i.test(enc)) t = t.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, x) => String.fromCharCode(parseInt(x, 16)));
    else if (/base64/i.test(enc) && typeof atob === "function") { try { t = decodeURIComponent(escape(atob(t.replace(/\s+/g, "")))); } catch { /* keep raw */ } }
    if (/text\/html/i.test(ctype)) t = t.replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, "  |  ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    out.text = /text\/plain/i.test(ctype) ? t : out.text || t;
  }
}
function decodeWords(s) {
  return String(s).replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_, cs, e, t) => {
    try {
      if (e.toUpperCase() === "B" && typeof atob === "function") return decodeURIComponent(escape(atob(t)));
      return t.replace(/_/g, " ").replace(/=([0-9A-F]{2})/gi, (__, x) => String.fromCharCode(parseInt(x, 16)));
    } catch { return t; }
  });
}

/* ---------------- layout-aware reading (all sources) ---------------- */

const TERM_KEYS = new Set(TERMS.map((t) => t.key));

/**
 * The main entry point. Reads positioned lines (PDF), spreadsheet rows or plain text with the layout engine,
 * runs the older text rules as a second opinion, keeps whichever item list is more complete and
 * arithmetically consistent, then validates and repairs the result.
 * @param {{lines?, rows?, text?}} src
 * @param {string} hintKind
 * @param {{ourNames?: string[]}} ctx
 */
export function smartParse(src, hintKind, ctx = {}) {
  const lines = src.lines || (src.rows ? rowsToLines(src.rows) : textToLines(src.text || ""));
  const cut = boilerplateStart(lines);
  const mainText = src.text && !src.lines ? src.text : linesToText(lines.filter((l) => l.idx < cut));
  const textKind = detectKind(mainText);
  const lay = parseLayout(lines, hintKind, { ...ctx, textKind });
  const kind = hintKind || lay.kind || textKind.kind || "rfq";
  const legacy = src.rows ? parseRows(src.rows, kind) : parseText(mainText, kind);
  const doc = { ...lay, kind, detectedKind: lay.detectedKind || textKind.kind };
  for (const f of ["docNo", "date", "party", "ref", "currency"]) if (!doc[f] && legacy[f]) doc[f] = legacy[f];
  if (!doc.currency) doc.currency = detectCurrency(mainText);
  if (doc.ref && doc.ref === doc.docNo) doc.ref = "";
  // positioned PDFs: the layout reader alone (the flat-text rules misread label/value grids)
  if (!src.lines) for (const [k, v] of Object.entries(legacy.terms || {})) if (TERM_KEYS.has(k) && !doc.terms[k] && v && v.length <= 160) doc.terms[k] = v;
  const a = validateDoc({ items: (lay.items || []).map((i) => ({ ...i })), terms: {} });
  const b = validateDoc({ items: (legacy.items || []).map((i) => ({ ...i })), terms: {} });
  const layoutSolid = a.items.length && a.items.every((i) => i.name && i.qty !== null);
  doc.items = !layoutSolid && itemsScore(b.items) > itemsScore(a.items) ? legacy.items : lay.items;
  doc.reader = doc.items === lay.items ? "layout" : "text";
  doc.rawText = src.text && !src.lines ? src.text : lay.rawText;
  return validateDoc(doc);
}
