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

/**
 * Decide what to do with the documents read from one email.
 * Only RFQs and purchase orders with at least one item are filed automatically; anything else waits for review.
 * @param {Array<{doc, warnings}>} results  output of readMail()
 * @returns {{status: "file"|"review"|"ignore", docs: Array<{doc, warnings}>, reason: string}}
 */
export function decide(results) {
  const withItems = (results || []).filter((r) => r.doc && r.doc.items && r.doc.items.length);
  const considered = withItems.length ? withItems : (results || []).filter((r) => r.doc && r.doc.detectedKind);
  if (!considered.length) return { status: "ignore", docs: [], reason: "No RFQ or purchase order found in this email" };
  for (const r of considered) r.doc.kind = r.doc.detectedKind || r.doc.kind || "rfq";
  const auto = considered.every((r) => r.doc.items.length && ["rfq", "po"].includes(r.doc.detectedKind));
  if (auto) return { status: "file", docs: considered, reason: "" };
  const why = !withItems.length ? "No items could be read — please check"
    : considered.some((r) => !r.doc.detectedKind) ? "Type of document not clear — please confirm"
    : "Looks like a quotation or sales order, not an RFQ / PO — please confirm";
  return { status: "review", docs: considered, reason: why };
}

/** Keep stored copies small: the original text is cut, the rest of the document is kept. */
export function trimDoc(doc, max = 20000) {
  const d = { ...doc };
  if (d.rawText && d.rawText.length > max) d.rawText = d.rawText.slice(0, max);
  return d;
}

/** Short summary line for the inbox list. */
export function summary(rec) {
  if (rec.status === "filed") return (rec.filed || []).map((f) => `${f.kindLabel || f.kind} ${f.docNo || ""}`.trim()).join(", ");
  return rec.reason || "";
}
