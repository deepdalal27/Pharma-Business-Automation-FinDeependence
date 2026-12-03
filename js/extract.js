// Browser-side readers: PDF (pdf.js), Excel/CSV (SheetJS), email (.eml), text. Returns parsed order documents.
import { parseText, parseRows, parseEml } from "./parse.js";
import { aiEnabled, aiExtract } from "./ai.js";

let pdfjs = null;
async function loadPdf() {
  if (!pdfjs) {
    pdfjs = await import("../vendor/pdfjs/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdfjs/pdf.worker.min.mjs", import.meta.url).href;
  }
  return pdfjs;
}

// Rebuild visual lines from PDF text runs; wide horizontal gaps become "  " so table columns stay apart.
export async function pdfToText(buf) {
  const lib = await loadPdf();
  const pdf = await lib.getDocument({ data: buf }).promise;
  const out = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const tc = await page.getTextContent();
    const rows = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim()) continue;
      const x = it.transform[4], y = it.transform[5], w = it.width || it.str.length * 4;
      let row = rows.find((r) => Math.abs(r.y - y) < 3);
      if (!row) { row = { y, parts: [] }; rows.push(row); }
      row.parts.push({ x, w, s: it.str, h: Math.abs(it.transform[0]) || it.height || 10 });
    }
    rows.sort((a, b) => b.y - a.y);
    for (const r of rows) {
      r.parts.sort((a, b) => a.x - b.x);
      let line = "", end = null;
      for (const pt of r.parts) {
        // a gap wider than ~half the font size is a table column break, not a word space
        if (end !== null) { const gap = pt.x - end; line += gap > Math.max(4, pt.h * 0.55) ? "   " : gap > 0.8 ? " " : /\s$/.test(line) || /^\s/.test(pt.s) ? "" : ""; }
        line += pt.s; end = pt.x + pt.w;
      }
      out.push(line);
    }
    out.push("");
  }
  return out.join("\n");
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
  if (e === "eml") {
    const mail = parseEml(new TextDecoder().decode(buf));
    const results = [];
    const bodyText = `Subject: ${mail.subject}\nFrom: ${mail.from}\n\n${mail.text || ""}`;
    for (const a of mail.attachments) {
      if (!a.base64) continue;
      onStatus(`Reading attachment ${a.name}…`);
      try { results.push(...(await readBuffer(b64ToBuf(a.base64), a.name, a.type, hintKind, onStatus))); } catch (err) { console.warn(err); }
    }
    const bodyDoc = await fromText(bodyText, hintKind, { type: "email", name: mail.subject || name }, onStatus);
    if (!results.length || bodyDoc.doc.items.length) results.unshift(bodyDoc);
    return results;
  }
  if (e === "pdf" || type === "application/pdf") {
    if (useAI) {
      onStatus("AI is reading the PDF…");
      try { return [{ doc: await aiExtract({ kind: "pdf", base64: bufToB64(buf), hintKind }), source, warnings: [] }]; }
      catch (err) { onStatus("AI failed, using built-in reader: " + err.message); }
    }
    onStatus("Reading PDF text…");
    const text = await pdfToText(buf.slice(0));
    if (text.replace(/\s/g, "").length < 30)
      return [{ doc: parseText("", hintKind), source, warnings: ["This PDF looks scanned (no text layer). Turn on AI reading in Settings, or type the details in."] }];
    return [await fromText(text, hintKind, source, onStatus)];
  }
  if (["xlsx", "xls", "xlsm", "ods", "csv"].includes(e)) {
    onStatus("Reading spreadsheet…");
    const rows = sheetRows(buf, name);
    const doc = parseRows(rows, hintKind);
    return [{ doc, source, warnings: doc.items.length ? [] : ["No item table found — please check the items below."] }];
  }
  if (/^image\//.test(type) || ["png", "jpg", "jpeg", "webp", "gif"].includes(e)) {
    if (!useAI) return [{ doc: parseText("", hintKind), source, warnings: ["Images need AI reading (Settings → AI reader). You can also type the details in."] }];
    onStatus("AI is reading the image…");
    const mt = type || (e === "jpg" ? "image/jpeg" : "image/" + e);
    return [{ doc: await aiExtract({ kind: "image", base64: bufToB64(buf), mediaType: mt, hintKind }), source, warnings: [] }];
  }
  // txt, html, anything else: treat as text
  let text = new TextDecoder().decode(buf);
  if (e === "html" || e === "htm") text = text.replace(/<(br|\/p|\/tr|\/div|\/li)[^>]*>/gi, "\n").replace(/<\/t[dh]>/gi, "  |  ").replace(/<[^>]+>/g, "");
  return [await fromText(text, hintKind, source, onStatus)];
}

export async function fromText(text, hintKind, source = { type: "text", name: "Pasted text" }, onStatus = () => {}) {
  if (aiEnabled() && text.trim().length > 20) {
    onStatus("AI is reading the text…");
    try { const doc = await aiExtract({ kind: "text", text, hintKind }); doc.rawText = text; return { doc, source, warnings: [] }; }
    catch (err) { onStatus("AI failed, using built-in reader: " + err.message); }
  }
  const doc = parseText(text, hintKind);
  const warnings = [];
  if (!doc.items.length) warnings.push("No items recognised — please add them in the table.");
  return { doc, source, warnings };
}
