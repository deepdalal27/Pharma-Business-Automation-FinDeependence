// Pharma Order Desk — UI. Hash routes: #/ · #/add · #/deals · #/deal/<id> · #/settings · #/help
import { KINDS, KIND_ORDER, STAGES, TERMS, reconcileDeal, docTotal, fmtNum, num, normText, refMatch, samePartyName } from "./reconcile.js";
import { smartParse } from "./parse.js";
import { readFile, fromText, setReadContext } from "./extract.js";
import { printQuotation, printSalesOrder } from "./print.js";
import { aiSettings, saveAiSettings, aiEnabled } from "./ai.js";
import {
  state, device, persist, persistDevice, onChange, newDeal, deleteDeal, touch, addLog, uid,
  syncStatus, syncNow, startAutoSync, syncConfigured, inviteLink, acceptInvite, exportBackup, importBackup,
} from "./store.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const main = $("#main");
const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`; };
const when = (t) => t ? new Date(t).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
const ago = (t) => { const d = (Date.now() - t) / 86400000; return d < 1 ? "today" : d < 2 ? "1 day ago" : `${Math.floor(d)} days ago`; };
const checkers = () => state.settings.checkers;
const profile = () => state.settings.profile || {};
const ourNames = () => [state.settings.company, profile().name].filter((n) => n && !/^your company/i.test(n));
const syncReadContext = () => setReadContext({ ourNames: ourNames() });

/* ---------------- toasts & notifications ---------------- */
function toast(msg, kind = "") {
  const t = document.createElement("div");
  t.className = "toast " + kind; t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 5200);
}
function notify(title, body) {
  toast(`${title} — ${body}`, "crit");
  try { if ("Notification" in window && Notification.permission === "granted") new Notification(title, { body, icon: "assets/logo_circle.png" }); } catch { /* ignore */ }
}

/* ---------------- derived deal status ---------------- */
function stageChecks(deal, stageId, rec) {
  const arr = (deal.checks?.[stageId] || [null, null, null]).slice(0, 3);
  while (arr.length < 3) arr.push(null);
  return arr.map((c) => c && { ...c, valid: !!rec.sig && c.sig === rec.sig });
}
function stageInfo(deal, rec) {
  const out = {};
  for (const st of STAGES) {
    const r = rec[st.id];
    const checks = stageChecks(deal, st.id, r);
    const doneN = checks.findIndex((c) => !c || !c.valid);
    const n = doneN === -1 ? 3 : doneN;
    out[st.id] = { r, checks, n, complete: r.ready && n === 3 };
  }
  return out;
}
function dealName(d) { return d.customer || d.docs?.rfq?.party || d.docs?.quotation?.party || d.docs?.po?.party || "Untitled deal"; }
function dealValue(d) { for (const k of ["so", "po", "quotation"]) if (d.docs?.[k]) return { v: docTotal(d.docs[k]), cur: d.docs[k].currency || d.docs.quotation?.currency || "" }; return { v: 0, cur: "" }; }

// The "inform me" list: what each deal needs next, most urgent first.
function dealAlerts(d) {
  const rec = reconcileDeal(d), si = stageInfo(d, rec), docs = d.docs || {}, A = [];
  const nm = dealName(d), seen = device.seen[d.id] >= (d.updatedAt || 0);
  const nextName = (st) => checkers()[si[st].n] || `Checker ${si[st].n + 1}`;
  const push = (sev, title, sub, tab) => A.push({ deal: d, sev, title, sub, href: `#/deal/${d.id}${tab ? "/" + tab : ""}`, unseen: !seen });
  if (d.closed) { push("ok", `${nm}: completed`, "All stages reconciled and signed off", ""); return { list: A, rec, si }; }
  if (docs.rfq && !docs.quotation) push("crit", `New RFQ from ${nm} — prepare quotation`, `RFQ ${docs.rfq.docNo || ""} · ${docs.rfq.items?.length || 0} items · received ${ago(d.createdAt)}`, "");
  if (docs.quotation && !si.quotation.complete && rec.quotation.ready) {
    if (rec.quotation.counts.crit) push("crit", `${nm}: quotation does not cover the RFQ`, `${rec.quotation.counts.crit} issue(s) — fix before sending`, "quotation");
    else push("warn", `${nm}: quotation check pending — ${nextName("quotation")}`, `Level ${si.quotation.n + 1} of 3`, "quotation");
  }
  if (docs.quotation && !docs.po) {
    if (!d.flags?.quoteSent) push("warn", `${nm}: quotation ready — email it to the customer`, `Quotation ${docs.quotation.docNo || ""}`, "");
    else push("info", `${nm}: waiting for purchase order`, `Quotation sent ${ago(d.flags.quoteSent)}`, "");
  }
  if (docs.po) {
    const r = rec.po;
    if (!r.ready) push("crit", `${nm}: PO received but no quotation to compare`, "Upload or type the quotation", "");
    else if (r.counts.crit) push("crit", `${nm}: PO does not match quotation — ${r.counts.crit} mismatch(es)`, r.issues.filter((i) => i.sev === "crit").slice(0, 2).map((i) => i.msg).join(" · "), "po");
    else if (!si.po.complete) push("warn", `${nm}: PO check pending — ${nextName("po")}`, `Level ${si.po.n + 1} of 3${r.counts.warn ? ` · ${r.counts.warn} point(s) to review` : ""}`, "po");
  }
  if (docs.po && !docs.so && si.po.complete) push("warn", `${nm}: PO cleared — create the sales order`, `PO ${docs.po.docNo || ""}`, "");
  if (docs.so) {
    const r = rec.so;
    if (r.counts.crit) push("crit", `${nm}: Sales order does not match PO — ${r.counts.crit} mismatch(es)`, r.issues.filter((i) => i.sev === "crit").slice(0, 2).map((i) => i.msg).join(" · "), "so");
    else if (!si.so.complete) push("warn", `${nm}: Sales order check pending — ${nextName("so")}`, `Level ${si.so.n + 1} of 3`, "so");
    else push("ok", `${nm}: all stages reconciled`, "Mark the deal completed", "");
  }
  if (!Object.keys(docs).length) push("info", `${nm}: no documents yet`, "Upload the RFQ to start", "");
  return { list: A, rec, si };
}
const SEV_ORDER = { crit: 0, warn: 1, info: 2, ok: 3 };
function allAlerts() {
  return Object.values(state.deals).flatMap((d) => dealAlerts(d).list).sort((a, b) => SEV_ORDER[a.sev] - SEV_ORDER[b.sev] || (b.deal.updatedAt - a.deal.updatedAt));
}

