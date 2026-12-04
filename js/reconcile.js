// Reconciliation engine: compares two order documents (RFQ ↔ Quotation, Quotation ↔ PO, PO ↔ SO)
// item by item (name, strength, quality/grade, qty, unit, rate, amount) and term by term
// (payment, delivery, shipment, …). Pure functions only, so it runs in the browser and in node tests.

export const KINDS = {
  rfq: { label: "RFQ", long: "Request for Quotation", from: "Customer" },
  quotation: { label: "Quotation", long: "Quotation", from: "Us" },
  po: { label: "Purchase Order", long: "Purchase Order", from: "Customer" },
  so: { label: "Sales Order", long: "Sales Order", from: "Us" },
};
export const KIND_ORDER = ["rfq", "quotation", "po", "so"];

// Each reconciliation stage compares the new document (right) with the one before it (left).
export const STAGES = [
  { id: "quotation", left: "rfq", right: "quotation", title: "RFQ ↔ Quotation", hint: "Did we quote everything the customer asked for, in the asked quantity and quality?" },
  { id: "po", left: "quotation", right: "po", title: "Quotation ↔ Purchase Order", hint: "Does the customer's PO match exactly what we quoted?" },
  { id: "so", left: "po", right: "so", title: "Purchase Order ↔ Sales Order", hint: "Does our Sales Order match the customer's PO exactly?" },
];

export const TERMS = [
  { key: "payment", label: "Payment terms", critical: true, syn: ["payment terms", "payment term", "terms of payment", "payment", "credit terms", "credit period", "credit"] },
  { key: "delivery", label: "Delivery / lead time", critical: true, syn: ["delivery schedule", "delivery period", "delivery time", "delivery date", "lead time", "delivery", "dispatch schedule"] },
  { key: "shipment", label: "Shipment / Incoterms", critical: true, syn: ["incoterms", "incoterm", "inco terms", "price basis", "shipment terms", "shipment", "ship via", "shipping terms", "shipping"] },
  { key: "dispatch", label: "Mode of dispatch", critical: false, syn: ["mode of dispatch", "mode of despatch", "dispatch mode", "mode of shipment", "mode of transport", "transport mode", "dispatch through"] },
  { key: "destination", label: "Destination / delivery place", critical: false, syn: ["port of discharge", "port of destination", "place of delivery", "delivery address", "destination", "ship to", "consignee"] },
  { key: "freight", label: "Freight", critical: false, syn: ["freight charges", "freight", "transport charges", "transportation"] },
  { key: "insurance", label: "Insurance", critical: false, syn: ["insurance", "transit insurance"] },
  { key: "taxes", label: "Taxes / GST", critical: true, syn: ["taxes", "tax", "gst", "igst", "duties", "duty"] },
  { key: "packing", label: "Packing", critical: false, syn: ["packing details", "packaging", "packing", "pack"] },
  { key: "shelfLife", label: "Shelf life / expiry", critical: true, syn: ["remaining shelf life", "shelf life", "shelf-life", "expiry", "expiry date"] },
  { key: "documents", label: "Documents required", critical: false, syn: ["documents required", "documents", "document", "coa", "certificate of analysis"] },
  { key: "validity", label: "Quote validity", critical: false, syn: ["validity of offer", "offer validity", "quote validity", "quotation validity", "validity", "valid till", "valid until"] },
  { key: "warranty", label: "Warranty / claims", critical: false, syn: ["warranty", "guarantee", "claims", "rejection"] },
  { key: "other", label: "Other conditions", critical: false, syn: ["other conditions", "special conditions", "remarks", "terms and conditions", "note"] },
];

// Validity is a quotation-only term; it is checked against the PO date instead of compared as text.
const TEXT_COMPARE_SKIP = new Set(["validity"]);
const INFO_IF_ONE_SIDED = new Set(["dispatch", "destination", "documents", "other"]);

/* ---------------- normalisation helpers ---------------- */

