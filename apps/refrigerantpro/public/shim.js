// REFRIGERANT PRO: zamena za window.claude (baza, korisnik, preuzimanje) – isti API kao PLANET GLOBAL shim.
// Baza (i ugnežđene putanje cmrq/<id>/items/<id>), korisnik, Claude (čitanje naloga), Gmail, Drive, Minimax, preuzimanje.
(function () {
  "use strict";
  const H = { "Content-Type": "application/json", "X-Gardex": "1" };

  function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
  async function api(method, url, body, signal) {
    let r;
    try { r = await fetch(url, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin", signal }); }
    catch (e) { if (e && e.name === "AbortError") throw err("cancelled", "Prekinuto"); throw err("unavailable", "Server nije dostupan – proveri internet vezu."); }
    if (r.status === 401 && !url.startsWith("/api/login")) { location.href = "/login"; throw err("unauthenticated", "Prijavi se ponovo"); }
    let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok) throw err(j.error || "error", j.message || ("HTTP " + r.status));
    return j;
  }

  /* ---------- baza ---------- */
  // Putanje kao na claude.ai: "kolekcija/id" ili ugnežđeno "cmrq/<uid>/items/<id>".
  // Na serveru je ugnežđena kolekcija jedno ime sa tačkama: "cmrq.<uid>.items".
  const subs = new Set();
  const enc = encodeURIComponent;
  function colName(segs) { return segs.join("."); }
  function docPath(path) {
    const s = String(path).split("/").filter(Boolean);
    if (s.length < 2 || s.length % 2) throw err("invalid_argument", "Neispravna putanja dokumenta: " + path);
    return { col: colName(s.slice(0, -1)), id: s[s.length - 1] };
  }
  function colPath(path) {
    const s = String(path).split("/").filter(Boolean);
    if (!s.length || !(s.length % 2)) throw err("invalid_argument", "Neispravna putanja kolekcije: " + path);
    return colName(s);
  }
  function docSnap(d) { return { id: d.id, exists: !!d.exists, data: () => (d.exists ? d.data : undefined), version: d.version, metadata: { fromCache: false } }; }
  function querySnap(list) {
    const docs = list.map(d => ({ id: d.id, exists: true, data: () => d.data, version: d.version }));
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false }, forEach: f => docs.forEach(f) };
  }
  function subscribe(col, fetcher, cb, onErr) {
    const s = { col, run: async () => { try { const v = await fetcher(); cb(v); } catch (e) { if (onErr) onErr(e); } } };
    subs.add(s); s.run();
    return () => subs.delete(s);
  }
  const write = ops => api("POST", "/api/write", { ops });

  function docRef(path) {
    const { col, id } = docPath(path);
    const p = col + "/" + id;
    const get = async () => docSnap(await api("GET", `/api/doc/${enc(col)}/${enc(id)}`));
    return {
      id, path,
      get,
      set: (data, opts) => write([{ op: opts && opts.merge ? "merge" : "set", path: p, data }]).then(() => undefined),
      update: data => write([{ op: "update", path: p, data }]).then(() => undefined),
      delete: () => write([{ op: "delete", path: p }]).then(() => undefined),
      onSnapshot: (cb, onErr) => subscribe(col, get, cb, onErr),
      collection: sub => query(col.split(".").join("/") + "/" + id + "/" + sub),
      // zakup (da dva otvorena prozora ne obrađuju isti zahtev vozača)
      acquire: async ({ holder, ttlMs } = {}) => {
        const d = await api("GET", `/api/doc/${enc(col)}/${enc(id)}`);
        if (!d.exists) return { acquired: false };
        const l = (d.data || {})._lease, now = Date.now();
        if (l && l.until > now && l.holder !== holder) return { acquired: false, holder: l.holder };
        try { await write([{ op: "update", path: p, data: { _lease: { holder: holder || "?", until: now + (ttlMs || 60000) } }, ifVersion: d.version }]); return { acquired: true }; }
        catch (e) { if (e.code === "conflict") return { acquired: false }; throw e; }
      },
    };
  }
  function query(path, order, lim) {
    const col = colPath(path);
    const fetcher = async () => {
      const q = new URLSearchParams();
      if (order) { q.set("orderBy", order.field); q.set("dir", order.dir || "asc"); }
      q.set("limit", String(lim || 5000));
      const j = await api("GET", `/api/col/${enc(col)}?${q}`);
      return querySnap(j.docs || []);
    };
    return {
      orderBy: (field, dir) => query(path, { field, dir }, lim),
      limit: n => query(path, order, n),
      get: fetcher,
      onSnapshot: (cb, onErr) => subscribe(col, fetcher, cb, onErr),
      add: async data => { const j = await write([{ op: "add", path: col, data }]); const id = j.results && j.results[0] && j.results[0].id; return docRef(path + "/" + id); },
      doc: id => docRef(path + "/" + id),
    };
  }
  const db = Object.freeze({ doc: docRef, collection: query });

  // uživo osvežavanje (server javlja koja kolekcija je izmenjena)
  let pending = new Set(), timer = null;
  function refresh(col) {
    pending.add(col);
    clearTimeout(timer);
    timer = setTimeout(() => { const cols = pending; pending = new Set(); for (const s of subs) if (cols.has("*") || cols.has(s.col)) s.run(); }, 250);
  }
  let wasDown = false;
  function connect() {
    const es = new EventSource("/api/events");
    es.addEventListener("change", e => { try { refresh(JSON.parse(e.data).col); } catch (_) {} });
    es.addEventListener("logout", () => { location.href = "/login"; });
    es.onopen = () => { if (wasDown) { wasDown = false; refresh("*"); } };
    es.onerror = () => { wasDown = true; };
  }
  connect();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh("*"); });

  /* ---------- korisnik ---------- */
  const mePromise = api("GET", "/api/me").catch(() => null);

  /* ---------- Claude (čitanje naloga, CMR, računa) ---------- */
  const b64of = blob => new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(String(f.result).split(",")[1]); f.onerror = rej; f.readAsDataURL(blob); });
  async function prepImage(b) {
    const okType = /^image\/(jpeg|png|webp)$/.test(b.type || "");
    if (okType && b.size < 3.5 * 1024 * 1024) return { type: b.type, data: await b64of(b) };
    let bmp; try { bmp = await createImageBitmap(b); } catch (_) { throw err("image_rejected", "Slika nije prihvaćena (format)"); }
    const r = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const out = await new Promise(res => c.toBlob(res, "image/jpeg", 0.85));
    return { type: "image/jpeg", data: await b64of(out) };
  }
  async function ask(prompt, opts = {}, json) {
    if (opts.signal && opts.signal.aborted) throw err("cancelled", "Prekinuto");
    const images = [];
    for (const im of opts.images || []) images.push(await prepImage(im));
    const r = await api("POST", "/api/pg/ai", { prompt: String(prompt), images, json: !!json, tier: opts.modelTier === "quick" ? "quick" : "" }, opts.signal);
    return json ? r.json : { text: r.text };
  }
  const sampleFn = (prompt, opts) => ask(prompt, opts, false);
  sampleFn.json = (prompt, opts) => ask(prompt, opts, true);
  sampleFn.limits = async () => ({ images: { maxCount: 5, maxBytes: 3.5 * 1024 * 1024 } });
  const sample = Object.freeze(sampleFn);

  /* ---------- Gmail, Google Drive, Minimax (preko servera) ---------- */
  const mcp = Object.freeze({
    callTool: async (server, tool, args) => api("POST", "/api/pg/mcp/call", { server, tool, args }),
    listTools: async () => api("GET", "/api/pg/mcp/tools"),
  });

  /* ---------- preuzimanje fajlova ---------- */
  const downloads = Object.freeze({
    save: async ({ filename, data, mimeType }) => {
      const type = mimeType || (/\.html?$/i.test(filename) ? "text/html" : /\.csv$/i.test(filename) ? "text/csv" : /\.pdf$/i.test(filename) ? "application/pdf" : "application/octet-stream");
      const blob = data instanceof Blob ? data : new Blob([typeof data === "string" && type === "text/csv" ? "﻿" + data : data], { type });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename || "fajl";
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      return { ok: true };
    },
  });

  window.claude = Object.freeze({
    use: async name => {
      const me = await mePromise;
      if (!me) return null;
      if (name === "db") return db;
      if (name === "downloads") return downloads;
      if (name === "user") return Object.freeze({
        name: me.name, email: me.email, role: me.role,
        id: async () => String(me.id),
        canEdit: async () => !me.driver,
        can: async perm => (perm === "data.write" ? !me.driver : true),
      });
      if (name === "sample") return me.ai && !me.driver ? sample : null;
      if (name === "mcp") return me.mcp && !me.driver ? mcp : null;
      return null;
    },
  });

  /* ---------- meni korisnika (dole levo) ---------- */
  const css = `
  #gx-user{position:fixed;left:14px;bottom:14px;z-index:9000;font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  #gx-user>button{display:flex;align-items:center;gap:8px;max-width:192px;padding:5px 10px 5px 5px;border-radius:20px;border:1px solid #2c2d31;background:#111214;color:#f3e7c4;box-shadow:0 2px 10px rgba(0,0,0,.2);cursor:pointer;font:inherit}
  #gx-user>button i{font-style:normal;width:26px;height:26px;flex:none;border-radius:50%;background:#e5e7eb;color:#111827;display:grid;place-items:center;font-weight:700;font-size:11px}
  #gx-user>button span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  @media (max-width:800px){#gx-user{left:14px;right:auto;bottom:14px}#gx-user>button span{display:none}#gx-user>button{padding:4px;background:#111827;box-shadow:0 2px 10px rgba(0,0,0,.25)}#gx-menu{left:0!important;right:auto}}
  #gx-menu{position:absolute;left:0;bottom:46px;min-width:210px;background:#fff;border:1px solid #e3e5e8;border-radius:10px;box-shadow:0 8px 24px rgba(0,0,0,.14);padding:6px}
  #gx-menu .who{padding:8px 10px 10px;border-bottom:1px solid #eef0f2;margin-bottom:4px}
  #gx-menu .who b{display:block;color:#111}#gx-menu .who span{color:#6b7280;font-size:12px}
  #gx-menu a,#gx-menu button{display:block;width:100%;text-align:left;padding:8px 10px;border:0;background:none;border-radius:6px;color:#1f2937;text-decoration:none;cursor:pointer;font:inherit}
  #gx-menu a:hover,#gx-menu button:hover{background:#f3f4f6}
  #gx-pw{position:fixed;inset:0;z-index:9500;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;font:14px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  #gx-pw form{background:#fff;border-radius:12px;padding:20px;width:min(340px,92vw);box-shadow:0 12px 40px rgba(0,0,0,.2)}
  #gx-pw h3{margin:0 0 12px;font-size:16px}#gx-pw label{display:block;margin:8px 0;color:#374151}
  #gx-pw input{display:block;width:100%;box-sizing:border-box;margin-top:4px;padding:9px 10px;border:1px solid #d1d5db;border-radius:8px;font:inherit}
  #gx-pw .row{display:flex;gap:8px;justify-content:flex-end;margin-top:14px}
  #gx-pw .row button{padding:8px 14px;border-radius:8px;border:1px solid #d1d5db;background:#fff;cursor:pointer;font:inherit}
  #gx-pw .row button[type=submit]{background:#111827;color:#fff;border-color:#111827}
  #gx-pw .msg{color:#b91c1c;font-size:13px;min-height:18px;margin-top:6px}`;
  function el(tag, attrs, text) { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); if (text) e.textContent = text; return e; }

  function pwDialog() {
    const wrap = el("div", { id: "gx-pw" }); const f = el("form");
    f.append(el("h3", {}, "Promena lozinke"));
    const o = el("input", { type: "password", autocomplete: "current-password", required: "" });
    const n = el("input", { type: "password", autocomplete: "new-password", minlength: "10", required: "" });
    const n2 = el("input", { type: "password", autocomplete: "new-password", minlength: "10", required: "" });
    const l1 = el("label", {}, "Stara lozinka"); l1.append(o);
    const l2 = el("label", {}, "Nova lozinka (bar 10 znakova)"); l2.append(n);
    const l3 = el("label", {}, "Ponovi novu lozinku"); l3.append(n2);
    const msg = el("div", { class: "msg" });
    const row = el("div", { class: "row" }); const c = el("button", { type: "button" }, "Otkaži"); const s = el("button", { type: "submit" }, "Sačuvaj");
    row.append(c, s); f.append(l1, l2, l3, msg, row); wrap.append(f); document.body.append(wrap);
    c.onclick = () => wrap.remove();
    f.onsubmit = async ev => {
      ev.preventDefault(); msg.textContent = "";
      if (n.value !== n2.value) { msg.textContent = "Nove lozinke se ne poklapaju."; return; }
      try { await api("POST", "/api/me/password", { old: o.value, new: n.value }); alertLogin(); }
      catch (e) { msg.textContent = e.message; }
    };
    o.focus();
  }
  function alertLogin() { location.href = "/login?pw=1"; }

  mePromise.then(me => {
    if (!me) return;
    const mount = () => {
      const st = el("style"); st.textContent = css; document.head.append(st);
      const box = el("div", { id: "gx-user" });
      const btn = el("button", { type: "button", title: me.name + " · " + me.roleLabel, "aria-label": "Korisnik" });
      btn.append(el("i", {}, (me.name || "?").trim().split(/\s+/).map(x => x[0]).join("").slice(0, 2).toUpperCase()), el("span", {}, me.name));
      const menu = el("div", { id: "gx-menu", hidden: "" });
      const who = el("div", { class: "who" }); who.append(el("b", {}, me.name), el("span", {}, me.email + " · " + me.roleLabel));
      menu.append(who);
      if (me.perms && me.perms.admin) menu.append(el("a", { href: "/admin" }, "Korisnici i dozvole"));
      const pw = el("button", { type: "button" }, "Promeni lozinku"); pw.onclick = () => { menu.hidden = true; pwDialog(); };
      const out = el("button", { type: "button" }, "Odjavi se"); out.onclick = async () => { try { await api("POST", "/api/logout"); } catch (_) {} location.href = "/login"; };
      menu.append(pw, out);
      btn.onclick = () => { menu.hidden = !menu.hidden; };
      document.addEventListener("click", e => { if (!box.contains(e.target)) menu.hidden = true; });
      box.append(menu, btn); document.body.append(box);
    };
    if (document.body) mount(); else document.addEventListener("DOMContentLoaded", mount);
  });
})();
