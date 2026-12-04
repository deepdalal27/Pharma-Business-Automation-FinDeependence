// AES-256-GCM with a PBKDF2 key from the team passphrase. Shared by the browser app and the GitHub Action that
// reads the Yahoo inbox (Node 20+ has the same Web Crypto API), so both produce and open the same files.

const enc = new TextEncoder(), dec = new TextDecoder();
export const b64 = (u8) => { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
export const unb64 = (s) => Uint8Array.from(atob(String(s).replace(/\s/g, "")), (c) => c.charCodeAt(0));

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
export const utf8 = (s) => b64(enc.encode(s));
export const fromUtf8b64 = (s) => dec.decode(unb64(s));
