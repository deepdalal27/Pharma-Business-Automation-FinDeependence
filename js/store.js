// Workspace state: kept in this browser, and optionally synced through the GitHub repo so every checker who
// opens the team link sees the same deals. The synced file is AES-GCM encrypted with the team passphrase,
// so the public repository only ever holds ciphertext.

const LS_STATE = "pod.state.v1";
const LS_DEVICE = "pod.device.v1";

export const DEFAULT_SETTINGS = {
  company: "Your Company Pvt Ltd",
  checkers: ["Checker 1", "Checker 2", "Checker 3"],
  // our letterhead for printed quotations / sales orders: name, address, gstin, pan, phone, email, contact, quoteTnc, soTnc
  profile: {},
  // free direct email sending through the user's own Google Apps Script: { url, secret, senders: [{email}], fromName, cc }
  mail: {},
  updatedAt: 0,
};

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function save(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
}

export const state = load(LS_STATE, null) || { deals: {}, tombstones: {}, settings: { ...DEFAULT_SETTINGS } };
state.settings = { ...DEFAULT_SETTINGS, ...state.settings };
state.tombstones = state.tombstones || {};
// outstanding receivables: bills (invoices with payments and reminder history) and the party contact master
state.bills = state.bills || {};
state.parties = state.parties || {};

export const device = load(LS_DEVICE, null) || { me: "", sync: null, seen: {}, notified: {} };
device.seen = device.seen || {};
device.notified = device.notified || {};

const listeners = new Set();
export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(reason) { for (const fn of listeners) fn(reason); }

export function persist(reason = "local") {
  save(LS_STATE, state);
  emit(reason);
  if (reason === "local") scheduleSync();
}
export function persistDevice() { save(LS_DEVICE, device); emit("device"); }

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export function touch(deal) { deal.updatedAt = Date.now(); }

export function addLog(deal, text) {
  deal.log = deal.log || [];
  deal.log.unshift({ at: Date.now(), who: device.me || "", text });
  if (deal.log.length > 200) deal.log.length = 200;
}

export function newDeal(customer = "") {
  const d = { id: uid(), customer, createdAt: Date.now(), updatedAt: Date.now(), docs: {}, checks: {}, flags: {}, log: [] };
  state.deals[d.id] = d;
  return d;
}
export function deleteRecord(col, id) {
  delete state[col][id];
  state.tombstones[col + ":" + id] = Date.now();
}
export function deleteDeal(id) {
  delete state.deals[id];
  state.tombstones[id] = Date.now();
}

/* ---------------- merge ---------------- */

export function merge(remote) {
  if (!remote) return false;
  let changed = false;
  const tomb = { ...(remote.tombstones || {}), ...state.tombstones };
  for (const [id, t] of Object.entries(remote.tombstones || {})) if (!state.tombstones[id] || state.tombstones[id] < t) tomb[id] = t;
  state.tombstones = tomb;
  for (const [id, rd] of Object.entries(remote.deals || {})) {
    if (tomb[id] && tomb[id] >= (rd.updatedAt || 0)) continue;
    const ld = state.deals[id];
    if (!ld || (rd.updatedAt || 0) > (ld.updatedAt || 0)) { state.deals[id] = rd; changed = true; }
  }
  for (const id of Object.keys(state.deals)) if (tomb[id] && tomb[id] >= (state.deals[id].updatedAt || 0)) { delete state.deals[id]; changed = true; }
  // bills and parties: newest copy of each record wins, deletions travel as tombstones
  for (const col of ["bills", "parties"]) {
    state[col] = state[col] || {};
    for (const [id, rd] of Object.entries(remote[col] || {})) {
      if (tomb[col + ":" + id] && tomb[col + ":" + id] >= (rd.updatedAt || 0)) continue;
      const ld = state[col][id];
      if (!ld || (rd.updatedAt || 0) > (ld.updatedAt || 0)) { state[col][id] = rd; changed = true; }
    }
    for (const id of Object.keys(state[col])) if (tomb[col + ":" + id] && tomb[col + ":" + id] >= (state[col][id].updatedAt || 0)) { delete state[col][id]; changed = true; }
  }
  if (remote.settings && (remote.settings.updatedAt || 0) > (state.settings.updatedAt || 0)) { state.settings = { ...DEFAULT_SETTINGS, ...remote.settings }; changed = true; }
  return changed;
}

/* ---------------- crypto ---------------- */

const enc = new TextEncoder(), dec = new TextDecoder();
const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s) => Uint8Array.from(atob(s.replace(/\s/g, "")), (c) => c.charCodeAt(0));

async function keyFrom(pass, salt) {
  const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", salt, iterations: 150000, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
export async function encrypt(obj, pass) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await keyFrom(pass, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(JSON.stringify(obj))));
  return JSON.stringify({ app: "pharma-order-desk", v: 1, salt: b64(salt), iv: b64(iv), data: b64(ct) });
}
export async function decrypt(text, pass) {
  const o = JSON.parse(text);
  const key = await keyFrom(pass, unb64(o.salt));
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(o.iv) }, key, unb64(o.data));
  return JSON.parse(dec.decode(pt));
}

/* ---------------- GitHub sync ---------------- */

export const syncStatus = { state: "off", msg: "Not connected — data stays in this browser", at: 0 };
function setSync(st, msg) { syncStatus.state = st; syncStatus.msg = msg; syncStatus.at = Date.now(); emit("sync"); }

