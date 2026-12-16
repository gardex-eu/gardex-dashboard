// Gardex kontrolni centar – server. Bez spoljnih paketa (samo Node 22).
"use strict";
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { Store, StoreError } = require("./store");
const { Auth } = require("./auth");
const { McpClient } = require("./mcp-client");
const { createAgentMcp } = require("./agent-mcp");
const agentAi = require("./agent-ai");
const claude = require("./claude-direct");
const { createWoo } = require("./woo");
const { createMinimax } = require("./minimax");
const { createGmail } = require("./gmail");
const { createWhatsApp } = require("./whatsapp");
const { createPonude } = require("./ponuda");
const { createOcene } = require("./ocene");
const APPCFG = require("./app-config");

const PORT = parseInt(process.env.PORT || "8080", 10);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const PUBLIC = path.join(__dirname, "..", "public");       // zajedničko: prijava, administracija
const APP_PUBLIC = APPCFG.publicDir;                         // stranica ove aplikacije (index.html, shim.js)
const AGENT_SECRET = process.env.AGENT_MCP_SECRET || "";
const SECURE_COOKIE = process.env.COOKIE_SECURE !== "0";
// Alati koje sme da pozove dugme "Objavi odmah" (ništa drugo iz pregledača)
const MCP_TOOLS = (process.env.MCP_ALLOWED_TOOLS || "facebook_pages_create_photo_post,instagram_create_media_container,instagram_get_container_status,instagram_publish_media,instagram_get_media").split(",").map(s => s.trim()).filter(Boolean);

const store = new Store(path.join(DATA_DIR, APPCFG.dbFile), APPCFG.roles);
const auth = new Auth(store);
const mcp = new McpClient({ url: process.env.AMCP_URL, apiKey: process.env.AMCP_API_KEY,
  authHeader: process.env.AMCP_AUTH_HEADER || "X-API-Key", authPrefix: process.env.AMCP_AUTH_PREFIX !== undefined ? (process.env.AMCP_AUTH_PREFIX.trim() ? process.env.AMCP_AUTH_PREFIX.trim() + " " : "") : "" });
const agentMcp = createAgentMcp(store);
const GX = APPCFG.name === "gardex";
const PUBURL = (process.env.PUBLIC_URL || (process.env.DASHBOARD_DOMAIN ? "https://" + process.env.DASHBOARD_DOMAIN : "")).replace(/\/$/, "");
let rp = null; // REFRIGERANT PRO (pravi se kad postoji gmail, dole)
const pg = APPCFG.name === "planetglobal" ? require("./pg").create({ store, auth, Auth, readBody, send, fail, storeErr: (...a) => storeErr(...a) }) : null;

if (!AGENT_SECRET || AGENT_SECRET.length < 24) console.warn("UPOZORENJE: AGENT_MCP_SECRET nije podešen (min 24 znaka) – MCP za agente je isključen.");

/* ---------- pomoćne ---------- */
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".mp4": "video/mp4", ".ico": "image/x-icon", ".json": "application/json" };
const SEC_HEADERS = { "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin", "Strict-Transport-Security": "max-age=31536000" };

