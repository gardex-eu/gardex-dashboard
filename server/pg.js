// PLANET GLOBAL: ono što je na claude.ai radio sam Claude (window.claude), ovde radi server.
//  - AI (čitanje naloga, CMR, računa za gorivo, procena km): Anthropic API, ključ ANTHROPIC_API_KEY
//  - Gmail i Google Drive: jedan Google nalog firme (OAuth), isti odgovori kao claude.ai konektori
//  - Minimax (AnythingMCP): alati mx_* preko MCP-a
// Ključevi i tokeni su samo na serveru, nikad u pregledaču.
"use strict";
const Pen = require("./pg-penalty.js");
const crypto = require("node:crypto");
const { McpClient } = require("./mcp-client");
const { createMinimax } = require("./minimax");

const AI_KEY = process.env.ANTHROPIC_API_KEY || "";
// Model: iz .env.pg (AI_MODEL / AI_MODEL_QUICK) ili sam bira najnoviji Sonnet / Haiku sa liste modela naloga
const AI_MODEL_ENV = process.env.AI_MODEL || "";
const AI_MODEL_QUICK_ENV = process.env.AI_MODEL_QUICK || "";
let models = { main: "", quick: "", at: 0 };
async function pickModels(force) {
  if (!force && models.main && Date.now() - models.at < 24 * 3600e3) return models;
  let ids = [];
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=100", { headers: { "x-api-key": AI_KEY, "anthropic-version": "2023-06-01" } });
    const j = await r.json();
    ids = (j.data || []).map(m => m.id); // najnoviji su prvi
  } catch (_) {}
  const first = re => ids.find(id => re.test(id)) || "";
  models = { main: AI_MODEL_ENV || first(/sonnet/i) || first(/opus/i) || ids[0] || "", quick: AI_MODEL_QUICK_ENV || first(/haiku/i) || first(/sonnet/i) || ids[0] || "", at: Date.now() };
  if (!models.main) models.at = 0;
  return models;
}
const AI_DAILY = parseInt(process.env.AI_DAILY_LIMIT || "300", 10);
const G_ID = process.env.GOOGLE_CLIENT_ID || "";
const G_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const PUBLIC_URL = (process.env.PUBLIC_URL || (process.env.DASHBOARD_DOMAIN ? "https://" + process.env.DASHBOARD_DOMAIN : "")).replace(/\/$/, "");
const G_SCOPES = "openid email https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/drive";
// Drugi Gmail (npr. invoiceplanetglobal@gmail.com): samo čitanje, poruke dobijaju id sa prefiksom "g2~"
const G_SCOPES_READ = "openid email https://www.googleapis.com/auth/gmail.readonly";
const SLOTS = ["", "2"];
const MX_TOOLS = (process.env.PG_MCP_TOOLS || "mx_find_customer,mx_create_customer,mx_create_invoice,mx_issue_invoice_pdf").split(",").map(s => s.trim()).filter(Boolean);

class ToolErr extends Error { constructor(code, message, status = 502) { super(message); this.code = code; this.status = status; } }

