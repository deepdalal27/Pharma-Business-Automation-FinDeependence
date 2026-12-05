// Browser-side readers: PDF (pdf.js), Excel/CSV (SheetJS), email (.eml), text. Returns parsed order documents.
import { smartParse, parseEml } from "./parse.js";
import { buildLines, validateDoc } from "./layout.js";
import { aiEnabled, aiExtract } from "./ai.js";

// Our own company names, so the reader never takes us for the customer. Set by the app from Settings.
let readCtx = { ourNames: [] };
export function setReadContext(ctx) { readCtx = { ...readCtx, ...ctx }; }
const emptyDoc = (hintKind) => smartParse({ text: "" }, hintKind || "rfq", readCtx);
const aiDoc = (doc) => validateDoc(doc);

let pdfjs = null;
async function loadPdf() {
  if (!pdfjs) {
    pdfjs = await import("../vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  }
  return pdfjs;
}

// Positioned text: every text run with its x/y/width/font height, per page. layout.js turns this into lines
// of segments so tables and label/value forms can be read by position instead of by guessing from flat text.
export async function pdfPages(buf) {
  const lib = await loadPdf();
  const pdf = await lib.getDocument({ data: buf }).promise;
  const pages = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const h = Math.abs(it.transform[3]) || Math.abs(it.transform[0]) || it.height || 10;
      items.push({ x: it.transform[4], y: it.transform[5], w: it.width || it.str.length * h * 0.5, h, s: it.str });
    }
    pages.push({ height: vp.height, items });
  }
  return pages;
}

function sheetRows(buf, name) {
  const XLSX = window.XLSX;
  if (!XLSX) throw new Error("Spreadsheet reader not loaded");
  const wb = XLSX.read(buf, { type: "array", cellDates: false });
  // pick the sheet that looks most like an order (most non-empty cells)
  let best = null, bestN = -1;
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: false, defval: "" });
    const n = rows.reduce((s, r) => s + r.filter((c) => String(c).trim()).length, 0);
    if (n > bestN) { best = rows; bestN = n; }
  }
  return best || [];
}

const ext = (n) => (String(n).toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";

function b64ToBuf(b64) {
  const bin = atob(b64); const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u.buffer;
}
function bufToB64(buf) {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * Read one file into one or more documents. Email files can carry attachments, each becoming its own document.
 * @returns {Promise<Array<{doc, source, warnings}>>}
 */
export async function readFile(file, hintKind, onStatus = () => {}) {
  const e = ext(file.name);
  const buf = await file.arrayBuffer();
  return readBuffer(buf, file.name, file.type, hintKind, onStatus);
}

export async function readBuffer(buf, name, type, hintKind, onStatus = () => {}) {
  const e = ext(name);
  const source = { type: e || type || "file", name };
  const useAI = aiEnabled();
  if (e === "eml") return readMail(parseEml(new TextDecoder().decode(buf)), hintKind, onStatus, name);
  if (e === "pdf" || type === "application/pdf") {
    if (useAI) {
      onStatus("AI is reading the PDF…");
      try { return [{ doc: aiDoc(await aiExtract({ kind: "pdf", base64: bufToB64(buf), hintKind })), source, warnings: [] }]; }
      catch (err) { onStatus("AI failed, using built-in reader: " + err.message); }
    }
    onStatus("Reading PDF layout…");
    const pages = await pdfPages(buf.slice(0));
    const lines = buildLines(pages);
    if (lines.reduce((n, l) => n + l.segs.reduce((m, sg) => m + sg.t.length, 0), 0) < 30)
      return [{ doc: emptyDoc(hintKind), source, warnings: ["This PDF looks scanned (no text layer). Turn on AI reading in Settings, or type the details in."] }];
    return [withWarnings(smartParse({ lines }, hintKind, readCtx), source)];
  }
  if (["xlsx", "xls", "xlsm", "ods", "csv"].includes(e)) {
    onStatus("Reading spreadsheet…");
    const rows = sheetRows(buf, name);
    return [withWarnings(smartParse({ rows }, hintKind, readCtx), source)];
  }
  if (/^image\//.test(type) || ["png", "jpg", "jpeg", "webp", "gif"].includes(e)) {
    if (!useAI) return [{ doc: emptyDoc(hintKind), source, warnings: ["Images need AI reading (Settings → AI reader). You can also type the details in."] }];
    onStatus("AI is reading the image…");
    const mt = type || (e === "jpg" ? "image/jpeg" : "image/" + e);
    return [{ doc: aiDoc(await aiExtract({ kind: "image", base64: bufToB64(buf), mediaType: mt, hintKind })), source, warnings: [] }];
  }
  // txt, html, anything else: treat as text
  let text = new TextDecoder().decode(buf);
  if (e === "html" || e === "htm") text = text.replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, "  |  ").replace(/<[^>]+>/g, "");
  return [await fromText(text, hintKind, source, onStatus)];
}

/**
 * One email → documents: each attachment is read on its own; the body is read too and kept when it holds items
 * (an RFQ typed in the mail) or when there is no readable attachment.
 * @param {{subject, from, text, attachments: Array<{name, type, base64}>}} mail
 */
export async function readMail(mail, hintKind, onStatus = () => {}, name = "") {
  const results = [];
  const bodyText = `Subject: ${mail.subject || ""}\nFrom: ${mail.from || ""}\n\n${mail.text || ""}`;
  for (const a of mail.attachments || []) {
    if (!a.base64) continue;
    onStatus(`Reading attachment ${a.name}…`);
    try { results.push(...(await readBuffer(b64ToBuf(a.base64), a.name, a.type, hintKind, onStatus))); } catch (err) { console.warn(err); }
  }
  const bodyDoc = await fromText(bodyText, hintKind, { type: "email", name: mail.subject || name || "Email" }, onStatus);
  if (!results.length || bodyDoc.doc.items.length) results.unshift(bodyDoc);
  return results;
}

export async function fromText(text, hintKind, source = { type: "text", name: "Pasted text" }, onStatus = () => {}) {
  if (aiEnabled() && text.trim().length > 20) {
    onStatus("AI is reading the text…");
    try { const doc = aiDoc(await aiExtract({ kind: "text", text, hintKind })); doc.rawText = text; return { doc, source, warnings: [] }; }
    catch (err) { onStatus("AI failed, using built-in reader: " + err.message); }
  }
  return withWarnings(smartParse({ text }, hintKind, readCtx), source);
}

function withWarnings(doc, source) {
  const warnings = [];
  if (!doc.items.length) warnings.push("No items recognised — please add them in the table.");
  const flagged = doc.items.filter((i) => (i.flags || []).some((f) => !/worked out/.test(f))).length;
  if (flagged) warnings.push(`${flagged} item${flagged > 1 ? "s need" : " needs"} a look — see the highlighted rows.`);
  warnings.push(...(doc.flags || []));
  return { doc, source, warnings };
}
