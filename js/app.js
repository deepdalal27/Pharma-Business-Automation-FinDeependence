// Pharma Order Desk — UI. Hash routes: #/ · #/add · #/deals · #/deal/<id> · #/settings · #/help
import { KINDS, KIND_ORDER, STAGES, TERMS, reconcileDeal, docTotal, fmtNum, num, normText, refMatch, samePartyName } from "./reconcile.js";
import { smartParse } from "./parse.js";
import { readFile, fromText, setReadContext, readMail } from "./extract.js";
import * as IN from "./inbox.js";
import { printQuotation, printSalesOrder, lineCalc, gstMode } from "./print.js";
import * as OS from "./outstanding.js";
import { sendMail, testMailer, scriptSource, newSecret, mailerReady, SCRIPT_URL_RE, fetchInbox, canReadInbox, SCRIPT_VERSION } from "./mailer.js";
import { aiSettings, saveAiSettings, aiEnabled } from "./ai.js";
import {
  state, device, persist, persistDevice, onChange, newDeal, deleteDeal, deleteRecord, touch, addLog, uid,
  syncStatus, syncNow, startAutoSync, syncConfigured, inviteLink, acceptInvite, exportBackup, importBackup,
  listInboxFiles, readInboxFile, deleteInboxFile, runInboxAction,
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
  const rv = toReview().length, at = $('#tabs a[data-r="add"]');
  if (at) at.innerHTML = "Add documents" + (rv ? `<span class="badge">${rv}</span>` : "");
  const od = OS.partySummary(state.bills, state.parties).filter((p) => p.overdue > 0).length;
  const ot = $('#tabs a[data-r="outstanding"]');
  if (ot) ot.innerHTML = "Outstanding" + (od ? `<span class="badge">${od}</span>` : "");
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
  const ost = OS.totals(state.bills);
  const odParties = OS.partySummary(state.bills, state.parties).filter((p) => p.overdue > 0).slice(0, 6);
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
    <a class="tile ${ost.overdue ? "crit" : "info"}" href="#/outstanding"><div class="lbl">Outstanding to receive</div><div class="v">${compact(ost.total)}</div>${ost.overdue ? `<div class="muted" style="font-size:12px">${compact(ost.overdue)} overdue</div>` : ""}</a>
  </div>
  ${myTurn.length ? `<div class="banner warn"><h3>Your turn, ${esc(device.me)}: ${myTurn.length} check(s) waiting for you</h3><ul>${myTurn.map((a) => `<li><a href="${a.href}">${esc(a.title)}</a></li>`).join("")}</ul></div>` : ""}
  ${toReview().length || inboxList().some((r) => r.status === "filed" && Date.now() - r.createdAt < 2 * 86400000) ? inboxPanel({ compact: true }) : ""}
  ${odParties.length ? `<div class="panel"><div class="panel-head"><div><h3>Payments overdue</h3><div class="sub">Largest overdue amounts first</div></div><a class="small" href="#/outstanding">All outstanding ›</a></div>
    <div class="alerts">${odParties.map((p) => `<a class="alert crit" href="#/party/${encodeURIComponent(p.key)}" style="text-decoration:none;color:inherit"><span class="pill crit">${p.maxOverdue} days</span>
      <div class="grow"><div class="t">${esc(p.name)} — ${money(p.overdue)} overdue</div><div class="s">${p.bills.length} invoice(s) · total ${money(p.total)} · last reminder ${p.lastReminder ? when(p.lastReminder) : "never"}</div></div>
      <button class="small primary" data-act="remind" data-key="${esc(p.key)}">Send reminder</button></a>`).join("")}</div></div>` : ""}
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
  $("#email").addEventListener("change", (e) => {
    d.email = e.target.value.trim(); touch(d);
    const k = OS.partyKey(dealName(d)), em = OS.splitEmails(d.email);
    if (em.length && !(state.parties[k]?.emails || []).length) saveParty(k, { name: dealName(d), emails: em });
    persist();
  });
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
    ${k === "so" ? `<button class="small" data-act="printdoc" data-id="${d.id}" data-kind="so">PDF</button><button class="small" data-act="billfromso" data-id="${d.id}">Add to outstanding</button>` : ""}
    <button class="small" data-act="upload" data-id="${d.id}" data-kind="${k}">Replace</button></div>
    ${k === "so" ? dealBills(d).map((b) => `<a class="muted" style="font-size:12.5px;display:block" href="#/party/${encodeURIComponent(b.partyKey)}">Invoice ${esc(b.invoiceNo || "—")} · ${OS.isOpen(b) ? `balance ${money(OS.balance(b))} · due ${OS.showDate(b.dueDate)}` : "received ✓"}</a>`).join("") : ""}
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
  ${inboxPanel()}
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

// Save one checked document into its deal (a new deal when dealId is "new").
function fileDoc(p) {
  let d = p.dealId === "new" ? null : state.deals[p.dealId];
  if (!d) d = newDeal(p.doc.party || "");
  if (!d.customer && p.doc.party) d.customer = p.doc.party;
  // a portal account code ("ACME_RM") gives way to the full company name from a later PO
  else if (p.doc.party && /^[A-Z0-9_\-]+$/.test(d.customer || "") && /\s/.test(p.doc.party) && samePartyName(d.customer, p.doc.party)) d.customer = p.doc.party;
  d.docs[p.doc.kind] = { ...p.doc, savedAt: Date.now() };
  adoptVendorProfile(p.doc);
  addLog(d, `${KINDS[p.doc.kind].label} ${p.doc.docNo || ""} added from ${p.doc.source?.name || "text"}`);
  if (p.fromEmail && !d.email) d.email = p.fromEmail;
  touch(d);
  if (p.doc.kind === "rfq") device.notified[d.id] = true;
  return d;
}
function commitPending() {
  let last = null;
  const byMail = {};
  for (const p of pending) {
    last = fileDoc(p);
    if (p.mailId) (byMail[p.mailId] = byMail[p.mailId] || []).push(filedRef(last, p.doc));
  }
  for (const [id, filed] of Object.entries(byMail)) if (state.inbox[id]) Object.assign(state.inbox[id], { status: "filed", filed, docs: undefined, by: device.me || "", updatedAt: Date.now() });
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

/* ---------------- outstanding receivables ---------------- */
const mailCfg = () => state.settings.mail || {};
const ourCompany = () => profile().name || (/^your company/i.test(state.settings.company) ? "" : state.settings.company);
const money = (v, cur = "INR") => OS.rupees(v, cur);
const compact = (v) => (v >= 1e7 ? `₹${(v / 1e7).toFixed(2)} Cr` : v >= 1e5 ? `₹${(v / 1e5).toFixed(2)} L` : `₹${Math.round(v).toLocaleString("en-IN")}`);
const odLabel = (d) => (d > 0 ? `<span class="pill crit">${d} days overdue</span>` : d === 0 ? `<span class="pill warn">Due today</span>` : `<span class="pill">Due in ${-d} days</span>`);
const keyUrl = (k) => encodeURIComponent(k);

// Email addresses for a party: the party master first, then any deal of that customer.
function partyEmails(key, name) {
  const pm = state.parties[key];
  if (pm?.emails?.length) return pm.emails;
  const d = Object.values(state.deals).find((x) => x.email && (OS.partyKey(dealName(x)) === key || (name && samePartyName(dealName(x), name))));
  return d ? OS.splitEmails(d.email) : [];
}
function saveParty(key, patch) {
  const cur = state.parties[key] || { key, name: patch.name || key, emails: [] };
  state.parties[key] = { ...cur, ...patch, key, updatedAt: Date.now() };
}

function viewOutstanding(query) {
  const f = new URLSearchParams(query).get("f") || "";
  const t = OS.totals(state.bills);
  let list = OS.partySummary(state.bills, state.parties);
  list.forEach((p) => { if (!p.emails.length) p.emails = partyEmails(p.key, p.name); });
  if (f === "overdue") list = list.filter((p) => p.overdue > 0);
  const ready = mailerReady(mailCfg());
  const totalAll = Object.values(t.buckets).reduce((a, b) => a + b, 0) || 1;
  const BCOL = { notdue: "var(--ok)", b30: "var(--pen)", b60: "var(--warn)", b90: "#D9480F", b90p: "var(--crit)" };
  main.innerHTML = `
  <div class="page-head"><div><h2>Outstanding receivables</h2><p>How much is due, from whom and since when. Payment reminders go out by email straight from here.</p></div>
  <div class="row"><button data-act="billadd">+ Add invoice</button><button data-act="billimport">Import Excel / CSV</button><button data-act="osxlsx" ${Object.keys(state.bills).length ? "" : "disabled"}>Excel</button>
  <button class="primary" data-act="remindall" ${list.some((p) => p.overdue > 0) ? "" : "disabled"}>Remind all overdue</button></div></div>
  ${ready ? "" : `<div class="banner warn"><b>Direct sending is not set up yet.</b> Reminders open ready-written in Gmail or Yahoo Mail for you to press Send. To send straight from the app (free), finish <a href="#/settings">Settings → Email sending</a> once — about 5 minutes.</div>`}
  <div class="tiles">
    <a class="tile info" href="#/outstanding"><div class="lbl">Total outstanding</div><div class="v">${compact(t.total)}</div></a>
    <a class="tile crit" href="#/outstanding?f=overdue"><div class="lbl">Overdue</div><div class="v">${compact(t.overdue)}</div></a>
    <div class="tile warn"><div class="lbl">Falling due in 7 days</div><div class="v">${compact(t.dueSoon)}</div></div>
    <div class="tile"><div class="lbl">Parties with dues</div><div class="v">${t.parties}</div></div>
  </div>
  ${t.total ? `<div class="panel"><div class="panel-head"><div><h3>Ageing</h3><div class="sub">Outstanding by days past the due date</div></div></div>
    <div class="agebar">${OS.BUCKETS.map((b) => t.buckets[b.key] ? `<span style="width:${(t.buckets[b.key] / totalAll) * 100}%;background:${BCOL[b.key]}" title="${b.label}: ${money(t.buckets[b.key])}"></span>` : "").join("")}</div>
    <div class="agelegend">${OS.BUCKETS.map((b) => `<span><i style="background:${BCOL[b.key]}"></i>${b.label}<b class="num">${money(t.buckets[b.key])}</b></span>`).join("")}</div></div>` : ""}
  <div class="panel"><div class="panel-head"><div><h3>Party-wise outstanding${f === "overdue" ? " · overdue only" : ""}</h3><div class="sub">Click a party to see its invoices, record payments or edit its email.</div></div>
    <input id="osq" placeholder="Search party" style="min-width:200px"></div>
  ${list.length ? `<div class="tbl-wrap"><table><thead><tr><th>Party</th><th>Email</th><th class="num">Invoices</th><th class="num">Outstanding</th><th class="num">Overdue</th><th>Oldest</th><th>Last reminder</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr class="click" data-go="#/party/${keyUrl(p.key)}" data-hay="${esc(p.name.toLowerCase())}"><td><b>${esc(p.name)}</b></td>
      <td>${p.emails.length ? esc(p.emails.join(", ")) : '<span class="pill warn">add email</span>'}</td><td class="num">${p.bills.length}</td>
      <td class="num"><b>${money(p.total)}</b></td><td class="num ${p.overdue ? "crit" : ""}">${p.overdue ? money(p.overdue) : "—"}</td><td>${odLabel(p.maxOverdue)}</td>
      <td class="muted">${p.lastReminder ? when(p.lastReminder) : "never"}</td>
      <td><button class="small primary" data-act="remind" data-key="${esc(p.key)}">Send reminder</button></td></tr>`).join("")}
  </tbody></table></div>` : `<div class="empty">No outstanding invoices${f ? " in this view" : ""}. Add one with <b>+ Add invoice</b>, import your outstanding list from Tally / Excel, or use <b>Add to outstanding</b> on a sales order.</div>`}</div>`;
  $("#osq")?.addEventListener("input", (e) => { const q = e.target.value.toLowerCase(); $$("tr[data-hay]").forEach((tr) => (tr.hidden = q && !tr.dataset.hay.includes(q))); });
}

function viewParty(key) {
  key = decodeURIComponent(key || "");
  const bills = Object.values(state.bills).filter((b) => b.partyKey === key).sort((a, b) => (a.dueDate || a.invoiceDate).localeCompare(b.dueDate || b.invoiceDate));
  const pm = state.parties[key] || {};
  const name = pm.name || bills[0]?.party || key;
  if (!bills.length && !state.parties[key]) { main.innerHTML = `<div class="empty">No such party. <a href="#/outstanding">Back to outstanding</a></div>`; return; }
  const open = bills.filter(OS.isOpen), closed = bills.filter((b) => !OS.isOpen(b));
  const total = open.reduce((s, b) => s + OS.balance(b), 0);
  const emails = pm.emails?.length ? pm.emails : partyEmails(key, name);
  const history = bills.flatMap((b) => (b.reminders || []).map((r) => ({ ...r, inv: b.invoiceNo }))).sort((a, b) => b.at - a.at);
  const seenAt = new Set();
  const billRow = (b) => { const od = OS.overdueDays(b); return `<tr><td><b>${esc(b.invoiceNo || "—")}</b>${b.dealId && state.deals[b.dealId] ? ` <a class="muted" href="#/deal/${b.dealId}">deal ›</a>` : ""}</td><td>${OS.showDate(b.invoiceDate)}</td><td>${OS.showDate(b.dueDate) || "—"}</td>
    <td class="num">${money(b.amount, b.currency)}</td><td class="num">${money(OS.received(b), b.currency)}</td><td class="num"><b>${money(OS.balance(b), b.currency)}</b></td>
    <td>${OS.isOpen(b) ? odLabel(od) : b.writtenOff ? '<span class="pill">Written off</span>' : '<span class="pill ok">Received</span>'}</td><td class="num">${(b.reminders || []).length || ""}</td>
    <td style="white-space:nowrap">${OS.isOpen(b) ? `<button class="small primary" data-act="payadd" data-id="${b.id}">Payment received</button>` : ""}<button class="small" data-act="billedit" data-id="${b.id}">Edit</button><button class="small ghost" data-act="billdel" data-id="${b.id}" title="Delete">✕</button></td></tr>`; };
  const head = `<thead><tr><th>Invoice</th><th>Date</th><th>Due</th><th class="num">Amount</th><th class="num">Received</th><th class="num">Balance</th><th>Status</th><th class="num">Reminders</th><th></th></tr></thead>`;
  main.innerHTML = `
  <div class="page-head"><div><div class="lbl"><a href="#/outstanding">Outstanding</a> ›</div><h2>${esc(name)}</h2><p>${open.length} open invoice(s) · outstanding <b>${money(total)}</b></p></div>
    <div class="row"><button data-act="billadd" data-party="${esc(name)}">+ Add invoice</button>${open.length ? `<button class="primary" data-act="remind" data-key="${esc(key)}">Send payment reminder</button>` : ""}</div></div>
  <div class="panel"><div class="panel-head"><div><h3>Contact for reminders</h3><div class="sub">Used for every reminder to this party. Several emails can be separated by commas.</div></div></div>
    <div class="fields"><label class="field"><span class="lbl">To (email)</span><input id="pt-emails" value="${esc(emails.join(", "))}" placeholder="accounts@customer.com"></label>
    <label class="field"><span class="lbl">CC</span><input id="pt-cc" value="${esc(pm.cc || "")}" placeholder="purchase@customer.com"></label>
    <label class="field"><span class="lbl">Contact person (Dear …)</span><input id="pt-contact" value="${esc(pm.contact || "")}"></label>
    <label class="field"><span class="lbl">Phone</span><input id="pt-phone" value="${esc(pm.phone || "")}"></label></div>
    <button data-act="partysave" data-key="${esc(key)}" data-name="${esc(name)}">Save contact</button></div>
  <div class="panel"><div class="panel-head"><h3>Open invoices</h3></div>${open.length ? `<div class="tbl-wrap"><table>${head}<tbody>${open.map(billRow).join("")}</tbody></table></div>` : `<div class="muted">Nothing outstanding from this party.</div>`}</div>
  ${closed.length ? `<div class="panel"><div class="panel-head"><h3>Cleared invoices</h3></div><div class="tbl-wrap"><table>${head}<tbody>${closed.map(billRow).join("")}</tbody></table></div></div>` : ""}
  <div class="panel"><div class="panel-head"><h3>Reminders sent</h3></div>${history.length ? `<div class="tbl-wrap"><table><tbody>${history.filter((r) => !seenAt.has(r.at) && seenAt.add(r.at)).map((r) => `<tr><td class="muted" style="white-space:nowrap">${when(r.at)}</td><td>${esc(OS.LEVELS[r.level]?.label || r.level || "")}</td><td>${esc(r.from || "")} → ${esc(r.to || "")}</td><td>${esc(r.method === "direct" ? "sent from app" : "opened in " + r.method)}</td><td>${esc(r.by || "")}</td></tr>`).join("")}</tbody></table></div>` : `<div class="muted">No reminders yet.</div>`}</div>`;
}

/* ----- modals ----- */
function modal(title, body, width = 760) {
  $("#modal").innerHTML = `<div class="modal-bg"><div class="modal" style="width:min(${width}px,100%)"><div class="modal-head"><h3>${esc(title)}</h3><button data-act="ed-cancel">Close</button></div><div class="modal-body">${body}</div></div></div>`;
  document.body.style.overflow = "hidden";
}
function partyDatalist() {
  const names = new Set([...Object.values(state.parties).map((p) => p.name), ...Object.values(state.bills).map((b) => b.party), ...Object.values(state.deals).map(dealName)]);
  return `<datalist id="partylist">${[...names].filter(Boolean).sort().map((n) => `<option value="${esc(n)}">`).join("")}</datalist>`;
}
function openBill(b, preset = {}) {
  const x = b || OS.newBill({ creditDays: 30, ...preset });
  const key = x.partyKey || OS.partyKey(x.party);
  const em = preset.email || (x.party ? partyEmails(key, x.party).join(", ") : "");
  modal(b ? `Edit invoice ${b.invoiceNo}` : "Add invoice to outstanding", `
    <div class="fields"><label class="field"><span class="lbl">Party (customer)</span><input id="b-party" list="partylist" value="${esc(x.party)}">${partyDatalist()}</label>
    <label class="field"><span class="lbl">Party email(s) for reminders</span><input id="b-email" value="${esc(em)}" placeholder="accounts@customer.com"></label>
    <label class="field"><span class="lbl">Invoice no.</span><input id="b-no" value="${esc(x.invoiceNo)}"></label>
    <label class="field"><span class="lbl">Invoice date</span><input id="b-date" type="date" value="${esc(x.invoiceDate)}"></label>
    <label class="field"><span class="lbl">Credit days</span><input id="b-days" inputmode="numeric" value="${x.creditDays ?? ""}"></label>
    <label class="field"><span class="lbl">Due date</span><input id="b-due" type="date" value="${esc(x.dueDate)}"></label>
    <label class="field"><span class="lbl">Invoice amount (incl. GST)</span><input id="b-amt" inputmode="decimal" value="${x.amount || ""}"></label>
    <label class="field"><span class="lbl">Notes</span><input id="b-notes" value="${esc(x.notes || "")}"></label></div>
    ${b && OS.received(b) ? `<p class="muted">Received so far: ${money(OS.received(b))} (${b.payments.length} payment(s)).</p>` : ""}
    <div class="row"><button class="primary" data-act="billsave" data-id="${b ? b.id : ""}" data-deal="${esc(preset.dealId || x.dealId || "")}" data-src="${esc(preset.source || x.source || "manual")}">Save invoice</button></div>`);
  const upd = () => { const d = $("#b-date").value, n = $("#b-days").value; if (d && n !== "") $("#b-due").value = OS.addDays(d, +n); };
  $("#b-date").addEventListener("change", upd); $("#b-days").addEventListener("input", upd);
  $("#b-party").addEventListener("change", (e) => { if (!$("#b-email").value) $("#b-email").value = partyEmails(OS.partyKey(e.target.value), e.target.value).join(", "); });
}
function saveBill(btn) {
  const party = $("#b-party").value.trim(), amt = num($("#b-amt").value);
  if (!party) { toast("Enter the party name", "crit"); return; }
  if (!amt) { toast("Enter the invoice amount", "crit"); return; }
  const old = btn.dataset.id ? state.bills[btn.dataset.id] : null;
  const days = $("#b-days").value.trim();
  const b = OS.newBill({ ...(old || {}), party, invoiceNo: $("#b-no").value, invoiceDate: $("#b-date").value, creditDays: days === "" ? null : +days, dueDate: $("#b-due").value || $("#b-date").value, amount: amt, notes: $("#b-notes").value.trim(), dealId: btn.dataset.deal || old?.dealId, source: btn.dataset.src });
  state.bills[b.id] = b;
  const em = OS.splitEmails($("#b-email").value);
  if (em.length) saveParty(b.partyKey, { name: state.parties[b.partyKey]?.name || party, emails: em });
  else if (!state.parties[b.partyKey]) saveParty(b.partyKey, { name: party, emails: [] });
  if (b.dealId && state.deals[b.dealId]) { addLog(state.deals[b.dealId], `Invoice ${b.invoiceNo || ""} of ${money(b.amount)} added to outstanding`); touch(state.deals[b.dealId]); }
  closeEditor(); persist(); toast(old ? "Invoice updated" : "Invoice added to outstanding", "ok");
}
function openPayment(b) {
  modal(`Payment received · ${b.party} · ${b.invoiceNo || ""}`, `
    <p class="muted" style="margin-top:0">Balance ${money(OS.balance(b))}. Enter a part payment, or the full balance to close the invoice.</p>
    <div class="fields"><label class="field"><span class="lbl">Amount received</span><input id="p-amt" inputmode="decimal" value="${OS.balance(b)}"></label>
    <label class="field"><span class="lbl">Date</span><input id="p-date" type="date" value="${OS.todayIso()}"></label>
    <label class="field"><span class="lbl">Reference (UTR / cheque no.)</span><input id="p-ref"></label></div>
    <div class="row"><button class="primary" data-act="paysave" data-id="${b.id}">Save payment</button><button class="ghost" data-act="writeoff" data-id="${b.id}">Write off balance</button></div>`, 620);
}

// Reminder composer: editable subject / message, bill table added automatically, send direct or open in Gmail / Yahoo.
let remindKey = null;
function openRemind(key) {
  const p = OS.partySummary(state.bills, state.parties).find((x) => x.key === key);
  if (!p) { toast("Nothing outstanding for this party", "crit"); return; }
  remindKey = key;
  const cfg = mailCfg(), ready = mailerReady(cfg);
  const emails = p.emails.length ? p.emails : partyEmails(key, p.name);
  const draftR = OS.reminderDraft({ party: p, bills: p.bills, profile: profile(), company: ourCompany() });
  const senders = cfg.senders || [];
  modal(`Payment reminder · ${p.name}`, `
    <div class="fields">
      ${ready ? `<label class="field"><span class="lbl">Send from</span><select id="r-from">${senders.map((s) => `<option value="${esc(s.email)}" ${s.email === cfg.defaultFrom ? "selected" : ""}>${esc(s.email)}</option>`).join("")}</select></label>` : ""}
      <label class="field"><span class="lbl">To</span><input id="r-to" value="${esc(emails.join(", "))}" placeholder="accounts@customer.com"></label>
      <label class="field"><span class="lbl">CC</span><input id="r-cc" value="${esc([p.cc, cfg.cc].filter(Boolean).join(", "))}"></label>
      <label class="field"><span class="lbl">Tone</span><select id="r-level">${Object.entries(OS.LEVELS).map(([k, v]) => `<option value="${k}" ${k === draftR.level ? "selected" : ""}>${esc(v.label)}</option>`).join("")}</select></label>
    </div>
    <label class="field"><span class="lbl">Subject</span><input id="r-subject" value="${esc(draftR.subject)}"></label>
    <label class="field" style="margin-top:8px"><span class="lbl">Message (opening)</span><textarea id="r-intro" rows="5">${esc(draftR.intro)}</textarea></label>
    <div class="tbl-wrap" style="margin:8px 0"><table class="mini"><thead><tr><th></th><th>Invoice</th><th>Date</th><th>Due</th><th class="num">Balance</th><th>Status</th></tr></thead><tbody>
      ${p.bills.map((b) => `<tr><td><input type="checkbox" class="r-bill" value="${b.id}" checked></td><td>${esc(b.invoiceNo || "—")}</td><td>${OS.showDate(b.invoiceDate)}</td><td>${OS.showDate(b.dueDate)}</td><td class="num">${money(OS.balance(b))}</td><td>${odLabel(OS.overdueDays(b))}</td></tr>`).join("")}
    </tbody></table></div>
    <label class="field"><span class="lbl">Message (closing)</span><textarea id="r-closing" rows="6">${esc(draftR.closing)}</textarea></label>
    <div id="r-err"></div>
    <div class="row" style="margin-top:10px">
      ${ready ? `<button class="primary" data-act="remindsend">Send now</button>` : ""}
      <button data-act="remindopen" data-via="gmail">Open in Gmail</button><button data-act="remindopen" data-via="yahoo">Open in Yahoo Mail</button><button class="ghost" data-act="remindopen" data-via="mailto">Other mail app</button>
      ${ready ? "" : `<span class="muted" style="font-size:12.5px">Set up <a href="#/settings" data-act="ed-cancel">direct sending</a> to send without leaving the app.</span>`}
    </div>`, 860);
  $("#r-level").addEventListener("change", (e) => {
    const d = OS.reminderDraft({ party: p, bills: p.bills, profile: profile(), company: ourCompany(), level: e.target.value });
    $("#r-subject").value = d.subject; $("#r-intro").value = d.intro;
  });
}
function reminderFromForm() {
  const ids = new Set($$(".r-bill").filter((c) => c.checked).map((c) => c.value));
  const bills = Object.values(state.bills).filter((b) => ids.has(b.id));
  const to = OS.splitEmails($("#r-to").value).join(", "), cc = OS.splitEmails($("#r-cc").value).join(", ");
  const body = OS.reminderBody({ intro: $("#r-intro").value, closing: $("#r-closing").value, bills });
  return { bills, to, cc, subject: $("#r-subject").value.trim(), level: $("#r-level").value, from: $("#r-from")?.value || "", ...body };
}
function logReminder(key, m, method) {
  const at = Date.now();
  for (const b of m.bills) { b.reminders = [...(b.reminders || []), { at, from: m.from, to: m.to, level: m.level, method, by: device.me || "" }]; b.updatedAt = at; }
  saveParty(key, { name: state.parties[key]?.name || m.bills[0]?.party || key, emails: OS.splitEmails(m.to) });
  for (const id of new Set(m.bills.map((b) => b.dealId).filter((x) => state.deals[x]))) { addLog(state.deals[id], `Payment reminder ${method === "direct" ? "sent" : "prepared"} to ${m.to}`); touch(state.deals[id]); }
  persist();
}
async function sendReminder(btn) {
  const m = reminderFromForm();
  if (!m.bills.length) { toast("Tick at least one invoice", "crit"); return; }
  if (!m.to) { toast("Enter the party's email address", "crit"); $("#r-to").focus(); return; }
  btn.disabled = true; btn.textContent = "Sending…";
  try {
    const r = await sendMail(mailCfg(), { from: m.from, fromName: mailCfg().fromName || ourCompany(), to: m.to, cc: m.cc, subject: m.subject, text: m.text, html: m.html });
    logReminder(remindKey, m, "direct");
    closeEditor(); toast(`Reminder sent from ${r.from} to ${m.to}${r.quota !== undefined ? ` · ${r.quota} sends left today` : ""}`, "ok");
  } catch (e) {
    $("#r-err").innerHTML = `<div class="warnbox">Not sent: ${esc(e.message)}. You can still use “Open in Gmail / Yahoo Mail”.</div>`;
    btn.disabled = false; btn.textContent = "Send now";
  }
}
function openReminderIn(via) {
  const m = reminderFromForm();
  if (!m.bills.length) { toast("Tick at least one invoice", "crit"); return; }
  const senders = (mailCfg().senders || []).map((s) => s.email);
  const from = via === "gmail" ? m.from && !OS.isYahoo(m.from) ? m.from : senders.find((e) => !OS.isYahoo(e)) || "" : via === "yahoo" ? senders.find(OS.isYahoo) || "" : "";
  const url = via === "gmail" ? OS.gmailComposeUrl({ ...m, from }) : via === "yahoo" ? OS.yahooComposeUrl(m) : OS.mailtoUrl(m);
  if (via === "mailto") location.href = url; else window.open(url, "_blank", "noopener");
  logReminder(remindKey, { ...m, from: from || m.from }, via === "mailto" ? "mail app" : via === "gmail" ? "Gmail" : "Yahoo Mail");
  closeEditor(); toast("Reminder opened — press Send in your mail window", "ok");
}
function openRemindAll() {
  const list = OS.partySummary(state.bills, state.parties).filter((p) => p.overdue > 0);
  list.forEach((p) => { if (!p.emails.length) p.emails = partyEmails(p.key, p.name); });
  const cfg = mailCfg(), ready = mailerReady(cfg);
  if (!ready) { modal("Remind all overdue parties", `<p>Sending many reminders at once needs direct sending. Set it up once (free) in <a href="#/settings" data-act="ed-cancel">Settings → Email sending</a>. Until then, use <b>Send reminder</b> on each party.</p>`, 560); return; }
  modal(`Remind ${list.length} overdue part${list.length > 1 ? "ies" : "y"}`, `
    <div class="fields"><label class="field"><span class="lbl">Send from</span><select id="ra-from">${(cfg.senders || []).map((s) => `<option ${s.email === cfg.defaultFrom ? "selected" : ""}>${esc(s.email)}</option>`).join("")}</select></label></div>
    <p class="muted" style="margin-top:0">Each party gets its own email listing only its invoices, worded by how overdue it is. Parties without an email are skipped.</p>
    <div class="tbl-wrap"><table class="mini"><thead><tr><th></th><th>Party</th><th>Email</th><th class="num">Overdue</th><th>Tone</th><th>Result</th></tr></thead><tbody>
    ${list.map((p) => `<tr><td><input type="checkbox" class="ra" value="${esc(p.key)}" ${p.emails.length ? "checked" : "disabled"}></td><td>${esc(p.name)}</td><td>${p.emails.length ? esc(p.emails.join(", ")) : '<span class="pill warn">no email</span>'}</td>
      <td class="num">${money(p.overdue)}</td><td>${esc(OS.LEVELS[OS.levelFor(p.maxOverdue)].label)}</td><td class="ra-res" data-key="${esc(p.key)}"></td></tr>`).join("")}
    </tbody></table></div><div class="row" style="margin-top:10px"><button class="primary" data-act="remindallsend">Send reminders</button></div>`, 900);
}
async function sendAll(btn) {
  const cfg = mailCfg(), from = $("#ra-from").value;
  const keys = $$(".ra").filter((c) => c.checked).map((c) => c.value);
  if (!keys.length) return;
  if (!confirm(`Send ${keys.length} payment reminder email(s) from ${from}?`)) return;
  btn.disabled = true;
  let ok = 0;
  for (const key of keys) {
    const cell = $(`.ra-res[data-key="${CSS.escape(key)}"]`);
    const p = OS.partySummary(state.bills, state.parties).find((x) => x.key === key);
    if (!p) continue;
    const to = (p.emails.length ? p.emails : partyEmails(key, p.name)).join(", ");
    const d = OS.reminderDraft({ party: p, bills: p.bills, profile: profile(), company: ourCompany() });
    const body = OS.reminderBody({ intro: d.intro, closing: d.closing, bills: p.bills });
    cell.textContent = "sending…";
    try {
      await sendMail(cfg, { from, fromName: cfg.fromName || ourCompany(), to, cc: [p.cc, cfg.cc].filter(Boolean).join(", "), subject: d.subject, ...body });
      logReminder(key, { bills: p.bills, from, to, level: d.level }, "direct");
      cell.innerHTML = '<span class="pill ok">sent</span>'; ok++;
    } catch (e) { cell.innerHTML = `<span class="pill crit" title="${esc(e.message)}">failed</span> <span class="muted" style="font-size:11px">${esc(e.message)}</span>`; }
  }
  btn.textContent = `Done — ${ok} sent`;
  toast(`${ok} of ${keys.length} reminders sent`, ok === keys.length ? "ok" : "crit");
}

/* ----- import ----- */
async function readSheetRaw(file) {
  const XLSX = window.XLSX;
  const buf = await file.arrayBuffer();
  const wb = /\.csv$/i.test(file.name) ? XLSX.read(new TextDecoder().decode(buf), { type: "string", raw: true }) : XLSX.read(buf, { type: "array" });
  let best = [], n = -1;
  for (const sn of wb.SheetNames) {
    const rows = XLSX.utils.sheet_to_json(wb.Sheets[sn], { header: 1, raw: true, defval: "" });
    const c = rows.reduce((s, r) => s + r.filter((x) => String(x).trim()).length, 0);
    if (c > n) { best = rows; n = c; }
  }
  return best;
}
let pendingImport = null;
function pickImport() {
  const p = $("#filepick");
  const old = p.accept;
  p.accept = ".xlsx,.xls,.xlsm,.ods,.csv";
  p.onchange = async () => {
    const f = p.files[0]; p.value = ""; p.accept = old;
    if (!f) return;
    try {
      const res = OS.importRows(await readSheetRaw(f));
      if (!res.bills.length) throw new Error("No outstanding rows found in this file");
      pendingImport = res;
      const tot = res.bills.reduce((s, b) => s + b.pending, 0);
      modal(`Import outstanding — ${f.name}`, `
        <p style="margin-top:0"><b>${res.bills.length}</b> open invoice(s) from <b>${new Set(res.bills.map((b) => OS.partyKey(b.party))).size}</b> part(ies), total <b>${money(tot)}</b>${res.skipped ? ` · ${res.skipped} row(s) skipped (zero / credit balance)` : ""}.</p>
        <div class="tbl-wrap" style="max-height:320px"><table class="mini"><thead><tr><th>Party</th><th>Invoice</th><th>Date</th><th>Due</th><th class="num">Pending</th></tr></thead><tbody>
        ${res.bills.slice(0, 200).map((b) => `<tr><td>${esc(b.party)}</td><td>${esc(b.invoiceNo)}</td><td>${OS.showDate(b.invoiceDate)}</td><td>${OS.showDate(b.dueDate)}</td><td class="num">${money(b.pending)}</td></tr>`).join("")}</tbody></table></div>
        <label class="chk" style="display:flex;gap:6px;margin:10px 0"><input type="checkbox" id="imp-full"> This is my complete current outstanding list — earlier imported invoices missing from it have been paid</label>
        <p class="muted" style="font-size:12.5px">Invoices already in the app (same party and invoice no.) are updated, not duplicated. ${Object.keys(res.emails).length ? `Emails for ${Object.keys(res.emails).length} part(ies) will be saved.` : "Tip: add an “Email” column to save party emails too."}</p>
        <button class="primary" data-act="importapply">Import</button>`, 860);
    } catch (e) { toast(e.message, "crit"); }
  };
  p.click();
}
function applyImport() {
  const res = pendingImport; if (!res) return;
  const r = OS.applyImport(state.bills, res.bills, { fullList: $("#imp-full").checked });
  for (const b of res.bills) { const k = OS.partyKey(b.party); if (!state.parties[k]) saveParty(k, { name: b.party, emails: [] }); }
  for (const [k, em] of Object.entries(res.emails)) saveParty(k, { emails: em });
  pendingImport = null; closeEditor(); persist();
  toast(`Imported: ${r.added} new, ${r.updated} updated${r.cleared ? `, ${r.cleared} marked received` : ""}`, "ok");
}
function exportOutstanding() {
  const XLSX = window.XLSX;
  const rows = [["Party", "Email", "Invoice No", "Invoice Date", "Due Date", "Amount", "Received", "Balance", "Days overdue", "Reminders", "Last reminder"]];
  for (const b of Object.values(state.bills).filter(OS.isOpen).sort((a, c) => a.party.localeCompare(c.party) || (a.dueDate || "").localeCompare(c.dueDate || ""))) {
    const last = Math.max(0, ...(b.reminders || []).map((r) => r.at));
    rows.push([b.party, partyEmails(b.partyKey, b.party).join(", "), b.invoiceNo, OS.showDate(b.invoiceDate), OS.showDate(b.dueDate), b.amount, OS.received(b), OS.balance(b), Math.max(0, OS.overdueDays(b)), (b.reminders || []).length, last ? new Date(last).toLocaleString("en-IN") : ""]);
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "Outstanding");
  XLSX.writeFile(wb, `Outstanding ${OS.showDate(OS.todayIso()).replace(/\//g, "-")}.xlsx`);
}

// Sales order → invoice: amount with GST, credit days read from the payment terms.
function billFromSo(d) {
  const so = d.docs.so;
  const mode = gstMode(so, profile());
  // GST per item, or the document's "GST 12% extra" when the items carry no rate
  const docGst = num((String(so.terms?.taxes || "").match(/(\d+(?:\.\d+)?)\s*%/) || [])[1]);
  const withGst = so.items.reduce((s, it) => s + (lineCalc(it.gst == null && docGst ? { ...it, gst: docGst } : it, mode).total || 0), 0) || docTotal(so);
  const cd = OS.creditDays(so.terms?.payment) ?? OS.creditDays(d.docs.po?.terms?.payment) ?? 30;
  openBill(null, { party: so.party || dealName(d), amount: Math.round(withGst * 100) / 100, creditDays: cd, dealId: d.id, source: "so", email: d.email || "", currency: so.currency || "INR" });
}
const dealBills = (d) => Object.values(state.bills).filter((b) => b.dealId === d.id);

/* ---------------- RFQs & POs arriving by email (Gmail via the Apps Script, Yahoo via the GitHub Action) ---------------- */
const mailIn = () => ({ gmail: true, yahoo: true, auto: true, autoFile: true, days: 7, ...(state.settings.mailIn || {}) });
function saveMailIn(patch) { state.settings.mailIn = { ...mailIn(), ...patch }; state.settings.updatedAt = Date.now(); persist(); }
const gmailReadable = () => mailIn().gmail && canReadInbox(mailCfg());
const yahooReadable = () => mailIn().yahoo && syncConfigured();
const inboxList = () => Object.values(state.inbox || {}).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
const toReview = () => inboxList().filter((r) => r.status === "review");
const filedRef = (d, doc) => ({ dealId: d.id, kind: doc.kind, kindLabel: KINDS[doc.kind].label, docNo: doc.docNo || "", party: dealName(d) });
const mailStatus = { busy: false, at: 0, msg: "", yahooState: null, err: {} };
const viaLabel = (v) => ({ gmail: "Gmail", yahoo: "Yahoo", imap: "Email" }[v] || "Email");

/** Fetch new emails from both inboxes and file what they contain. */
async function checkMail({ manual = false, again = false } = {}) {
  if (mailStatus.busy) return;
  if (!gmailReadable() && !yahooReadable()) { if (manual) toast("Connect Gmail or Yahoo first (Settings → Read RFQs & POs from email)", "crit"); return; }
  mailStatus.busy = true; paintMailStatus();
  const tally = { new: 0, filed: 0, review: 0, ignored: 0 };
  mailStatus.err = {};
  try {
    if (gmailReadable()) {
      try {
        for (let round = 0; round < 8; round++) {
          const r = await fetchInbox(mailCfg(), { days: again ? 30 : mailIn().days, again });
          for (const msg of r.messages || []) await takeMail(msg, tally);
          if (!r.more) break;
        }
        mailStatus.gmailAt = Date.now();
      } catch (e) { mailStatus.err.gmail = e.message; }
    }
    if (yahooReadable()) {
      try {
        const { files, state: st } = await listInboxFiles();
        mailStatus.yahooState = st || { status: "never" }; mailStatus.yahooAt = Date.now();
        for (const f of files) {
          const id = f.name.replace(/\.enc\.json$/, "");
          if (!state.inbox[id]) await takeMail(await readInboxFile(f), tally);
          await deleteInboxFile(f);
        }
      } catch (e) { mailStatus.err.yahoo = e.message; }
    }
  } finally {
    mailStatus.busy = false; mailStatus.at = Date.now();
    const errs = Object.entries(mailStatus.err).map(([k, v]) => `${k === "gmail" ? "Gmail" : "Yahoo"}: ${v}`);
    const parts = [tally.filed && `${tally.filed} added`, tally.review && `${tally.review} waiting for you`, tally.ignored && `${tally.ignored} not orders`].filter(Boolean);
    mailStatus.msg = tally.new ? `${tally.new} new email${tally.new > 1 ? "s" : ""}: ${parts.join(", ")}` : "No new emails";
    if (tally.new) persist();
    if (errs.length && manual) toast(errs.join(" · "), "crit");
    else if (tally.filed || tally.review || manual) toast(mailStatus.msg, tally.review ? "" : "ok");
    if (!tally.new) render();
  }
}

// What an email holds, fixed up for a customer email: the customer is a company (not the sender's name or address).
function prepMailDocs(docs, rec, mailText = "") {
  const company = rec.company || IN.companyFromMail({ from: rec.from, text: mailText });
  return docs.map((r) => {
    const doc = { ...IN.trimDoc(r.doc, 40000) };
    if (IN.notACompany(doc.party, rec.from)) doc.party = company;
    if (!doc.contact && rec.person) doc.contact = rec.person;
    doc.source = { type: "email", name: `${r.source?.name && r.source.name !== rec.subject ? r.source.name + " · " : ""}email from ${rec.fromEmail || "unknown"} (${viaLabel(rec.via)})`, mailId: rec.id };
    return { key: uid(), doc, warnings: r.warnings || [], dealId: guessDeal(doc), mailId: rec.id, fromEmail: rec.fromEmail };
  });
}
const clashOf = (prep) => prep.find((p) => { const cur = p.dealId !== "new" && state.deals[p.dealId]?.docs?.[p.doc.kind]; return cur && normText(cur.docNo || "") !== normText(p.doc.docNo || ""); });
function fileMailPrep(rec, prep) {
  rec.filed = prep.map((p) => {
    const isNew = p.dealId === "new" || !state.deals[p.dealId];
    const d = fileDoc(p);
    return { ...filedRef(d, p.doc), isNew };
  });
  rec.briefs = prep.map((p) => IN.brief(p.doc));
  Object.assign(rec, { status: "filed", docs: undefined, updatedAt: Date.now() });
  persistDevice();
}

/** One email → read its attachments and body, then add it, ask about it, or set it aside. */
async function takeMail(msg, tally) {
  if (!msg || !msg.id || state.inbox[msg.id]) return;
  const sender = IN.parseAddress(msg.from);
  let results = [];
  try { results = await readMail(msg, undefined, () => {}); } catch (e) { console.warn(e); }
  const names = (msg.attachments || []).map((a) => a.name).join(" ");
  const dec = IN.decide(results, { subject: msg.subject, text: msg.text, names });
  const rec = {
    id: msg.id, v: 2, via: msg.via || "imap", account: msg.account || "", from: msg.from || "", fromEmail: sender.email, person: sender.name,
    company: IN.companyFromMail({ from: msg.from, text: msg.text }), subject: msg.subject || "(no subject)", date: msg.date || "",
    attachments: (msg.attachments || []).map((a) => a.name), status: dec.status === "file" ? "filed" : dec.status === "ignore" ? "ignored" : "review",
    reason: dec.status === "ignore" ? (dec.reason.startsWith("Not about") ? "not-order" : "nothing") : dec.reason, guess: dec.guess, createdAt: Date.now(), updatedAt: Date.now(),
  };
  const prep = prepMailDocs(dec.docs, rec, msg.text);
  rec.briefs = prep.map((p) => IN.brief(p.doc));
  if (rec.status === "filed") {
    // an email never silently replaces a different RFQ / PO already in a deal
    const clash = clashOf(prep);
    if (!mailIn().autoFile || clash) { rec.status = "review"; rec.reason = clash ? "clash" : "manual"; }
  }
  if (rec.status === "filed") {
    fileMailPrep(rec, prep);
    for (const f of rec.filed) notify(f.kind === "rfq" ? "New RFQ by email" : "New PO by email", `${f.party} · ${prep.find((p) => p.doc.kind === f.kind)?.doc.items.length || 0} product(s)`);
  } else if (rec.status === "review") rec.docs = prep.map(({ doc, warnings, dealId, fromEmail }) => ({ doc, warnings, dealId, fromEmail }));
  state.inbox[rec.id] = rec;
  tally.new++; tally[rec.status === "filed" ? "filed" : rec.status === "review" ? "review" : "ignored"]++;
}

/** "Add as RFQ" / "Add as PO" on a waiting email. */
function fileMailAs(id, kind) {
  const rec = state.inbox[id];
  if (!rec?.docs?.length) return;
  const docs = rec.docs.map((x) => ({ doc: { ...JSON.parse(JSON.stringify(x.doc)), kind, detectedKind: kind }, warnings: x.warnings }));
  const prep = prepMailDocs(docs, rec);
  if (clashOf(prep)) { toast(`${prep[0].doc.party}'s deal already has a different ${KINDS[kind].label} — check the details before saving`, "crit"); reviewMail(id, kind); return; }
  rec.by = device.me || "";
  fileMailPrep(rec, prep);
  persist();
  const f = rec.filed[0];
  toast(`${KINDS[kind].label} from ${f.party} added${f.isNew ? " as a new deal" : ""}`, "ok");
}

function reviewMail(id, kind) {
  const rec = state.inbox[id];
  if (!rec?.docs?.length) return;
  pending = pending.filter((p) => p.mailId !== id);
  const docs = rec.docs.map((x) => ({ doc: { ...JSON.parse(JSON.stringify(x.doc)), ...(kind || rec.guess ? { kind: kind || rec.guess } : {}) }, warnings: x.warnings }));
  for (const p of prepMailDocs(docs, rec)) pending.push({ ...p, warnings: [whyText(rec), ...p.warnings].filter(Boolean) });
  if (location.hash !== "#/add") location.hash = "#/add"; else render();
  setTimeout(() => $("#pending")?.scrollIntoView({ behavior: "smooth" }), 80);
}

// Records read before the inbox was redesigned: company names, plain reasons, statements set aside.
function upgradeInbox() {
  let changed = false;
  for (const rec of Object.values(state.inbox || {})) {
    if (rec.v >= 2) continue;
    changed = true;
    rec.person = IN.parseAddress(rec.from).name;
    rec.company = IN.companyFromMail({ from: rec.from });
    const names = (rec.attachments || []).join(" ");
    if (rec.status === "review" && rec.docs?.length) {
      const dec = IN.decide(rec.docs.map((x) => ({ doc: x.doc, warnings: x.warnings })), { subject: rec.subject, names });
      if (dec.status === "ignore") Object.assign(rec, { status: "ignored", reason: "not-order", docs: undefined });
      else {
        rec.guess = dec.guess; rec.reason = dec.status === "file" ? "unsure" : dec.reason;
        rec.docs = rec.docs.map((x) => ({ ...x, doc: { ...x.doc, party: IN.notACompany(x.doc.party, rec.from) ? rec.company : x.doc.party } }));
        rec.briefs = rec.docs.map((x) => IN.brief(x.doc));
      }
    } else if (rec.status === "review") Object.assign(rec, { status: "ignored", reason: "nothing" });
    if (rec.status === "filed") {
      for (const f of rec.filed || []) {
        const d = state.deals[f.dealId];
        if (!d) continue;
        if (!d.customer || IN.notACompany(d.customer, rec.from)) { d.customer = rec.company; touch(d); }
        const doc = d.docs?.[f.kind];
        if (doc && IN.notACompany(doc.party, rec.from)) { doc.party = rec.company; touch(d); }
        f.party = dealName(d);
      }
      rec.briefs = (rec.filed || []).map((f) => state.deals[f.dealId]?.docs?.[f.kind]).filter(Boolean).map(IN.brief);
    }
    if (rec.status === "ignored" && !["not-order", "nothing", "skipped"].includes(rec.reason)) rec.reason = /^Skipped/.test(rec.reason || "") ? "skipped" : "not-order";
    rec.v = 2; rec.updatedAt = Date.now();
  }
  if (changed) persist();
}

/* ----- how the inbox looks ----- */
const qtyText = (i) => i.qty != null ? `${fmtNum(i.qty, 3)}${i.unit ? " " + esc(i.unit) : ""}` : "";
function productsLine(b) {
  if (!b || !b.count) return "";
  const first = b.items[0];
  return `<b>${esc(first.name)}</b>${first.qty != null ? ` <span class="muted">(${qtyText(first)})</span>` : ""}${b.count > 1 ? ` and ${b.count - 1} more product${b.count > 2 ? "s" : ""}` : ""}`;
}
function whyText(r) {
  const k = r.guess === "po" ? "a purchase order" : "an RFQ (a customer asking for prices)";
  return {
    unsure: `This looks like ${k}. Please confirm before it is added.`,
    "no-items": `The product list could not be read automatically${r.guess ? ` — it looks like ${k}` : ""}. Use “Review details” to type the products in, or ignore it if it is not an order.`,
    unclear: "Products were found, but it is not clear whether the customer is asking for a price (RFQ) or placing an order (PO).",
    clash: "This customer's deal already has a different document of this type. Please review before adding, so nothing is overwritten.",
    manual: "Automatic adding is switched off — please confirm.",
  }[r.reason] || r.reason || "Please confirm what this email is.";
}
const receivedText = (r) => r.date ? when(Date.parse(r.date)) : when(r.createdAt);
const openMailLink = (r) => r.via === "gmail" && /^g-/.test(r.id)
  ? `<a class="small" href="https://mail.google.com/mail/?authuser=${encodeURIComponent(r.account || "")}#all/${encodeURIComponent(r.id.slice(2))}" target="_blank" rel="noopener">Open in Gmail ↗</a>`
  : r.via === "yahoo" ? `<a class="small" href="https://mail.yahoo.com/" target="_blank" rel="noopener">Open Yahoo Mail ↗</a>` : "";
const whoHtml = (r) => `<b class="mwho">${esc(r.company || r.fromEmail)}</b><span class="muted mfrom">${esc([r.person && r.person !== r.company ? r.person : "", r.fromEmail].filter(Boolean).join(" · "))}</span>`;

function decisionCard(r) {
  const b = (r.briefs || [])[0], g = r.guess;
  const items = (r.briefs || []).flatMap((x) => x.items).slice(0, 5), more = (r.briefs || []).reduce((n, x) => n + x.count, 0) - items.length;
  return `<article class="mcard">
    <div class="mcard-top"><span class="ktag ${g || "q"}">${g === "rfq" ? "Probably an RFQ" : g === "po" ? "Probably a PO" : "RFQ or PO?"}</span><span class="muted">Received ${receivedText(r)} · ${viaLabel(r.via)}</span></div>
    <div class="mcard-who">${whoHtml(r)}</div>
    <div class="mcard-subj">“${esc(r.subject)}”${r.attachments?.length ? `<span class="muted"> · 📎 ${esc(r.attachments.join(", "))}</span>` : ""}</div>
    ${items.length ? `<div class="mcard-items"><div class="lbl">Products in the email</div>${items.map((i) => `<div class="it"><span>${esc(i.name)}</span><b>${qtyText(i) || '<span class="muted">qty not given</span>'}</b></div>`).join("")}${more > 0 ? `<div class="muted" style="font-size:12px">+ ${more} more</div>` : ""}</div>` : `<div class="mcard-items empty">No product list could be read from this email.</div>`}
    <div class="mcard-why">${esc(whyText(r))}</div>
    <div class="mcard-act">
      <button class="${g !== "po" ? "primary" : ""}" data-act="mailas" data-kind="rfq" data-id="${esc(r.id)}">Add as RFQ</button>
      <button class="${g === "po" ? "primary" : ""}" data-act="mailas" data-kind="po" data-id="${esc(r.id)}">Add as PO</button>
      <button class="ghost" data-act="mailreview" data-id="${esc(r.id)}">Review details</button>
      <button class="ghost" data-act="mailignore" data-id="${esc(r.id)}">Not an order</button>
      ${openMailLink(r)}
    </div></article>`;
}
function addedRow(r) {
  const f = (r.filed || [])[0] || {}, b = (r.briefs || [])[0];
  const isPo = f.kind === "po";
  const line = isPo ? `<b>${esc(f.party)}</b> sent a purchase order${f.docNo ? ` <span class="num">${esc(f.docNo)}</span>` : ""}${b?.count ? ` for ${productsLine(b)}` : ""}`
    : `<b>${esc(f.party)}</b> asked for a price${b?.count ? ` for ${productsLine(b)}` : ""}`;
  return `<a class="mrow" href="#/deal/${esc(f.dealId)}"><span class="ktag ${isPo ? "po" : "rfq"}">${isPo ? "PO" : "RFQ"}</span>
    <div class="grow"><div>${line}</div><div class="muted mrow-sub">“${esc(r.subject)}” · ${esc(r.person || r.fromEmail)} · ${receivedText(r)} · ${f.isNew === false ? "added to the existing deal" : "new deal opened"}${"by" in r ? ` · added by ${esc(r.by || "you")}` : " · added automatically"}</div></div>
    <span class="mrow-go">Open deal ›</span></a>`;
}
function connChips() {
  const g = gmailConn(), y = yahooConn();
  const chip = (name, c) => `<span class="conn ${c.cls}" title="${esc(c.tip || "")}"><i></i><b>${name}</b> ${esc(c.text)}${c.fix ? ` · <a href="#/settings" onclick="setTimeout(()=>document.getElementById('mailinsetup')?.scrollIntoView(),60)">${esc(c.fix)}</a>` : ""}</span>`;
  return chip("Gmail", g) + chip("Yahoo", y);
}
function gmailConn() {
  const m = mailCfg();
  if (!m.url) return { cls: "off", text: "not connected", fix: "Connect" };
  if ((m.version || 0) < SCRIPT_VERSION) return { cls: "warn", text: "script needs an update", fix: "How" };
  if (!mailIn().gmail) return { cls: "off", text: "switched off", fix: "Turn on" };
  if (mailStatus.err?.gmail) return { cls: "crit", text: "problem", tip: mailStatus.err.gmail, fix: "Details" };
  return { cls: "on", text: mailStatus.busy ? "checking…" : mailStatus.gmailAt ? `connected · checked ${when(mailStatus.gmailAt)}` : "connected" };
}
function yahooConn() {
  if (!mailIn().yahoo) return { cls: "off", text: "switched off", fix: "Turn on" };
  if (!syncConfigured()) return { cls: "off", text: "not connected — needs Team sharing", fix: "Set up" };
  if (mailStatus.err?.yahoo) return { cls: "crit", text: "problem", tip: mailStatus.err.yahoo, fix: "Details" };
  const st = mailStatus.yahooState;
  if (!st) return { cls: "warn", text: mailStatus.busy ? "checking…" : "status not known yet" };
  if (st.status === "missing-secrets" || st.status === "never") return { cls: "off", text: "not connected — GitHub secrets not added", fix: "Set up" };
  if (st.status === "error") return { cls: "crit", text: "login failed", tip: st.message, fix: "Details" };
  if (Object.keys(st.accounts || {}).length) return { cls: "on", text: `connected${st.lastRun ? ` · new mail ${when(Date.parse(st.lastRun))}` : ""}` };
  return { cls: "warn", text: "waiting for the first GitHub run", fix: "Details" };
}

function inboxPanel({ compact = false } = {}) {
  const all = inboxList();
  const waiting = all.filter((r) => r.status === "review");
  const added = all.filter((r) => r.status === "filed" && (!compact || Date.now() - (r.updatedAt || r.createdAt) < 3 * 86400000));
  const ignored = all.filter((r) => r.status === "ignored");
  const nR = added.filter((r) => r.filed?.[0]?.kind === "rfq").length, nP = added.filter((r) => r.filed?.[0]?.kind === "po").length;
  const sum = [nR && `${nR} RFQ${nR > 1 ? "s" : ""}`, nP && `${nP} PO${nP > 1 ? "s" : ""}`].filter(Boolean).join(" and ");
  const lines = [sum && `${sum} added`, waiting.length && `${waiting.length} waiting for your decision`, !compact && ignored.length && `${ignored.length} other email${ignored.length > 1 ? "s" : ""} ignored`].filter(Boolean);
  return `<section class="panel mbox" id="inboxpanel">
    <div class="mbox-head"><div><h3>Orders from your email</h3><div class="sub" id="mailstatus">${mailStatus.busy ? "Checking your mailboxes…" : lines.length ? lines.join(" · ") : "New RFQs and purchase orders from your mailboxes appear here."}</div></div>
      <button class="small${waiting.length ? "" : " primary"}" data-act="mailcheck" ${mailStatus.busy ? "disabled" : ""}>${mailStatus.busy ? "Checking…" : "Check mail now"}</button></div>
    <div class="conns">${connChips()}</div>
    ${waiting.length ? `<h4 class="msec">Waiting for your decision <span class="cnt">${waiting.length}</span></h4><div class="mcards">${waiting.map(decisionCard).join("")}</div>` : ""}
    ${added.length ? `<h4 class="msec">Added to deals${compact ? " (last 3 days)" : ""} <span class="cnt ok">${added.length}</span></h4><div class="mrows">${added.slice(0, compact ? 5 : 30).map(addedRow).join("")}</div>${compact && added.length > 5 ? `<a class="small" href="#/add">See all ›</a>` : ""}` : ""}
    ${!waiting.length && !added.length ? `<div class="empty" style="padding:18px">${gmailReadable() || yahooReadable() ? "No RFQs or purchase orders have arrived by email yet." : "Connect your Gmail / Yahoo once and RFQs and POs will come in by themselves."}</div>` : ""}
    ${!compact && ignored.length ? `<details class="mignored"><summary>${ignored.length} email${ignored.length > 1 ? "s" : ""} ignored — not an RFQ or PO (statements, newsletters, other mail)</summary>
      <div class="mrows">${ignored.slice(0, 60).map((r) => `<div class="mrow plain"><span class="ktag x">—</span><div class="grow"><div>${whoHtml(r)}</div><div class="muted mrow-sub">“${esc(r.subject)}” · ${receivedText(r)} · ${r.reason === "skipped" ? "you marked it “not an order”" : r.reason === "nothing" ? "nothing readable inside" : "not about an order or enquiry"}</div></div>${openMailLink(r)}</div>`).join("")}</div></details>` : ""}
  </section>`;
}
function mailStatusText() { return mailStatus.busy ? "Checking your mailboxes…" : mailStatus.msg || ""; }
function paintMailStatus() { const el = $("#mailstatus"); if (el && mailStatus.busy) el.textContent = mailStatusText(); const b = $("#inboxpanel [data-act=mailcheck]"); if (b) { b.disabled = mailStatus.busy; b.textContent = mailStatus.busy ? "Checking…" : "Check mail now"; } }

// What exactly is missing for Yahoo, in one sentence.
function yahooHelp() {
  const st = mailStatus.yahooState;
  const msg = !syncConfigured() ? "Yahoo is not connected because <b>Team sharing</b> (further down this page) is not switched on yet — do that first, then add the GitHub secrets below."
    : st?.status === "missing-secrets" || st?.status === "never" || !st ? "Team sharing is on. Now add the three GitHub secrets (steps below) and run the GitHub job once."
    : st.status === "error" ? `The GitHub job could not log in to Yahoo: <i>${esc(st.message || "")}</i>. Generate a new Yahoo app password and update the <code>INBOX_APP_PASSWORD</code> secret.`
    : "Yahoo is connected. New RFQ / PO emails arrive within about 15 minutes.";
  return `<p class="muted" style="margin:0 0 8px">${msg}</p>`;
}
function mailInPanel() {
  const mi = mailIn(), m = mailCfg();
  const gmailState = !m.url ? "First connect the Google script in “Email sending” above (same script, steps 1–4)."
    : (m.version || 0) < SCRIPT_VERSION ? "Your Google script is the older version that can only send. Press <b>Copy script code</b> above, paste it over the old code in script.google.com, save, then <b>Deploy → Manage deployments → ✎ Edit → Version: New version → Deploy</b>, and press <b>Connect &amp; test</b>."
    : `Ready — reads ${esc(m.account || "your Gmail")}. Emails handed to the app get the Gmail label “Order Desk”.`;
  const all = inboxList();
  return `<div class="panel" id="mailinsetup"><div class="panel-head"><div><h3>Read RFQs &amp; POs from email — free</h3>
    <div class="sub">New emails that look like an RFQ or purchase order (or carry a PDF / Excel file) are read automatically; their documents are filed into the right deal just like an upload. Anything unclear waits in <a href="#/add">Add documents</a> for you to confirm.</div></div></div>
    <h4 style="margin:6px 0">1 · Gmail</h4><p class="muted" style="margin:0 0 8px">${gmailState}</p>
    <h4 style="margin:10px 0 6px">2 · Yahoo (or any other mailbox)</h4>
    <p class="muted" style="margin:0 0 6px">Yahoo no longer forwards mail for free and Gmail stopped fetching other mailboxes, so a free GitHub Action reads the Yahoo inbox every 15 minutes and leaves new RFQ / PO emails — encrypted with your team passphrase — for the app. Needs <a href="#/settings" onclick="setTimeout(()=>document.getElementById('s-token')?.scrollIntoView(),60)">Team sharing</a> to be connected.</p>
    <ol class="setup-steps">
      <li>Yahoo → <b>Account info → Account security → Generate app password</b> (turn on 2-step verification if asked). Name it “Order Desk” and copy the 16-letter password.</li>
      <li>On GitHub open this repository → <b>Settings → Secrets and variables → Actions → New repository secret</b> and add three secrets: <code>INBOX_EMAIL</code> = the Yahoo address · <code>INBOX_APP_PASSWORD</code> = the app password · <code>WORKSPACE_PASSPHRASE</code> = your team passphrase (exactly as in Team sharing).</li>
      <li>Open the <b>Actions</b> tab → <b>Read mail inbox (Yahoo)</b> → <b>Run workflow</b> once to test. A green tick means the mailbox was read; after that it runs by itself.</li>
    </ol>
    <div class="conns" style="margin:4px 0 10px">${connChips()}</div>
    ${yahooHelp()}
    <div class="fields">
      <label class="field"><span class="lbl">Read Gmail</span><select id="mi-gmail"><option value="1" ${mi.gmail ? "selected" : ""}>On</option><option value="" ${!mi.gmail ? "selected" : ""}>Off</option></select></label>
      <label class="field"><span class="lbl">Pick up Yahoo emails</span><select id="mi-yahoo"><option value="1" ${mi.yahoo ? "selected" : ""}>On</option><option value="" ${!mi.yahoo ? "selected" : ""}>Off</option></select></label>
      <label class="field"><span class="lbl">Check while the app is open</span><select id="mi-auto"><option value="1" ${mi.auto ? "selected" : ""}>Every 5 minutes</option><option value="" ${!mi.auto ? "selected" : ""}>Only when I press “Check mail now”</option></select></label>
      <label class="field"><span class="lbl">File recognised RFQs / POs</span><select id="mi-autofile"><option value="1" ${mi.autoFile ? "selected" : ""}>Automatically</option><option value="" ${!mi.autoFile ? "selected" : ""}>Ask me first</option></select></label>
      <label class="field"><span class="lbl">On the first check, look back</span><select id="mi-days">${[3, 7, 15, 30].map((n) => `<option ${mi.days === n ? "selected" : ""} value="${n}">${n} days</option>`).join("")}</select></label></div>
    <div class="row"><button class="primary" data-act="mailinsave">Save</button><button data-act="mailcheck">Check mail now</button>${syncConfigured() ? `<button class="ghost" data-act="yahoorun">Run the Yahoo reader now</button>` : ""}<button class="ghost" data-act="mailagain">Re-read the last 30 days</button></div>
    ${all.length ? `<p style="margin:10px 0 0"><a href="#/add">See every email the app has looked at (${all.length}) ›</a></p>` : ""}
    <p class="muted" style="font-size:12.5px">Free: Google Apps Script, Gmail and GitHub Actions on a public repository cost nothing. Emails are only read, never deleted or marked as read. The Yahoo app password is stored as a GitHub secret (never in the code); the emails on GitHub are encrypted with your team passphrase.</p></div>`;
}

/* ----- email sending setup (settings) ----- */
function mailPanel() {
  const m = mailCfg(), ready = mailerReady(m);
  return `<div class="panel" id="mailsetup"><div class="panel-head"><div><h3>Email sending — free, from your own Gmail / Yahoo</h3>
    <div class="sub">Status: <b>${ready ? `Connected · sends as ${esc((m.senders || []).map((s) => s.email).join(" and "))}` : m.url ? "URL saved — press Connect & test" : "Not set up — reminders open in Gmail / Yahoo compose instead"}</b></div></div></div>
    <ol class="setup-steps">
      <li>Sign in to <b>Gmail</b> with the ID you want to send from, then open <a href="https://script.google.com/home/projects/create" target="_blank" rel="noopener">script.google.com → New project</a>.</li>
      <li>Press <b>Copy script code</b> below, delete the sample code in the editor, paste, and press <b>Save</b> (💾). The code already contains your secret key.</li>
      <li><b>Deploy → New deployment</b> → gear icon → <b>Web app</b>. Execute as: <b>Me</b>. Who has access: <b>Anyone</b>. Press <b>Deploy</b> → <b>Authorize access</b> → choose the Gmail ID → if Google shows “Google hasn’t verified this app”, press <b>Advanced → Go to project (unsafe)</b> → <b>Allow</b>. This only lets <i>your own</i> script send mail from your account.</li>
      <li>Copy the <b>Web app URL</b> (ends with <code>/exec</code>), paste it below and press <b>Connect &amp; test</b>.</li>
      <li><b>To send from the Yahoo ID too:</b> in Gmail open <b>Settings ⚙ → See all settings → Accounts and Import → Send mail as → Add another email address</b>. Enter the Yahoo address, untick “Treat as an alias” if you want replies to stay in Yahoo, then use SMTP server <code>smtp.mail.yahoo.com</code>, port <code>465</code> (SSL), username = the Yahoo address, password = a <b>Yahoo app password</b> (Yahoo → Account info → Account security → Generate app password; turn on 2-step verification if Yahoo asks). Confirm with the code Yahoo receives, then press <b>Connect &amp; test</b> again — the Yahoo ID is added as a sender.</li>
    </ol>
    <div class="fields"><label class="field"><span class="lbl">Web app URL</span><input id="m-url" value="${esc(m.url || "")}" placeholder="https://script.google.com/macros/s/…/exec"></label>
      <label class="field"><span class="lbl">Secret key (inside the script)</span><input id="m-secret" value="${esc(m.secret || "")}" readonly placeholder="created when you copy the code"></label>
      <label class="field"><span class="lbl">Sender name shown to customers</span><input id="m-name" value="${esc(m.fromName || "")}" placeholder="${esc(profile().name || state.settings.company)}"></label>
      <label class="field"><span class="lbl">Always CC (optional)</span><input id="m-cc" value="${esc(m.cc || "")}" placeholder="e.g. your other email ID"></label>
      ${(m.senders || []).length ? `<label class="field"><span class="lbl">Default sender</span><select id="m-default">${m.senders.map((s) => `<option ${s.email === m.defaultFrom ? "selected" : ""}>${esc(s.email)}</option>`).join("")}</select></label>` : ""}</div>
    <div class="row"><button data-act="mailcopy">Copy script code</button><button class="primary" data-act="mailtest">Connect &amp; test</button>${m.secret ? `<button class="ghost" data-act="mailnewsecret">New secret key</button>` : ""}<span class="muted" id="m-status">${m.quota !== undefined && m.testedAt ? `Last test ${when(m.testedAt)} · ${m.quota} emails left today (Gmail allows about 100 a day)` : ""}</span></div>
    <p class="muted" style="font-size:12.5px">Everything here is free: Google Apps Script and Gmail cost nothing. The secret key stops anyone else from using your script; keep the web app URL and key private (they are shared with your checkers through the encrypted team workspace).</p></div>`;
}
function saveMail(patch) { state.settings.mail = { ...mailCfg(), ...patch }; state.settings.updatedAt = Date.now(); persist(); }

document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  switch (act) {
    case "billadd": openBill(null, b.dataset.party ? { party: b.dataset.party } : {}); break;
    case "billedit": openBill(state.bills[b.dataset.id]); break;
    case "billsave": saveBill(b); break;
    case "billdel": { const x = state.bills[b.dataset.id]; if (confirm(`Delete invoice ${x.invoiceNo || ""} of ${x.party}?`)) { deleteRecord("bills", x.id); persist(); } break; }
    case "billfromso": billFromSo(state.deals[b.dataset.id]); break;
    case "payadd": openPayment(state.bills[b.dataset.id]); break;
    case "paysave": {
      const x = state.bills[b.dataset.id], amt = num($("#p-amt").value);
      if (!amt || amt <= 0) { toast("Enter the amount received", "crit"); return; }
      x.payments = [...(x.payments || []), { id: uid(), date: $("#p-date").value || OS.todayIso(), amount: amt, ref: $("#p-ref").value.trim(), by: device.me || "" }];
      x.updatedAt = Date.now();
      if (x.dealId && state.deals[x.dealId]) { addLog(state.deals[x.dealId], `Payment ${money(amt)} received against invoice ${x.invoiceNo || ""}`); touch(state.deals[x.dealId]); }
      closeEditor(); persist(); toast(OS.isOpen(x) ? `Part payment saved — balance ${money(OS.balance(x))}` : "Invoice fully received", "ok"); break;
    }
    case "writeoff": { const x = state.bills[b.dataset.id]; if (confirm(`Write off the balance ${money(OS.balance(x))}?`)) { x.writtenOff = Date.now(); x.updatedAt = Date.now(); closeEditor(); persist(); } break; }
    case "partysave": saveParty(b.dataset.key, { name: b.dataset.name, emails: OS.splitEmails($("#pt-emails").value), cc: OS.splitEmails($("#pt-cc").value).join(", "), contact: $("#pt-contact").value.trim(), phone: $("#pt-phone").value.trim() }); persist(); toast("Contact saved", "ok"); break;
    case "remind": e.preventDefault(); openRemind(b.dataset.key); break;
    case "remindsend": sendReminder(b); break;
    case "remindopen": openReminderIn(b.dataset.via); break;
    case "remindall": openRemindAll(); break;
    case "remindallsend": sendAll(b); break;
    case "billimport": pickImport(); break;
    case "importapply": applyImport(); break;
    case "osxlsx": exportOutstanding(); break;
    case "mailcopy": {
      let secret = mailCfg().secret;
      if (!secret) { secret = newSecret(); saveMail({ secret }); }
      const code = scriptSource(secret);
      try { await navigator.clipboard.writeText(code); toast("Script code copied — paste it into script.google.com", "ok"); }
      catch { modal("Script code", `<p class="muted">Select all and copy:</p><textarea rows="18" style="width:100%;font:12px var(--mono)" readonly>${esc(code)}</textarea>`, 860); }
      break;
    }
    case "mailcheck": checkMail({ manual: true }); break;
    case "mailagain": if (confirm("Look through the last 30 days of Gmail again? Emails already in the app are not added twice.")) checkMail({ manual: true, again: true }); break;
    case "mailreview": reviewMail(b.dataset.id); break;
    case "mailas": fileMailAs(b.dataset.id, b.dataset.kind); break;
    case "mailignore": { const r = state.inbox[b.dataset.id]; if (r) { Object.assign(r, { status: "ignored", reason: "skipped", by: device.me || "", docs: undefined, updatedAt: Date.now() }); pending = pending.filter((p) => p.mailId !== r.id); persist(); toast("Moved to “ignored” — it was not added", "ok"); } break; }
    case "mailinsave": saveMailIn({ gmail: !!$("#mi-gmail").value, yahoo: !!$("#mi-yahoo").value, auto: !!$("#mi-auto").value, autoFile: !!$("#mi-autofile").value, days: +$("#mi-days").value || 7 }); toast("Saved", "ok"); break;
    case "yahoorun": try { await runInboxAction(); toast("The Yahoo reader is starting — new emails show up in a minute or two", "ok"); setTimeout(() => checkMail(), 120000); } catch (err) { toast(err.message, "crit"); } break;
    case "mailnewsecret": if (confirm("Create a new secret key? You must copy the script code again and redeploy it.")) { saveMail({ secret: newSecret(), senders: [] }); toast("New key created — copy the script code again", "ok"); } break;
    case "mailtest": {
      const url = $("#m-url").value.trim();
      const patch = { url, fromName: $("#m-name").value.trim(), cc: OS.splitEmails($("#m-cc").value).join(", ") };
      if ($("#m-default")) patch.defaultFrom = $("#m-default").value;
      if (!SCRIPT_URL_RE.test(url)) { toast("Paste the Web app URL — it starts with https://script.google.com/macros/s/ and ends with /exec", "crit"); return; }
      if (!mailCfg().secret) { toast("First press “Copy script code” and deploy that code", "crit"); return; }
      $("#m-status").textContent = "Testing…";
      try {
        const r = await testMailer({ ...mailCfg(), ...patch });
        const senders = [r.account, ...(r.aliases || [])].filter(Boolean).map((email) => ({ email }));
        saveMail({ ...patch, senders, account: r.account, quota: r.quota, version: r.version || 1, testedAt: Date.now(), defaultFrom: patch.defaultFrom && senders.some((s) => s.email === patch.defaultFrom) ? patch.defaultFrom : senders[0]?.email });
        toast(`Connected — can send as ${senders.map((s) => s.email).join(" and ")}${(r.version || 1) < SCRIPT_VERSION ? ". To read the inbox too, update the script (see “Read RFQs & POs from email”)" : " and read the Gmail inbox"}`, "ok");
      } catch (err) { saveMail(patch); toast(err.message, "crit"); }
      break;
    }
  }
});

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
    <label class="field"><span class="lbl">Sales order terms &amp; conditions (printed on page 2)</span><textarea rows="4" data-prof="soTnc">${esc(profile().soTnc || "")}</textarea></label>
    <label class="field"><span class="lbl">Bank details (added to payment reminders)</span><textarea rows="4" data-prof="bank" placeholder="Bank, A/c name, A/c no., IFSC, branch">${esc(profile().bank || "")}</textarea></label></div>
    <div class="row" style="margin-top:10px"><button class="primary" data-act="saveprofile">Save company profile</button><span class="muted">State for GST (CGST+SGST vs IGST) is taken from the first 2 digits of the GSTIN.</span></div></div>

  ${mailPanel()}

  ${mailInPanel()}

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
    <li><b>RFQ arrives.</b> If it comes to your Gmail or Yahoo, the app picks it up by itself (<a href="#/settings">set up once</a>, free). Otherwise drop the customer's RFQ (PDF, Excel, email or pasted text) in <a href="#/add">Add documents</a>. A new deal opens and the Dashboard shows <i>“New RFQ — prepare quotation”</i> to everyone on the team.</li>
    <li><b>Prepare the quotation.</b> Press <i>Create from RFQ</i>: items and terms are copied — fill in your rates, payment, delivery and shipment terms. Or upload the quotation you made. The app checks it covers every RFQ item in the asked quantity and quality.</li>
    <li><b>Send it.</b> <i>PDF</i> prints the quotation in the buyer-portal layout (Quotation No., RFQ Ref., validity, price basis, and per item HSN, quantity, basic price, GST %, total cost and payment terms) on your letterhead from Settings, <i>Email</i> opens your mail app with the summary. Tick <i>Sent to customer</i>.</li>
    <li><b>Purchase order comes in.</b> Drop the PO. It is filed to the right deal automatically (by quotation number or customer) and compared with the quotation: item, quantity, quality/grade, rate, amount, payment, delivery, shipment, taxes, shelf life, documents, validity. Every difference is listed at the top in plain words.</li>
    <li><b>Three-level sign-off.</b> Level 1 ticks and reconciles first, then level 2, then level 3. Mismatches need a remark. If a document is changed after someone ticked, their tick is marked out of date and must be redone.</li>
    <li><b>Sales order.</b> Press <i>Create from PO</i> (or upload your SO). Its <i>PDF</i> mirrors the customer's PO layout: three address boxes, payment and Incoterms, PO and RFQ references, a conditions table (basic price, CGST + SGST or IGST), the amount in words and your terms page. It is compared with the PO in the same way and signed off by the three checkers. Then <i>Mark completed</i>.</li>
    <li><b>Collect the payment.</b> Press <i>Add to outstanding</i> on the sales order (or import Tally's bills receivable). The <a href="#/outstanding">Outstanding</a> tab shows who owes what and how overdue it is. <i>Send reminder</i> emails the party a polite, itemised request to clear the dues — straight from the app once <a href="#/settings">Email sending</a> is set up (free, through your own Gmail), or ready-written in Gmail / Yahoo Mail.</li>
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
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && (draft || $("#modal").innerHTML)) closeEditor(); });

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
  renderHeader(route === "deal" ? "deal" : route === "party" ? "outstanding" : route);
  if (route === "dash") viewDash();
  else if (route === "add") viewAdd();
  else if (route === "deals") viewDeals(query);
  else if (route === "deal") viewDeal(parts[1], parts[2]);
  else if (route === "settings") viewSettings();
  else if (route === "outstanding") viewOutstanding(query);
  else if (route === "party") viewParty(parts[1]);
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
upgradeInbox();
// read the mailboxes shortly after opening (after the first team sync), then every 5 minutes while visible
setTimeout(() => { if (mailIn().auto) checkMail(); }, 6000);
setInterval(() => { if (mailIn().auto && document.visibilityState === "visible" && !draft) checkMail(); }, 5 * 60000);