/* ---------------- header ---------------- */
function renderHeader(route) {
  $$("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.r === route || (route === "deal" && a.dataset.r === "deals")));
  const n = allAlerts().filter((a) => a.sev === "crit").length;
  const dash = $('#tabs a[data-r="dash"]');
  dash.innerHTML = "Dashboard" + (n ? `<span class="badge">${n}</span>` : "");
  const me = $("#me");
  me.innerHTML = `<option value="">I am… (anyone)</option>` + checkers().map((c, i) => `<option value="${esc(c)}" ${device.me === c ? "selected" : ""}>I am ${esc(c)} (L${i + 1})</option>`).join("");
  const s = $("#sync");
  s.className = "sync " + syncStatus.state;
  s.textContent = syncStatus.state === "off" ? "Local only" : syncStatus.state === "ok" ? "Team synced" : syncStatus.state === "busy" ? "Syncing…" : "Sync error";
  s.title = syncStatus.msg;
}

/* ---------------- views ---------------- */
function viewDash() {
  const deals = Object.values(state.deals);
  const alerts = allAlerts();
  const open = deals.filter((d) => !d.closed);
  const rfqWait = open.filter((d) => d.docs?.rfq && !d.docs?.quotation).length;
  const mism = alerts.filter((a) => a.sev === "crit" && /mismatch|does not/.test(a.title)).length;
  const pend = alerts.filter((a) => /check pending/.test(a.title)).length;
  const myTurn = device.me ? alerts.filter((a) => a.title.includes(`pending — ${device.me}`)) : [];
  main.innerHTML = `
  <div class="page-head"><div><h2>Good ${new Date().getHours() < 12 ? "morning" : new Date().getHours() < 17 ? "afternoon" : "evening"}${device.me ? ", " + esc(device.me) : ""}</h2>
  <p>Everything that needs attention, across RFQs, quotations, purchase orders and sales orders.</p></div>
  <div class="row"><button class="primary" data-go="#/add">+ Add RFQ / Quotation / PO / SO</button></div></div>
  <div class="tiles">
    <a class="tile crit" href="#/deals?f=rfq"><div class="lbl">New RFQs to quote</div><div class="v">${rfqWait}</div></a>
    <a class="tile crit" href="#/deals?f=mismatch"><div class="lbl">Mismatches found</div><div class="v">${mism}</div></a>
    <a class="tile warn" href="#/deals?f=pending"><div class="lbl">Checks pending</div><div class="v">${pend}</div></a>
    <a class="tile info" href="#/deals"><div class="lbl">Open deals</div><div class="v">${open.length}</div></a>
    <a class="tile ok" href="#/deals?f=closed"><div class="lbl">Completed</div><div class="v">${deals.length - open.length}</div></a>
  </div>
  ${myTurn.length ? `<div class="banner warn"><h3>Your turn, ${esc(device.me)}: ${myTurn.length} check(s) waiting for you</h3><ul>${myTurn.map((a) => `<li><a href="${a.href}">${esc(a.title)}</a></li>`).join("")}</ul></div>` : ""}
  <div class="drop no-print" id="quickdrop"><strong>Drop an RFQ, quotation, PO or sales order here</strong><span class="muted">PDF · Excel/CSV · email (.eml) · text · image — the app reads it, files it to the right deal and reconciles it</span></div>
  <div style="height:14px"></div>
  <div class="panel"><div class="panel-head"><div><h3>Needs attention</h3><div class="sub">Newest RFQs and mismatches first</div></div>
  ${"Notification" in window && Notification.permission === "default" ? `<button class="small" data-act="notif">Turn on desktop alerts</button>` : ""}</div>
  ${alerts.filter((a) => a.sev !== "ok").length ? `<div class="alerts">${alerts.filter((a) => a.sev !== "ok").map(alertHtml).join("")}</div>` : `<div class="empty">Nothing pending. ${deals.length ? "" : `<br><br><button data-act="demo">Load a demo deal to see how it works</button>`}</div>`}
  </div>`;
  bindDrop($("#quickdrop"), (files) => { location.hash = "#/add"; setTimeout(() => ingestFiles(files), 50); });
}
function alertHtml(a) {
  return `<a class="alert ${a.sev} ${a.unseen ? "unseen" : ""}" href="${a.href}" style="text-decoration:none;color:inherit">
    <span class="pill ${a.sev}">${{ crit: "Action", warn: "To do", info: "Waiting", ok: "Done" }[a.sev]}</span>
    <div class="grow"><div class="t">${esc(a.title)}</div><div class="s">${esc(a.sub)}</div></div><span class="muted">›</span></a>`;
}

function stagePill(si, st) {
  const x = si[st.id];
  if (!x.r.ready) return `<span class="pill">—</span>`;
  if (x.complete) return `<span class="pill ok">✓ 3/3</span>`;
  if (x.r.counts.crit) return `<span class="pill crit">${x.r.counts.crit} mismatch</span>`;
  return `<span class="pill warn">${x.n}/3 checked</span>`;
}
function viewDeals(query) {
  const f = new URLSearchParams(query).get("f") || "";
  let deals = Object.values(state.deals).sort((a, b) => b.updatedAt - a.updatedAt);
  const rows = deals.map((d) => ({ d, ...dealAlerts(d) })).filter(({ d, list }) =>
    !f ? true : f === "closed" ? d.closed : f === "rfq" ? d.docs?.rfq && !d.docs?.quotation && !d.closed : f === "mismatch" ? list.some((a) => a.sev === "crit" && /mismatch|does not/.test(a.title)) : f === "pending" ? list.some((a) => /check pending/.test(a.title)) : true);
  main.innerHTML = `
  <div class="page-head"><div><h2>All deals</h2><p>One deal = one customer enquiry, followed from RFQ to sales order.</p></div>
  <div class="row"><input id="q" placeholder="Search customer / number / item" style="min-width:240px">
  <div class="seg">${[["", "All"], ["rfq", "New RFQs"], ["mismatch", "Mismatch"], ["pending", "Pending checks"], ["closed", "Completed"]].map(([k, l]) => `<button class="${f === k ? "on" : ""}" data-go="#/deals${k ? "?f=" + k : ""}">${l}</button>`).join("")}</div>
  <button class="primary" data-act="newdeal">+ New deal</button></div></div>
  ${rows.length ? `<div class="tbl-wrap"><table><thead><tr><th>Customer</th><th>RFQ</th><th>Quotation</th><th>PO</th><th>SO</th><th>RFQ↔Quote</th><th>Quote↔PO</th><th>PO↔SO</th><th class="num">Value</th><th>Updated</th></tr></thead><tbody>
  ${rows.map(({ d, si }) => { const v = dealValue(d); const hay = esc(JSON.stringify([dealName(d), ...KIND_ORDER.map((k) => d.docs?.[k]?.docNo), ...KIND_ORDER.flatMap((k) => (d.docs?.[k]?.items || []).map((i) => i.name))]).toLowerCase());
    return `<tr class="click" data-go="#/deal/${d.id}" data-hay="${hay}"><td><b>${esc(dealName(d))}</b>${d.closed ? ' <span class="pill ok">Completed</span>' : ""}</td>
    ${KIND_ORDER.map((k) => `<td class="num">${d.docs?.[k] ? esc(d.docs[k].docNo || "✓") : '<span class="muted">—</span>'}</td>`).join("")}
    ${STAGES.map((st) => `<td>${stagePill(si, st)}</td>`).join("")}
    <td class="num">${v.v ? esc(v.cur) + " " + fmtNum(v.v) : "—"}</td><td class="muted">${when(d.updatedAt)}</td></tr>`; }).join("")}
  </tbody></table></div>` : `<div class="empty">No deals here yet. <a href="#/add">Add your first RFQ</a>.</div>`}`;
  $("#q").addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); $$("tr[data-hay]").forEach((tr) => (tr.hidden = q && !tr.dataset.hay.includes(q))); });
}

