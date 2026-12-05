// Reading RFQs and purchase orders that arrive by email. Pure helpers shared by the browser app, the Google
// Apps Script (Gmail) and the GitHub Action (Yahoo / any IMAP mailbox). No DOM, no network.

/** Words that make an email worth reading. Kept as a source string so the Apps Script can embed the same rule. */
export const RELEVANT_SRC = String.raw`\b(rfq|r\.f\.q|enquiry|inquiry|quotation|quote|purchase\s*order|p\.?\s?o\.?\s*(no|number|#)|indent|requirement|tender|order\s*(no|number|#|confirm|placed)|request\s+for\s+(quotation|quote|proposal))\b`;
export const RELEVANT = new RegExp(RELEVANT_SRC, "i");

/** Attachments the readers understand. Images only count when they are large enough not to be a logo. */
export const DOC_EXT = ["pdf", "xlsx", "xls", "xlsm", "ods", "csv", "eml", "txt", "htm", "html"];
export const IMG_EXT = ["png", "jpg", "jpeg", "webp"];
export const MAX_ATTACHMENT = 8 * 1024 * 1024;
const extOf = (n) => (String(n || "").toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";

export function usefulAttachment(name, type, size) {
  const e = extOf(name);
  if (size > MAX_ATTACHMENT) return false;
  if (DOC_EXT.includes(e) || type === "application/pdf") return true;
  return (IMG_EXT.includes(e) || /^image\//.test(type || "")) && size > 40 * 1024;
}
export const isDocAttachment = (name, type) => DOC_EXT.includes(extOf(name)) || type === "application/pdf";

/** Should this email be passed on to the app at all? */
export function relevantMail({ subject = "", text = "", attachments = [] }) {
  const names = attachments.map((a) => a.name || "").join(" ");
  return RELEVANT.test(`${subject}\n${names}\n${String(text).slice(0, 6000)}`) || attachments.some((a) => isDocAttachment(a.name, a.type));
}

/** "Ravi Shah <ravi@acme.com>" → { name, email } */
export function parseAddress(s) {
  const str = String(s || "").trim();
  const m = str.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1].trim(), email: m[2].trim().toLowerCase() };
  const e = (str.match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0].toLowerCase();
  return { name: "", email: e };
}

// A customer asking for a price ("Quotation required", "Rate required", "send your best price") is an RFQ,
// even though the word "quotation" is in it. Emails come from customers, so they are never our own quotation / SO.
export const ASKS_PRICE = /(quotation|quote|rates?|prices?|offer)\s*(is\s+|are\s+)?(require|request|need|want)|\b(send|share|give)\s+(us\s+)?(your\s+)?(best\s+|lowest\s+)?(quotation|quote|rates?|prices?|offer)|\bbest\s+(rates?|prices?)\b|\bkindly\s+quote\b|\bplease\s+quote\b|\benquiry\b|\binquiry\b|\brfq\b|\brequirement\b/i;
const SAYS_PO = /purchase\s*order|\bp\.?\s?o\.?\s*(no|number|#|date)\b|\bpo\s*[-:#]?\s*\d|order\s+(is\s+)?(placed|confirmed)|please\s+supply/i;

/** Does the email itself (subject, body, file names — not the attachment contents) talk about an order or enquiry? */
export const mentionsOrder = ({ subject = "", text = "", names = "" }) => RELEVANT.test(`${subject}\n${names}\n${String(text).slice(0, 6000)}`) || ASKS_PRICE.test(`${subject}\n${String(text).slice(0, 3000)}`);

/** What the email says it is, from its own words: "rfq", "po" or null. */
export function mailKind({ subject = "", text = "", names = "" }) {
  const head = `${subject}\n${names}\n${String(text).slice(0, 3000)}`;
  const po = SAYS_PO.test(head), rfq = ASKS_PRICE.test(head);
  if (po && !rfq) return "po";
  if (rfq && !po) return "rfq";
  if (po && rfq) return SAYS_PO.test(subject) ? "po" : ASKS_PRICE.test(subject) ? "rfq" : null;
  return null;
}

/**
 * Decide what to do with the documents read from one email.
 * Only RFQs and purchase orders with at least one item are filed automatically; anything else waits for a decision,
 * and emails that do not talk about an order at all (bank / broker statements, newsletters…) are set aside.
 * @param {Array<{doc, warnings}>} results  output of readMail()
 * @param {{subject?, text?, names?}} mail  the email's own words
 * @returns {{status: "file"|"review"|"ignore", docs: Array<{doc, warnings}>, reason: string, guess: string|null}}
 */
export function decide(results, mail = null) {
  const about = mail ? mentionsOrder(mail) : true;
  const said = mail ? mailKind(mail) : null;
  const withItems = (results || []).filter((r) => r.doc && r.doc.items && r.doc.items.length);
  let considered = withItems.length ? withItems : (results || []).filter((r) => r.doc && r.doc.detectedKind);
  for (const r of considered) {
    let k = r.doc.detectedKind;
    // in an email from a customer, "quotation" / "sales order" means they are asking for one, or sending an order
    if (mail && (k === "quotation" || k === "so")) k = said || (k === "quotation" ? "rfq" : "po");
    if (mail && !k && said) k = said;
    r.doc.detectedKind = k || null;
    r.doc.kind = k || r.doc.kind || "rfq";
  }
  if (!about && !considered.some((r) => r.doc.detectedKind)) considered = [];
  if (!considered.length) return { status: "ignore", docs: [], reason: about ? "Nothing readable found in this email" : "Not about an order or enquiry", guess: null };
  const guess = considered[0].doc.detectedKind || said || null;
  const auto = considered.every((r) => r.doc.items.length && ["rfq", "po"].includes(r.doc.detectedKind));
  if (auto) return { status: "file", docs: considered, reason: "", guess };
  const why = !withItems.length ? "no-items" : !guess ? "unclear" : "unsure";
  return { status: "review", docs: considered, reason: why, guess };
}

/* ---------------- who sent it ---------------- */

const FREE_MAIL = /^(gmail|googlemail|yahoo|ymail|rocketmail|hotmail|outlook|live|msn|rediffmail|rediff|icloud|me|aol|proton|protonmail|zoho|zohomail|mail|gmx|yandex|in)\./i;
const COMPANYISH = /\b(ltd|limited|pvt|private|llp|inc|corp|corporation|pharma|pharmaceuticals?|biotech|bio|industries|laborator(y|ies)|labs?|healthcare|life\s*sciences|chemicals?|chem|enterprises?|traders|trading|company|co\.|group|exports?|impex|agencies|drugs|remedies|formulations|organics|international|bank|finance|securities|capital|broking)\b/i;
const DOMAIN_WORDS = ["pharmaceuticals", "pharma", "biotech", "healthcare", "lifesciences", "sciences", "life", "industries", "laboratories", "labs", "chemicals", "chem", "enterprises", "exports", "international", "india", "global", "group", "remedies", "organics", "drugs", "formulations", "impex", "trading", "traders", "medical", "medicare", "bio"];
const title = (s) => s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());