function gh(path, opts = {}) {
  const s = device.sync;
  return fetch(`https://api.github.com/repos/${s.repo}${path}`, {
    ...opts,
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${s.token}`, "X-GitHub-Api-Version": "2022-11-28", ...(opts.headers || {}) },
  });
}

async function ensureBranch() {
  const s = device.sync;
  const r = await gh(`/git/ref/heads/${encodeURIComponent(s.branch)}`);
  if (r.ok) return;
  if (r.status !== 404) throw new Error(`GitHub ${r.status}: ${(await r.json().catch(() => ({}))).message || "cannot read branch"}`);
  const repo = await (await gh("")).json();
  const base = await gh(`/git/ref/heads/${repo.default_branch || "main"}`);
  if (!base.ok) throw new Error("Cannot find the repository's main branch");
  const sha = (await base.json()).object.sha;
  const c = await gh("/git/refs", { method: "POST", body: JSON.stringify({ ref: `refs/heads/${s.branch}`, sha }) });
  if (!c.ok && c.status !== 422) throw new Error(`Cannot create data branch (${c.status})`);
}

async function pullRemote() {
  const s = device.sync;
  const r = await gh(`/contents/${s.path}?ref=${encodeURIComponent(s.branch)}`);
  if (r.status === 404) return { sha: null, data: null };
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.json().catch(() => ({}))).message || ""}`);
  const meta = await r.json();
  let content = meta.content;
  if (!content || meta.encoding === "none") {
    const b = await gh(`/git/blobs/${meta.sha}`);
    content = (await b.json()).content;
  }
  const text = dec.decode(unb64(content));
  try { return { sha: meta.sha, data: await decrypt(text, s.passphrase) }; }
  catch { throw new Error("Wrong team passphrase — cannot unlock the shared data"); }
}

async function pushRemote(sha) {
  const s = device.sync;
  const payload = { deals: state.deals, tombstones: state.tombstones, settings: state.settings, bills: state.bills, parties: state.parties, savedAt: Date.now() };
  const text = await encrypt(payload, s.passphrase);
  const r = await gh(`/contents/${s.path}`, {
    method: "PUT",
    body: JSON.stringify({ message: `Workspace update${device.me ? " by " + device.me : ""}`, content: b64(enc.encode(text)), branch: s.branch, ...(sha ? { sha } : {}) }),
  });
  if (r.status === 409 || r.status === 422) return false; // someone else saved first — pull and retry
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.json().catch(() => ({}))).message || "save failed"}`);
  return true;
}

let syncing = false, again = false, timer = null, lastPushedHash = "";
const shared = (o) => [o.deals, o.tombstones, o.settings, o.bills || {}, o.parties || {}];
const hashState = () => { const s = JSON.stringify(shared(state)); let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return h + ":" + s.length; };

export function syncConfigured() { const s = device.sync; return !!(s && s.repo && s.token && s.passphrase && s.branch && s.path); }

export function scheduleSync(delay = 1500) {
  if (!syncConfigured()) return;
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(), delay);
}

export async function syncNow() {
  if (!syncConfigured()) { setSync("off", "Not connected — data stays in this browser"); return; }
  if (syncing) { again = true; return; }
  syncing = true;
  setSync("busy", "Syncing…");
  try {
    await ensureBranch();
    for (let attempt = 0; attempt < 4; attempt++) {
      const { sha, data } = await pullRemote();
      const before = hashState();
      if (data && merge(data)) { save(LS_STATE, state); emit("remote"); }
      const remoteSame = data && hashState() === before && JSON.stringify(shared(data)) === JSON.stringify(shared(state));
      if (remoteSame) { lastPushedHash = hashState(); break; }
      if (await pushRemote(sha)) { lastPushedHash = hashState(); break; }
    }
    setSync("ok", "Synced with team");
  } catch (e) {
    setSync("error", e.message || String(e));
  } finally {
    syncing = false;
    if (again) { again = false; scheduleSync(300); }
  }
}

export function startAutoSync() {
  if (!syncConfigured()) return;
  syncNow();
  setInterval(() => { if (document.visibilityState === "visible") syncNow(); }, 45000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
}

/* ---------------- team invite link ---------------- */

export function inviteLink() {
  const s = device.sync;
  const blob = btoa(unescape(encodeURIComponent(JSON.stringify({ r: s.repo, b: s.branch, p: s.path, t: s.token, k: s.passphrase }))));
  return location.origin + location.pathname + "#join=" + blob;
}
export function acceptInvite() {
  const m = location.hash.match(/#join=([^&]+)/);
  if (!m) return false;
  try {
    const o = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    device.sync = { repo: o.r, branch: o.b, path: o.p, token: o.t, passphrase: o.k };
    save(LS_DEVICE, device);
  } catch { /* bad link */ }
  history.replaceState(null, "", location.pathname + location.search);
  return true;
}

export function exportBackup() {
  return JSON.stringify({ app: "pharma-order-desk", exportedAt: new Date().toISOString(), deals: state.deals, tombstones: state.tombstones, settings: state.settings, bills: state.bills, parties: state.parties }, null, 1);
}
export function importBackup(text) {
  const o = JSON.parse(text);
  if (!o.deals) throw new Error("Not a backup file");
  for (const d of Object.values(o.deals)) d.updatedAt = Math.max(d.updatedAt || 0, 1);
  merge(o);
  persist("local");
}
