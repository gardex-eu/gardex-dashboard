// Gmail (gardex@rene-group.com) za slanje računa, predračuna i ponuda direktno iz dashboarda.
// GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET u .env; refresh token u DATA_DIR/google-secret.json (samo server, ne u bazi).
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SCOPES = "openid email https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";

function createGmail({ dataDir, publicUrl }) {
  const E = process.env, ID = E.GOOGLE_CLIENT_ID || "", SECRET = E.GOOGLE_CLIENT_SECRET || "";
  const file = path.join(dataDir, "google-secret.json");
  const states = new Map();
  let tok = { access: "", exp: 0 };
  const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return {}; } };
  const write = o => { fs.writeFileSync(file, JSON.stringify(o), { mode: 0o600 }); };
  const configured = () => !!(ID && SECRET && publicUrl);
  const connected = () => !!read().refresh;
  const redirect = () => publicUrl + "/oauth/google";

  function startUrl(who) {
    const st = crypto.randomBytes(24).toString("hex");
    for (const [k, v] of states) if (v.exp < Date.now()) states.delete(k);
    states.set(st, { who, exp: Date.now() + 10 * 60000 });
    const q = new URLSearchParams({ client_id: ID, redirect_uri: redirect(), response_type: "code", scope: SCOPES, access_type: "offline", prompt: "select_account consent", login_hint: E.GMAIL_ADDRESS || "gardex@rene-group.com", state: st });
    return "https://accounts.google.com/o/oauth2/v2/auth?" + q;
  }
  async function callback(url) {
    const st = url.searchParams.get("state"), code = url.searchParams.get("code");
    const s = st && states.get(st); states.delete(st);
    if (!s || s.exp < Date.now()) throw new Error("Link je istekao, pokušaj ponovo.");
    if (!code) throw new Error(url.searchParams.get("error") || "odbijeno");
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: ID, client_secret: SECRET, redirect_uri: redirect(), grant_type: "authorization_code" }) });
    const j = await r.json();
    if (!j.refresh_token) throw new Error(j.error_description || j.error || "Google nije dao refresh token");
    let email = "";
    try { email = (await (await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: "Bearer " + j.access_token } })).json()).email || ""; } catch (_) {}
    write({ refresh: j.refresh_token, email, at: new Date().toISOString(), who: s.who });
    tok = { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return email;
  }
  function disconnect() { try { fs.unlinkSync(file); } catch (_) {} tok = { access: "", exp: 0 }; }
  async function token() {
    const rt = read().refresh;
    if (!rt) throw new Error("Gmail nije povezan (Podešavanja → Poveži Gmail).");
    if (tok.access && tok.exp > Date.now() + 60000) return tok.access;
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: ID, client_secret: SECRET, refresh_token: rt, grant_type: "refresh_token" }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new Error(j.error === "invalid_grant" ? "Google traži ponovno povezivanje Gmaila (Podešavanja)." : "Google token: " + (j.error_description || j.error || r.status));
    tok = { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return tok.access;
  }

  // a: {to, cc, subject, body (tekst; **x** = podebljano), attachments:[{filename, mimeType, content(base64)}], fromName}
  async function send(a) {
    const list = v => (Array.isArray(v) ? v : String(v || "").split(/[,;]/)).map(x => String(x).trim()).filter(Boolean);
    const to = list(a.to), cc = list(a.cc);
    if (!to.length) throw new Error("Nema primaoca");
    for (const x of [...to, ...cc]) if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(x)) throw new Error("Neispravna adresa: " + x);
    const enc = s => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + Buffer.from(s, "utf8").toString("base64") + "?=";
    const wrap = b => b.toString("base64").replace(/.{76}/g, "$&\r\n");
    const from = read().email;
    const head = [from ? `From: ${enc(a.fromName || "GARDEX")} <${from}>` : "", `To: ${to.join(", ")}`, cc.length ? `Cc: ${cc.join(", ")}` : "", `Subject: ${enc(String(a.subject || "").replace(/[\r\n]+/g, " "))}`, "MIME-Version: 1.0"].filter(Boolean);
    const txt = String(a.body || "");
    const esc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">${esc(txt).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, "<br>")}</div>`;
    const ab = "gxa" + crypto.randomBytes(12).toString("hex");
    const alt = [`Content-Type: multipart/alternative; boundary="${ab}"`, "",
      `--${ab}\r\n` + ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(txt.replace(/\*\*(.+?)\*\*/g, "$1"), "utf8"))].join("\r\n"),
      `--${ab}\r\n` + ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(html, "utf8"))].join("\r\n"), `--${ab}--`, ""].join("\r\n");
    const atts = Array.isArray(a.attachments) ? a.attachments : [];
    let mime;
    if (!atts.length) mime = [...head, alt].join("\r\n");
    else {
      const bd = "gx" + crypto.randomBytes(12).toString("hex");
      const parts = [alt];
      for (const at of atts) {
        const name = String(at.filename || "prilog").replace(/[\r\n"]/g, "");
        const type = String(at.mimeType || "application/octet-stream").replace(/[^\w.+\/-]/g, "");
        parts.push([`Content-Type: ${type}; name="${enc(name)}"`, `Content-Disposition: attachment; filename="${/^[\x20-\x7e]*$/.test(name) ? name : encodeURIComponent(name)}"`, "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(String(at.content || ""), "base64"))].join("\r\n"));
      }
      mime = [...head, `Content-Type: multipart/mixed; boundary="${bd}"`, "", ...parts.map(p => `--${bd}\r\n${p}`), `--${bd}--`, ""].join("\r\n");
    }
    const r = await fetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", { method: "POST", headers: { authorization: "Bearer " + await token(), "content-type": "message/rfc822" }, body: mime });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) { tok = { access: "", exp: 0 }; throw new Error("Google je odbio pristup – poveži Gmail ponovo."); }
    if (!r.ok) throw new Error("Gmail: " + ((j.error && j.error.message) || r.status));
    return { id: j.id, threadId: j.threadId, from };
  }

  return { configured, connected, email: () => read().email || "", startUrl, callback, disconnect, send };
}

module.exports = { createGmail };