/* ---------------- deal page ---------------- */
function viewDeal(id, focus) {
  const d = state.deals[id];
  if (!d) { main.innerHTML = `<div class="empty">This deal no longer exists. <a href="#/deals">Back to deals</a></div>`; return; }
  if ((device.seen[d.id] || 0) < d.updatedAt) { device.seen[d.id] = d.updatedAt; persistDevice(); }
  const { rec, si } = dealAlerts(d);
  const docs = d.docs || {};
  const crit = STAGES.flatMap((st) => rec[st.id].issues.filter((i) => i.sev === "crit").map((i) => ({ ...i, st })));
  const steps = [];
  KIND_ORDER.forEach((k, i) => {
    const doc = docs[k];
    steps.push(`<a class="step ${doc ? "done" : "todo"}" href="#doc-${k}"><span class="lbl">${i + 1}. ${KINDS[k].label}</span><b>${doc ? esc(doc.docNo || "Received") : "Awaiting"}</b></a>`);
    const st = STAGES.find((s) => s.right === k);
    if (st) {
      const x = si[st.id];
      const cls = !x.r.ready ? "todo" : x.complete ? "done" : x.r.counts.crit ? "crit" : "warn";
      steps.splice(steps.length - 1, 0, `<a class="step ${cls}" href="#stage-${st.id}"><span class="lbl">Check</span><b>${!x.r.ready ? "—" : x.r.counts.crit ? x.r.counts.crit + " mismatch" : x.complete ? "Signed 3/3" : x.n + "/3 signed"}</b></a>`);
    }
  });
  main.innerHTML = `
  <div class="page-head"><div><div class="lbl"><a href="#/deals">All deals</a> ›</div>
    <h2>${esc(dealName(d))} ${d.closed ? '<span class="pill ok">Completed</span>' : ""}</h2>
    <p>Created ${when(d.createdAt)} · last change ${when(d.updatedAt)}</p></div>
    <div class="row no-print">
      <input id="cust" value="${esc(d.customer || "")}" placeholder="Customer name">
      <input id="email" value="${esc(d.email || "")}" placeholder="Customer email" type="email">
      <button data-act="report">Print report</button><button data-act="xlsx">Excel</button>
      ${si.so.complete && !d.closed ? `<button class="primary" data-act="close">Mark completed</button>` : ""}
      ${d.closed ? `<button data-act="reopen">Reopen</button>` : ""}
      <button class="danger" data-act="deldeal">Delete</button>
    </div></div>
  <div class="pipeline">${steps.join("")}</div>
  ${crit.length ? `<div class="banner crit"><h3>⚠ ${crit.length} mismatch${crit.length > 1 ? "es" : ""} found — resolve before sign-off</h3><ul>${crit.map((i) => `<li><b>${esc(i.st.title)}:</b> ${esc(i.msg)}</li>`).join("")}</ul></div>`
    : Object.keys(docs).length > 1 ? `<div class="banner ok"><h3>✓ No mismatches in the documents received so far</h3></div>` : ""}
  <div class="docs">${KIND_ORDER.map((k) => docCard(d, k)).join("")}</div>
  ${STAGES.map((st) => stagePanel(d, st, si[st.id])).join("")}
  <div class="panel"><div class="panel-head"><h3>Activity</h3></div>
  ${(d.log || []).length ? `<div class="tbl-wrap"><table><tbody>${d.log.slice(0, 40).map((l) => `<tr><td class="muted" style="white-space:nowrap">${when(l.at)}</td><td>${esc(l.who || "—")}</td><td>${esc(l.text)}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted">No activity yet.</div>`}</div>`;
  $("#cust").addEventListener("change", (e) => { d.customer = e.target.value.trim(); touch(d); persist(); });
  $("#email").addEventListener("change", (e) => { d.email = e.target.value.trim(); touch(d); persist(); });
  if (focus) setTimeout(() => document.getElementById("stage-" + focus)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
}

function docCard(d, k) {
  const doc = d.docs?.[k];
  const mine = k === "quotation" || k === "so";
  const createBtn = k === "quotation" && d.docs?.rfq ? `<button class="primary small" data-act="mkquote" data-id="${d.id}">Create from RFQ</button>`
    : k === "so" && d.docs?.po ? `<button class="primary small" data-act="mkso" data-id="${d.id}">Create from PO</button>` : "";
  if (!doc) return `<div class="doc missing" id="doc-${k}"><h4>${KINDS[k].label} <span class="pill">${mine ? "From us" : "From customer"}</span></h4>
    <div class="muted" style="font-size:12.5px">${mine ? "Create it here, or upload the file you prepared." : "Upload the PDF / Excel / email, or paste the text."}</div>
    <div class="acts">${createBtn}<button class="small" data-act="upload" data-id="${d.id}" data-kind="${k}">Upload</button><button class="small" data-act="paste" data-id="${d.id}" data-kind="${k}">Paste text</button><button class="small ghost" data-act="blank" data-id="${d.id}" data-kind="${k}">Type in</button></div></div>`;
  const v = docTotal(doc);
  return `<div class="doc" id="doc-${k}"><h4>${KINDS[k].label} <span class="pill ok">${doc.aiRead ? "AI read" : "Received"}</span></h4>
    <div class="facts"><span>No.</span><span class="num">${esc(doc.docNo || "—")}</span><span>Date</span><span>${esc(doc.date || "—")}</span>
    <span>Items</span><span>${doc.items?.length || 0}</span><span>Value</span><span class="num">${v ? esc(doc.currency || "") + " " + fmtNum(v) : "—"}</span>
    <span>Source</span><span title="${esc(doc.source?.name || "")}">${esc(doc.source?.name || "typed in")}</span></div>
    <div class="acts"><button class="small primary" data-act="edit" data-id="${d.id}" data-kind="${k}">Open / edit</button>
    ${k === "quotation" ? `<button class="small" data-act="mailquote" data-id="${d.id}">Email</button><button class="small" data-act="printdoc" data-id="${d.id}" data-kind="quotation">PDF</button>` : ""}
    ${k === "so" ? `<button class="small" data-act="printdoc" data-id="${d.id}" data-kind="so">PDF</button>` : ""}
    <button class="small" data-act="upload" data-id="${d.id}" data-kind="${k}">Replace</button></div>
    ${k === "quotation" ? `<label class="chk" style="font-size:12.5px;display:flex;gap:6px"><input type="checkbox" data-act="sent" data-id="${d.id}" ${d.flags?.quoteSent ? "checked" : ""}> Sent to customer${d.flags?.quoteSent ? " · " + when(d.flags.quoteSent) : ""}</label>` : ""}
  </div>`;
}

function stagePanel(d, st, x) {
  const r = x.r;
  const L = KINDS[st.left].label, R = KINDS[st.right].label;
  const head = `<div class="panel-head"><div><h3>${esc(st.title)} ${!r.ready ? '<span class="pill">Waiting for documents</span>' : r.counts.crit ? `<span class="pill crit">${r.counts.crit} mismatch</span>` : r.counts.warn ? `<span class="pill warn">${r.counts.warn} to review</span>` : '<span class="pill ok">Matched</span>'}
    ${r.ready ? `<span class="pill ${x.complete ? "ok" : ""}">Signed ${x.n}/3</span>` : ""}</h3><div class="sub">${esc(st.hint)}</div></div></div>`;
  if (!r.ready) return `<div class="panel" id="stage-${st.id}">${head}<div class="muted">Needs both the ${L} and the ${R}.</div></div>`;
  const cell = (row, f, side, fmt = (v) => esc(v ?? "")) => { const it = row[side]; return it ? fmt(it[f]) : '<span class="muted">—</span>'; };
  const cmpCell = (row, f, fmt, numeric) => {
    const cls = row.cells[f] || "";
    const a = cell(row, f, "left", fmt), b = cell(row, f, "right", fmt);
    const same = row.left && row.right && a === b;
    return `<td class="${cls} ${numeric ? "num" : ""}">${same ? a : `<span class="a"><span class="side">${L}</span>${a}</span><span class="b"><span class="side">${R}</span>${b}</span>`}</td>`;
  };
  const nf = (dp) => (v) => (v === null || v === undefined || v === "" ? '<span class="muted">—</span>' : fmtNum(v, dp));
  const items = `<div class="tbl-wrap"><table class="cmp"><thead><tr><th>Item</th><th>Quality / grade</th><th class="num">Qty</th><th>Unit</th><th class="num">Rate</th><th class="num">Amount</th><th class="num">GST %</th><th>Result</th></tr></thead><tbody>
    ${r.rows.map((row) => `<tr class="row-${row.status}">${cmpCell(row, "name")}${cmpCell(row, "spec")}${cmpCell(row, "qty", nf(3), true)}${cmpCell(row, "unit")}${cmpCell(row, "rate", nf(4), true)}${cmpCell(row, "amount", nf(2), true)}${cmpCell(row, "gst", nf(2), true)}
    <td>${!row.left ? `<span class="pill crit">Extra in ${esc(R)}</span>` : !row.right ? `<span class="pill crit">Missing in ${esc(R)}</span>` : row.status === "crit" ? '<span class="pill crit">Mismatch</span>' : row.status === "warn" ? '<span class="pill warn">Review</span>' : '<span class="pill ok">Match</span>'}</td></tr>`).join("")}
    ${!r.rows.length ? `<tr><td colspan="8" class="muted">No items in either document.</td></tr>` : ""}
  </tbody></table></div>`;
  const terms = r.terms.length ? `<h4 class="lbl" style="margin:14px 0 6px">Terms & conditions</h4><div class="tbl-wrap"><table><thead><tr><th>Term</th><th>${esc(L)}</th><th>${esc(R)}</th><th>Result</th></tr></thead><tbody>
    ${r.terms.map((t) => `<tr class="row-${t.status === "info" ? "ok" : t.status}"><td><b>${esc(t.label)}</b></td><td class="${t.status === "crit" ? "crit" : t.status === "warn" && t.left ? "warn" : ""}">${esc(t.left) || '<span class="muted">not stated</span>'}</td><td class="${t.status === "crit" ? "crit" : t.status === "warn" && t.right ? "warn" : ""}">${esc(t.right) || '<span class="muted">not stated</span>'}</td>
    <td>${t.status === "ok" ? '<span class="pill ok">Match</span>' : t.status === "crit" ? '<span class="pill crit">Mismatch</span>' : t.status === "info" ? '<span class="pill info">Added</span>' : '<span class="pill warn">Review</span>'}</td></tr>`).join("")}
  </tbody></table></div>` : "";
  const issues = r.issues.length ? `<ul class="issues">${r.issues.map((i) => `<li class="${i.sev}"><span class="pill ${i.sev}">${{ crit: "Mismatch", warn: "Review", info: "Note" }[i.sev]}</span><span>${esc(i.msg)}</span></li>`).join("")}</ul>` : `<div class="banner ok" style="margin-bottom:12px"><b>Everything matches.</b> Items, quantities, quality, rates and terms agree.</div>`;
  return `<div class="panel" id="stage-${st.id}">${head}${issues}${items}${terms}
    <h4 class="lbl" style="margin:16px 0 0">Checker sign-off · in order, level 1 → 2 → 3</h4>${ladder(d, st, x)}</div>`;
}

function ladder(d, st, x) {
  const names = checkers();
  return `<div class="ladder">${[0, 1, 2].map((i) => {
    const c = x.checks[i], name = names[i] || `Checker ${i + 1}`;
    if (c && c.valid) {
      const canUndo = i === x.n - 1 && (!device.me || device.me === c.name);
      return `<div class="rung done"><div class="row"><span class="tick">✓</span><div class="grow"><div class="lbl">Level ${i + 1}</div><div class="who">${esc(c.name)}</div></div></div>
        <div class="muted" style="font-size:12.5px">Reconciled ${when(c.at)}${c.issues ? ` · accepted ${c.issues} open point(s)` : ""}</div>${c.remark ? `<div style="font-size:12.5px">“${esc(c.remark)}”</div>` : ""}
        ${canUndo ? `<button class="small ghost" data-act="untick" data-id="${d.id}" data-st="${st.id}" data-i="${i}">Undo my tick</button>` : ""}</div>`;
    }
    const stale = c && !c.valid ? `<div class="warnbox" style="margin:0;font-size:12.5px">${esc(c.name)} ticked on ${when(c.at)}, but the documents changed afterwards — please re-check.</div>` : "";
    if (i > x.n) return `<div class="rung locked"><div class="row"><span class="tick">${i + 1}</span><div class="grow"><div class="lbl">Level ${i + 1}</div><div class="who">${esc(name)}</div></div></div><div class="muted" style="font-size:12.5px">Unlocks after level ${i} (${esc(names[i - 1] || "")}) signs.</div></div>`;
    const wrongUser = device.me && device.me !== name;
    const open = x.r.issues.filter((s) => s.sev !== "info").length;
    return `<div class="rung ${stale ? "stale" : ""}"><div class="row"><span class="tick">${i + 1}</span><div class="grow"><div class="lbl">Level ${i + 1} · now</div><div class="who">${esc(name)}</div></div></div>${stale}
      ${open ? `<label class="chk"><input type="checkbox" class="ack"> I have reviewed all ${open} point(s) listed above${x.r.counts.crit ? " and the mismatches are accepted / resolved" : ""}</label>` : ""}
      <input class="remark" placeholder="${x.r.counts.crit ? "Remark required — why is this OK?" : "Remark (optional)"}">
      <button class="primary" data-act="tick" data-id="${d.id}" data-st="${st.id}" data-i="${i}" ${wrongUser ? "disabled" : ""}>✓ Tick & reconcile as ${esc(name)}</button>
      ${wrongUser ? `<div class="muted" style="font-size:12px">This device is set to “${esc(device.me)}”. Only ${esc(name)} can sign this level.</div>` : ""}</div>`;
  }).join("")}</div>`;
}

/* ---------------- add documents (smart inbox) ---------------- */
let pending = []; // extracted docs awaiting confirmation
function viewAdd() {
  main.innerHTML = `
  <div class="page-head"><div><h2>Add documents</h2><p>Drop any RFQ, quotation, purchase order or sales order. The app reads it, recognises the type, finds the matching deal and reconciles it.</p></div></div>
  <div class="drop" id="drop"><strong>Drop files here or click to choose</strong><span class="muted">PDF · Excel (.xlsx/.xls/.csv) · email (.eml, attachments included) · .txt · images (with AI reader)</span></div>
  <div class="panel" style="margin-top:14px"><div class="panel-head"><div><h3>…or paste text</h3><div class="sub">An email body, WhatsApp message or the facts of a quotation — e.g. “Paracetamol IP 500mg – 2000 kg @ 450”, “Payment terms: 30 days”.</div></div></div>
  <textarea id="pastebox" rows="7" placeholder="Paste the RFQ / quotation / PO / SO text here"></textarea>
  <div class="row" style="margin-top:8px"><select id="pastekind"><option value="">Detect type automatically</option>${KIND_ORDER.map((k) => `<option value="${k}">${KINDS[k].long}</option>`).join("")}</select>
  <button class="primary" data-act="readpaste">Read text</button><span class="muted" id="status"></span></div></div>
  <div id="pending"></div>
  <div class="muted" style="font-size:12.5px">${aiEnabled() ? "AI reader is ON — scanned PDFs and photos are read too." : `Built-in reader is on (works offline for typed PDFs, Excel, email and text). For scanned PDFs or photos, turn on the AI reader in <a href="#/settings">Settings</a>.`}</div>`;
  bindDrop($("#drop"), ingestFiles, true);
  renderPending();
}
function bindDrop(el, cb, clickable) {
  if (!el) return;
  el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("over"); });
  el.addEventListener("dragleave", () => el.classList.remove("over"));
  el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("over"); if (e.dataTransfer.files.length) cb([...e.dataTransfer.files]); });
  el.addEventListener("click", () => { const p = $("#filepick"); p.onchange = () => { if (p.files.length) cb([...p.files]); p.value = ""; }; p.click(); });
}
const setStatus = (m) => { const s = $("#status"); if (s) s.textContent = m; };

async function ingestFiles(files, forceKind, forceDeal) {
  for (const f of files) {
    setStatus(`Reading ${f.name}…`);
    try {
      const res = await readFile(f, forceKind, setStatus);
      for (const r of res) queueDoc(r, forceKind, forceDeal);
    } catch (e) { console.error(e); toast(`Could not read ${f.name}: ${e.message}`, "crit"); }
  }
  setStatus("");
  if (forceDeal) commitPending();
  else renderPending();
}
function queueDoc(r, forceKind, forceDeal) {
  const doc = r.doc;
  doc.kind = forceKind || doc.kind || doc.detectedKind || "rfq";
  doc.source = r.source;
  if (doc.rawText && doc.rawText.length > 40000) doc.rawText = doc.rawText.slice(0, 40000);
  pending.push({ key: uid(), doc, warnings: r.warnings || [], dealId: forceDeal || guessDeal(doc) });
}
function guessDeal(doc) {
  const deals = Object.values(state.deals).filter((d) => !d.closed);
  const prev = { quotation: "rfq", po: "quotation", so: "po" }[doc.kind];
  const ref = normText(doc.ref || "") + " " + normText(doc.rawText || "").slice(0, 3000);
  if (doc.docNo) { const same = deals.find((d) => d.docs?.[doc.kind]?.docNo && normText(d.docs[doc.kind].docNo) === normText(doc.docNo)); if (same) return same.id; }
  if (prev) {
    const byRef = deals.find((d) => d.docs?.[prev]?.docNo && ref.includes(normText(d.docs[prev].docNo)));
    if (byRef) return byRef.id;
    // the RFQ number travels through the whole chain: quotation "RFQ Ref. No.", PO "RFQ No"
    const rfqNo = doc.rfqRef || (doc.kind === "quotation" ? doc.ref : "");
    if (rfqNo) {
      const byRfq = deals.find((d) => [d.docs?.rfq?.docNo, d.docs?.quotation?.rfqRef, d.docs?.quotation?.ref, d.docs?.po?.rfqRef].some((x) => x && refMatch(x, rfqNo) && normText(x).replace(/\s/g, "").length > 3));
      if (byRfq) return byRfq.id;
    }
    const byParty = doc.party && deals.find((d) => d.docs?.[prev] && !d.docs?.[doc.kind] && samePartyName(dealName(d), doc.party));
    if (byParty) return byParty.id;
  }
  return "new";
}
function renderPending() {
  const box = $("#pending");
  if (!box) return;
  if (!pending.length) { box.innerHTML = ""; return; }
  const opts = (sel) => `<option value="new" ${sel === "new" ? "selected" : ""}>➕ New deal</option>` + Object.values(state.deals).sort((a, b) => b.updatedAt - a.updatedAt).map((d) => `<option value="${d.id}" ${sel === d.id ? "selected" : ""}>${esc(dealName(d))}${d.docs?.rfq?.docNo ? " · " + esc(d.docs.rfq.docNo) : ""}</option>`).join("");
  box.innerHTML = `<div class="panel"><div class="panel-head"><div><h3>Check & file ${pending.length} document${pending.length > 1 ? "s" : ""}</h3><div class="sub">Confirm the type and the deal, then save. You can correct any figure afterwards.</div></div>
    <div class="row"><button data-act="clearpending">Discard</button><button class="primary" data-act="commit">Save all</button></div></div>
    <div class="tbl-wrap"><table><thead><tr><th>Source</th><th>Type</th><th>Number / party</th><th class="num">Items</th><th>File into deal</th><th></th></tr></thead><tbody>
    ${pending.map((p) => { const exists = p.dealId !== "new" && state.deals[p.dealId]?.docs?.[p.doc.kind];
      return `<tr><td>${esc(p.doc.source?.name || "")}${p.warnings.map((w) => `<div class="pill warn" style="white-space:normal;margin-top:4px">${esc(w)}</div>`).join("")}</td>
      <td><select data-pk="${p.key}" data-f="kind">${KIND_ORDER.map((k) => `<option value="${k}" ${p.doc.kind === k ? "selected" : ""}>${KINDS[k].label}</option>`).join("")}</select>${p.doc.detectedKind && p.doc.detectedKind !== p.doc.kind ? `<div class="muted" style="font-size:11px">looked like ${KINDS[p.doc.detectedKind].label}</div>` : ""}</td>
      <td><b class="num">${esc(p.doc.docNo || "—")}</b><div class="muted">${esc(p.doc.party || "")} ${esc(p.doc.date || "")}</div></td>
      <td class="num">${p.doc.items.length}</td>
      <td><select data-pk="${p.key}" data-f="deal">${opts(p.dealId)}</select>${exists ? `<div class="pill warn" style="margin-top:4px">Replaces existing ${KINDS[p.doc.kind].label}</div>` : ""}</td>
      <td><button class="small ghost" data-act="droppending" data-k="${p.key}">✕</button></td></tr>
      <tr class="preview"><td colspan="6">${previewItems(p.doc)}</td></tr>`; }).join("")}
    </tbody></table></div></div>`;
}
// What the reader extracted, so a misread is visible before it is saved.
function previewItems(doc) {
  if (!doc.items.length) return `<span class="muted">No items read — you can type them in after saving.</span>`;
  const t = doc.terms || {};
  const facts = [["Ref", doc.ref || doc.rfqRef], ["Payment", t.payment], ["Incoterms", t.shipment], ["Taxes", t.taxes], ["Validity", t.validity]].filter(([, v]) => v);
  return `<table class="mini"><thead><tr><th>Item</th><th>Grade</th><th>HSN</th><th class="num">Qty</th><th>Unit</th><th class="num">Rate</th><th class="num">Amount</th><th class="num">GST %</th></tr></thead><tbody>
    ${doc.items.map((it) => `<tr class="${(it.flags || []).some((f) => !/worked out/.test(f)) ? "flag" : ""}"><td>${esc(it.name)}${(it.flags || []).map((f) => `<div class="flagtxt">${esc(f)}</div>`).join("")}</td><td>${esc(it.spec || "")}</td><td>${esc(it.hsn || "")}</td>
    <td class="num">${fmtNum(it.qty, 3)}</td><td>${esc(it.unit || "")}</td><td class="num">${fmtNum(it.rate, 4)}</td><td class="num">${fmtNum(it.amount)}</td><td class="num">${it.gst ?? "—"}</td></tr>`).join("")}
    </tbody></table>${facts.length ? `<div class="muted" style="font-size:12px;margin-top:4px">${facts.map(([k, v]) => `<b>${k}:</b> ${esc(v)}`).join(" · ")}</div>` : ""}`;
}

// The customer's PO prints our details in its "Vendor" box; use them for our letterhead if Settings is still empty.
function adoptVendorProfile(doc) {
  const v = doc.vendor, p = profile();
  if (!v || !v.name || p.name || !(doc.kind === "po" || doc.kind === "rfq")) return;
  state.settings.profile = { ...p, name: v.name, address: (v.address || []).join("\n"), gstin: v.gstin || "", stateCode: (v.gstin || "").slice(0, 2) };
  if (/^your company/i.test(state.settings.company)) state.settings.company = v.name;
  state.settings.updatedAt = Date.now();
  syncReadContext();
  toast(`Our company details were taken from the ${KINDS[doc.kind].label} (“${v.name}”) — check them in Settings`, "ok");
}

function commitPending() {
  let last = null;
  for (const p of pending) {
    let d = p.dealId === "new" ? null : state.deals[p.dealId];
    if (!d) d = newDeal(p.doc.party || "");
    if (!d.customer && p.doc.party) d.customer = p.doc.party;
    // a portal account code ("ACME_RM") gives way to the full company name from a later PO
    else if (p.doc.party && /^[A-Z0-9_\-]+$/.test(d.customer || "") && /\s/.test(p.doc.party) && samePartyName(d.customer, p.doc.party)) d.customer = p.doc.party;
    d.docs[p.doc.kind] = { ...p.doc, savedAt: Date.now() };
    adoptVendorProfile(p.doc);
    addLog(d, `${KINDS[p.doc.kind].label} ${p.doc.docNo || ""} added from ${p.doc.source?.name || "text"}`);
    touch(d);
    if (p.doc.kind === "rfq") device.notified[d.id] = true;
    last = d;
  }
  const n = pending.length;
  pending = [];
  persistDevice();
  persist();
  toast(`${n} document${n > 1 ? "s" : ""} saved and reconciled`, "ok");
  if (last) location.hash = `#/deal/${last.id}`;
}

/* ---------------- document editor ---------------- */
let draft = null; // { dealId, kind, doc }
function openEditor(dealId, kind, doc) {
  const d = state.deals[dealId];
  const base = doc || d.docs?.[kind] || { kind, docNo: "", date: today(), party: dealName(d), ref: "", currency: "", items: [], terms: {} };
  draft = { dealId, kind, doc: JSON.parse(JSON.stringify(base)), tab: "items" };
  if (!draft.doc.items.length) draft.doc.items.push(blankItem());
  renderEditor();
}
const blankItem = () => ({ name: "", spec: "", code: "", hsn: "", pack: "", qty: null, unit: "", rate: null, amount: null, gst: null, schedule: "" });
const PREV = { quotation: "rfq", po: "quotation", so: "po" };
function renderEditor() {
  const { doc, kind, tab } = draft;
  const m = $("#modal");
  const total = docTotal(doc);
  m.innerHTML = `<div class="modal-bg"><div class="modal" role="dialog" aria-label="Edit ${KINDS[kind].label}">
    <div class="modal-head"><h3>${KINDS[kind].long}${doc.docNo ? " · " + esc(doc.docNo) : ""}</h3><div class="row"><button data-act="ed-cancel">Cancel</button><button class="primary" data-act="ed-save">Save & reconcile</button></div></div>
    <div class="modal-body">
      ${doc.aiRead ? `<div class="warnbox">Read by AI — please glance over the figures.</div>` : doc.source ? `<div class="warnbox">Read automatically from “${esc(doc.source.name)}”. Check items and terms, correct anything misread, then save.</div>` : ""}
      ${(doc.flags || []).length ? `<div class="warnbox">${doc.flags.map(esc).join("<br>")}</div>` : ""}
      <div class="fields">
        ${fld("docNo", `${KINDS[kind].label} number`)}${fld("date", "Date")}${fld("party", "Customer")}
        ${kind !== "rfq" ? fld("ref", `Refers to ${KINDS[PREV[kind]].label} no.`) : ""}${kind !== "rfq" && kind !== "quotation" ? fld("rfqRef", "RFQ no.") : ""}${fld("currency", "Currency")}
      </div>
      <div class="seg" style="margin-bottom:10px">${[["items", `Items (${doc.items.length})`], ["terms", "Terms & conditions"], ["details", "Addresses & other details"], ["raw", "Original text"]].map(([k, l]) => `<button class="${tab === k ? "on" : ""}" data-act="ed-tab" data-t="${k}">${l}</button>`).join("")}</div>
      ${tab === "items" ? `<div class="tbl-wrap"><table class="edit"><thead><tr><th>#</th><th style="min-width:200px">Item / product (with strength)</th><th>Quality / grade</th><th>Item code</th><th>HSN</th><th class="num">Qty</th><th>Unit</th><th class="num">Rate</th><th class="num">Amount</th><th class="num">GST %</th><th>Delivery date</th><th></th></tr></thead><tbody>
        ${doc.items.map((it, i) => { const fl = (it.flags || []).filter((f) => !/worked out/.test(f)); const bad = (f) => fl.some((x) => (f === "rate" && /rate/i.test(x)) || (f === "amount" && /amount/i.test(x)) || (f === "qty" && /quantity|qty/i.test(x)) || (f === "name" && /name/i.test(x))) ? " bad" : "";
          return `<tr class="${fl.length ? "flag" : ""}"><td class="muted">${i + 1}</td>
          <td><input class="${bad("name")}" data-i="${i}" data-f="name" value="${esc(it.name)}">${fl.map((f) => `<div class="flagtxt">${esc(f)}</div>`).join("")}</td><td><input data-i="${i}" data-f="spec" value="${esc(it.spec)}" placeholder="IP / BP / USP"></td>
          <td><input data-i="${i}" data-f="code" value="${esc(it.code || "")}" style="width:80px"></td><td><input data-i="${i}" data-f="hsn" value="${esc(it.hsn || "")}" style="width:86px"></td>
          <td><input class="n${bad("qty")}" data-i="${i}" data-f="qty" value="${it.qty ?? ""}" inputmode="decimal"></td>
          <td><input data-i="${i}" data-f="unit" value="${esc(it.unit)}" style="width:60px"></td><td><input class="n${bad("rate")}" data-i="${i}" data-f="rate" value="${it.rate ?? ""}" inputmode="decimal"></td>
          <td><input class="n${bad("amount")}" data-i="${i}" data-f="amount" value="${it.amount ?? ""}" placeholder="${num(it.qty) !== null && num(it.rate) !== null ? fmtNum(num(it.qty) * num(it.rate)) : ""}" inputmode="decimal"></td>
          <td><input class="n" data-i="${i}" data-f="gst" value="${it.gst ?? ""}" inputmode="decimal" style="width:56px"></td><td><input data-i="${i}" data-f="schedule" value="${esc(it.schedule || "")}" style="width:96px"></td>
          <td><button class="small ghost" data-act="ed-delrow" data-i="${i}" title="Remove">✕</button></td></tr>`; }).join("")}
        </tbody></table></div>
        <div class="row" style="margin-top:8px"><button class="small" data-act="ed-addrow">+ Add item</button><span class="grow"></span><span class="lbl">Total</span> <b class="num" id="ed-total">${fmtNum(total)}</b></div>`
      : tab === "details" ? `<div class="fields">${fld("partyGstin", "Customer GSTIN")}${fld("vendorCode", "Our vendor code (at customer)")}${fld("deliveryState", "Delivery state (e.g. 24-Gujarat)")}${kind === "so" ? fld("poDate", "Customer PO date") : ""}${kind === "quotation" ? fld("rfqDate", "Date of RFQ") : ""}${fld("contact", "Kind attn.")}${fld("remarks", "Remarks")}</div>
        <div class="terms-grid"><label class="field"><span class="lbl">Bill to</span><textarea rows="5" data-hl="billTo">${esc((doc.billTo || []).join("\n"))}</textarea></label><label class="field"><span class="lbl">Ship to</span><textarea rows="5" data-hl="shipTo">${esc((doc.shipTo || []).join("\n"))}</textarea></label></div>`
      : tab === "terms" ? `<div class="terms-grid">${TERMS.map((t) => `<label class="field"><span class="lbl">${esc(t.label)}${t.critical ? " ·  key" : ""}</span><textarea rows="2" data-term="${t.key}">${esc(doc.terms?.[t.key] || "")}</textarea></label>`).join("")}</div>`
      : `<p class="muted">The text the app read. Edit it and press “Read again” if the extraction missed something.</p><textarea id="ed-raw" rows="16" style="font:12px/1.45 var(--mono)">${esc(doc.rawText || "")}</textarea><div class="row" style="margin-top:8px"><button data-act="ed-reparse">Read again from this text</button></div>`}
    </div></div></div>`;
  document.body.style.overflow = "hidden";
}
function fld(f, label) { return `<label class="field"><span class="lbl">${label}</span><input data-hf="${f}" value="${esc(draft.doc[f] || "")}"></label>`; }
function closeEditor() { draft = null; $("#modal").innerHTML = ""; document.body.style.overflow = ""; }
function saveEditor() {
  const d = state.deals[draft.dealId];
  const doc = draft.doc;
  doc.kind = draft.kind;
  doc.items = doc.items.filter((it) => String(it.name || "").trim() || num(it.qty) !== null);
  for (const it of doc.items) { it.qty = num(it.qty); it.rate = num(it.rate); it.amount = num(it.amount); it.gst = num(it.gst); }
  const isNew = !d.docs[draft.kind];
  d.docs[draft.kind] = { ...doc, savedAt: Date.now() };
  if (!d.customer && doc.party) d.customer = doc.party;
  addLog(d, `${KINDS[draft.kind].label} ${isNew ? "created" : "edited"}`);
  touch(d);
  closeEditor();
  persist();
  toast("Saved — reconciliation updated", "ok");
}

/* ---------------- printing & export ---------------- */
function printHtml(title, body) {
  const w = window.open("", "_blank");
  if (!w) { toast("Allow pop-ups to print / save as PDF", "crit"); return; }
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font:13px/1.45 Inter,Segoe UI,system-ui,sans-serif;color:#14273D;margin:0}
    .strip{background:#0E2740;color:#fff;padding:14px 22px;display:flex;justify-content:space-between;align-items:center}
    .strip b{font:800 18px/1 'Bricolage Grotesque',Segoe UI,sans-serif;letter-spacing:.06em}.strip span{font-size:11px;color:#7FD3D6}
    .c{padding:18px 22px}h1{font:800 22px/1.2 'Bricolage Grotesque',Segoe UI,sans-serif;margin:0 0 8px}h2{font-size:15px;margin:18px 0 6px}
    table{width:100%;border-collapse:collapse;margin:6px 0}th{background:#0E2740;color:#fff;text-align:left;padding:6px 8px;font-size:11px;letter-spacing:.06em;text-transform:uppercase}
    td{padding:6px 8px;border-bottom:1px solid #E2DACA;vertical-align:top}.n{text-align:right;font-family:ui-monospace,Menlo,monospace}tr.tot td{background:#EAE3D2;font-weight:700}
    .crit{color:#B3261E;font-weight:600}.warn{color:#A86400}.ok{color:#2E7A06}.meta{display:grid;grid-template-columns:repeat(2,1fr);gap:4px 20px}
    .foot{color:#5D6B7A;font-size:11px;padding:10px 22px;border-top:1px solid #E2DACA;margin-top:20px}@media print{.noprint{display:none}}
  </style></head><body><div class="strip"><b>FINDEEPENDENCE</b><span>CA Deep Dalal · Chartered Accountant · Fund Manager</span></div><div class="c">${body}</div>
  <div class="foot">FinDeependence · Pharma Order Desk · printed ${new Date().toLocaleString("en-IN")}</div>
  <script>setTimeout(function(){window.print()},400)<\/script></body></html>`);
  w.document.close();
}
function printDoc(d, kind) {
  const doc = d.docs[kind];
  const p = profile();
  if (!p.name && !p.address) toast("Tip: add our company address, GSTIN and contact in Settings → Company profile for the letterhead", "");
  const args = { doc: { ...doc, party: doc.party || dealName(d) }, rfq: d.docs.rfq, po: d.docs.po, profile: p, company: state.settings.company };
  const ok = kind === "so" ? printSalesOrder(args) : printQuotation(args);
  if (!ok) toast("Allow pop-ups to print / save as PDF", "crit");
}
function printReport(d) {
  const { rec, si } = dealAlerts(d);
  let body = `<h1>Reconciliation report — ${esc(dealName(d))}</h1><div class="meta">${KIND_ORDER.map((k) => `<div><b>${KINDS[k].label}:</b> ${d.docs?.[k] ? esc((d.docs[k].docNo || "received") + " · " + (d.docs[k].date || "")) : "—"}</div>`).join("")}</div>`;
  for (const st of STAGES) {
    const r = rec[st.id], x = si[st.id];
    body += `<h2>${esc(st.title)} — ${!r.ready ? "waiting for documents" : r.counts.crit ? `<span class="crit">${r.counts.crit} mismatch(es)</span>` : r.counts.warn ? `<span class="warn">${r.counts.warn} point(s) to review</span>` : '<span class="ok">matched</span>'}</h2>`;
    if (!r.ready) continue;
    body += r.issues.length ? `<table><tbody>${r.issues.map((i) => `<tr><td class="${i.sev}" style="width:90px">${{ crit: "MISMATCH", warn: "REVIEW", info: "NOTE" }[i.sev]}</td><td>${esc(i.msg)}</td></tr>`).join("")}</tbody></table>` : "<p>All items, quantities, quality, rates and terms agree.</p>";
    body += `<table><thead><tr><th>Level</th><th>Checker</th><th>Status</th><th>Remark</th></tr></thead><tbody>${[0, 1, 2].map((i) => { const c = x.checks[i]; return `<tr><td>${i + 1}</td><td>${esc(c?.name || checkers()[i])}</td><td>${c && c.valid ? `<span class="ok">✓ Reconciled ${when(c.at)}</span>` : c ? '<span class="warn">Out of date</span>' : "Pending"}</td><td>${esc(c?.remark || "")}</td></tr>`; }).join("")}</tbody></table>`;
  }
  printHtml(`Reconciliation ${dealName(d)}`, body);
}
function exportXlsx(d) {
  const XLSX = window.XLSX;
  const { rec, si } = dealAlerts(d);
  const wb = XLSX.utils.book_new();
  const sum = [["Deal", dealName(d)], [], ["Stage", "Status", "Mismatches", "To review", "Signed"]];
  for (const st of STAGES) { const r = rec[st.id]; sum.push([st.title, r.ready ? r.status : "waiting", r.counts.crit, r.counts.warn, `${si[st.id].n}/3`]); }
  sum.push([], ["Stage", "Severity", "Finding"]);
  for (const st of STAGES) for (const i of rec[st.id].issues) sum.push([st.title, i.sev, i.msg]);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sum), "Summary");
  for (const k of KIND_ORDER) {
    const doc = d.docs?.[k]; if (!doc) continue;
    const rows = [[KINDS[k].long, doc.docNo], ["Date", doc.date], ["Customer", doc.party], [], ["Item", "Quality", "Item code", "HSN", "Pack", "Qty", "Unit", "Rate", "Amount", "GST %", "Delivery date"]];
    doc.items.forEach((it) => rows.push([it.name, it.spec, it.code || "", it.hsn || "", it.pack, it.qty, it.unit, it.rate, it.amount, it.gst ?? "", it.schedule || ""]));
    rows.push([]); TERMS.forEach((t) => doc.terms?.[t.key] && rows.push([t.label, doc.terms[t.key]]));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), KINDS[k].label.slice(0, 30));
  }
  XLSX.writeFile(wb, `Reconciliation - ${dealName(d).replace(/[\\/:*?"<>|]/g, "")}.xlsx`);
}
function mailQuote(d) {
  const q = d.docs.quotation;
  const lines = q.items.map((it, i) => `${i + 1}. ${it.name}${it.spec ? " (" + it.spec + ")" : ""} — ${fmtNum(it.qty, 3)} ${it.unit || ""} @ ${q.currency || ""} ${fmtNum(it.rate, 4)}`);
  const terms = TERMS.filter((t) => q.terms?.[t.key]).map((t) => `${t.label}: ${q.terms[t.key]}`);
  const body = `Dear Sir/Madam,\n\nWith reference to your RFQ ${d.docs.rfq?.docNo || q.ref || ""}, please find our quotation ${q.docNo || ""} dated ${q.date || ""}:\n\n${lines.join("\n")}\n\nTotal: ${q.currency || ""} ${fmtNum(docTotal(q))}\n\n${terms.join("\n")}\n\nThe quotation PDF is attached.\n\nRegards,\n${state.settings.company}`;
  location.href = `mailto:${encodeURIComponent(d.email || "")}?subject=${encodeURIComponent(`Quotation ${q.docNo || ""} - ${state.settings.company}`)}&body=${encodeURIComponent(body)}`;
  if (!d.flags?.quoteSent) { d.flags = { ...(d.flags || {}), quoteSent: Date.now() }; addLog(d, "Quotation emailed to customer"); touch(d); persist(); }
}

/* ---------------- settings ---------------- */
function viewSettings() {
  const s = device.sync || { repo: "deepdalal27/pharma-business-automation-findeependence", branch: "workspace-data", path: "workspace.enc.json", token: "", passphrase: "" };
  const ai = aiSettings();
  main.innerHTML = `
  <div class="page-head"><div><h2>Settings</h2><p>Checker names, team sharing, AI reader and backups.</p></div></div>
  <div class="panel"><div class="panel-head"><div><h3>Checker master list</h3><div class="sub">The three people who sign every stage, in order. Level 2 can only tick after level 1, level 3 after level 2. Names can be changed any time.</div></div></div>
    <div class="fields">${[0, 1, 2].map((i) => `<label class="field"><span class="lbl">Level ${i + 1} checker</span><input data-checker="${i}" value="${esc(checkers()[i] || "")}"></label>`).join("")}
    </div>
    <div class="row"><button class="primary" data-act="savecheckers">Save names</button><span class="muted">Each person picks their own name in the “I am…” box at the top right on their device.</span></div></div>

  <div class="panel"><div class="panel-head"><div><h3>Company profile (letterhead on Quotation &amp; Sales Order PDFs)</h3><div class="sub">Filled automatically from the “Vendor” box of the first customer PO you upload, if empty. Shared with the team.</div></div></div>
    <div class="fields">${[["name", "Company name"], ["gstin", "GSTIN"], ["pan", "PAN"], ["phone", "Phone"], ["email", "Email"], ["contact", "Contact person"], ["drugLic", "Drug licence no."], ["website", "Website"]].map(([k, l]) => `<label class="field"><span class="lbl">${l}</span><input data-prof="${k}" value="${esc(profile()[k] || (k === "name" && !/^your company/i.test(state.settings.company) ? state.settings.company : ""))}"></label>`).join("")}</div>
    <div class="terms-grid"><label class="field"><span class="lbl">Address (one line per row)</span><textarea rows="4" data-prof="address">${esc(profile().address || "")}</textarea></label>
    <label class="field"><span class="lbl">Quotation terms &amp; conditions (printed on page 2)</span><textarea rows="4" data-prof="quoteTnc">${esc(profile().quoteTnc || "")}</textarea></label>
    <label class="field"><span class="lbl">Sales order terms &amp; conditions (printed on page 2)</span><textarea rows="4" data-prof="soTnc">${esc(profile().soTnc || "")}</textarea></label></div>
    <div class="row" style="margin-top:10px"><button class="primary" data-act="saveprofile">Save company profile</button><span class="muted">State for GST (CGST+SGST vs IGST) is taken from the first 2 digits of the GSTIN.</span></div></div>

  <div class="panel"><div class="panel-head"><div><h3>Team sharing (one workspace for all 3 checkers)</h3><div class="sub">Status: <b>${esc(syncStatus.msg)}</b></div></div></div>
    <p class="muted" style="margin-top:0">Data is saved — encrypted with your team passphrase — in this GitHub repository, on its own branch. Create a <b>fine-grained GitHub token</b> limited to this one repository with <b>Contents: Read and write</b> (github.com → Settings → Developer settings → Fine-grained tokens), paste it below, choose a passphrase, connect, then send the invite link privately to the checkers. Opening the link sets up their device; no logins.</p>
    <div class="fields"><label class="field"><span class="lbl">Repository</span><input id="s-repo" value="${esc(s.repo)}"></label>
    <label class="field"><span class="lbl">Data branch</span><input id="s-branch" value="${esc(s.branch)}"></label>
    <label class="field"><span class="lbl">File</span><input id="s-path" value="${esc(s.path)}"></label>
    <label class="field"><span class="lbl">GitHub token</span><input id="s-token" type="password" value="${esc(s.token)}" placeholder="github_pat_…"></label>
    <label class="field"><span class="lbl">Team passphrase</span><input id="s-pass" type="password" value="${esc(s.passphrase)}" placeholder="shared secret"></label></div>
    <div class="row"><button class="primary" data-act="connect">Connect & sync</button>${syncConfigured() ? `<button data-act="invite">Copy team invite link</button><button data-act="disconnect">Disconnect this device</button>` : ""}</div>
    <p class="muted" style="font-size:12.5px">The invite link contains the token and passphrase — share it only with your checkers (WhatsApp / email directly).</p></div>

  <div class="panel"><div class="panel-head"><div><h3>AI reader (optional)</h3><div class="sub">Reads scanned PDFs, photos and messy layouts with Claude. Without it, the built-in reader handles typed PDFs, Excel, emails and text.</div></div></div>
    <div class="fields"><label class="field"><span class="lbl">Anthropic API key (kept only on this device)</span><input id="ai-key" type="password" value="${esc(ai.apiKey || "")}" placeholder="sk-ant-…"></label>
    <label class="field"><span class="lbl">Model</span><input id="ai-model" value="${esc(ai.model || "claude-opus-5-5")}"></label>
    <label class="field"><span class="lbl">Use AI reader</span><select id="ai-on"><option value="1" ${ai.enabled ? "selected" : ""}>On</option><option value="" ${!ai.enabled ? "selected" : ""}>Off</option></select></label></div>
    <button class="primary" data-act="saveai">Save AI settings</button></div>

  <div class="panel"><div class="panel-head"><div><h3>Data</h3><div class="sub">${Object.keys(state.deals).length} deal(s) in this workspace</div></div></div>
    <div class="row"><button data-act="backup">Download backup</button><button data-act="restore">Restore from backup</button><button data-act="demo">Load demo deal</button>
    ${"Notification" in window ? `<button data-act="notif">Desktop alerts: ${Notification.permission}</button>` : ""}<button class="danger" data-act="wipe">Erase this device's data</button></div></div>`;
}

function viewHelp() {
  main.innerHTML = `
  <div class="page-head"><div><h2>How it works</h2><p>Four documents, three reconciliations, three checkers.</p></div></div>
  <ol class="steps-help">
    <li><b>RFQ arrives.</b> Drop the customer's RFQ (PDF, Excel, email or pasted text) in <a href="#/add">Add documents</a>. A new deal opens and the Dashboard shows <i>“New RFQ — prepare quotation”</i> to everyone on the team.</li>
    <li><b>Prepare the quotation.</b> Press <i>Create from RFQ</i>: items and terms are copied — fill in your rates, payment, delivery and shipment terms. Or upload the quotation you made. The app checks it covers every RFQ item in the asked quantity and quality.</li>
    <li><b>Send it.</b> <i>PDF</i> prints the quotation in the buyer-portal layout (Quotation No., RFQ Ref., validity, price basis, and per item HSN, quantity, basic price, GST %, total cost and payment terms) on your letterhead from Settings, <i>Email</i> opens your mail app with the summary. Tick <i>Sent to customer</i>.</li>
    <li><b>Purchase order comes in.</b> Drop the PO. It is filed to the right deal automatically (by quotation number or customer) and compared with the quotation: item, quantity, quality/grade, rate, amount, payment, delivery, shipment, taxes, shelf life, documents, validity. Every difference is listed at the top in plain words.</li>
    <li><b>Three-level sign-off.</b> Level 1 ticks and reconciles first, then level 2, then level 3. Mismatches need a remark. If a document is changed after someone ticked, their tick is marked out of date and must be redone.</li>
    <li><b>Sales order.</b> Press <i>Create from PO</i> (or upload your SO). Its <i>PDF</i> mirrors the customer's PO layout: three address boxes, payment and Incoterms, PO and RFQ references, a conditions table (basic price, CGST + SGST or IGST), the amount in words and your terms page. It is compared with the PO in the same way and signed off by the three checkers. Then <i>Mark completed</i>.</li>
  </ol>
  <div class="panel" style="margin-top:14px"><h3 style="font:800 18px var(--display);margin-bottom:6px">What counts as a mismatch</h3>
  <p class="muted" style="margin:0">Red (<b>Mismatch</b>): item missing or extra, strength, quantity, quality/grade (IP/BP/USP…), rate, GST %, order value, currency, payment / delivery / shipment / taxes / shelf-life terms, PO after quotation validity. Amber (<b>Review</b>): unit, HSN code, item code, delivery date, a term stated in only one document, other wording differences, arithmetic errors, reference numbers. Blue (<b>Note</b>): same item or term worded differently (e.g. “Delivered At Place” vs “DAP”).</p></div>`;
}

/* ---------------- demo ---------------- */
async function loadDemo() {
  const files = ["1-rfq-email.txt", "2-quotation.txt", "3-purchase-order.csv", "4-sales-order.txt"];
  const d = newDeal("Sunrise Healthcare Pvt Ltd (demo)");
  for (const f of files) {
    const r = await fetch("samples/" + f);
    const buf = await r.arrayBuffer();
    const { readBuffer } = await import("./extract.js");
    const ai = aiSettings(); const was = ai.enabled; if (was) saveAiSettings({ ...ai, enabled: false });
    try { const [res] = await readBuffer(buf, f, f.endsWith(".csv") ? "text/csv" : "text/plain"); d.docs[res.doc.kind] = { ...res.doc, source: { name: "demo/" + f } }; }
    finally { if (was) saveAiSettings(ai); }
  }
  d.flags.quoteSent = Date.now() - 6 * 86400000;
  addLog(d, "Demo deal loaded");
  touch(d); persist();
  location.hash = `#/deal/${d.id}`;
}

/* ---------------- event delegation ---------------- */
document.addEventListener("click", async (e) => {
  const go = e.target.closest("[data-go]");
  if (go && !e.target.closest("button[data-act], input, select")) { location.hash = go.dataset.go; return; }
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act, d = b.dataset.id ? state.deals[b.dataset.id] : null;
  const curDeal = () => state.deals[(location.hash.match(/#\/deal\/([^/?]+)/) || [])[1]];
  switch (act) {
    case "newdeal": { const nd = newDeal(""); addLog(nd, "Deal created"); persist(); location.hash = `#/deal/${nd.id}`; break; }
    case "demo": await loadDemo(); break;
    case "notif": if ("Notification" in window) await Notification.requestPermission(); render(); break;
    case "upload": { const p = $("#filepick"); p.onchange = () => { if (p.files.length) ingestFiles([...p.files], b.dataset.kind, d.id); p.value = ""; }; p.click(); break; }
    case "paste": openPaste(d.id, b.dataset.kind); break;
    case "blank": openEditor(d.id, b.dataset.kind); break;
    case "edit": openEditor(d.id, b.dataset.kind); break;
    case "mkquote": {
      const r = d.docs.rfq, n = Object.values(state.deals).filter((x) => x.docs?.quotation).length + 1;
      openEditor(d.id, "quotation", { kind: "quotation", docNo: `Q/${new Date().getFullYear()}/${String(n).padStart(4, "0")}`, date: today(), party: r.party || dealName(d), ref: r.docNo || "", rfqRef: r.docNo || "", rfqDate: r.date || "", currency: r.currency || "INR",
        billTo: r.billTo || [], shipTo: r.shipTo || [], partyGstin: r.partyGstin || "", vendorCode: r.vendorCode || "", deliveryState: r.deliveryState || "", contact: r.contact || "", remarks: r.remarks || "",
        items: r.items.map((it) => ({ ...it, flags: [], rate: it.rate ?? null, amount: null })), terms: { ...r.terms } });
      break;
    }
    case "mkso": {
      const p = d.docs.po, n = Object.values(state.deals).filter((x) => x.docs?.so).length + 1;
      openEditor(d.id, "so", { kind: "so", docNo: `SO/${new Date().getFullYear()}/${String(n).padStart(4, "0")}`, date: today(), party: p.party || dealName(d), ref: p.docNo || "", poDate: p.date || "", rfqRef: p.rfqRef || d.docs.quotation?.rfqRef || d.docs.rfq?.docNo || "",
        currency: p.currency || d.docs.quotation?.currency || "INR", billTo: p.billTo || [], shipTo: p.shipTo || [], partyGstin: p.partyGstin || "", vendorCode: p.vendorCode || d.docs.quotation?.vendorCode || "",
        deliveryState: p.deliveryState || d.docs.quotation?.deliveryState || "", remarks: p.remarks || "", gstSplit: p.gstSplit || "",
        items: p.items.map((it) => ({ ...it, flags: [] })), terms: { ...p.terms } });
      break;
    }
    case "mailquote": mailQuote(d); break;
    case "printdoc": printDoc(d, b.dataset.kind); break;
    case "report": printReport(curDeal()); break;
    case "xlsx": exportXlsx(curDeal()); break;
    case "close": { const x = curDeal(); x.closed = Date.now(); addLog(x, "Deal marked completed"); touch(x); persist(); break; }
    case "reopen": { const x = curDeal(); delete x.closed; addLog(x, "Deal reopened"); touch(x); persist(); break; }
    case "deldeal": { const x = curDeal(); if (confirm(`Delete the deal “${dealName(x)}” and all its documents?`)) { deleteDeal(x.id); persist(); location.hash = "#/deals"; } break; }
    case "tick": {
      const rung = b.closest(".rung"), stId = b.dataset.st, i = +b.dataset.i;
      const rec = reconcileDeal(d)[stId], name = checkers()[i];
      const ack = $(".ack", rung), remark = $(".remark", rung).value.trim();
      if (ack && !ack.checked) { toast("Please confirm you have reviewed all the listed points", "crit"); ack.focus(); return; }
      if (rec.counts.crit && !remark) { toast("A remark is required when mismatches exist", "crit"); $(".remark", rung).focus(); return; }
      d.checks = d.checks || {};
      const arr = (d.checks[stId] || [null, null, null]).slice(0, 3);
      arr[i] = { name, at: Date.now(), remark, sig: rec.sig, issues: rec.counts.crit + rec.counts.warn };
      d.checks[stId] = arr;
      addLog(d, `${STAGES.find((s) => s.id === stId).title}: level ${i + 1} reconciled by ${name}${remark ? ` — “${remark}”` : ""}`);
      touch(d); persist();
      toast(`Level ${i + 1} signed by ${name}`, "ok");
      break;
    }
    case "untick": {
      const stId = b.dataset.st, i = +b.dataset.i;
      d.checks[stId][i] = null;
      addLog(d, `${STAGES.find((s) => s.id === stId).title}: level ${i + 1} tick withdrawn`);
      touch(d); persist(); break;
    }
    case "readpaste": {
      const t = $("#pastebox").value; if (!t.trim()) return;
      const r = await fromText(t, $("#pastekind").value || undefined, { type: "text", name: "Pasted text" }, setStatus);
      setStatus(""); queueDoc(r, $("#pastekind").value || undefined); $("#pastebox").value = ""; renderPending(); break;
    }
    case "commit": commitPending(); break;
    case "clearpending": pending = []; renderPending(); break;
    case "droppending": pending = pending.filter((p) => p.key !== b.dataset.k); renderPending(); break;
    case "ed-cancel": closeEditor(); break;
    case "ed-save": saveEditor(); break;
    case "ed-tab": draft.tab = b.dataset.t; renderEditor(); break;
    case "ed-addrow": draft.doc.items.push(blankItem()); renderEditor(); break;
    case "ed-delrow": draft.doc.items.splice(+b.dataset.i, 1); renderEditor(); break;
    case "ed-reparse": {
      const t = $("#ed-raw").value; const p = smartParse({ text: t }, draft.kind, { ourNames: ourNames() });
      draft.doc = { ...draft.doc, ...Object.fromEntries(Object.entries(p).filter(([k, v]) => k !== "kind" && (Array.isArray(v) ? v.length : v && (typeof v !== "object" || Object.keys(v).length)))), rawText: t };
      draft.tab = "items"; renderEditor(); toast(`Read ${p.items.length} item(s) from the text`); break;
    }
    case "paste-read": {
      const t = $("#paste-text").value; const { dealId, kind } = b.dataset;
      const r = await fromText(t, kind, { type: "text", name: "Pasted text" });
      closeEditor(); openEditor(dealId, kind, { ...r.doc, kind, source: r.source }); break;
    }
    case "savecheckers": {
      const names = $$("[data-checker]").map((i) => i.value.trim() || `Checker ${+i.dataset.checker + 1}`);
      const old = state.settings.checkers;
      if (old.includes(device.me)) { device.me = names[old.indexOf(device.me)]; persistDevice(); }
      state.settings.checkers = names; state.settings.updatedAt = Date.now();
      persist(); toast("Checker names saved", "ok"); break;
    }
    case "saveprofile": {
      const prof = { ...profile() };
      $$("[data-prof]").forEach((i) => (prof[i.dataset.prof] = i.value.trim()));
      prof.stateCode = (prof.gstin.match(/^\d{2}/) || [""])[0];
      state.settings.profile = prof;
      if (prof.name) state.settings.company = prof.name;
      state.settings.updatedAt = Date.now();
      syncReadContext(); persist(); toast("Company profile saved", "ok"); break;
    }
    case "connect": {
      device.sync = { repo: $("#s-repo").value.trim(), branch: $("#s-branch").value.trim(), path: $("#s-path").value.trim(), token: $("#s-token").value.trim(), passphrase: $("#s-pass").value };
      persistDevice(); await syncNow();
      toast(syncStatus.state === "ok" ? "Connected — team sync is on" : "Sync problem: " + syncStatus.msg, syncStatus.state === "ok" ? "ok" : "crit");
      if (syncStatus.state === "ok") startAutoSync();
      render(); break;
    }
    case "disconnect": device.sync = null; persistDevice(); syncStatus.state = "off"; syncStatus.msg = "Not connected — data stays in this browser"; render(); break;
    case "invite": { const l = inviteLink(); try { await navigator.clipboard.writeText(l); toast("Invite link copied — send it privately to the checkers", "ok"); } catch { prompt("Copy this invite link:", l); } break; }
    case "saveai": saveAiSettings({ apiKey: $("#ai-key").value.trim(), model: $("#ai-model").value.trim() || "claude-opus-5-5", enabled: !!$("#ai-on").value }); toast("AI settings saved", "ok"); render(); break;
    case "backup": { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([exportBackup()], { type: "application/json" })); a.download = `pharma-order-desk-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click(); break; }
    case "restore": { const p = $("#filepick"); p.accept = ".json"; p.onchange = async () => { try { importBackup(await p.files[0].text()); toast("Backup restored", "ok"); } catch (err) { toast(err.message, "crit"); } p.value = ""; p.accept = ".pdf,.xlsx,.xls,.xlsm,.ods,.csv,.txt,.eml,.html,.htm,.png,.jpg,.jpeg,.webp"; }; p.click(); break; }
    case "wipe": if (confirm("Erase all deals stored on this device? (Team data on GitHub is not touched.)")) { localStorage.removeItem("pod.state.v1"); location.reload(); } break;
  }
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.matches("[data-act=sent]")) { const d = state.deals[t.dataset.id]; d.flags = d.flags || {}; if (t.checked) { d.flags.quoteSent = Date.now(); addLog(d, "Quotation marked as sent"); } else delete d.flags.quoteSent; touch(d); persist(); }
  if (t.matches("select[data-pk]")) { const p = pending.find((x) => x.key === t.dataset.pk); if (t.dataset.f === "kind") { p.doc.kind = t.value; p.dealId = guessDeal(p.doc); } else p.dealId = t.value; renderPending(); }
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (!draft) return;
  if (t.dataset.hf) draft.doc[t.dataset.hf] = t.value;
  if (t.dataset.hl) draft.doc[t.dataset.hl] = t.value.split("\n").map((x) => x.trim()).filter(Boolean);
  if (t.dataset.term) { draft.doc.terms = draft.doc.terms || {}; if (t.value.trim()) draft.doc.terms[t.dataset.term] = t.value; else delete draft.doc.terms[t.dataset.term]; }
  if (t.dataset.f && t.dataset.i !== undefined && t.closest("table.edit")) {
    draft.doc.items[+t.dataset.i][t.dataset.f] = t.value;
    const tot = $("#ed-total"); if (tot) tot.textContent = fmtNum(docTotal({ items: draft.doc.items.map((it) => ({ qty: num(it.qty), rate: num(it.rate), amount: num(it.amount) })) }));
  }
});
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && draft) closeEditor(); });

function openPaste(dealId, kind) {
  draft = { dealId, kind, doc: { items: [] }, tab: "paste" };
  $("#modal").innerHTML = `<div class="modal-bg"><div class="modal" style="width:min(760px,100%)"><div class="modal-head"><h3>Paste ${KINDS[kind].long}</h3><button data-act="ed-cancel">Close</button></div>
  <div class="modal-body"><p class="muted" style="margin-top:0">Paste the email or document text, or just type the facts — one item per line (e.g. “Paracetamol IP 500mg – 2000 kg @ 450”) and terms as “Payment terms: 30 days”.</p>
  <textarea id="paste-text" rows="14"></textarea><div class="row" style="margin-top:10px"><button class="primary" data-act="paste-read" data-deal-id="${dealId}" data-kind="${kind}">Read & review</button></div></div></div></div>`;
  $("#paste-text").focus();
}

/* ---------------- router ---------------- */
function render() {
  const h = location.hash || "#/";
  const [path, query = ""] = h.slice(1).split("?");
  const parts = path.split("/").filter(Boolean);
  const route = parts[0] || "dash";
  renderHeader(route === "deal" ? "deal" : route);
  if (route === "dash") viewDash();
  else if (route === "add") viewAdd();
  else if (route === "deals") viewDeals(query);
  else if (route === "deal") viewDeal(parts[1], parts[2]);
  else if (route === "settings") viewSettings();
  else if (route === "help") viewHelp();
  else viewDash();
}
window.addEventListener("hashchange", () => { render(); if (!location.hash.startsWith("#/deal/")) window.scrollTo(0, 0); });

// Re-render on data changes, but never while someone is typing in the page (sync arrives every ~45 s).
let pendingRender = false;
onChange((reason) => {
  if (reason === "remote") checkNewRfqs();
  const typing = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !draft;
  if (reason === "sync") { renderHeader((location.hash.split("/")[1] || "dash").split("?")[0]); return; }
  if (draft) return;
  if (typing && reason === "remote") { pendingRender = true; return; }
  render();
});
document.addEventListener("focusout", () => { if (pendingRender) { pendingRender = false; setTimeout(render, 50); } });

function checkNewRfqs() {
  let any = false;
  const quiet = !device.firstSyncDone; // a device's first sync pulls history; don't alert for all of it
  if (quiet) device.firstSyncDone = true;
  for (const d of Object.values(state.deals)) {
    if (d.docs?.rfq && !d.docs?.quotation && !device.notified[d.id]) { if (!quiet) notify("New RFQ received", `${dealName(d)} · ${d.docs.rfq.items?.length || 0} item(s)`); device.notified[d.id] = true; any = true; }
    const r = d.docs?.po && reconcileDeal(d).po;
    const key = d.id + ":po:" + (r?.sig || "");
    if (r?.ready && r.counts.crit && !device.notified[key]) { if (!quiet) notify("PO mismatch", `${dealName(d)}: ${r.counts.crit} difference(s) vs quotation`); device.notified[key] = true; any = true; }
  }
  if (any || quiet) persistDevice();
}

$("#me").addEventListener("change", (e) => { device.me = e.target.value; persistDevice(); render(); });
$("#theme").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  const next = cur === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("pod.theme", next); } catch { /* ignore */ }
});
$("#sync").addEventListener("click", () => { if (syncConfigured()) syncNow(); else location.hash = "#/settings"; });

syncReadContext();
onChange((reason) => { if (reason === "remote") syncReadContext(); });
if (acceptInvite()) toast("Team workspace connected on this device. Pick your name in “I am…” (top right).", "ok");
// mark existing RFQs as already notified on first run so only new ones raise alerts
if (!device.initialised) { for (const id of Object.keys(state.deals)) device.notified[id] = true; device.initialised = true; persistDevice(); }
render();
startAutoSync();
