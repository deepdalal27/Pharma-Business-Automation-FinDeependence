// Optional AI reader: sends a PDF, image or text to Claude and gets back the order document as JSON.
// The API key is stored only in this browser (localStorage) and is never synced or committed.
import { TERMS, num } from "./reconcile.js";

const SDK_URL = "https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.11.0/+esm";
const KEY = "pod.ai";

export function aiSettings() {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; }
}
export function saveAiSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ }
}
export function aiEnabled() {
  const s = aiSettings();
  return !!(s.enabled && s.apiKey);
}

const str = { type: "string" };
const termProps = Object.fromEntries(TERMS.map((t) => [t.key, str]));
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "docNo", "date", "party", "ref", "rfqRef", "currency", "partyGstin", "vendorCode", "deliveryState", "billTo", "shipTo", "items", "terms"],
  properties: {
    kind: { type: "string", enum: ["rfq", "quotation", "po", "so"] },
    docNo: str, date: str, party: str, ref: str, rfqRef: str, currency: str, partyGstin: str, vendorCode: str, deliveryState: str, billTo: str, shipTo: str,
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["name", "code", "hsn", "spec", "specNo", "pack", "qty", "unit", "rate", "amount", "gst", "schedule"],
        properties: { name: str, code: str, hsn: str, spec: str, specNo: str, pack: str, qty: str, unit: str, rate: str, amount: str, gst: str, schedule: str },
      },
    },
    terms: { type: "object", additionalProperties: false, required: TERMS.map((t) => t.key), properties: termProps },
  },
};

const SYSTEM = `You extract data from pharmaceutical trade documents: RFQs (request for quotation / enquiry), quotations, purchase orders and sales orders.
Return exactly what the document says; do not invent or correct values. Use "" for anything not stated.
- kind: rfq, quotation, po (purchase order received from a customer) or so (sales order / order acknowledgement).
- docNo: this document's own number. ref: the number of the earlier document it refers to (RFQ no. for a quotation, quotation no. for a PO, PO no. for an SO).
- party: the customer company name. date: as written. currency: ISO code (INR, USD, EUR…).
- rfqRef: the RFQ / enquiry number this document belongs to, if printed. partyGstin: the customer's GSTIN. vendorCode: our supplier code at the customer. deliveryState: e.g. "24-Gujarat". billTo / shipTo: the address blocks, lines separated by "\n".
- items: one entry per line item. name = product/molecule with strength only (e.g. "Paracetamol 500mg") — never quantities, units, prices, codes or labels; spec = quality/grade/pharmacopoeia (IP, BP, USP, Ph.Eur, in-house…); code = item/material code; hsn = HSN/SAC code; specNo = the buyer's specification number; pack = pack size; qty, rate, amount = plain numbers without separators or currency (rate = basic price per unit before tax, amount = qty × rate before tax — never a tax line or total); unit = unit of quantity (KG, NOS…); gst = total GST % (CGST + SGST, or IGST); schedule = delivery date of the line.
- Tax lines (CGST, SGST, IGST, "State GST", "Central GST"), freight and sub-totals are never items.
- terms: payment, delivery (lead time/schedule), shipment (Incoterms / price basis), dispatch (mode of dispatch), destination, freight, insurance, taxes, packing, shelfLife, documents, validity, warranty, other — copy the wording from the document's order details. Ignore the general printed terms-and-conditions pages.`;

export async function aiExtract({ kind, base64, mediaType, text, hintKind }) {
  const s = aiSettings();
  if (!s.apiKey) throw new Error("No API key set");
  const { default: Anthropic } = await import(SDK_URL);
  const client = new Anthropic({ apiKey: s.apiKey, dangerouslyAllowBrowser: true });
  const content = [];
  if (kind === "pdf") content.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: base64 } });
  if (kind === "image") content.push({ type: "image", source: { type: "base64", media_type: mediaType, data: base64 } });
  content.push({ type: "text", text: (kind === "text" ? "Document text:\n\n" + text + "\n\n" : "") + "Extract the order document." + (hintKind ? ` The user says this is a ${hintKind}.` : "") });

  const res = await client.beta.messages.create({
    model: s.model || "claude-opus-5-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
    messages: [{ role: "user", content }],
  });
  if (res.stop_reason === "refusal") throw new Error("The AI declined to read this document");
  if (res.stop_reason === "max_tokens") throw new Error("Document too long for one AI pass");
  const textBlock = res.content.find((b) => b.type === "text");
  if (!textBlock) throw new Error("Empty AI response");
  const d = JSON.parse(textBlock.text);
  const terms = {};
  for (const [k, v] of Object.entries(d.terms || {})) if (v && String(v).trim()) terms[k] = String(v).trim();
  return {
    kind: hintKind || d.kind, detectedKind: d.kind,
    docNo: d.docNo, date: d.date, party: d.party, ref: d.ref, rfqRef: d.rfqRef || "", currency: d.currency, partyGstin: d.partyGstin || "", vendorCode: d.vendorCode || "", deliveryState: d.deliveryState || "",
    billTo: String(d.billTo || "").split("\n").map((x) => x.trim()).filter(Boolean), shipTo: String(d.shipTo || "").split("\n").map((x) => x.trim()).filter(Boolean),
    items: (d.items || []).map((i) => ({ name: i.name, code: i.code, hsn: i.hsn, spec: i.spec, specNo: i.specNo, pack: i.pack, qty: num(i.qty), unit: i.unit, rate: num(i.rate), amount: num(i.amount), gst: num(i.gst), schedule: i.schedule })),
    terms, rawText: text || "", aiRead: true,
  };
}