/** "concordbiotech.com" → "Concord Biotech" */
export function companyFromDomain(email) {
  const dom = String(email || "").toLowerCase().split("@")[1] || "";
  if (!dom || FREE_MAIL.test(dom)) return "";
  let w = dom.split(".")[0].replace(/[-_]+/g, " ");
  for (const k of DOMAIN_WORDS) w = w.replace(new RegExp(`(\\w)(${k})(?=\\b|\\s|$)`, "g"), "$1 $2");
  return title(w.replace(/\s+/g, " ").trim());
}

/**
 * The customer company behind an email: a company-like line in the signature, a company-like sender name,
 * the business domain, or (for Gmail / Yahoo senders) the sender's name.
 */
export function companyFromMail({ from = "", text = "" }) {
  const { name, email } = parseAddress(from);
  const lines = String(text || "").split(/\n/).map((l) => l.replace(/[*_|]+/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean);
  const sig = lines.slice(-30).reverse().concat(lines.slice(0, 6));
  const fromSig = sig.find((l) => l.length >= 4 && l.length <= 60 && COMPANYISH.test(l) && !/[@:]|https?:|www\.|dear|regards|thank|subject|from|sent|please|kindly|\d{5,}/i.test(l) && /[a-z]{3}/i.test(l));
  if (fromSig) return fromSig.replace(/^(for|from|m\/s\.?)\s+/i, "").replace(/[,.]+$/, "");
  if (name && (COMPANYISH.test(name) || (name === name.toUpperCase() && /[A-Z]{3}/.test(name)))) return title(name);
  return companyFromDomain(email) || name || email;
}
/** Is this "party" really a person / an address rather than a company? */
export const notACompany = (party, from = "") => {
  const p = String(party || "").trim();
  if (!p || /@|<|>/.test(p) || /^(sir|madam|team|purchase|dear)\b/i.test(p)) return true;
  const { name } = parseAddress(from);
  return !!name && p.toLowerCase() === name.toLowerCase() && !COMPANYISH.test(p);
};

/** A short description of a document for the inbox: what, from whom, which products. */
export function brief(doc) {
  const items = (doc.items || []).filter((i) => i.name).map((i) => ({ name: String(i.name).slice(0, 80), qty: i.qty ?? null, unit: i.unit || "" }));
  return { kind: doc.kind, docNo: doc.docNo || "", party: doc.party || "", items: items.slice(0, 6), count: items.length };
}

/** Keep stored copies small: the original text is cut, the rest of the document is kept. */
export function trimDoc(doc, max = 20000) {
  const d = { ...doc };
  if (d.rawText && d.rawText.length > max) d.rawText = d.rawText.slice(0, max);
  return d;
}