function create({ store, auth, Auth, readBody, send, fail }) {
  const db = store.db;
  db.exec("CREATE TABLE IF NOT EXISTS secrets (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
  const getS = k => { const r = db.prepare("SELECT v FROM secrets WHERE k=?").get(k); return r ? r.v : ""; };
  const setS = (k, v) => v ? db.prepare("INSERT INTO secrets (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, v) : db.prepare("DELETE FROM secrets WHERE k=?").run(k);

  const mx = new McpClient({ url: process.env.PG_AMCP_URL, apiKey: process.env.PG_AMCP_API_KEY,
    authHeader: process.env.PG_AMCP_AUTH_HEADER || "X-API-Key", authPrefix: process.env.PG_AMCP_AUTH_PREFIX ? process.env.PG_AMCP_AUTH_PREFIX.trim() + " " : "" });

  const mxd = createMinimax(); // direktno na Minimax API (ako je MX_* u .env.pg), inače AnythingMCP
  const mxOn = () => mxd.configured || mx.configured;
  const googleSetup = () => !!(G_ID && G_SECRET);
  const googleOn = () => googleSetup() && !!getS("google_refresh");
  const can = (user, mode) => !user.perms.driver && Auth.can(user.perms, "trips", mode);

  function status(user) {
    if (user.perms.driver) return { ai: false, mcp: false };
    return { ai: !!AI_KEY, mcp: googleOn() || mxOn(), google: googleOn(), minimax: mxOn() };
  }

  /* ---------------- AI ---------------- */
  const usage = new Map(); // userId -> {day, n}
  async function ai(user, b) {
    if (!AI_KEY) throw new ToolErr("not_configured", "Claude nije uključen na serveru (ANTHROPIC_API_KEY).", 503);
    const day = new Date().toISOString().slice(0, 10);
    const u = usage.get(user.id) || { day, n: 0 }; if (u.day !== day) { u.day = day; u.n = 0; }
    if (u.n >= AI_DAILY) throw new ToolErr("rate_limited", `Dnevni limit od ${AI_DAILY} čitanja je potrošen.`, 429);
    u.n++; usage.set(user.id, u);
    const prompt = String(b.prompt || "");
    if (!prompt.trim()) throw new ToolErr("invalid_argument", "Prazan zahtev", 400);
    const content = [];
    for (const im of (Array.isArray(b.images) ? b.images : []).slice(0, 8)) {
      const type = String(im.type || "image/jpeg").toLowerCase();
      if (!/^image\/(jpeg|png|webp|gif)$/.test(type) || typeof im.data !== "string") throw new ToolErr("image_rejected", "Format slike nije podržan", 400);
      content.push({ type: "image", source: { type: "base64", media_type: type, data: im.data } });
    }
    content.push({ type: "text", text: prompt + (b.json ? "\n\nReply with only the JSON, no other text and no code fences." : "") });
    const md = await pickModels();
    if (!md.main) throw new ToolErr("upstream_error", "Ne mogu da pročitam listu Claude modela (proveri ključ i kredit na console.anthropic.com).");
    const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 180000);
    let r, j;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: ctrl.signal,
        headers: { "x-api-key": AI_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: b.tier === "quick" ? md.quick : md.main, max_tokens: 4096, messages: [{ role: "user", content }] }) });
      j = await r.json().catch(() => ({}));
    } catch (e) { throw new ToolErr("upstream_error", "Claude nije odgovorio (" + (e.name === "AbortError" ? "isteklo vreme" : e.message) + ")"); }
    finally { clearTimeout(t); }
    if (!r.ok) {
      const msg = (j.error && j.error.message) || ("HTTP " + r.status);
      if (r.status === 401 || r.status === 403) throw new ToolErr("not_configured", "Anthropic API ključ nije ispravan.", 503);
      if (r.status === 429 || r.status === 529) throw new ToolErr("rate_limited", "Claude je zauzet, pokušaj za minut.", 429);
      if (r.status === 404 && /model/i.test(msg)) { models.at = 0; throw new ToolErr("upstream_error", msg); }
      if (r.status === 400 && /image/i.test(msg)) throw new ToolErr("image_rejected", msg, 400);
      throw new ToolErr("upstream_error", msg);
    }
    const text = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("").trim();
    if (!b.json) return { text };
    let s = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const i = s.search(/[{[]/), k = Math.max(s.lastIndexOf("}"), s.lastIndexOf("]"));
    if (i >= 0 && k > i) s = s.slice(i, k + 1);
    try { return { json: JSON.parse(s) }; } catch (_) { throw new ToolErr("invalid_json", "Odgovor nije JSON", 502); }
  }

  /* ---------------- Google OAuth ---------------- */
  const states = new Map();
  const toks = {};
  const K = (slot, k) => "google" + slot + "_" + k; // google_refresh, google2_refresh ...
  async function token(slot = "") {
    const rt = getS(K(slot, "refresh"));
    const tok = toks[slot] || { access: "", exp: 0 };
    if (!googleSetup() || !rt) throw new ToolErr("server_not_connected", "Google nalog nije povezan na serveru.", 503);
    if (tok.access && tok.exp > Date.now() + 60000) return tok.access;
    const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: G_ID, client_secret: G_SECRET, refresh_token: rt, grant_type: "refresh_token" }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) {
      if (j.error === "invalid_grant") throw new ToolErr("needs_reauth", "Google traži ponovno povezivanje (Korisnici i dozvole → Poveži Google nalog).", 503);
      throw new ToolErr("upstream_error", "Google token: " + (j.error_description || j.error || r.status));
    }
    toks[slot] = { access: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return toks[slot].access;
  }
  async function gfetch(url, opts = {}, slot = "") {
    const at = await token(slot);
    const r = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), authorization: "Bearer " + at } });
    const ct = r.headers.get("content-type") || "";
    const body = ct.includes("json") ? await r.json().catch(() => ({})) : await r.text();
    if (r.status === 401) { toks[slot] = null; throw new ToolErr("needs_reauth", "Google je odbio pristup – poveži nalog ponovo."); }
    if (!r.ok) throw new ToolErr("tool_error", (body && body.error && body.error.message) || ("Google HTTP " + r.status));
    return body;
  }
  async function saveGoogle(refresh, access, slot = "") {
    let email = "";
    try { const r = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: "Bearer " + access } }); email = (await r.json()).email || ""; } catch (_) {}
    const prev = getS(K(slot, "email"));
    setS(K(slot, "refresh"), refresh); setS(K(slot, "email"), email);
    toks[slot] = null;
    if (slot) return email;
    // Novi ili drugi Google nalog: zaboravi zapamćene foldere (bili su na Drive-u sa claude.ai).
    // Dashboard ih sam ponovo pronađe po imenu ili napravi na ovom Drive-u.
    if (!prev || prev !== email) {
      try { if (store.get("meta", "counters")) store.write([{ op: "update", path: "meta/counters", data: { driveFolders: {} } }], "google"); } catch (_) {}
    }
    return email;
  }
  async function oauthCallback(req, res, url) {
    const go = q => { res.writeHead(302, { Location: "/admin?" + q }); res.end(); };
    const st = url.searchParams.get("state"), code = url.searchParams.get("code");
    const s = st && states.get(st); states.delete(st);
    if (!s || s.exp < Date.now()) return go("google=err&m=" + encodeURIComponent("Link je istekao, pokušaj ponovo."));
    if (!code) return go("google=err&m=" + encodeURIComponent(url.searchParams.get("error") || "odbijeno"));
    try {
      const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: G_ID, client_secret: G_SECRET, redirect_uri: PUBLIC_URL + "/oauth/google", grant_type: "authorization_code" }) });
      const j = await r.json();
      if (!j.refresh_token) return go("google=err&m=" + encodeURIComponent(j.error_description || j.error || "Google nije dao refresh token"));
      await saveGoogle(j.refresh_token, j.access_token, s.slot || "");
      db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(new Date().toISOString(), s.who, "google", "povezan");
      return go("google=ok");
    } catch (e) { return go("google=err&m=" + encodeURIComponent(e.message)); }
  }

  /* ---------------- Gmail (isti oblik odgovora kao claude.ai Gmail konektor) ---------------- */
  const GM = "https://gmail.googleapis.com/gmail/v1/users/me";
  const b64url = s => String(s || "").replace(/-/g, "+").replace(/_/g, "/");
  const hdr = (p, n) => ((p && p.headers) || []).find(h => h.name.toLowerCase() === n.toLowerCase())?.value || "";
  const localTime = ms => new Date(+ms).toLocaleString("sv-SE", { timeZone: "Europe/Ljubljana" }).slice(0, 16);
  async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } })); return out; }

  // id poruke iz drugog Gmail-a: "g2~<id>"
  const pre = slot => slot ? "g" + slot + "~" : "";
  function splitId(id) { const m = String(id || "").match(/^g(\d)~(.+)$/); return m && SLOTS.includes(m[1]) ? { slot: m[1], id: m[2] } : { slot: "", id: String(id || "") }; }
  const slotOn = slot => !!getS(K(slot, "refresh"));
  async function searchSlot(slot, a, max) {
    const q = new URLSearchParams({ q: String(a.query || ""), maxResults: String(max) });
    const list = await gfetch(`${GM}/threads?${q}`, {}, slot);
    return pool(list.threads || [], 8, async t => {
      const th = await gfetch(`${GM}/threads/${t.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`, {}, slot);
      const msgs = th.messages || [];
      return { id: pre(slot) + t.id, account: getS(K(slot, "email")), last: +((msgs[msgs.length - 1] || {}).internalDate || 0),
        messages: msgs.map(m => ({ id: pre(slot) + m.id, threadId: pre(slot) + t.id, subject: hdr(m.payload, "Subject"), sender: hdr(m.payload, "From"), snippet: m.snippet || "", date: localTime(m.internalDate) })) };
    });
  }
  const gmail = {
    async search_threads(a) {
      const max = Math.min(50, parseInt(a.pageSize, 10) || 20);
      let threads = await searchSlot("", a, max);
      for (const slot of SLOTS.slice(1)) {
        if (!slotOn(slot)) continue;
        try { threads = threads.concat(await searchSlot(slot, a, max)); }
        catch (e) { console.error("Gmail " + getS(K(slot, "email")) + ":", e.message); }
      }
      threads.sort((x, y) => y.last - x.last);
      return { payload: { threads: threads.slice(0, max).map(({ last, ...t }) => t) } };
    },
    async get_message(a) {
      const { slot, id } = splitId(a.messageId);
      const m = await gfetch(`${GM}/messages/${encodeURIComponent(id)}?format=full`, {}, slot);
      let plain = "", html = ""; const attachments = [];
      (function walk(p) {
        if (!p) return;
        if (p.filename && p.body && p.body.attachmentId) attachments.push({ attachmentId: p.body.attachmentId, filename: p.filename, mimeType: p.mimeType, size: p.body.size });
        else if (p.mimeType === "text/plain" && p.body && p.body.data) plain += Buffer.from(b64url(p.body.data), "base64").toString("utf8");
        else if (p.mimeType === "text/html" && p.body && p.body.data) html += Buffer.from(b64url(p.body.data), "base64").toString("utf8");
        for (const c of p.parts || []) walk(c);
      })(m.payload);
      if (!plain && html) plain = html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, "").replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n\n").trim();
      return { payload: { id: pre(slot) + m.id, threadId: pre(slot) + m.threadId, account: getS(K(slot, "email")), subject: hdr(m.payload, "Subject"), sender: hdr(m.payload, "From"), to: hdr(m.payload, "To"), date: localTime(m.internalDate), snippet: m.snippet || "", plaintextBody: plain.slice(0, 200000), attachments } };
    },
    async download_gmail_attachment(a) {
      const { slot, id } = splitId(a.messageId);
      const r = await gfetch(`${GM}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(a.attachmentId)}`, {}, slot);
      const blob = Buffer.from(b64url(r.data), "base64").toString("base64");
      return { content: [{ type: "resource", resource: { uri: "gmail://attachment/" + a.attachmentId, mimeType: a.mimeType || "application/octet-stream", blob } }] };
    },
    async send_message(a) {
      const list = v => (Array.isArray(v) ? v : String(v || "").split(/[,;]/)).map(x => String(x).trim()).filter(Boolean);
      const to = list(a.to), cc = list(a.cc);
      if (!to.length) throw new ToolErr("tool_error", "Nema primaoca", 400);
      for (const x of [...to, ...cc]) if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(x)) throw new ToolErr("tool_error", "Neispravna adresa: " + x, 400);
      const enc = s => /^[\x20-\x7e]*$/.test(s) ? s : "=?UTF-8?B?" + Buffer.from(s, "utf8").toString("base64") + "?=";
      const wrap = b => b.toString("base64").replace(/.{76}/g, "$&\r\n");
      const head = [`To: ${to.join(", ")}`, cc.length ? `Cc: ${cc.join(", ")}` : "", `Subject: ${enc(String(a.subject || "").replace(/[\r\n]+/g, " "))}`, "MIME-Version: 1.0"].filter(Boolean);
      // **tekst** u poruci = podebljano: šalje se i HTML verzija (tekstualna bez zvezdica)
      const bodyTxt = String(a.body || "");
      const htmlEsc = t => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const plainPart = ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(bodyTxt.replace(/\*\*(.+?)\*\*/g, "$1"), "utf8"))].join("\r\n");
      const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#111">${htmlEsc(bodyTxt).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\r?\n/g, "<br>")}</div>`;
      const htmlPart = ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(html, "utf8"))].join("\r\n");
      const ab = "pga" + crypto.randomBytes(12).toString("hex");
      const textPart = [`Content-Type: multipart/alternative; boundary="${ab}"`, "", `--${ab}\r\n${plainPart}`, `--${ab}\r\n${htmlPart}`, `--${ab}--`, ""].join("\r\n");
      let mime;
      const atts = Array.isArray(a.attachments) ? a.attachments : [];
      if (!atts.length) mime = [...head, textPart].join("\r\n");
      else {
        const bd = "pg" + crypto.randomBytes(12).toString("hex");
        const parts = [textPart];
        let total = 0;
        for (const at of atts) {
          // prilog sa Google Drive-a (npr. CMR uz račun): server ga sam preuzima, ne ide kroz pregledač
          if (at.driveFileId && !at.content) {
            const fid = String(at.driveFileId).replace(/[^\w-]/g, "");
            const meta = await gfetch(`${DR}/${fid}?fields=name,mimeType,size&supportsAllDrives=true`);
            if (Number(meta.size || 0) > 20 * 1024 * 1024) throw new ToolErr("tool_error", "Prilog " + (meta.name || "") + " je veći od 20 MB.");
            const tk = await token("");
            const fr = await fetch(`${DR}/${fid}?alt=media&supportsAllDrives=true`, { headers: { authorization: "Bearer " + tk } });
            if (!fr.ok) throw new ToolErr("tool_error", "Prilog sa Drive-a nije preuzet (" + (meta.name || fid) + ", HTTP " + fr.status + ").");
            const buf = Buffer.from(await fr.arrayBuffer());
            at.content = buf.toString("base64"); at.filename = at.filename || meta.name; at.mimeType = at.mimeType || meta.mimeType;
          }
          total += String(at.content || "").length * 0.75;
          if (total > 24 * 1024 * 1024) throw new ToolErr("tool_error", "Prilozi su zajedno veći od 24 MB (Gmail limit).");
          const name = String(at.filename || "prilog").replace(/[\r\n"]/g, "");
          const type = String(at.mimeType || "application/octet-stream").replace(/[^\w.+\/-]/g, "");
          const ascii = /^[\x20-\x7e]*$/.test(name);
          const disp = ascii ? `attachment; filename="${name}"` : `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;
          parts.push([`Content-Type: ${type}; name="${enc(name)}"`, `Content-Disposition: ${disp}`, "Content-Transfer-Encoding: base64", "", wrap(Buffer.from(String(at.content || ""), "base64"))].join("\r\n"));
        }
        mime = [...head, `Content-Type: multipart/mixed; boundary="${bd}"`, "", ...parts.map(p => `--${bd}\r\n${p}`), `--${bd}--`, ""].join("\r\n");
      }
      const r = await gfetch("https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media", { method: "POST", headers: { "content-type": "message/rfc822" }, body: mime });
      // dnevnik poslatih mejlova: kome, naslov i imena priloga (da se vidi da li je CMR otišao)
      try { store.write([{ op: "add", path: "maillog", data: { at: new Date().toISOString(), to: to.join(", "), cc: cc.join(", "), subject: String(a.subject || "").slice(0, 200), prilozi: (Array.isArray(a.attachments) ? a.attachments : []).map(x => String(x.filename || "prilog")), gmailId: r.id } }], "gmail"); } catch (_) {}
      return { payload: { id: r.id, threadId: r.threadId } };
    },
  };

  /* ---------------- Google Drive (isti oblik kao claude.ai Drive konektor) ---------------- */
  const DR = "https://www.googleapis.com/drive/v3/files";
  const drive = {
    async search_files(a) {
      const q = String(a.query || "")
        .replace(/(^|\s|\()parentId(\s*=\s*)('(?:[^'\\]|\\.)*')/g, "$1$3 in parents")
        .replace(/(^|\s|\()title(\s*(?:=|!=|contains))/g, "$1name$2");
      const p = new URLSearchParams({ q, pageSize: String(Math.min(100, parseInt(a.pageSize, 10) || 20)), fields: "files(id,name,mimeType,webViewLink)", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
      const r = await gfetch(`${DR}?${p}`);
      return { payload: { files: (r.files || []).map(f => ({ id: f.id, title: f.name, mimeType: f.mimeType, viewUrl: f.webViewLink })) } };
    },
    async create_file(a) {
      const meta = { name: String(a.title || "fajl"), parents: [String(a.parentId || "root")] };
      const type = String(a.contentMimeType || "application/octet-stream");
      let r;
      if (type === "application/vnd.google-apps.folder" || !a.base64Content) {
        meta.mimeType = type;
        r = await gfetch(`${DR}?fields=id,name,webViewLink&supportsAllDrives=true`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(meta) });
      } else {
        const bd = "pgdrv" + crypto.randomBytes(10).toString("hex");
        const body = Buffer.concat([
          Buffer.from(`--${bd}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${bd}\r\nContent-Type: ${type}\r\n\r\n`),
          Buffer.from(String(a.base64Content), "base64"),
          Buffer.from(`\r\n--${bd}--\r\n`),
        ]);
        r = await gfetch(`https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink&supportsAllDrives=true`, { method: "POST", headers: { "content-type": `multipart/related; boundary=${bd}` }, body });
      }
      return { payload: { id: r.id, title: r.name, viewUrl: r.webViewLink } };
    },
  };

  /* ---------------- Minimax preko AnythingMCP ---------------- */
  async function minimax(a, write) {
    if (!mxOn()) throw new ToolErr("server_not_connected", "Minimax nije podešen na serveru.", 503);
    const tool = String(a.tool || "");
    if (!MX_TOOLS.includes(tool)) throw new ToolErr("tool_error", "unknown tool: " + tool);
    if (mxd.configured) {
      if (!mxd.tools[tool]) throw new ToolErr("tool_error", "unknown tool: " + tool);
      try { return { payload: await mxd.tools[tool](a.arguments || {}) }; } catch (e) { throw new ToolErr("tool_error", e.message); }
    }
    let r;
    try { r = await mx.callTool(tool, a.arguments || {}); } catch (e) { throw new ToolErr("tool_error", e.message); }
    const text = (r && r.content || []).filter(c => c.type === "text").map(c => c.text).join("\n");
    if (r && r.isError) throw new ToolErr("tool_error", text.slice(0, 400) || "Alat je vratio grešku");
    let payload = r && r.structuredContent; if (!payload) { try { payload = JSON.parse(text); } catch (_) { payload = text; } }
    return { payload, content: r && r.content };
  }

  const SERVERS = {
    "Gmail": { tools: gmail, write: ["send_message"] },
    "Google Drive": { tools: drive, write: ["create_file"] },
  };
  function listTools() {
    const servers = [];
    if (googleOn()) for (const [server, d] of Object.entries(SERVERS)) servers.push({ server, tools: Object.keys(d.tools) });
    if (mxOn()) servers.push({ server: "AnythingMCP", tools: ["anythingmcp_run_read_tool", "anythingmcp_run_write_tool"] });
    return { fileArgs: false, servers };
  }

  /* ---------------- Drive: folderi i fajlovi (server sam, bez pregledača) ---------------- */
  const FOLDER = "application/vnd.google-apps.folder";
  const qv = v => String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  const safe = v => String(v || "").replace(/[\\/:*?"<>|\r\n]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 120) || "bez-naziva";
  async function ensurePath(names) {
    let parent = "root", key = "";
    for (const name of names) {
      key += "/" + name;
      let id = getS("folder:" + key);
      if (id) {
        try { const f = await gfetch(`${DR}/${id}?fields=id,trashed&supportsAllDrives=true`); if (f.trashed) id = ""; } catch (_) { id = ""; }
      }
      if (!id) {
        const r = await gfetch(`${DR}?${new URLSearchParams({ q: `name = '${qv(name)}' and '${qv(parent)}' in parents and mimeType = '${FOLDER}' and trashed = false`, fields: "files(id)", pageSize: "1", supportsAllDrives: "true", includeItemsFromAllDrives: "true" })}`);
        id = r.files && r.files[0] && r.files[0].id;
        if (!id) id = (await drive.create_file({ title: name, parentId: parent, contentMimeType: FOLDER })).payload.id;
        setS("folder:" + key, id);
      }
      parent = id;
    }
    return parent;
  }
  async function putFile(parentId, name, buf, type, existingId) {
    if (existingId) {
      try {
        const r = await gfetch(`https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media&fields=id,webViewLink&supportsAllDrives=true`, { method: "PATCH", headers: { "content-type": type }, body: buf });
        return { id: r.id, url: r.webViewLink };
      } catch (e) { if (!/not found|404/i.test(e.message)) throw e; }
    }
    const r = await drive.create_file({ title: name, parentId, contentMimeType: type, base64Content: buf.toString("base64") });
    return { id: r.payload.id, url: r.payload.viewUrl };
  }
  const docsOf = col => store.list(col, { limit: 5000 }).docs.map(d => ({ ...d.data, id: d.id }));
  const ljDate = (d = new Date()) => d.toLocaleString("sv-SE", { timeZone: "Europe/Ljubljana" }).slice(0, 10);
  const ljHour = () => +new Date().toLocaleString("sv-SE", { timeZone: "Europe/Ljubljana", hour: "2-digit", hour12: false }).slice(0, 2);
  const prevMonth = m => { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 2, 1)); return d.toISOString().slice(0, 7); };

  /* ---------------- Excel izveštaj meseca na Drive (svako veče + na dugme) ---------------- */
  const tables = require("./pg-tables");
  let reportBusy = false;
  async function report(month, who = "server") {
    if (!/^\d{4}-\d{2}$/.test(month)) throw new ToolErr("invalid_argument", "Neispravan mesec", 400);
    if (!googleOn()) throw new ToolErr("server_not_connected", "Google nalog nije povezan na serveru.", 503);
    if (reportBusy) throw new ToolErr("busy", "Izveštaj se već pravi, probaj za minut.", 409);
    reportBusy = true;
    try {
      const costs = Object.fromEntries(docsOf("costs").map(c => [c.id, c]));
      const sh = store.get("shared", month);
      const bufs = tables.workbooks({ trips: docsOf("trips"), jobs: docsOf("jobs"), vehicles: docsOf("vehicles"), fuel: docsOf("fuel"), expenses: docsOf("expenses"), payroll: docsOf("payroll"), costs, shared: sh ? sh.data : null, today: ljDate() }, month);
      const folder = await ensurePath(["PLANET GLOBAL", "Izveštaji", month]);
      const prev = (store.get("reports", month) || { data: {} }).data;
      const NAMES = { flota: "Flota", logistika: "Logistika", zarada: "Zarada po kombiju" };
      const files = {};
      for (const [k, buf] of Object.entries(bufs)) {
        const f = await putFile(folder, `PLANET GLOBAL ${month} ${NAMES[k]}.xlsx`, buf, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", prev.files && prev.files[k] && prev.files[k].fileId);
        files[k] = { fileId: f.id, url: f.url || "" };
      }
      const at = new Date().toISOString();
      store.write([{ op: "set", path: "reports/" + month, data: { month, files, url: files.flota.url, folderUrl: "https://drive.google.com/drive/folders/" + folder, at, by: who } }], who);
      return { files, folderUrl: "https://drive.google.com/drive/folders/" + folder, at };
    } finally { reportBusy = false; }
  }

  /* ---------------- Dokumenti prevoznika sa invoice mejla → Drive + Logistika ---------------- */
  let invBusy = false;
  async function invoiceSync(who = "server") {
    if (!googleOn() || !slotOn("2")) return { skipped: true };
    if (invBusy) return { busy: true };
    invBusy = true;
    let done; try { done = new Set(JSON.parse(getS("invmail_done") || "[]")); } catch (_) { done = new Set(); }
    const out = { saved: 0, matched: 0 };
    try {
      const res = await searchSlot("2", { query: "has:attachment newer_than:30d -in:sent -in:drafts" }, 50);
      const msgs = res.flatMap(t => t.messages).filter(m => !done.has(m.id)).slice(0, 25);
      const jobs = docsOf("jobs");
      for (const m of msgs) {
        try {
          const id = splitId(m.id).id;
          const full = (await gmail.get_message({ messageId: m.id })).payload;
          if (!full.attachments.length) { done.add(m.id); continue; }
          const day = String(full.date || "").slice(0, 10) || ljDate();
          const fromName = (String(full.sender || "").replace(/<[^>]*>/, "").replace(/"/g, "").trim() || full.sender || "posiljalac");
          const fromEmail = ((String(full.sender || "").match(/[^\s<>"]+@[^\s<>"]+/) || [""])[0]).toLowerCase();
          const folder = await ensurePath(["PLANET GLOBAL", "Dokumenti prevoznika", day.slice(0, 7), safe(`${day} ${fromName} - ${full.subject || "bez naslova"}`)]);
          const files = [];
          for (const a of full.attachments) {
            const r = await gfetch(`${GM}/messages/${encodeURIComponent(id)}/attachments/${encodeURIComponent(a.attachmentId)}`, {}, "2");
            const buf = Buffer.from(b64url(r.data), "base64");
            const f = await putFile(folder, safe(a.filename || "prilog"), buf, a.mimeType || "application/octet-stream");
            files.push({ name: a.filename || "prilog", url: f.url || "" });
          }
          const txt = `Od: ${full.sender}\nZa: ${full.to}\nDatum: ${full.date}\nNaslov: ${full.subject}\n\n${full.plaintextBody || full.snippet || ""}`;
          await putFile(folder, "mejl.txt", Buffer.from(txt, "utf8"), "text/plain");
          const folderUrl = "https://drive.google.com/drive/folders/" + folder;
          // poveži sa poslom: broj PG-GGGG-N u naslovu, tekstu ili imenu fajla; inače po mejlu prevoznika
          const hay = [full.subject, full.plaintextBody, ...full.attachments.map(a => a.filename)].join(" ");
          const nums = [...hay.matchAll(/PG[\s\-_\/.]*(\d{4})[\s\-_\/.]*(\d{1,6})/gi)].map(x => `PG-${x[1]}-${+x[2]}`);
          let job = jobs.find(j => nums.includes(String(j.no || "").toUpperCase()));
          if (!job && fromEmail) { const c = jobs.filter(j => String(j.carrier?.email || "").toLowerCase() === fromEmail && !j.carrierDocsAt); if (c.length === 1) job = c[0]; }
          const ops = [{ op: "set", path: "invdocs/" + safe(m.id).replace(/[^A-Za-z0-9_\-.~:@+]/g, "_"), data: { at: day, from: fromName, fromEmail, subject: full.subject || "", folderUrl, files, jobId: job ? job.id : "", jobNo: job ? job.no : "", createdAt: new Date().toISOString() } }];
          if (job) {
            ops.push({ op: "merge", path: "jobs/" + job.id, data: { carrierDocsAt: job.carrierDocsAt || day, carrierDocsUrl: folderUrl } });
            job.carrierDocsAt = job.carrierDocsAt || day; out.matched++;
          }
          store.write(ops, "invoice-mejl");
          done.add(m.id); out.saved++;
        } catch (e) { console.error("Invoice mejl", m.id, e.message); if (e.code === "needs_reauth" || e.code === "server_not_connected") break; }
      }
    } finally {
      setS("invmail_done", JSON.stringify([...done].slice(-3000)));
      setS("invmail_at", new Date().toISOString());
      invBusy = false;
    }
    return out;
  }

  /* ---------------- raspored: dokumenti na 20 min, Excel svako veče posle 22h ---------------- */
  /* kazna prevozniku: CMR + račun nisu stigli 24 h posle istovara → −30 € i CREDIT NOTE (PDF pored računa prevoznika) */
  const penBusy = new Set();
  async function docsPenalty(jIn) {
    const j = jIn; if (!j || !j.trackToken || !(Number(j.sellPrice) > 0) || penBusy.has(j.id)) return false;
    if ((j.penalties || []).some(x => x.type === "docs")) return false;
    const dl = Pen.docsDeadline(j); if (!Number.isFinite(dl) || dl < Pen.START || Date.now() < dl) return false;
    if (Pen.docsOkBy(j, dl)) return false;
    penBusy.add(j.id);
    try {
      const cnNo = "CN-" + (j.no || j.id);
      const pen = { type: "docs", amount: Pen.PENALTY, reason: "Missing status – CMR i račun nisu stigli u roku od " + Pen.DOCS_HOURS + " h posle istovara", at: new Date().toISOString(), deadline: new Date(dl).toISOString(), cnNo };
      if (googleOn()) {
        try {
          const month = String(j.month || j.from?.date || new Date().toISOString()).slice(0, 7);
          const folder = await ensurePath(["PLANET GLOBAL", "Logistika", month, safe(j.no || j.id), "Prevoznik - CMR i racun"]);
          const f = await putFile(folder, safe(`CREDIT NOTE ${cnNo} -${Pen.PENALTY} EUR.pdf`), Pen.creditNotePdf(j, cnNo, dl), "application/pdf");
          pen.cnUrl = f.url || ""; pen.folderUrl = "https://drive.google.com/drive/folders/" + folder;
        } catch (e) { pen.cnError = String(e.message || e).slice(0, 200); }
      }
      store.write([{ op: "merge", path: "jobs/" + j.id, data: { penalties: [...(j.penalties || []), pen], carrierPenalty: (Number(j.carrierPenalty) || 0) + Pen.PENALTY } }], "sistem: kazna prevozniku");
      console.log("Kazna prevozniku:", j.no, "-" + Pen.PENALTY + " €", pen.cnUrl ? "CN ok" : "CN nije sačuvan");
      return true;
    } finally { penBusy.delete(j.id); }
  }
  async function penaltySweep() {
    for (const d of store.list("jobs", { limit: 5000 }).docs) { try { await docsPenalty({ ...d.data, id: d.id }); } catch (e) { console.error("kazna", d.id, e.message); } }
  }
  async function tick() {
    try { await penaltySweep(); } catch (e) { console.error("Kazne prevoznicima:", e.message); }
    try { if (googleOn() && slotOn("2")) await invoiceSync(); } catch (e) { console.error("Invoice sync:", e.message); }
    try {
      const today = ljDate();
      if (googleOn() && ljHour() >= 22 && getS("report_day") !== today) {
        const m = today.slice(0, 7);
        await report(m);
        if (+today.slice(8, 10) <= 10) await report(prevMonth(m)); // prošli mesec se osvežava još 10 dana (kasni računi)
        setS("report_day", today);
      }
    } catch (e) { console.error("Noćni izveštaj:", e.message); }
  }
  /* ---------------- Minimax: plaćeni računi → "Naplaćeno" u tabelama ---------------- */
  const nInv = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  async function paySync(who = "minimax") {
    if (!mxd.configured) return { ok: false, error: "Minimax nije povezan" };
    const from = new Date(Date.now() - 200 * 864e5).toISOString().slice(0, 10);
    const paid = await mxd.paidSince(from);
    const byId = new Set(paid.map(p => String(p.id))), byNo = new Set(paid.flatMap(p => p.nums.map(nInv)));
    const ops = [], marked = [], today = ljDate();
    for (const col of ["jobs", "trips"]) for (const d of store.list(col, { limit: 5000 }).docs) {
      const x = d.data, pk = col === "trips" ? "paid" : "clientPaid"; if (!x || x[pk]) continue;
      const no = nInv(x.invoiceNo || x.clientInvoiceNo);
      if ((x.minimaxId && byId.has(String(x.minimaxId))) || (no && byNo.has(no))) {
        ops.push({ op: "merge", path: col + "/" + d.id, data: { [pk]: true, [pk + "At"]: x[pk + "At"] || today, paidSrc: "minimax" } });
        marked.push((x.no || x.orderNo || d.id) + " · " + (x.invoiceNo || ""));
      }
    }
    for (let i = 0; i < ops.length; i += 150) store.write(ops.slice(i, i + 150), who);
    setS("mx_paysync", new Date().toISOString());
    return { ok: true, paidInMinimax: paid.length, marked };
  }
  setInterval(async () => { try { if (mxd.configured) { const r = await paySync(); if (r.marked?.length) console.log("Minimax plaćeno:", r.marked.join(", ")); } } catch (e) { console.error("Minimax paysync:", e.message); } }, 30 * 60 * 1000);
  setTimeout(() => paySync().catch(e => console.error("Minimax paysync:", e.message)), 90 * 1000);

  /* ---------- jednokratno (10.12.2026): PDF računa od 2026-466 do poslednjeg u nov folder na Drive-u ----------
     Pokreće se samo jednom posle deploya (secrets job:<id>); stanje (bez ličnih podataka) na /api/t/_job?id=<id> */
  const EXPORT_JOBS = [{ id: "racuni-2026-466", year: 2026, from: 466 }];
  async function exportInvoices(J) {
    const key = "job:" + J.id, prev = getS(key) ? JSON.parse(getS(key)) : null;
    if (prev && !(prev.status === "greška" && !prev.done)) return; // ponovo samo ako ništa nije urađeno
    const st = { status: "radi", at: new Date().toISOString(), done: 0, total: 0, errors: [] };
    setS(key, JSON.stringify(st));
    try {
      if (!mxd.configured || !googleOn()) throw new Error("Minimax ili Google nije povezan");
      const list = await mxd.issuedFrom(J.year, J.from);
      st.total = list.length; st.first = list[0]?.num || ""; st.last = list[list.length - 1]?.num || "";
      if (!list.length) throw new Error("nema izdatih računa od " + J.year + "-" + J.from);
      const name = `Računi ${st.first} do ${st.last} (izvoz ${ljDate().split("-").reverse().join(".")})`;
      const parent = await ensurePath(["PLANET GLOBAL"]);
      const f = (await drive.create_file({ title: name, parentId: parent, contentMimeType: FOLDER })).payload;
      st.folder = name; st.folderUrl = f.viewUrl;
      for (const x of list) {
        try {
          const pdf = await mxd.issuedPdf(x.id);
          if (!pdf.base64) throw new Error("prazan PDF");
          const safe = s => String(s || "").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
          await drive.create_file({ title: `Racun ${x.num}${x.customer ? " - " + safe(x.customer) : ""}.pdf`, parentId: f.id, contentMimeType: "application/pdf", base64Content: pdf.base64 });
          st.done++;
        } catch (e) { st.errors.push(x.num + ": " + String(e.message || e).slice(0, 160)); }
        setS(key, JSON.stringify(st));
        await new Promise(r => setTimeout(r, 400));
      }
      st.status = st.errors.length ? "gotovo uz greške" : "gotovo";
    } catch (e) { st.status = "greška"; st.errors.push(String(e.message || e).slice(0, 300)); }
    st.end = new Date().toISOString(); setS(key, JSON.stringify(st));
    console.log("Izvoz računa", J.id, st.status, st.done + "/" + st.total);
  }
  setTimeout(() => { (async () => { for (const J of EXPORT_JOBS) await exportInvoices(J); })().catch(e => console.error("izvoz računa:", e.message)); }, 60 * 1000);

  /* ---------- jednokratni uvoz održavanja (Nemanja, Anoop, Arun, Goce) iz starog programa ---------- */
  const ODR_IMPORT = [
    { reg: "KPPZ-009", driver: "Nemanja", km: 299196, regExp: "2027-01-03", vigSI: "2027-11-02", log: [["2021-09-06", "Tehnički pregled vozila", 34], ["2026-01-03", "Tehnički pregled vozila · zavarovanje"], ["2026-11-02", "Vinjeta"]] },
    { reg: "KPJK-315", driver: "Anoop", km: 7010, regExp: "2027-09-12", vigSI: "2027-01-15", log: [["2025-09-15", "Vinjeta"], ["2026-09-12", "Tehnički pregled vozila · zavarovanje"]] },
    { reg: "KPBV-472", driver: "Arun", km: 477820, regExp: "2027-09-15", vigSI: "2027-01-15", log: [["2025-09-15", "Vinjeta"], ["2026-09-15", "Tehnički pregled vozila · zavarovanje"]] },
    { reg: "KPGH-179", driver: "Goce", km: 291306, regExp: "2027-01-15", vigSI: "2027-08-13", log: [["2026-01-15", "Tehnički pregled vozila · zavarovanje"], ["2026-08-13", "Vinjeta"]] },
  ];
  function odrImport() {
    const nk = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const vs = store.list("vehicles", { limit: 1000 }).docs, ops = [], res = [], done = [];
    for (const r of ODR_IMPORT) {
      if (getS("odrImp:" + r.reg)) { res.push(r.reg + " " + r.driver + ": već upisano " + getS("odrImp:" + r.reg)); continue; }
      const d = vs.find(x => [x.data?.plate, x.data?.name].some(p => p && nk(p).includes(nk(r.reg)))) || vs.find(x => new RegExp("\\b" + r.driver + "\\b", "i").test([x.data?.driver, x.data?.name].join(" ")));
      if (!d) { res.push(r.reg + " " + r.driver + ": vozilo nije nađeno"); continue; }
      const v = d.data, sv = (v.services || []).filter(x => !String(x.id).startsWith("imp-"));
      const add = r.log.map(([date, what, cost], i) => ({ id: "imp-" + nk(r.reg) + "-" + i, date, what, shop: "uvoz iz starog programa", ...(cost ? { cost } : {}) }));
      const odo = (v.odo?.date || "") > "2026-12-02" ? v.odo : { km: r.km, date: "2026-12-02" };
      ops.push({ op: "merge", path: "vehicles/" + d.id, data: { regExp: r.regExp, vigSI: r.vigSI, odo, services: sv.concat(add) } });
      res.push(r.reg + " " + r.driver + " → " + (v.plate || v.name) + ": upisano"); done.push(r.reg);
    }
    if (ops.length) store.write(ops, "uvoz-odrzavanje");
    const out = { at: new Date().toISOString(), res };
    for (const r of done) setS("odrImp:" + r, out.at.slice(0, 10));
    console.log("Uvoz održavanja:", res.join(" | "));
    return out;
  }
  // 2. uvoz: austrijska vinjeta + tuneli, ispravke tablica (Nemanja → KPPZ009, Anoop → KPJK315)
  const AT_IMPORT = [
    { key: "KPPZ009", driver: "Nemanja", plate: "KPPZ009", vigATFrom: "2026-12-01", vigAT: "2028-01-31", tunATFrom: "2026-11-17", tunAT: "2027-11-16" },
    { key: "KPTD695", vigATFrom: "2026-03-27", vigAT: "2027-01-31", tunATFrom: "2026-03-27", tunAT: "2027-03-26" },
    { key: "KPGH179", driver: "Goce", vigATFrom: "2026-02-26", vigAT: "2027-01-31", tunATFrom: "2026-02-06", tunAT: "2027-02-05" },
    { key: "KPJK315", driver: "Anoop", plate: "KPJK315", alt: "KPBV473", vigATFrom: "2026-02-06", vigAT: "2027-01-31", tunATFrom: "2026-02-06", tunAT: "2027-02-05" },
    { key: "KPBV472", driver: "Arun", vigATFrom: "2026-02-06", vigAT: "2027-01-31", tunATFrom: "2026-02-06", tunAT: "2027-02-05" },
  ];
  function atImport() {
    const nk = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const vs = store.list("vehicles", { limit: 1000 }).docs, ops = [], res = [];
    for (const r of AT_IMPORT) {
      if (getS("atImp:" + r.key)) { res.push(r.key + ": već upisano"); continue; }
      const byPlate = k => vs.find(x => [x.data?.plate, x.data?.name].some(p => p && nk(p).includes(k)));
      const d = (r.driver && vs.find(x => new RegExp("\\b" + r.driver + "\\b", "i").test([x.data?.driver, x.data?.name].join(" ")))) || byPlate(r.key) || (r.alt && byPlate(r.alt));
      if (!d) { res.push(r.key + (r.driver ? " " + r.driver : "") + ": vozilo nije nađeno"); continue; }
      const data = { vigATFrom: r.vigATFrom, vigAT: r.vigAT, tunATFrom: r.tunATFrom, tunAT: r.tunAT, ...(r.plate ? { plate: r.plate } : {}) };
      ops.push({ op: "merge", path: "vehicles/" + d.id, data });
      setS("atImp:" + r.key, "1"); res.push(r.key + " → " + (d.data.plate || d.data.name) + (d.data.driver ? " (" + d.data.driver + ")" : "") + ": upisano" + (r.plate && nk(d.data.plate) !== r.plate ? ", tablice → " + r.plate : ""));
    }
    if (ops.length) store.write(ops, "uvoz-at-vinjeta");
    console.log("Uvoz AT vinjeta/tuneli:", res.join(" | "));
    return res;
  }
  setTimeout(() => { try { atImport(); } catch (e) { console.error("Uvoz AT:", e.message); } }, 8000);
  setTimeout(() => { try { odrImport(); } catch (e) { console.error("Uvoz održavanja:", e.message); } }, 5000);

  setTimeout(tick, 60 * 1000);
  setInterval(tick, 20 * 60 * 1000);

  /* ---------------- Link za prevoznika: status utovara/istovara, CMR i račun (bez prijave) ---------------- */
  const fs = require("node:fs"), path = require("node:path");
  const TRACK_HTML = path.join(__dirname, "..", "apps", "planetglobal", "public", "track.html");
  const tHits = new Map();
  const tLimited = ip => { const now = Date.now(), a = (tHits.get(ip) || []).filter(t => now - t < 60000); a.push(now); tHits.set(ip, a); return a.length > 60; };
  function jobByToken(tok) {
    if (!/^[A-Za-z0-9]{16,64}$/.test(tok || "")) return null;
    const r = store.list("jobs", { where: [{ field: "trackToken", op: "==", value: tok }], limit: 1 });
    return r.docs[0] ? { ...r.docs[0].data, id: r.docs[0].id, _v: r.docs[0].version } : null;
  }
  const cityOf = st => { if (!st) return ""; return String(st.city || st.text || "").split("\n")[0].slice(0, 60); };
  // prevoznik nikad ne vidi ko nam je dao nalog
  function hideClientText(j, t) { t = String(t || ""); for (const w of [j.client?.name, j.orderNo, j.client?.vat, j.client?.email].filter(x => x && String(x).length >= 3)) t = t.split(String(w)).join(""); const f = String(j.client?.name || "").toLowerCase().split(/[\s,.-]+/)[0]; if (f && f.length >= 4 && !/^(the|transport|logistik|logistics|spedition|gmbh)$/.test(f)) t = t.replace(new RegExp("\\b" + f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\b", "ig"), ""); return t.replace(/timocom\s*(id)?\s*:?\s*\d+/ig, "").replace(/\s{2,}/g, " ").trim(); }
  function publicView(j) {
    const t = j.track || {};
    return { no: j.no || "", ref: j.no || "", carrier: j.carrier?.name || "", truck: j.carrier?.truck || "",
      from: { city: cityOf(j.from), date: j.from?.date || "", time: j.from?.time || "" }, to: { city: cityOf(j.to), date: j.to?.date || "", time: j.to?.time || "" },
      goods: hideClientText(j, j.sellGoods || j.goods || ""), loadedAt: t.loadedAt || "", deliveredAt: t.deliveredAt || "",
      cmr: (t.cmr || []).map(f => ({ name: f.name, at: f.at })), invoice: (t.invoice || []).map(f => ({ name: f.name, at: f.at })),
      docsDeadline: Number.isFinite(Pen.docsDeadline(j)) ? new Date(Pen.docsDeadline(j)).toISOString() : "", penalties: (j.penalties || []).map(x => ({ amount: x.amount, cnNo: x.cnNo, type: x.type })) };
  }
  const ST_NEXT = { loaded: "utovareno", delivered: "istovareno" };
  function withStatus(j, s, note) { const log = [...(j.statusLog || []), { date: new Date().toISOString(), status: s, note: note || "", source: "prevoznik (link)" }].slice(-40); return { status: s, statusLog: log }; }
  async function publicRoute(req, res, p, m, url) {
    if (m === "GET" && p === "/api/t/_job") { // stanje jednokratnog izvoza: brojevi i greške, bez imena kupaca
      const v = getS("job:" + String(url.searchParams.get("id") || "").replace(/[^\w-]/g, ""));
      const j = v ? JSON.parse(v) : null;
      return send(res, 200, j ? { status: j.status, done: j.done, total: j.total, first: j.first, last: j.last, folder: j.folder, errors: (j.errors || []).map(e => e.split(":")[0] + ": " + e.split(":").slice(1).join(":").replace(/[\w.+-]+@[\w.-]+/g, "…").slice(0, 120)), start: j.at, end: j.end } : { status: "nije pokrenuto" });
    }
    const ip = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
    if (m === "GET" && /^\/t\/[A-Za-z0-9]+$/.test(p)) {
      return fs.readFile(TRACK_HTML, (e, b) => e ? fail(res, 404, "not_found", "Nema") : send(res, 200, b, { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex" }));
    }
    const mm = p.match(/^\/api\/t\/([A-Za-z0-9]+)(\/(status|upload))?$/);
    if (!mm) return fail(res, 404, "not_found", "Nema");
    if (tLimited(ip)) return fail(res, 429, "rate_limited", "Too many requests, please wait a minute.");
    const j = jobByToken(mm[1]);
    if (!j) return fail(res, 404, "not_found", "This link is not valid. Please contact planetglobal.dispo@gmail.com.");
    try {
      if (m === "GET" && !mm[2]) return send(res, 200, publicView(j));
      if (m !== "POST" || req.headers["x-gardex"] !== "1") return fail(res, 403, "forbidden", "Forbidden");
      if (mm[3] === "status") {
        const b = await readBody(req, 5000);
        const step = b.step === "delivered" ? "delivered" : b.step === "loaded" ? "loaded" : "";
        if (!step) return fail(res, 400, "invalid_argument", "Unknown step");
        let at = String(b.at || "");
        if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(at)) at = new Date().toISOString();
        const key = step === "loaded" ? "loadedAt" : "deliveredAt";
        const track = { ...(j.track || {}), [key]: at, [key + "Reported"]: new Date().toISOString() };
        store.write([{ op: "merge", path: "jobs/" + j.id, data: { track, ...withStatus(j, ST_NEXT[step], step === "loaded" ? "Utovareno (link)" : "Istovareno (link)") } }], "prevoznik:" + (j.carrier?.name || "link"));
        return send(res, 200, publicView({ ...j, track }));
      }
      if (mm[3] === "upload") {
        const b = await readBody(req, 26 * 1024 * 1024);
        const kind = b.kind === "invoice" ? "invoice" : b.kind === "cmr" ? "cmr" : "";
        if (!kind || typeof b.data !== "string" || !b.data) return fail(res, 400, "invalid_argument", "Missing file");
        const type = String(b.type || "application/octet-stream");
        if (!/^(application\/pdf|image\/(jpeg|png|webp|heic|heif))$/i.test(type)) return fail(res, 400, "invalid_argument", "Please upload a PDF or a photo (JPG/PNG).");
        const buf = Buffer.from(b.data, "base64");
        if (buf.length > 20 * 1024 * 1024) return fail(res, 400, "invalid_argument", "File is too large (max 20 MB).");
        const t0 = j.track || {};
        if ((t0.cmr || []).length + (t0.invoice || []).length >= 30) return fail(res, 400, "invalid_argument", "Too many files for this order.");
        if (!googleOn()) return fail(res, 503, "unavailable", "Upload is temporarily unavailable. Please send the documents to invoiceplanetglobal@gmail.com.");
        try { await docsPenalty(j); } catch (e) { console.error("kazna (upload)", e.message); } // rok je možda prošao pre ovog upload-a
        const month = String(j.month || j.from?.date || new Date().toISOString()).slice(0, 7);
        const folder = await ensurePath(["PLANET GLOBAL", "Logistika", month, safe(j.no || j.id), "Prevoznik - CMR i racun"]);
        const ext = (String(b.name || "").match(/\.[A-Za-z0-9]{2,5}$/) || [type === "application/pdf" ? ".pdf" : ".jpg"])[0];
        const name = safe(`${kind === "cmr" ? "CMR" : "Racun"} ${j.no || ""} ${new Date().toISOString().slice(0, 16).replace("T", " ").replace(":", "-")}${ext}`);
        const f = await putFile(folder, name, buf, type);
        const at = new Date().toISOString();
        const cur = (jobByToken(mm[1]) || j).track || {};
        const track = { ...cur, [kind]: [...(cur[kind] || []), { name, url: f.url || "", at, orig: String(b.name || "").slice(0, 120) }], [kind + "At"]: cur[kind + "At"] || at };
        const data = { track, carrierDocsUrl: "https://drive.google.com/drive/folders/" + folder };
        if (track.cmr?.length && track.invoice?.length && !j.carrierDocsAt) data.carrierDocsAt = at.slice(0, 10);
        if (kind === "cmr" && !["pod", "zatvoreno"].includes(j.status)) Object.assign(data, withStatus(j, "pod", "CMR / POD poslat (link)"));
        store.write([{ op: "merge", path: "jobs/" + j.id, data }], "prevoznik:" + (j.carrier?.name || "link"));
        return send(res, 200, publicView({ ...j, track }));
      }
      return fail(res, 404, "not_found", "Nema");
    } catch (e) {
      if (e instanceof ToolErr) return fail(res, e.status, e.code, e.message);
      if (e && e.code === "invalid_argument") return fail(res, 400, "invalid_argument", e.message);
      console.error("Track link:", e); return fail(res, 500, "internal", "Something went wrong, please try again or email invoiceplanetglobal@gmail.com.");
    }
  }

  /* ---------------- Kontakti iz Gmail-a (pošiljaoci i primaoci) → kolekcija contacts ---------------- */
  const FREEMAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|gmx|web|t-online|freenet|arcor|yandex|mail|inbox|abv|seznam|centrum|wp|o2|onet|interia|libero|virgilio|tiscali|alice|orange|free|laposte|wanadoo|siol|t-2|amis|telemach|hi|eunet|sbb|open|mts|net|email|protonmail|proton|zoho|gmx-topmail|bluewin|hispeed|aon|chello|a1|tele2)\./i;
  const SKIP_ADDR = /(no-?reply|do-?not-?reply|donotreply|mailer-daemon|postmaster|bounce|notification|notifications|newsletter|news@|info@mailchimp|calendar-|alerts?@|automated|support@google|@google\.com|@accounts\.google|@facebookmail|@linkedin|@youtube|@paypal|@amazon|@apple\.com|@microsoft|@mailchimp|@sendgrid|@hubspot|unsubscribe|daemon|@docs\.google|drive-shares|invitations?@)/i;
  const COMPANY_RE = /\b(GmbH|d\.\s?o\.\s?o\.|doo|s\.\s?p\.|Sp\.?\s?z\s?o\.?\s?o\.?|S\.?R\.?L\.?|S\.?r\.?l\.?|Ltd\.?|LLC|AG|KG|e\.K\.|OHG|BV|B\.V\.|NV|SAS|SARL|S\.A\.|SpA|S\.p\.A\.|Kft\.?|s\.r\.o\.|a\.s\.|AB|ApS|AS|Oy|OÜ|UAB|SIA|d\.d\.|j\.d\.o\.o\.|Logisti\w*|Spedition|Transport\w*|Trans\b|Cargo|Freight|Speditions?)\b/i;
  function parseAddrs(h) {
    const out = []; if (!h) return out;
    const re = /(?:"?([^"<,]*?)"?\s*<([^<>\s,]+@[^<>\s,]+)>|([^\s<>,;"]+@[^\s<>,;"]+))/g; let m;
    while ((m = re.exec(h))) { const email = (m[2] || m[3] || "").toLowerCase().replace(/[.)>]+$/, ""); const name = (m[1] || "").replace(/\s+/g, " ").replace(/^'+|'+$/g, "").trim(); if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i.test(email)) out.push({ email, name }); }
    return out;
  }
  const companyOf = (name, email) => {
    if (name && COMPANY_RE.test(name)) { const part = name.split(/\s+[|–-]\s+|\s*\|\s*/).find(x => COMPANY_RE.test(x)); return (part || name).trim(); }
    const dom = email.split("@")[1] || "";
    if (FREEMAIL.test(dom)) return "";
    const label = dom.split(".").slice(0, -1).filter(x => !/^(mail|email|post|office|www)$/i.test(x)).pop() || dom.split(".")[0];
    return label.split(/[-_]/).map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(" ");
  };
  let cImp = { status: "idle" };
  async function contactsImport({ months = 12, both = true } = {}, who) {
    if (!googleOn()) throw new ToolErr("server_not_connected", "Google nalog nije povezan na serveru.", 503);
    if (cImp.status === "running") return cImp;
    cImp = { status: "running", startedAt: new Date().toISOString(), months, scanned: 0, total: 0, found: 0, added: 0, updated: 0, by: who };
    (async () => {
      try {
        const own = new Set([getS("google_email"), getS("google2_email"), "planetglobaltransport@gmail.com", "info.planetglobal@gmail.com", "invoiceplanetglobal@gmail.com", "planetglobal.dispo@gmail.com"].filter(Boolean).map(x => x.toLowerCase()));
        const slots = [""].concat(both && slotOn("2") ? ["2"] : []);
        const agg = new Map();
        const add = (a, dir, ms, info) => {
          if (own.has(a.email) || SKIP_ADDR.test(a.email)) return;
          const x = agg.get(a.email) || { email: a.email, names: {}, sent: 0, recv: 0, inv: 0, first: ms, last: ms, samples: [] };
          if (a.name && !a.name.includes("@")) x.names[a.name] = (x.names[a.name] || 0) + 1;
          x[dir]++; x.first = Math.min(x.first, ms); x.last = Math.max(x.last, ms);
          if (info.slot === "2" && dir === "recv") x.inv++;
          if (x.samples.length < 8 && info.subject) x.samples.push({ d: dir, s: info.subject.slice(0, 140), n: (info.snippet || "").slice(0, 140), inv: info.slot === "2" });
          agg.set(a.email, x);
        };
        for (const slot of slots) {
          const ids = []; let pageToken = "";
          do {
            const q = new URLSearchParams({ q: `newer_than:${Math.max(1, Math.min(60, +months || 12))}m -in:chats -category:promotions -category:social`, maxResults: "500" }); if (pageToken) q.set("pageToken", pageToken);
            const r = await gfetch(`${GM}/messages?${q}`, {}, slot);
            for (const m of r.messages || []) ids.push(m.id);
            pageToken = r.nextPageToken || "";
          } while (pageToken && ids.length < 8000);
          cImp.total += ids.length;
          await pool(ids, 6, async id => {
            try {
              const m = await gfetch(`${GM}/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc&metadataHeaders=Reply-To&metadataHeaders=List-Unsubscribe&metadataHeaders=Precedence&metadataHeaders=Auto-Submitted&metadataHeaders=Subject`, {}, slot);
              const H = n => hdr(m.payload, n), ms = +m.internalDate || Date.now();
              const bulk = H("List-Unsubscribe") || /bulk|list|junk/i.test(H("Precedence")) || /auto-/i.test(H("Auto-Submitted"));
              const info = { slot, subject: H("Subject"), snippet: m.snippet };
              if ((m.labelIds || []).includes("SENT")) for (const a of [...parseAddrs(H("To")), ...parseAddrs(H("Cc"))]) add(a, "sent", ms, info);
              else if (!bulk) for (const a of [...parseAddrs(H("From")), ...parseAddrs(H("Reply-To"))]) add(a, "recv", ms, info);
            } catch (e) { if (e.code === "needs_reauth") throw e; }
            cImp.scanned++;
          });
        }
        cImp.found = agg.size;
        // Razvrstavanje: KLIJENT = daje nam nalog (mi njemu fakturišemo), KUPAC (prevoznik) = njemu dajemo turu (šalje nam račun)
        const RE_OURORDER = /\bPG[\s-]*\d{4}[\s-]*\d+\b|transport\s*order\s*PG|transportni\s*nalog/i;
        const RE_THEIRORDER = /(purchase\s*order|transport\s*order|transportauftrag|frachtauftrag|ladeauftrag|speditionsauftrag|auftrag\s*nr|order\s*(no|nr|number)|nalog\s*za\s*prevoz|bestellung|zlecenie|ordine\s*di\s*trasporto)/i;
        const RE_OURINV = /(ra[čc]un|invoice|rechnung|opomin|reminder|mahnung)/i;
        const rule = x => {
          const sent = x.samples.filter(a => a.d === "sent").map(a => a.s + " " + a.n), recv = x.samples.filter(a => a.d === "recv").map(a => a.s + " " + a.n);
          if (x.inv > 0) return "prevoznik";
          if (sent.some(t => RE_OURORDER.test(t)) || recv.some(t => RE_OURORDER.test(t))) return "prevoznik";
          if (sent.some(t => RE_OURINV.test(t))) return "klijent";
          if (recv.some(t => RE_THEIRORDER.test(t))) return "klijent";
          return "";
        };
        for (const x of agg.values()) x.cls = rule(x);
        const unsure = [...agg.values()].filter(x => !x.cls && x.samples.length);
        if (AI_KEY && unsure.length) {
          cImp.phase = "Claude razvrstava kontakte…";
          for (let i = 0; i < unsure.length && i < 600; i += 40) {
            const batch = unsure.slice(i, i + 40);
            const prompt = `PLANET GLOBAL d.o.o. is a Slovenian road-freight company. It receives transport orders from CLIENTS (shippers/forwarders who give us loads; we invoice them) and gives loads to BUYERS = carriers/subcontractors (we send them our transport order "PG-YYYY-N"; they send us their invoice and CMR). For each email contact below, decide from the email subjects/snippets (direction: sent = we wrote to them, recv = they wrote to us) whether they are "klijent" (client who gives us orders), "kupac" (carrier we give loads to) or "ostalo" (anything else: suppliers, banks, authorities, private, unclear).\nReply only with one JSON object mapping each email to "klijent", "kupac" or "ostalo".\n\n` +
              batch.map(x => `${x.email}:\n` + x.samples.map(a => ` - ${a.d}${a.inv ? " (invoice inbox)" : ""}: ${a.s} | ${a.n}`).join("\n")).join("\n\n");
            try { const r = await ai({ id: "kontakti" }, { prompt, json: true, tier: "quick" }); for (const x of batch) { const v = r.json && r.json[x.email]; x.cls = v === "kupac" ? "prevoznik" : v === "klijent" ? "klijent" : ""; } }
            catch (e) { console.error("Razvrstavanje kontakata:", e.message); break; }
          }
        }
        // tip po poslovima i turama
        const jobs = docsOf("jobs"), trips = docsOf("trips");
        const carriers = new Set(jobs.map(j => String(j.carrier?.email || "").toLowerCase()).filter(Boolean));
        const clients = new Set([...jobs, ...trips].map(j => String(j.client?.email || "").toLowerCase()).filter(Boolean));
        const existing = docsOf("contacts"); const byMail = new Map(existing.filter(c => c.email).map(c => [c.email.toLowerCase(), c]));
        const ops = [], now = new Date().toISOString();
        for (const x of agg.values()) {
          const name = Object.entries(x.names).sort((a, b) => b[1] - a[1])[0]?.[0] || "";
          const company = companyOf(name, x.email), personal = !name ? "" : !COMPANY_RE.test(name) ? name : (name.split(/\s+[|–-]\s+|\s*\|\s*/).find(p2 => p2 && !COMPANY_RE.test(p2)) || "").trim();
          const type = carriers.has(x.email) ? "prevoznik" : clients.has(x.email) ? "klijent" : (x.cls || "kontakt");
          const mail = { mailSent: x.sent, mailRecv: x.recv, mailCount: x.sent + x.recv, firstMail: new Date(x.first).toISOString().slice(0, 10), lastMail: new Date(x.last).toISOString().slice(0, 10) };
          const c = byMail.get(x.email);
          if (c) {
            const upd = { ...mail };
            if (!c.company && company) upd.company = company; if (!c.name && personal) upd.name = personal;
            if (!c.type || (c.type === "kontakt" && type !== "kontakt")) upd.type = type; if (!c.source) upd.source = "gmail";
            ops.push({ op: "merge", path: "contacts/" + c.id, data: upd }); cImp.updated++;
          } else {
            const id = ("c-" + x.email).replace(/[^a-z0-9@._+-]/g, "-").replace(/-+/g, "-").slice(0, 120);
            ops.push({ op: "set", path: "contacts/" + id, data: { company, name: personal, email: x.email, type, onList: false, everyH: 48, lastAsked: "", jobs: 0, source: "gmail", createdAt: now, ...mail } }); cImp.added++;
          }
        }
        for (let i = 0; i < ops.length; i += 150) store.write(ops.slice(i, i + 150), "gmail-kontakti");
        cImp.status = "done"; cImp.doneAt = new Date().toISOString();
      } catch (e) { console.error("Kontakti iz Gmail-a:", e.message); cImp.status = "error"; cImp.error = e.message; }
    })();
    return cImp;
  }

  /* ---------------- rute /api/pg/* ---------------- */
  async function route(req, res, p, m, user, url) {
    try {
      if (m === "GET" && p === "/api/pg/status") {
        const base = status(user);
        if (!user.perms.admin) return send(res, 200, base);
        return send(res, 200, { ...base, googleSetup: googleSetup(), googleEmail: getS("google_email"), google2: googleSetup() && slotOn("2"), googleEmail2: getS("google2_email"), invoiceSyncAt: getS("invmail_at"), aiModel: AI_KEY ? ((await pickModels()).main || "nepoznat – proveri ključ") : "", redirectUri: PUBLIC_URL + "/oauth/google" });
      }
      if (user.perms.driver) return fail(res, 403, "permission_denied", "Vozač nema pristup");
      if (p.startsWith("/api/pg/google/")) {
        if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
        if (m === "GET" && p === "/api/pg/google/connect") {
          if (!googleSetup()) return fail(res, 503, "not_configured", "GOOGLE_CLIENT_ID i GOOGLE_CLIENT_SECRET nisu podešeni u .env.pg");
          if (!PUBLIC_URL) return fail(res, 503, "not_configured", "PUBLIC_URL nije podešen u .env.pg");
          const st = crypto.randomBytes(24).toString("hex");
          for (const [k, v] of states) if (v.exp < Date.now()) states.delete(k);
          const slot = url.searchParams.get("slot") === "2" ? "2" : "";
          if (slot && !googleOn()) return fail(res, 400, "invalid_argument", "Prvo poveži glavni Google nalog");
          states.set(st, { who: user.email, slot, exp: Date.now() + 10 * 60000 });
          const q = new URLSearchParams({ client_id: G_ID, redirect_uri: PUBLIC_URL + "/oauth/google", response_type: "code", scope: slot ? G_SCOPES_READ : G_SCOPES, access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: st });
          res.writeHead(302, { Location: "https://accounts.google.com/o/oauth2/v2/auth?" + q }); return res.end();
        }
        if (m === "POST" && p === "/api/pg/google/disconnect") {
          const b = await readBody(req, 1000); const slot = b.slot === "2" ? "2" : "";
          setS(K(slot, "refresh"), ""); setS(K(slot, "email"), ""); toks[slot] = null; return send(res, 200, { ok: true });
        }
        if (m === "POST" && p === "/api/pg/google/token") { // rezerva: refresh token iz OAuth Playground-a
          const b = await readBody(req, 10000);
          const rt = String(b.refresh_token || "").trim();
          if (!googleSetup() || rt.length < 20) return fail(res, 400, "invalid_argument", "Nedostaje refresh token ili GOOGLE_CLIENT_ID/SECRET");
          const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: G_ID, client_secret: G_SECRET, refresh_token: rt, grant_type: "refresh_token" }) });
          const j = await r.json().catch(() => ({}));
          if (!j.access_token) return fail(res, 400, "invalid_argument", "Google ne prihvata token: " + (j.error_description || j.error || r.status));
          return send(res, 200, { ok: true, email: await saveGoogle(rt, j.access_token) });
        }
        return fail(res, 404, "not_found", "Nepoznata ruta");
      }
      if (m === "POST" && p === "/api/pg/ai") {
        if (!can(user, "r")) return fail(res, 403, "permission_denied", "Nemaš pristup");
        const b = await readBody(req, 30 * 1024 * 1024);
        try { return send(res, 200, await ai(user, b)); }
        catch (e) { console.error("AI greška:", e.code || "", e.message); throw e; }
      }
      if (m === "GET" && p === "/api/pg/mcp/tools") return send(res, 200, listTools());
      if (m === "POST" && p === "/api/pg/report") {
        if (!can(user, "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const b = await readBody(req, 1000);
        return send(res, 200, await report(String(b.month || ljDate().slice(0, 7)), user.email));
      }
      if (m === "POST" && p === "/api/pg/contacts-import") {
        if (!can(user, "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const b = await readBody(req, 1000);
        return send(res, 200, await contactsImport({ months: +b.months || 12, both: b.both !== false }, user.email));
      }
      if (m === "POST" && p === "/api/pg/minimax/paysync") {
        if (!can(user, "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        try { return send(res, 200, await paySync(user.email)); } catch (e) { return fail(res, 502, "tool_error", e.message); }
      }
      if (m === "GET" && p === "/api/pg/odr-import") return send(res, 200, { odrzavanje: odrImport().res, austrija: atImport() });
      if (m === "GET" && p === "/api/pg/minimax/test") {
        if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
        if (!mxd.configured) return send(res, 200, { ok: false, error: "MX_CLIENT_ID / MX_CLIENT_SECRET / MX_USERNAME / MX_PASSWORD nisu upisani u .env.pg" });
        mxd.reset(); return send(res, 200, await mxd.test());
      }
      if (m === "GET" && p === "/api/pg/contacts-import") return send(res, 200, cImp);
      if (m === "POST" && p === "/api/pg/invoice-sync") {
        if (!can(user, "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        return send(res, 200, await invoiceSync(user.email));
      }
      if (m === "POST" && p === "/api/pg/mcp/call") {
        const b = await readBody(req, 40 * 1024 * 1024);
        const server = String(b.server || ""), tool = String(b.tool || ""), args = b.args || {};
        let out, write;
        if (server === "AnythingMCP") {
          write = tool === "anythingmcp_run_write_tool";
          if (!write && tool !== "anythingmcp_run_read_tool") return fail(res, 404, "tool_error", "unknown tool: " + tool);
          if (!can(user, write ? "w" : "r")) return fail(res, 403, "permission_denied", "Nemaš pravo");
          out = await minimax(args, write);
        } else {
          const s = SERVERS[server];
          if (!s || !Object.prototype.hasOwnProperty.call(s.tools, tool)) return fail(res, 404, "tool_error", "unknown tool: " + server + "/" + tool);
          write = s.write.includes(tool);
          if (!can(user, write ? "w" : "r")) return fail(res, 403, "permission_denied", "Nemaš pravo");
          out = await s.tools[tool](args);
        }
        if (write) db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(new Date().toISOString(), user.email, "mcp", server + "/" + (args.tool || tool));
        return send(res, 200, out);
      }
      return fail(res, 404, "not_found", "Nepoznata ruta");
    } catch (e) {
      if (e instanceof ToolErr) return fail(res, e.status, e.code, e.message);
      if (e && e.code === "invalid_argument") return fail(res, 400, "invalid_argument", e.message);
      console.error(e); return fail(res, 500, "internal", "Greška na serveru");
    }
  }

  return { route, status, oauthCallback, publicRoute };
}

module.exports = { create };