function send(res, status, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body);
  const data = isBuf || typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { ...SEC_HEADERS, "Content-Type": isBuf || typeof body === "string" ? (headers["Content-Type"] || "text/plain; charset=utf-8") : "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers });
  res.end(data);
}
function fail(res, status, code, message) { send(res, status, { error: code, message }); }
function cookies(req) {
  const out = {}; for (const p of String(req.headers.cookie || "").split(";")) { const i = p.indexOf("="); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }
  return out;
}
function clientIp(req) { return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim(); }
function readBody(req, max = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", c => { size += c.length; if (size > max) { reject(new StoreError("invalid_argument", "Zahtev je prevelik")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { const t = Buffer.concat(chunks).toString("utf8"); if (!t) return resolve({}); try { resolve(JSON.parse(t)); } catch (_) { reject(new StoreError("invalid_argument", "Neispravan JSON")); } });
    req.on("error", reject);
  });
}
function serveFile(res, file, extraHeaders = {}) {
  fs.readFile(file, (err, buf) => {
    if (err) return fail(res, 404, "not_found", "Nema fajla");
    send(res, 200, buf, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache", ...extraHeaders });
  });
}
// prijava i administracija sa nazivom ove aplikacije
function serveBranded(res, file, user) {
  fs.readFile(file, "utf8", (err, html) => {
    if (err) return fail(res, 404, "not_found", "Nema fajla");
    if (APPCFG.name !== "gardex") {
      html = html.split("Gardex kontrolni centar").join(APPCFG.title).split("RENE GROUP d.o.o.").join(APPCFG.sub)
        .split('class="logo">G<').join('class="logo">' + APPCFG.letter + '<').split("· Gardex<").join("· " + APPCFG.short + "<")
        .split("Nazad na kontrolni centar").join("Nazad na dashboard");
      if (APPCFG.cols) html = html.replace("<script>", "<script>window.GX_COLS=" + JSON.stringify(APPCFG.cols).replace(/</g, "\\u003c") + ";</script>\n<script>");
    }
    send(res, 200, html, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
  });
}
function dec(mm) { try { return mm.map(x => decodeURIComponent(x)); } catch (_) { return null; } }
const STATIC_RE = /^\/[A-Za-z0-9_\-]+\.(js|css|svg|png|jpg|ico|json)$/;
function storeErr(res, e) {
  const map = { invalid_argument: 400, not_found: 404, conflict: 409, permission_denied: 403 };
  if (e instanceof StoreError) return fail(res, map[e.code] || 400, e.code, e.message);
  console.error(e); fail(res, 500, "internal", "Greška na serveru");
}

/* ---------- uživo: SSE ---------- */
const listeners = new Set();
store.on("change", col => { for (const l of listeners) l(col); });

/* ---------- sličice sa Drive-a (keš na disku) ---------- */
const THUMBS = path.join(DATA_DIR, "thumbs");
fs.mkdirSync(THUMBS, { recursive: true });
async function thumb(res, id) {
  const f = path.join(THUMBS, id + ".jpg");
  if (fs.existsSync(f)) return serveFile(res, f, { "Cache-Control": "private, max-age=604800" });
  try {
    const r = await fetch(`https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w400`, { redirect: "follow" });
    const ct = r.headers.get("content-type") || "";
    if (!r.ok || !ct.startsWith("image/")) return fail(res, 404, "not_found", "Nema sličice");
    const buf = Buffer.from(await r.arrayBuffer());
    fs.writeFileSync(f, buf);
    send(res, 200, buf, { "Content-Type": ct, "Cache-Control": "private, max-age=604800" });
  } catch (_) { fail(res, 502, "unavailable", "Drive nije dostupan"); }
}

/* ---------- rute ---------- */
async function route(req, res) {
  const url = new URL(req.url, "http://x");
  const p = url.pathname; const m = req.method;

  if (p === "/healthz") return send(res, 200, { ok: true });

  // MCP za agente: /agent-mcp/<tajna>
  if (p.startsWith("/agent-mcp/")) {
    const given = p.slice("/agent-mcp/".length);
    const ok = AGENT_SECRET.length >= 24 && given.length === AGENT_SECRET.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(AGENT_SECRET));
    if (!ok) return fail(res, 404, "not_found", "Not found");
    if (m === "GET") return send(res, 405, "", { Allow: "POST" });
    if (m === "DELETE") return send(res, 200, "");
    if (m !== "POST") return send(res, 405, "", { Allow: "POST" });
    let body; try { body = await readBody(req); } catch (e) { return send(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }); }
    const out = await agentMcp(body);
    if (!out) return send(res, 202, "");
    return send(res, 200, out);
  }

  // javni link za PDF računa/predračuna (kupac ga dobija mejlom); token je nasumičan
  if (m === "GET" && /^\/d\/[A-Za-z0-9_-]{20,40}$/.test(p)) {
    const d = store.get("pdfs", p.slice(3));
    if (!d || !d.data.data) return fail(res, 404, "not_found", "Dokument ne postoji");
    const buf = Buffer.from(d.data.data, "base64");
    res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${String(d.data.name || "dokument.pdf").replace(/[^\w.-]/g, "_")}"`, "Content-Length": buf.length, "Cache-Control": "private, max-age=3600", "X-Robots-Tag": "noindex" });
    return res.end(buf);
  }

  const sid = cookies(req).gsid;
  const user = auth.session(sid);

  // stranice
  if (m === "GET" && (p === "/login" || p === "/login.html")) return serveBranded(res, path.join(PUBLIC, "login.html"));
  if (m === "GET" && (p === "/privacy" || p === "/privacy.html")) return serveBranded(res, path.join(PUBLIC, "privacy.html"));
  // slike za upload na sajt (WordPress ih preuzima odavde)
  if (m === "GET" && /^\/wp-media-queue\/[A-Za-z0-9_\-]+\.(jpe?g|png|webp|mp4)$/i.test(p)) return serveFile(res, path.join(PUBLIC, p.slice(1)));
  if (m === "GET" && STATIC_RE.test(p)) {
    const own = path.join(APP_PUBLIC, p.slice(1));
    return serveFile(res, fs.existsSync(own) ? own : path.join(PUBLIC, p.slice(1)));
  }
  // WhatsApp webhook (Meta) – provera i poruke; potpis X-Hub-Signature-256
  if (p === "/wa/webhook" && m === "GET") {
    const q = url.searchParams;
    if (q.get("hub.mode") === "subscribe" && process.env.WA_VERIFY_TOKEN && q.get("hub.verify_token") === process.env.WA_VERIFY_TOKEN) { res.writeHead(200, { "Content-Type": "text/plain" }); return res.end(q.get("hub.challenge") || ""); }
    res.writeHead(403); return res.end();
  }
  if (p === "/wa/webhook" && m === "POST") {
    const chunks = []; let size = 0;
    for await (const c of req) { size += c.length; if (size > 2e6) { res.writeHead(413); return res.end(); } chunks.push(c); }
    const raw = Buffer.concat(chunks);
    const sigOk = wa.verifySig(raw, req.headers["x-hub-signature-256"]);
    try { store.write([{ op: "merge", path: "settings/sync", data: { wa: { lastRun: new Date().toISOString(), status: sigOk ? "ok" : "greska", poruka: sigOk ? "Webhook primljen (" + raw.length + " B)" : "Webhook odbijen: potpis se ne slaže – App Secret na serveru verovatno nije tačan (deploy/whatsapp-gardex.sh)." } } }], "whatsapp"); } catch (_) {}
    if (!sigOk) { res.writeHead(401); return res.end(); }
    res.writeHead(200); res.end("ok");
    try { wa.onWebhook(JSON.parse(raw.toString("utf8"))); } catch (e) { console.error("WA webhook:", e.message); }
    return;
  }
  // Google OAuth povratak (Gmail za slanje)
  if (m === "GET" && p === "/oauth/google") {
    let q;
    try { const em = await gmail.callback(url); q = "gmail=ok&e=" + encodeURIComponent(em); } catch (e) { q = "gmail=err&m=" + encodeURIComponent(e.message); }
    res.writeHead(302, { Location: "/?" + q + "#podesavanja" }); return res.end();
  }
  if (m === "GET" && p === "/api/google/connect") {
    if (!user) { res.writeHead(302, { Location: "/login" }); return res.end(); }
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    if (!gmail.configured()) return fail(res, 503, "not_configured", "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET nisu upisani u .env (pokreni deploy/google-gardex.sh)");
    res.writeHead(302, { Location: gmail.startUrl(user.email) }); return res.end();
  }
  // povratak sa Meta-hosted Embedded Signup strane (?code=…&waba_id=…&phone_number_id=…)
  if (m === "GET" && p === "/wa/callback") {
    if (!user) { res.writeHead(302, { Location: "/login" }); return res.end(); }
    const q = url.searchParams; let msg;
    if (!q.get("code")) msg = "wa=err&m=" + encodeURIComponent(q.get("error_description") || q.get("error") || "Meta nije vratila kod");
    else {
      const ru = (process.env.PUBLIC_URL || "https://" + process.env.DASHBOARD_DOMAIN).replace(/\/$/, "") + "/wa/callback";
      try { const r = await wa.finishSignup({ code: q.get("code"), wabaId: q.get("waba_id") || q.get("wabaId"), phoneId: q.get("phone_number_id") || q.get("phoneNumberId"), redirectUri: ru }); msg = "wa=ok&n=" + encodeURIComponent((r.name || "") + " " + (r.number || "")); }
      catch (e) {
        try { const r = await wa.finishSignup({ code: q.get("code"), wabaId: q.get("waba_id"), phoneId: q.get("phone_number_id") }); msg = "wa=ok&n=" + encodeURIComponent((r.name || "") + " " + (r.number || "")); }
        catch (e2) { msg = "wa=err&m=" + encodeURIComponent(e.message); }
      }
    }
    res.writeHead(302, { Location: "/?" + msg + "#podesavanja" }); return res.end();
  }
  if (m === "GET" && p === "/wa-connect") {
    if (!user) { res.writeHead(302, { Location: "/login" }); return res.end(); }
    if (!user.perms.admin) { res.writeHead(302, { Location: "/" }); return res.end(); }
    return serveFile(res, path.join(PUBLIC, "wa-connect.html"));
  }
  if (m === "GET" && (p === "/" || p === "/index.html")) {
    if (!user) { res.writeHead(302, { Location: "/login" }); return res.end(); }
    return serveFile(res, path.join(APP_PUBLIC, "index.html"));
  }
  if (m === "GET" && (p === "/admin" || p === "/admin.html")) {
    if (!user) { res.writeHead(302, { Location: "/login" }); return res.end(); }
    if (!user.perms.admin) { res.writeHead(302, { Location: "/" }); return res.end(); }
    return serveBranded(res, path.join(PUBLIC, "admin.html"));
  }
  // Google prijava (povratak sa accounts.google.com) – bez kolačića, proverava se jednokratni "state"
  if (pg && m === "GET" && p === "/oauth/google") return pg.oauthCallback(req, res, url);
  // link za prevoznika (bez prijave): /t/<token> i /api/t/<token>
  if (pg && (p.startsWith("/t/") || p.startsWith("/api/t/"))) return pg.publicRoute(req, res, p, m, url);
  if (m === "GET" && p.startsWith("/thumbs/")) {
    if (!user) return fail(res, 401, "unauthenticated", "Prijavi se");
    const id = p.slice(8).replace(/\.jpg$/, "");
    if (!/^[A-Za-z0-9_\-]{10,120}$/.test(id)) return fail(res, 404, "not_found", "Nema");
    return thumb(res, id);
  }

  if (!p.startsWith("/api/")) return fail(res, 404, "not_found", "Nema stranice");

  // zaštita od CSRF: izmene samo sa našim zaglavljem
  if (m !== "GET" && req.headers["x-gardex"] !== "1") return fail(res, 403, "forbidden", "Nedostaje zaglavlje");

  if (p === "/api/login" && m === "POST") {
    const b = await readBody(req, 10000);
    const r = auth.login(b.email, b.password, clientIp(req));
    if (r.error) return fail(res, 401, "unauthenticated", r.error);
    return send(res, 200, { ok: true }, { "Set-Cookie": `gsid=${r.token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${r.maxAge}${SECURE_COOKIE ? "; Secure" : ""}` });
  }
  if (p === "/api/logout" && m === "POST") {
    if (sid) auth.logout(sid);
    return send(res, 200, { ok: true }, { "Set-Cookie": `gsid=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${SECURE_COOKIE ? "; Secure" : ""}` });
  }

  if (!user) return fail(res, 401, "unauthenticated", "Prijavi se");

  if (p === "/api/me" && m === "GET") {
    if (pg) return send(res, 200, { ...user, app: APPCFG.name, driver: !!user.perms.driver, ...pg.status(user) });
    if (rp) return send(res, 200, { ...user, app: APPCFG.name, ...rp.status() });
    return send(res, 200, { ...user, mcp: mcp.configured, whatsapp: wa.connected(), woo: woo.configured(), minimaxApi: mxd.configured, ai: agentAi.enabled() || claude.configured(), aiAuto: agentAi.configured(), aiDirect: claude.configured() });
  }
  if (p === "/api/me/password" && m === "POST") {
    const b = await readBody(req, 10000);
    const full = store.db.prepare("SELECT pass FROM users WHERE id=?").get(user.id);
    if (!require("./auth").checkPassword(b.old, full.pass)) return fail(res, 400, "invalid_argument", "Stara lozinka nije tačna");
    try { auth.setPassword(user.id, String(b.new || "")); } catch (e) { return fail(res, 400, "invalid_argument", e.message); }
    return send(res, 200, { ok: true, relogin: true });
  }

  // podaci
  let mm;
  if (m === "GET" && (mm = p.match(/^\/api\/col\/([^/]+)$/)) && (mm = dec(mm))) {
    if (!Auth.canDoc(user, mm[1], undefined, "r")) return fail(res, 403, "permission_denied", "Nemaš pristup: " + mm[1]);
    try {
      if (Auth.ownOnly(user, mm[1])) { const d = store.get(mm[1], String(user.id)); return send(res, 200, { docs: d ? [d] : [], total: d ? 1 : 0, nextOffset: null }); }
      return send(res, 200, store.list(mm[1], { orderBy: url.searchParams.get("orderBy"), dir: url.searchParams.get("dir"), limit: url.searchParams.get("limit") || 1000 }));
    }
    catch (e) { return storeErr(res, e); }
  }
  if (m === "GET" && (mm = p.match(/^\/api\/doc\/([^/]+)\/([^/]+)$/)) && (mm = dec(mm))) {
    if (!Auth.canDoc(user, mm[1], mm[2], "r")) return fail(res, 403, "permission_denied", "Nemaš pristup: " + mm[1]);
    try { const d = store.get(mm[1], mm[2]); return send(res, 200, d ? { exists: true, ...d } : { exists: false, id: mm[2] }); }
    catch (e) { return storeErr(res, e); }
  }
  if (m === "POST" && p === "/api/write") {
    try {
      const b = await readBody(req);
      const r = store.write(b.ops, user.email, (col, id) => Auth.canDoc(user, col, id, "w"));
      return send(res, 200, { ok: true, results: r });
    } catch (e) { return storeErr(res, e); }
  }
  if (m === "GET" && p === "/api/events") {
    res.writeHead(200, { ...SEC_HEADERS, "Content-Type": "text/event-stream", "Cache-Control": "no-store", "Connection": "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    const l = col => { if (Auth.canDoc(user, col, undefined, "r")) res.write(`event: change\ndata: ${JSON.stringify({ col })}\n\n`); };
    listeners.add(l);
    const hb = setInterval(() => res.write(": ping\n\n"), 25000);
    const check = setInterval(() => { if (!auth.session(sid)) { res.write("event: logout\ndata: {}\n\n"); res.end(); } }, 60000);
    req.on("close", () => { listeners.delete(l); clearInterval(hb); clearInterval(check); });
    return;
  }
  if (pg && p.startsWith("/api/pg/")) return pg.route(req, res, p, m, user, url);
  if (rp && p.startsWith("/api/rp/")) return rp.route(req, res, p, m, user, url);
  if (rp && !p.startsWith("/api/admin/") && !p.startsWith("/api/google/")) return fail(res, 404, "not_found", "Nepoznata ruta");
  if (p === "/api/woo/sync" && m === "POST") {
    if (!Auth.canDoc(user, "orders", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    return send(res, 200, await woo.sync(user.email));
  }
  if (p === "/api/wa/status" && m === "GET") return send(res, 200, wa.status());
  if (p === "/api/wa/send" && m === "POST") {
    if (!Auth.canDoc(user, "msgs", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { return storeErr(res, e); }
    const to = String(b.to || "").replace(/\D/g, ""), text = String(b.text || "").trim();
    if (!to || !text) return fail(res, 400, "invalid_argument", "Broj i tekst su obavezni");
    try {
      const id = await wa.sendText(to, text);
      store.write([{ op: "add", path: "msgs", data: { at: new Date().toISOString(), platforma: "whatsapp", kupac: "+" + to, kontakt: "WhatsApp +" + to, waId: to, poruka: "", odgovor: text, status: "poslato", poslatoAt: new Date().toISOString(), waMsgId: id, izvor: "dashboard" } }], user.email);
      return send(res, 200, { ok: true, id });
    } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  // WhatsApp (EN) stranica: provera veze, šabloni, odgovor na poruku kupca (odmah), slanje šablona
  if (p === "/api/wa/check" && m === "GET") return send(res, 200, await wa.check());
  if (p === "/api/wa/templates" && m === "GET") { try { return send(res, 200, { ok: true, templates: await wa.templates() }); } catch (e) { return send(res, 200, { ok: false, message: e.message }); } }
  if (p === "/api/wa/reply" && m === "POST") {
    if (!Auth.canDoc(user, "msgs", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { return storeErr(res, e); }
    const doc = store.get("msgs", String(b.id || "")), text = String(b.text || "").trim();
    if (!doc || doc.data.platforma !== "whatsapp" || !doc.data.waId) return fail(res, 400, "invalid_argument", "Not a WhatsApp message");
    if (!text) return fail(res, 400, "invalid_argument", "The reply is empty");
    try {
      const id = await wa.sendText(doc.data.waId, text);
      store.write([{ op: "merge", path: "msgs/" + doc.id, data: { status: "poslato", odgovor: text, poslatoAt: new Date().toISOString(), waMsgId: id, greska: "", izvor: "dashboard" } }], user.email);
      return send(res, 200, { ok: true, id });
    } catch (e) {
      store.write([{ op: "merge", path: "msgs/" + doc.id, data: { status: "greska", greska: e.message, odgovor: text } }], user.email);
      return send(res, 200, { ok: false, message: e.message });
    }
  }
  if (p === "/api/wa/template-send" && m === "POST") {
    if (!Auth.canDoc(user, "msgs", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { return storeErr(res, e); }
    const to = String(b.to || "").replace(/\D/g, ""); if (!to || !b.name) return fail(res, 400, "invalid_argument", "Number and template are required");
    try {
      const id = await wa.sendTemplate(to, String(b.name), String(b.language || "en"), Array.isArray(b.params) ? b.params : []);
      store.write([{ op: "add", path: "msgs", data: { at: new Date().toISOString(), platforma: "whatsapp", kupac: "+" + to, kontakt: "WhatsApp +" + to, waId: to, poruka: "", odgovor: "[template " + b.name + "] " + (Array.isArray(b.params) ? b.params.join(" · ") : ""), status: "poslato", poslatoAt: new Date().toISOString(), waMsgId: id, izvor: "dashboard" } }], user.email);
      return send(res, 200, { ok: true, id });
    } catch (e) { console.error("[wa] template-send", to, b.name, e.message); return send(res, 200, { ok: false, message: e.message }); }
  }
  if (p === "/api/wa/signup" && m === "POST") {
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    let b; try { b = await readBody(req, 64 * 1024); } catch (e) { return storeErr(res, e); }
    try { return send(res, 200, { ok: true, ...(await wa.finishSignup(b || {})) }); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  if (p === "/api/google/status" && m === "GET") return send(res, 200, { configured: gmail.configured(), connected: gmail.connected(), email: gmail.email() });
  if (p === "/api/google/disconnect" && m === "POST") {
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    gmail.disconnect(); return send(res, 200, { ok: true });
  }
  if (m === "POST" && p.startsWith("/api/woo/resend/")) {
    if (!Auth.canDoc(user, "orders", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    try { return send(res, 200, await woo.resend(decodeURIComponent(p.slice("/api/woo/resend/".length)), user.email)); } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  if (m === "POST" && p.startsWith("/api/woo/docs/")) {
    if (!Auth.canDoc(user, "orders", "x", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    if (!mxd.configured) return fail(res, 503, "not_configured", "Minimax API nije podešen na serveru.");
    return send(res, 200, (await woo.autoDocs(decodeURIComponent(p.slice("/api/woo/docs/".length)), user.email)) || { ok: false, error: "Za ovu porudžbinu se dokument ne pravi automatski." });
  }
  // ponude (Gardex): km od Ljubljane, pregled PDF-a, slanje kupcu (posle klika „Odobri i pošalji”), predračun kad prihvati
  if (!pg && p === "/api/ponude/km" && m === "POST") {
    let b; try { b = await readBody(req, 10000); } catch (e) { return storeErr(res, e); }
    try { return send(res, 200, { ok: true, ...(await ponude.km(b.mesto, b.drzava, b.adresa)) }); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  if (!pg && (mm = p.match(/^\/api\/ponude\/([A-Za-z0-9_-]{1,80})\/(pdf|posalji|predracun)$/))) {
    const [, pid, act] = mm;
    if (act === "pdf" && m === "GET") {
      if (!Auth.canDoc(user, "ponude", pid, "r")) return fail(res, 403, "permission_denied", "Nemaš pristup");
      try { const buf = ponude.preview(pid); res.writeHead(200, { ...SEC_HEADERS, "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="Ponuda-${pid}.pdf"`, "Content-Length": buf.length, "Cache-Control": "no-store" }); return res.end(buf); }
      catch (e) { return fail(res, e.status || 400, "invalid_argument", e.message); }
    }
    if (m !== "POST") return fail(res, 405, "invalid_argument", "Samo POST");
    if (!Auth.canDoc(user, "ponude", pid, "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    let b; try { b = await readBody(req, 10000); } catch (e) { return storeErr(res, e); }
    try { return send(res, 200, act === "posalji" ? await ponude.send(pid, b || {}, user.email) : await ponude.predracun(pid, user.email)); }
    catch (e) {
      try { store.write([{ op: "merge", path: "ponude/" + pid, data: { greska: e.message, izmenjeno: new Date().toISOString() } }], user.email); } catch (_) {}
      return send(res, 200, { ok: false, message: e.message });
    }
  }
  // ocene (Gardex): odobri / odbij / spam ocenu sa sajta, osveži sajt + Google
  if (!pg && p === "/api/ocene/sync" && m === "POST") {
    if (!Auth.canDoc(user, "ocene", "x", "r")) return fail(res, 403, "permission_denied", "Nemaš pristup");
    try { return send(res, 200, { ok: true, ...(await ocene.sync()) }); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  if (!pg && (mm = p.match(/^\/api\/ocene\/([A-Za-z0-9_-]{1,80})\/(odobri|odbij|spam|vrati|procitano)$/)) && m === "POST") {
    if (!Auth.canDoc(user, "ocene", mm[1], "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    try { return send(res, 200, await ocene.act(mm[1], mm[2], user.email)); } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  if (p === "/api/minimax/test" && m === "GET") {
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    if (!mxd.configured) return send(res, 200, { ok: false, error: "MX_* nisu upisani u .env" });
    mxd.reset(); return send(res, 200, await mxd.test());
  }
  if (p === "/api/woo/test" && m === "GET") {
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    return send(res, 200, await woo.test());
  }
  if (m === "POST" && p === "/api/ai/direct") {
    if (!claude.configured()) return fail(res, 503, "not_configured", "Claude API ključ nije upisan na serveru.");
    let b; try { b = await readBody(req, 4 * 1024 * 1024); } catch (e) { return storeErr(res, e); }
    try { return send(res, 200, await claude.ask(user, b)); }
    catch (e) { res.writeHead(e.status || 502, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ error: e.code || "upstream_error", message: e.message, text: e.text || "" })); }
  }
  if (m === "POST" && p === "/api/ai/request") {
    if (!agentAi.enabled()) return fail(res, 503, "not_configured", "AI asistent je isključen na serveru.");
    let b; try { b = await readBody(req, 1024 * 1024); } catch (e) { return storeErr(res, e); }
    const format = b.format === "json" ? "json" : "text";
    const input = typeof b.input === "string" ? b.input : Array.isArray(b.input) ? b.input.filter(x => x && typeof x.content === "string" && (x.role === "user" || x.role === "assistant")).map(x => ({ role: x.role, content: x.content })) : null;
    if (!input || (typeof input === "string" ? !input.trim() : !input.length)) return fail(res, 400, "invalid_argument", "Prazan zahtev");
    try {
      const r = store.write([{ op: "add", path: "ai", data: { format, input, kartica: String(b.kartica || "").slice(0, 40), status: "ceka", createdAt: new Date().toISOString(), korisnik: user.email } }], user.email, () => true);
      const id = r[0].id;
      agentAi.fire(store, id);
      return send(res, 200, { ok: true, id, manual: !agentAi.configured() });
    } catch (e) { return storeErr(res, e); }
  }
  // Messenger: odgovor kupcu se šalje odmah iz dashboarda (Page token naše stranice, server-to-server, preko Gardex MCP)
  if (m === "GET" && p === "/api/meta/page") {
    try {
      const r = await mcp.callTool("facebook_pages_get_page", {});
      const t = (r?.content || []).filter(c => c.type === "text").map(c => c.text).join("");
      let j = {}; try { j = JSON.parse(t); } catch (_) {}
      return send(res, 200, { ok: !r?.isError, id: j.id || "", name: j.name || "", link: j.link || "" });
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }
  // povuci nove Messenger poruke odmah (inače ih inbox agent donosi jednom na sat)
  if (m === "POST" && p === "/api/meta/sync") {
    if (!Auth.can(user.perms, "msgs", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo");
    const PAGE = "1475814415611506";
    const tj = r => { if (r?.isError) throw new Error((r.content || []).map(c => c.text).join(" ").slice(0, 300)); const t = (r?.content || []).filter(c => c.type === "text").map(c => c.text).join(""); try { return JSON.parse(t); } catch (_) { return {}; } };
    try {
      const conv = tj(await mcp.callTool("facebook_pages_list_conversations", { limit: 15 })).data || [];
      let added = 0, updated = 0;
      for (const c of conv) {
        if (Date.now() - Date.parse(c.updated_time) > 24 * 36e5) continue;
        const who = (c.participants?.data || []).find(x => x.id !== PAGE); if (!who) continue;
        const msgs = tj(await mcp.callTool("facebook_pages_list_messages", { conversation_id: c.id, limit: 10 })).data || [];
        const firstPage = msgs.findIndex(x => x.from?.id === PAGE);
        const fromCust = (firstPage === -1 ? msgs : msgs.slice(0, firstPage)).filter(x => x.from?.id === who.id);
        if (!fromCust.length) continue; // poslednja reč je naša
        const at = fromCust[0].created_time.replace("+0000", "Z"), text = fromCust.map(x => x.message || "").reverse().filter(Boolean).join("\n");
        const id = "fb_" + who.id, cur = store.get("msgs", id);
        if (cur && cur.data.at >= at && ["novo", "greska", "odobreno"].includes(cur.data.status)) continue;
        if (cur && cur.data.at >= at) continue;
        store.write([{ op: cur ? "merge" : "set", path: "msgs/" + id, data: { at, extId: c.id, kupac: who.name || "", kontakt: "Messenger", platforma: "messenger", poruka: text, recipientId: who.id, leadId: id, status: "novo", greska: "", izvor: "dashboard", ...(cur ? { predlog: "", odgovor: "" } : {}) } }], user.email);
        cur ? updated++ : added++;
      }
      return send(res, 200, { ok: true, added, updated });
    } catch (e) { return send(res, 200, { ok: false, message: e.message }); }
  }
  if (m === "POST" && p === "/api/meta/send") {
    const b = await readBody(req, 20000);
    if (!Auth.can(user.perms, "msgs", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo slanja odgovora");
    const doc = store.get("msgs", String(b.id || ""));
    if (!doc) return fail(res, 404, "not_found", "Poruka ne postoji");
    const msg = doc.data, text = String(b.text || "").trim().slice(0, 2000);
    if (msg.platforma !== "messenger" || !msg.recipientId) return fail(res, 400, "invalid_argument", "Direktno slanje radi samo za Messenger poruke");
    if (!text) return fail(res, 400, "invalid_argument", "Odgovor je prazan");
    if (Date.now() - Date.parse(msg.at) > 24 * 36e5) return fail(res, 400, "invalid_argument", "Prošlo je 24 h od poruke kupca – Meta više ne dozvoljava odgovor iz aplikacije");
    let r, err = "";
    try {
      r = await mcp.callTool("facebook_pages_send_message", { recipient_id: msg.recipientId, text, messaging_type: "RESPONSE" });
      if (r?.isError) err = (r.content || []).filter(c => c.type === "text").map(c => c.text).join(" ");
    } catch (e) { err = e.message; }
    if (err) {
      let meta = err; try { const j = JSON.parse(err); meta = j.responseBody?.error?.message || j.error || err; } catch (_) {}
      store.write([{ op: "merge", path: "msgs/" + doc.id, data: { status: "greska", greska: "Meta: " + String(meta).slice(0, 300), odgovor: text } }], user.email);
      return fail(res, 502, "tool_error", String(meta).slice(0, 300));
    }
    const t = (r?.content || []).filter(c => c.type === "text").map(c => c.text).join(""); let j = {}; try { j = JSON.parse(t); } catch (_) {}
    store.write([{ op: "merge", path: "msgs/" + doc.id, data: { status: "poslato", odgovor: text, poslatoAt: new Date().toISOString(), greska: "", izvor: "dashboard", metaMsgId: j.message_id || "" } }], user.email);
    store.db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(new Date().toISOString(), user.email, "meta-send", "msgs/" + doc.id);
    return send(res, 200, { ok: true, message_id: j.message_id || "" });
  }
  if (m === "POST" && p === "/api/mcp/call") {
    const b = await readBody(req, 100000);
    if (!MCP_TOOLS.includes(b.tool)) return fail(res, 403, "permission_denied", "Alat nije dozvoljen iz dashboarda: " + b.tool);
    if (!Auth.can(user.perms, "posts", "w")) return fail(res, 403, "permission_denied", "Nemaš pravo objavljivanja");
    try {
      const r = await mcp.callTool(b.tool, b.args || {});
      if (r && r.isError) {
        const t = (r.content || []).filter(c => c.type === "text").map(c => c.text).join(" ").slice(0, 400);
        return fail(res, 502, "tool_error", t || "Alat je vratio grešku");
      }
      store.db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(new Date().toISOString(), user.email, "mcp", b.tool);
      return send(res, 200, r || {});
    } catch (e) { return fail(res, 502, "tool_error", e.message); }
  }

  // administracija (CEO)
  if (p.startsWith("/api/admin/")) {
    if (!user.perms.admin) return fail(res, 403, "permission_denied", "Samo administrator");
    try {
      if (m === "GET" && p === "/api/admin/users") return send(res, 200, { users: auth.users(), roles: auth.roles() });
      if (m === "POST" && p === "/api/admin/users") {
        const b = await readBody(req, 10000);
        return send(res, 200, { ok: true, password: auth.addUser(b.email, b.name, b.role) });
      }
      if (m === "PATCH" && (mm = p.match(/^\/api\/admin\/users\/(\d+)$/))) {
        const b = await readBody(req, 10000); auth.updateUser(Number(mm[1]), b); return send(res, 200, { ok: true });
      }
      if (m === "POST" && (mm = p.match(/^\/api\/admin\/users\/(\d+)\/password$/))) {
        return send(res, 200, { ok: true, password: auth.setPassword(Number(mm[1])) });
      }
      if (m === "PUT" && (mm = p.match(/^\/api\/admin\/roles\/([a-z0-9_\-]+)$/))) {
        const b = await readBody(req, 50000); auth.saveRole(mm[1], b.label, b.perms || {}); return send(res, 200, { ok: true });
      }
      if (m === "DELETE" && (mm = p.match(/^\/api\/admin\/roles\/([a-z0-9_\-]+)$/))) { auth.deleteRole(mm[1]); return send(res, 200, { ok: true }); }
      if (m === "GET" && p === "/api/admin/collections") return send(res, 200, { collections: store.collections() });
      if (m === "GET" && p === "/api/admin/audit") {
        const lim = Math.min(1000, parseInt(url.searchParams.get("limit"), 10) || 200);
        return send(res, 200, { audit: store.db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(lim) });
      }
      if (m === "GET" && p === "/api/admin/export") {
        const out = { exportedAt: new Date().toISOString(), collections: {} };
        for (const { col } of store.collections()) out.collections[col] = store.list(col, { limit: 5000 }).docs.map(d => ({ id: d.id, data: d.data }));
        return send(res, 200, JSON.stringify(out), { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="gardex-export-${new Date().toISOString().slice(0, 10)}.json"` });
      }
    } catch (e) { return fail(res, 400, "invalid_argument", e.message); }
  }

  return fail(res, 404, "not_found", "Nepoznata ruta");
}

const server = http.createServer((req, res) => {
  route(req, res).catch(e => { if (!res.headersSent) storeErr(res, e); else res.end(); });
});
server.listen(PORT, () => console.log(`${APPCFG.title} radi na portu ${PORT}`));

// dnevna rezervna kopija baze (data/backups, čuva 14 dana)
function backupDaily() { try { console.log("Backup:", store.backup(path.join(DATA_DIR, "backups"))); } catch (e) { console.error("Backup nije uspeo:", e.message); } agentAi.cleanup(store); }
setTimeout(backupDaily, 60 * 1000);
setInterval(backupDaily, 24 * 3600 * 1000);
// WooCommerce: porudžbine sa gardex.eu na svakih 5 minuta
const mxd = createMinimax(); // Minimax API (RENE GROUP) – MX_* u .env
const gmail = createGmail({ dataDir: DATA_DIR, publicUrl: (process.env.PUBLIC_URL || (process.env.DASHBOARD_DOMAIN ? "https://" + process.env.DASHBOARD_DOMAIN : "")).replace(/\/$/, "") });
const woo = createWoo(store, mxd, gmail);
const wa = createWhatsApp({ store, dataDir: DATA_DIR });
const ponude = createPonude({ store, gmail, mx: mxd, publicUrl: (process.env.PUBLIC_URL || (process.env.DASHBOARD_DOMAIN ? "https://" + process.env.DASHBOARD_DOMAIN : "")).replace(/\/$/, "") });
const ocene = createOcene({ store, gmail });
if (APPCFG.name === "refrigerantpro") { rp = require("./rp").create({ store, gmail, readBody, send, fail, publicUrl: PUBURL, dataDir: DATA_DIR }); rp.start(); }
if (GX) {
  const ocRun = () => ocene.sync().then(r => { if (r.sajt?.nove || r.google?.nove) console.log("Ocene:", JSON.stringify(r)); else if (r.sajt && !r.sajt.ok) console.error("Ocene:", r.sajt.error); }).catch(e => console.error("Ocene:", e.message));
  setTimeout(ocRun, 40 * 1000); setInterval(ocRun, 10 * 60 * 1000);
}
if (GX) setInterval(() => wa.flush().catch(e => console.error("WA:", e.message)), 15 * 1000);
if (GX && woo.configured()) {
  const wooRun = () => woo.sync().then(r => { if (r.nove?.length || r.nazadNaSajt?.length) console.log("Woo:", JSON.stringify(r)); else if (!r.ok) console.error("Woo:", r.error); }).catch(e => console.error("Woo:", e.message));
  setTimeout(wooRun, 20 * 1000); setInterval(wooRun, 5 * 60 * 1000);
}

for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => { server.close(); try { store.db.close(); } catch (_) {} process.exit(0); });