export function num(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // take the first number only: "610 610000" (merged cells) must not become 610610000
  const s = String(v).replace(/(\d),(?=\d)/g, "$1").replace(/[₹$€£]|rs\.?|inr|usd/gi, " ");
  const m = s.match(/-?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
}

const UNIT_MAP = [
  [/^(nos?|numbers?|pcs?|pieces?|units?|ea|each)$/, "nos"],
  [/^(kgs?|kilograms?|kilos?)$/, "kg"],
  [/^(g|gm|gms|grams?)$/, "g"],
  [/^(mt|tons?|tonnes?|metric tons?)$/, "mt"],
  [/^(l|ltrs?|litres?|liters?)$/, "l"],
  [/^(ml|millilitres?|milliliters?)$/, "ml"],
  [/^(box|boxes|bx)$/, "box"],
  [/^(strips?|stp)$/, "strip"],
  [/^(bottles?|btls?)$/, "bottle"],
  [/^(vials?)$/, "vial"],
  [/^(amps?|ampoules?|ampules?)$/, "ampoule"],
  [/^(packs?|pkts?|packets?)$/, "pack"],
  [/^(drums?)$/, "drum"],
  [/^(bags?)$/, "bag"],
  [/^(cartons?|ctns?|cases?)$/, "carton"],
  [/^(tabs?|tablets?)$/, "tab"],
  [/^(caps?|capsules?)$/, "cap"],
];
export function normUnit(u) {
  const s = String(u || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!s) return "";
  for (const [re, v] of UNIT_MAP) if (re.test(s)) return v;
  return s;
}

const PHARMACOPOEIA = ["ip", "bp", "usp", "ep", "jp", "nf", "ph eur", "phEur", "inhouse", "in-house", "ihs"];

export function normName(name) {
  return String(name || "")
    .toLowerCase()
    .replace(/(\d+(?:\.\d+)?)\s*(mg|mcg|µg|g|gm|ml|iu|%|w\/w|w\/v|kg|l)\b/g, (_, n, u) => n + (u === "gm" ? "g" : u === "µg" ? "mcg" : u))
    .replace(/\b(tablets?|tabs?)\b/g, "tab")
    .replace(/\b(capsules?|caps?)\b/g, "cap")
    .replace(/\b(injections?|inj)\b/g, "inj")
    .replace(/\b(syrups?|syp)\b/g, "syp")
    .replace(/\b(hydrochloride|hcl)\b/g, "hcl")
    .replace(/\b(api|bulk drug|powder|pure|grade)\b/g, " ")
    .replace(/[^a-z0-9.%/]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Strengths such as "500mg", "10ml", "1.5%" — if both items state one and they differ, it is a different item.
export function strengths(name) {
  const n = normName(name);
  return (n.match(/\d+(?:\.\d+)?(?:mg|mcg|g|ml|iu|%|kg|l)\b/g) || []).sort();
}

function tokens(s) {
  return normName(s).split(" ").filter((t) => t && !PHARMACOPOEIA.includes(t));
}

export function nameSimilarity(a, b) {
  const A = tokens(a), B = tokens(b);
  if (!A.length || !B.length) return 0;
  const setB = new Set(B);
  let common = 0;
  for (const t of new Set(A)) if (setB.has(t)) common++;
  let score = (2 * common) / (new Set(A).size + setB.size);
  // Allow small spelling slips on the main (first) word, e.g. "paracetamol" vs "paracetemol".
  if (A[0] !== B[0] && A[0].length > 4 && B[0].length > 4 && levenshtein(A[0], B[0]) <= 2) score += 0.25;
  return Math.min(1, score);
}

export function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

export function normSpec(s) {
  return String(s || "").toLowerCase().replace(/ph\.?\s*eur\.?/g, "ep").replace(/[^a-z0-9]+/g, " ").trim();
}
function specCodes(s) {
  const t = " " + normSpec(s) + " ";
  return ["ip", "bp", "usp", "ep", "jp", "nf"].filter((c) => t.includes(" " + c + " "));
}

export function normText(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/\bex[\s-]?works\b/g, "exw")
    .replace(/\bfree on board\b/g, "fob")
    .replace(/\bcost,? insurance (and|&) freight\b/g, "cif")
    .replace(/\badvance\b/g, "advance")
    .replace(/\b(days?|dys)\b/g, "days")
    .replace(/\b(weeks?|wks?)\b/g, "weeks")
    .replace(/\b(months?)\b/g, "months")
    .replace(/[^a-z0-9%]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const INCOTERMS = [["exw", /\bex\s*works\b/g], ["fca", /\bfree carrier\b/g], ["fas", /\bfree alongside ship\b/g], ["fob", /\bfree on board\b/g], ["cfr", /\bcost (and|&) freight\b|\bc\s*&\s*f\b|\bcnf\b/g],
  ["cif", /\bcost,? insurance (and|&) freight\b/g], ["cpt", /\bcarriage paid to\b/g], ["cip", /\bcarriage (and|&) insurance paid( to)?\b/g], ["dap", /\bdelivered at place\b/g], ["dpu", /\bdelivered at place unloaded\b/g], ["ddp", /\bdelivered duty paid\b/g], ["for", /\bfree on rail\b|\bf\.o\.r\.?/g]];

// Wording-insensitive form of a term: Incoterm names become codes, portal codes such as "-PT60" go,
// repeated words collapse ("Delivered At Place-DAP" ≡ "Delivered At Place").
export function termKey(s) {
  let t = String(s || "").toLowerCase();
  t = t.replace(/[-–\s]+(pt|pay|pmt)\d+\b/g, " ");
  for (const [code, re] of INCOTERMS) t = t.replace(re, " " + code + " ");
  t = normText(t);
  const seen = new Set();
  return t.split(" ").filter((w) => w && !["the", "of", "from", "a", "an", "at", "to", "by", "on", "in", "and"].includes(w) && !seen.has(w) && seen.add(w)).join(" ");
}

/** "same" | "similar" (same figures, nearly the same words) | "different" */
export function termCompare(a, b) {
  if (normText(a) === normText(b)) return "same";
  const ka = termKey(a), kb = termKey(b);
  if (ka === kb) return "same";
  const A = new Set(ka.split(" ")), B = new Set(kb.split(" "));
  if ([...A].every((w) => B.has(w)) || [...B].every((w) => A.has(w))) {
    const na = numbersIn(ka), nb = numbersIn(kb);
    const [small, big] = na.length <= nb.length ? [na, nb] : [nb, na];
    if (small.every((n) => big.includes(n))) return Math.min(A.size, B.size) / Math.max(A.size, B.size) >= 0.6 ? "same" : "similar";
  }
  let common = 0; for (const w of A) if (B.has(w)) common++;
  const dice = (2 * common) / (A.size + B.size);
  const na = numbersIn(ka).sort().join(), nb = numbersIn(kb).sort().join();
  if (dice >= 0.75 && na === nb) return "similar";
  return "different";
}

function numbersIn(s) {
  return (String(s || "").match(/\d+(?:\.\d+)?/g) || []).map(Number);
}

export function fmtNum(v, dp = 2) {
  if (v === null || v === undefined || v === "") return "—";
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n.toLocaleString("en-IN", { maximumFractionDigits: dp, minimumFractionDigits: 0 });
}
function pct(a, b) {
  if (!a) return "";
  const p = ((b - a) / a) * 100;
  return ` (${p > 0 ? "+" : ""}${p.toFixed(1)}%)`;
}

/* ---------------- item matching ---------------- */

export function matchItems(leftItems = [], rightItems = []) {
  const pairs = [];
  const cands = [];
  leftItems.forEach((l, i) =>
    rightItems.forEach((r, j) => {
      let s = nameSimilarity(l.name, r.name);
      const sl = strengths(l.name), sr = strengths(r.name);
      const strengthClash = sl.length && sr.length && sl.join() !== sr.join();
      if (strengthClash) {
        // same molecule, different strength: pair them so the strength difference is reported clearly
        const strip = (n) => normName(n).replace(/\d+(?:\.\d+)?(?:mg|mcg|g|ml|iu|%|kg|l)\b/g, " ");
        s = nameSimilarity(strip(l.name), strip(r.name)) >= 0.8 ? 0.5 : s - 0.3;
      }
      if (l.code && r.code && String(l.code).trim().toLowerCase() === String(r.code).trim().toLowerCase()) s = Math.max(s, 0.95);
      cands.push({ i, j, s, strengthClash });
    })
  );
  cands.sort((a, b) => b.s - a.s);
  const usedL = new Set(), usedR = new Set();
  for (const c of cands) {
    if (c.s < 0.45 || usedL.has(c.i) || usedR.has(c.j)) continue;
    usedL.add(c.i); usedR.add(c.j);
    pairs.push({ left: leftItems[c.i], right: rightItems[c.j], li: c.i, ri: c.j, score: c.s, strengthClash: c.strengthClash });
  }
  // keep left-document order
  pairs.sort((a, b) => a.li - b.li);
  leftItems.forEach((l, i) => { if (!usedL.has(i)) pairs.push({ left: l, right: null, li: i, ri: -1, score: 0 }); });
  rightItems.forEach((r, j) => { if (!usedR.has(j)) pairs.push({ left: null, right: r, li: -1, ri: j, score: 0 }); });
  return pairs;
}

/* ---------------- date helpers ---------------- */

export function parseDate(s) {
  if (!s) return null;
  const str = String(s).trim();
  let m = str.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  m = str.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/);
  if (m) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(Date.UTC(y, +m[2] - 1, +m[1])); } // Indian dd/mm/yyyy
  const months = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
  m = str.toLowerCase().match(/(\d{1,2})(?:st|nd|rd|th)?[\s-]*([a-z]{3})[a-z]*[\s,-]*(\d{2,4})/);
  if (m && months.includes(m[2])) { const y = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return new Date(Date.UTC(y, months.indexOf(m[2]), +m[1])); }
  m = str.toLowerCase().match(/([a-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})/);
  if (m && months.includes(m[1])) return new Date(Date.UTC(+m[3], months.indexOf(m[1]), +m[2]));
  return null;
}
function validityDays(s) {
  const t = normText(s);
  const m = t.match(/(\d+)\s*(days|weeks|months)/);
  if (!m) return null;
  return +m[1] * (m[2] === "weeks" ? 7 : m[2] === "months" ? 30 : 1);
}

/* ---------------- document arithmetic ---------------- */

export function docTotal(doc) {
  return (doc?.items || []).reduce((s, it) => {
    const a = num(it.amount) ?? ((num(it.qty) ?? 0) * (num(it.rate) ?? 0));
    return s + (a || 0);
  }, 0);
}

export function selfCheck(doc) {
  const issues = [];
  if (!doc) return issues;
  (doc.items || []).forEach((it) => {
    const q = num(it.qty), r = num(it.rate), a = num(it.amount);
    if (q !== null && r !== null && a !== null) {
      const exp = q * r;
      if (Math.abs(exp - a) > Math.max(1, exp * 0.005))
        issues.push({ sev: "warn", field: "amount", item: it.name, msg: `${it.name}: amount ${fmtNum(a)} ≠ qty × rate (${fmtNum(q)} × ${fmtNum(r)} = ${fmtNum(exp)})` });
    }
  });
  return issues;
}

/* ---------------- stage reconciliation ---------------- */

function sevFor(stageId, field) {
  // RFQs often carry indicative or no rates, so rate differences against an RFQ are information only.
  if (stageId === "quotation" && field === "rate") return "info";
  return { qty: "crit", rate: "crit", spec: "crit", strength: "crit", missing: "crit", extra: "crit", unit: "warn", amount: "warn", currency: "crit" }[field] || "warn";
}

export function reconcileStage(stage, left, right) {
  const res = { stage: stage.id, ready: !!(left && right), rows: [], terms: [], issues: [], counts: { crit: 0, warn: 0, info: 0 }, status: "pending" };
  if (!res.ready) return res;
  const L = KINDS[stage.left].label, R = KINDS[stage.right].label;
  const add = (sev, field, msg, item) => { res.issues.push({ sev, field, msg, item }); res.counts[sev]++; };

  if (left.currency && right.currency && normText(left.currency) !== normText(right.currency))
    add(sevFor(stage.id, "currency"), "currency", `Currency differs: ${L} ${left.currency} vs ${R} ${right.currency}`);

  for (const p of matchItems(left.items || [], right.items || [])) {
    const row = { left: p.left, right: p.right, cells: {}, status: "ok" };
    const mark = (field, sev, msg) => { row.cells[field] = sev; add(sev, field, msg, (p.left || p.right).name); if (sev === "crit" || (sev === "warn" && row.status !== "crit")) row.status = sev; };
    if (!p.right) {
      row.status = "crit";
      add(sevFor(stage.id, "missing"), "missing", `"${p.left.name}" is in the ${L} but missing from the ${R}`, p.left.name);
    } else if (!p.left) {
      row.status = "crit";
      add(sevFor(stage.id, "extra"), "extra", `"${p.right.name}" is in the ${R} but was not in the ${L}`, p.right.name);
    } else {
      const nm = p.left.name;
      if (p.strengthClash) mark("strength", sevFor(stage.id, "strength"), `${nm}: strength differs — ${L} "${p.left.name}" vs ${R} "${p.right.name}"`);
      else if (normName(p.left.name) !== normName(p.right.name)) { row.cells.name = "info"; add("info", "name", `Item name worded differently — ${L} "${p.left.name}" vs ${R} "${p.right.name}" (matched as the same item)`, nm); }

      const ql = num(p.left.qty), qr = num(p.right.qty);
      if (ql !== null && qr !== null && Math.abs(ql - qr) > 1e-9) mark("qty", sevFor(stage.id, "qty"), `${nm}: quantity ${L} ${fmtNum(ql)} vs ${R} ${fmtNum(qr)}${pct(ql, qr)}`);
      else if ((ql === null) !== (qr === null)) mark("qty", "warn", `${nm}: quantity given in only one document (${L} ${fmtNum(ql)}, ${R} ${fmtNum(qr)})`);

      const ul = normUnit(p.left.unit), ur = normUnit(p.right.unit);
      if (ul && ur && ul !== ur) mark("unit", sevFor(stage.id, "unit"), `${nm}: unit ${L} "${p.left.unit}" vs ${R} "${p.right.unit}" — quantities may not be comparable`);

      const sl = normSpec(p.left.spec), sr = normSpec(p.right.spec);
      if (sl || sr) {
        const cl = specCodes(p.left.spec), cr = specCodes(p.right.spec);
        if (sl && sr && sl !== sr) mark("spec", cl.join() !== cr.join() ? "crit" : "warn", `${nm}: quality/grade ${L} "${p.left.spec}" vs ${R} "${p.right.spec}"`);
        else if (!sl || !sr) mark("spec", "warn", `${nm}: quality/grade stated only in the ${sl ? L : R} ("${p.left.spec || p.right.spec}")`);
      }

      const rl = num(p.left.rate), rr = num(p.right.rate);
      if (rl !== null && rr !== null && Math.abs(rl - rr) > 1e-6) mark("rate", sevFor(stage.id, "rate"), `${nm}: rate ${L} ${fmtNum(rl, 4)} vs ${R} ${fmtNum(rr, 4)}${pct(rl, rr)}`);
      else if (stage.id !== "quotation" && (rl === null) !== (rr === null)) mark("rate", "warn", `${nm}: rate given in only one document (${L} ${fmtNum(rl, 4)}, ${R} ${fmtNum(rr, 4)})`);

      const al = num(p.left.amount) ?? (ql !== null && rl !== null ? ql * rl : null);
      const ar = num(p.right.amount) ?? (qr !== null && rr !== null ? qr * rr : null);
      if (stage.id !== "quotation" && al !== null && ar !== null && Math.abs(al - ar) > 0.5 && !row.cells.qty && !row.cells.rate)
        mark("amount", sevFor(stage.id, "amount"), `${nm}: line amount ${L} ${fmtNum(al)} vs ${R} ${fmtNum(ar)}`);

      const gl = num(p.left.gst), gr = num(p.right.gst);
      if (gl !== null && gr !== null && Math.abs(gl - gr) > 1e-6) mark("gst", stage.id === "quotation" ? "warn" : "crit", `${nm}: GST ${L} ${gl}% vs ${R} ${gr}%`);
      const hl = String(p.left.hsn || "").replace(/\D/g, ""), hr = String(p.right.hsn || "").replace(/\D/g, "");
      if (hl && hr && !(hl.startsWith(hr) || hr.startsWith(hl))) mark("hsn", "warn", `${nm}: HSN code ${L} ${p.left.hsn} vs ${R} ${p.right.hsn}`);
      const cl2 = String(p.left.code || "").trim().toLowerCase(), cr2 = String(p.right.code || "").trim().toLowerCase();
      if (cl2 && cr2 && cl2 !== cr2) mark("code", "warn", `${nm}: item code ${L} ${p.left.code} vs ${R} ${p.right.code}`);
      const dl = parseDate(p.left.schedule), dr = parseDate(p.right.schedule);
      if (dl && dr && dl.getTime() !== dr.getTime()) mark("schedule", "warn", `${nm}: delivery schedule ${L} ${p.left.schedule} vs ${R} ${p.right.schedule}`);
    }
    res.rows.push(row);
  }

  if (stage.id !== "quotation") {
    const tl = docTotal(left), tr = docTotal(right);
    if (tl && tr && Math.abs(tl - tr) > 0.5) add("crit", "total", `Order value ${L} ${fmtNum(tl)} vs ${R} ${fmtNum(tr)}${pct(tl, tr)}`);
  }

  for (const t of TERMS) {
    if (TEXT_COMPARE_SKIP.has(t.key)) continue;
    const a = (left.terms || {})[t.key] || "", b = (right.terms || {})[t.key] || "";
    if (!a && !b) continue;
    const row = { key: t.key, label: t.label, left: a, right: b, status: "ok" };
    if (!a || !b) {
      // RFQs rarely spell out every term; a term we add in the quotation is expected. Dispatch mode and
      // destination are often printed by only one side's system.
      row.status = (stage.id === "quotation" && !a) || INFO_IF_ONE_SIDED.has(t.key) ? "info" : "warn";
      if (row.status === "warn") add("warn", "term", `${t.label}: stated in the ${a ? L : R} ("${a || b}") but not in the ${a ? R : L}`);
    } else {
      const cmp = termCompare(a, b);
      if (cmp === "similar") { row.status = "info"; add("info", "term", `${t.label} worded differently but equivalent — ${L} "${a}", ${R} "${b}"`); }
      else if (cmp === "different") {
        const na = numbersIn(a).join(), nb = numbersIn(b).join();
        const sev = t.critical ? "crit" : "warn";
        row.status = sev;
        add(sev, "term", `${t.label} do not match — ${L} says "${a}" but ${R} says "${b}"${na && nb && na !== nb ? " (figures differ)" : ""}`);
      }
    }
    res.terms.push(row);
  }

  // A PO dated after the quotation's validity has run out is a commercial red flag.
  if (stage.id === "po") {
    const qd = parseDate(left.date), pd = parseDate(right.date), vd = validityDays(left.terms?.validity);
    // validity written as a period ("30 days") or as a date ("02/12/26")
    const vDate = vd ? null : parseDate(left.terms?.validity);
    const exp = qd && vd ? new Date(qd.getTime() + vd * 86400000) : vDate;
    if (pd && exp && pd > exp) add("crit", "validity", `PO dated ${right.date} is after the quotation validity expired (${left.terms.validity}${vd ? " from " + left.date : ""})`);
    if (right.ref && left.docNo && !refMatch(right.ref, left.docNo))
      add("warn", "reference", `PO refers to quotation "${right.ref}" but the quotation number is "${left.docNo}"`);
    const qr = left.rfqRef || left.ref;
    if (right.rfqRef && qr && !refMatch(right.rfqRef, qr))
      add("warn", "reference", `PO quotes RFQ "${right.rfqRef}" but the quotation was against RFQ "${qr}"`);
  }
  if (stage.id === "so" && right.ref && left.docNo && !refMatch(right.ref, left.docNo))
    add("warn", "reference", `SO refers to PO "${right.ref}" but the PO number is "${left.docNo}"`);
  if (stage.id === "quotation" && right.ref && left.docNo && !refMatch(right.ref, left.docNo))
    add("warn", "reference", `Quotation refers to RFQ "${right.ref}" but the RFQ number is "${left.docNo}"`);
  if (left.party && right.party && !samePartyName(left.party, right.party))
    add("warn", "party", `Customer name differs: ${L} "${left.party}" vs ${R} "${right.party}"`);

  for (const d of [left, right]) for (const i of selfCheck(d)) add(i.sev, i.field, `${KINDS[d.kind]?.label || ""} arithmetic: ${i.msg}`, i.item);

  const order = { crit: 0, warn: 1, info: 2 };
  res.issues.sort((a, b) => order[a.sev] - order[b.sev]);
  res.status = res.counts.crit ? "mismatch" : res.counts.warn ? "review" : "matched";
  return res;
}

/** "RFQ-26-4018" matches "RM/Hetal/RFQ-26-4018"; "PO 140636870" matches "140636870". */
export function refMatch(a, b) {
  const x = normText(a).replace(/\s+/g, ""), y = normText(b).replace(/\s+/g, "");
  if (!x || !y) return true;
  return x.includes(y) || y.includes(x);
}

const PARTY_STOP = new Set(["ltd", "limited", "pvt", "private", "the", "m", "s", "co", "company", "inc", "llp", "india", "rm", "pm", "demo", "and"]);
/** "INTAS_RM" (portal account) and "Intas Pharmaceuticals Limited" are the same customer; "Beta Pharma Pvt Ltd" and
 *  "Sunrise Healthcare Pvt Ltd" are not (legal suffixes such as Pvt / Ltd never count as a match). */
export function samePartyName(a, b) {
  if (normText(a) === normText(b)) return true;
  const sig = (s) => normText(String(s).replace(/_/g, " ")).split(" ").filter((w) => w.length > 1 && !PARTY_STOP.has(w));
  const A = sig(a), B = sig(b);
  if (!A.length || !B.length) return false;
  if (A[0] === B[0] || (A[0].length > 4 && B[0].length > 4 && levenshtein(A[0], B[0]) <= 1)) return true;
  const SB = new Set(B);
  const common = [...new Set(A)].filter((w) => SB.has(w)).length;
  return (2 * common) / (new Set(A).size + SB.size) >= 0.5;
}

// A short fingerprint of both documents; a sign-off is only valid for the exact documents it was given on.
export function signature(left, right) {
  // new fields are appended only when present, so sign-offs given before they existed stay valid
  const extra = (i) => (i.gst != null || i.hsn || i.schedule ? [i.gst ?? null, i.hsn || "", i.schedule || ""] : []);
  const pick = (d) => d && JSON.stringify([d.docNo, d.date, d.party, d.currency, d.ref, (d.items || []).map((i) => [i.name, i.spec, i.qty, i.unit, i.rate, i.amount, ...extra(i)]), d.terms, ...(d.rfqRef ? [d.rfqRef] : [])]);
  const s = pick(left) + "|" + pick(right);
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(36);
}

export function reconcileDeal(deal) {
  const out = {};
  for (const st of STAGES) {
    const l = deal.docs?.[st.left], r = deal.docs?.[st.right];
    const res = reconcileStage(st, l, r);
    res.sig = res.ready ? signature(l, r) : null;
    out[st.id] = res;
  }
  return out;
}
