// Zamena za window.claude (claude.ai artifakt) – isti API, ali radi sa našim serverom.
// Dashboard kod (index.html) ostaje skoro isti kao na claude.ai.
(function () {
  "use strict";
  const H = { "Content-Type": "application/json", "X-Gardex": "1" };

  function err(code, message) { const e = new Error(message || code); e.code = code; return e; }
  async function api(method, url, body) {
    let r;
    try { r = await fetch(url, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" }); }
    catch (_) { throw err("unavailable", "Server nije dostupan – proveri internet vezu."); }
    if (r.status === 401 && !url.startsWith("/api/login")) { location.href = "/login"; throw err("unauthenticated", "Prijavi se ponovo"); }
    let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok) throw err(j.error || "error", j.message || ("HTTP " + r.status));
    return j;
  }

  /* ---------- baza ---------- */
  const subs = new Set();
  function docSnap(d) { return { id: d.id, exists: !!d.exists, data: () => (d.exists ? d.data : undefined), metadata: { fromCache: false } }; }
  function querySnap(list) {
    const docs = list.map(d => ({ id: d.id, exists: true, data: () => d.data }));
    return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false }, forEach: f => docs.forEach(f) };
  }
  function splitPath(p) { const a = String(p).split("/"); if (a.length !== 2) throw err("invalid_argument", "Putanja mora biti kolekcija/id: " + p); return a; }
  const enc = encodeURIComponent;

  function subscribe(col, fetcher, cb, onErr) {
    const s = { col, run: async () => { try { cb(await fetcher()); } catch (e) { if (onErr) onErr(e); } } };
    subs.add(s); s.run();
    return () => subs.delete(s);
  }

  function docRef(path) {
    const [col, id] = splitPath(path);
    const get = async () => docSnap(await api("GET", `/api/doc/${enc(col)}/${enc(id)}`));
    const write = (op, data) => api("POST", "/api/write", { ops: [{ op, path: col + "/" + id, data }] });
    return {
      id, path: col + "/" + id,
      get,
      set: (data, opts) => write(opts && opts.merge ? "merge" : "set", data).then(() => undefined),
      update: data => write("update", data).then(() => undefined),
      delete: () => api("POST", "/api/write", { ops: [{ op: "delete", path: col + "/" + id }] }).then(() => undefined),
      onSnapshot: (cb, onErr) => subscribe(col, get, cb, onErr),
    };
  }

  function query(col, order, lim) {
    const fetcher = async () => {
      const q = new URLSearchParams();
      if (order) { q.set("orderBy", order.field); q.set("dir", order.dir || "asc"); }
      q.set("limit", String(lim || 1000));
      const j = await api("GET", `/api/col/${enc(col)}?${q}`);
      return querySnap(j.docs || []);
    };
    return {
      orderBy: (field, dir) => query(col, { field, dir }, lim),
      limit: n => query(col, order, n),
      get: fetcher,
      onSnapshot: (cb, onErr) => subscribe(col, fetcher, cb, onErr),
      add: async data => { const j = await api("POST", "/api/write", { ops: [{ op: "add", path: col, data }] }); const id = j.results && j.results[0] && j.results[0].id; return { id, path: col + "/" + id }; },
      doc: id => docRef(col + "/" + id),
    };
  }

  const db = Object.freeze({ doc: docRef, collection: name => query(name) });

  // uživo osvežavanje
  let pending = new Set(), timer = null;
  function refresh(col) {
    pending.add(col);
    clearTimeout(timer);
    timer = setTimeout(() => { const cols = pending; pending = new Set(); for (const s of subs) if (cols.has("*") || cols.has(s.col)) s.run(); }, 250);
  }
  let es, wasDown = false;
  function connect() {
    es = new EventSource("/api/events");
    es.addEventListener("change", e => { try { refresh(JSON.parse(e.data).col); } catch (_) {} });
    es.addEventListener("logout", () => { location.href = "/login"; });
    es.onopen = () => { if (wasDown) { wasDown = false; refresh("*"); } };
    es.onerror = () => { wasDown = true; };
  }
  connect();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh("*"); });

  /* ---------- korisnik ---------- */
  const mePromise = api("GET", "/api/me").catch(() => null);
  function anyWrite(p) { return p && Object.values(p.collections || {}).some(v => v === "rw"); }

  /* ---------- MCP (dugme "Objavi odmah") ---------- */
  const mcp = Object.freeze({
    callTool: async (_server, tool, args) => {
      try { const r = await api("POST", "/api/mcp/call", { tool, args }); return { payload: r, ...r }; }
      catch (e) { throw err(e.code === "permission_denied" ? e.code : "tool_error", e.message); }
    },
  });

  /* ---------- preuzimanje fajlova ---------- */
  const downloads = Object.freeze({
    save: async ({ filename, data, mimeType }) => {
      const type = mimeType || (/\.html?$/i.test(filename) ? "text/html" : /\.csv$/i.test(filename) ? "text/csv" : "application/octet-stream");
      const blob = data instanceof Blob ? data : new Blob([typeof data === "string" && type === "text/csv" ? "﻿" + data : data], { type: type + ";charset=utf-8" });
      const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename || "fajl";
      document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
      return { ok: true };
    },
  });

  /* ---------- AI preko agenta (zamena za "sample") ---------- */
  // Svaki AI poziv postaje zahtev u kolekciji "ai"; server pokreće agenta, a mi čekamo njegov odgovor.
  const AI_TIMEOUT_MS = 30 * 60 * 1000;
  function currentView() { try { const c = document.getElementById("ai-ctx"); if (c && c.textContent) return c.textContent.replace(/^Kartica:\s*/, "").slice(0, 40); return (location.hash || "").replace(/^#\/?/, "").split(/[/?]/)[0] || ""; } catch (_) { return ""; } }
  async function agentRequest(format, input, opts = {}) {
    const signal = opts.signal;
    if (signal && signal.aborted) throw err("cancelled", "Zaustavljeno");
    const { id } = await api("POST", "/api/ai/request", { format, input, kartica: currentView() });
    const started = Date.now();
    return new Promise((resolve, reject) => {
      let done = false, timer = null;
      const finish = (fn, v) => { if (done) return; done = true; clearInterval(timer); stop(); if (signal) signal.removeEventListener("abort", onAbort); fn(v); };
      const onAbort = () => {
        api("POST", "/api/write", { ops: [{ op: "merge", path: "ai/" + id, data: { status: "otkazano" } }] }).catch(() => {});
        finish(reject, err("cancelled", "Zaustavljeno"));
      };
      if (signal) signal.addEventListener("abort", onAbort);
      const check = async () => {
        if (done) return;
        if (Date.now() - started > AI_TIMEOUT_MS) return finish(reject, err("timeout", "Agent nije odgovorio za 30 minuta. Proveri da li je zadatak „Gardex asistent“ pokrenut (Run now) i pokušaj ponovo."));
        let d; try { d = await api("GET", "/api/doc/ai/" + enc(id)); } catch (_) { return; }
        if (!d.exists) return;
        const x = d.data || {};
        if (x.status === "greska") return finish(reject, err("agent_error", x.greska || "Agent nije uspeo."));
        if (x.status !== "gotovo") return;
        if (format === "json") {
          if (x.rezultat && typeof x.rezultat === "object") return finish(resolve, x.rezultat);
          const t = typeof x.odgovor === "string" ? x.odgovor : "";
          try { return finish(resolve, JSON.parse(t.replace(/^```(?:json)?\s*|\s*```$/g, ""))); }
          catch (_) { const e = err("invalid_json", "Odgovor nije JSON"); e.text = t; return finish(reject, e); }
        }
        const text = typeof x.odgovor === "string" ? x.odgovor : (x.rezultat ? JSON.stringify(x.rezultat) : "");
        finish(resolve, { text });
      };
      // odgovor stiže preko uživo osvežavanja kolekcije "ai"; provera na 5 s je rezerva
      const stop = subscribe("ai", async () => null, () => check(), null);
      timer = setInterval(check, 5000);
    });
  }
  // direktno preko Claude API ključa (brzo); bez ključa – preko agenta
  async function directRequest(format, input, opts = {}) {
    const signal = opts.signal;
    if (signal && signal.aborted) throw err("cancelled", "Zaustavljeno");
    let r;
    try { r = await fetch("/api/ai/direct", { method: "POST", headers: H, body: JSON.stringify({ format, input }), credentials: "same-origin", signal }); }
    catch (e) { if (signal && signal.aborted) throw err("cancelled", "Zaustavljeno"); throw err("unavailable", "Server nije dostupan – proveri internet vezu."); }
    let j = {}; try { j = await r.json(); } catch (_) {}
    if (!r.ok) { const e = err(j.error || "error", j.message || ("HTTP " + r.status)); if (j.text) e.text = j.text; throw e; }
    return format === "json" ? j.json : { text: j.text || "" };
  }
  const run = (format, input, opts) => window.__gxAiDirect ? directRequest(format, input, opts) : agentRequest(format, input, opts);
  const sampleFn = (input, opts) => run("text", input, opts);
  sampleFn.json = (input, opts) => run("json", input, opts);
  const sample = Object.freeze(sampleFn);

  window.claude = Object.freeze({
    use: async name => {
      if (name === "db") { const me = await mePromise; return me ? db : null; }
      if (name === "mcp") { const me = await mePromise; return me && me.mcp ? mcp : null; }
      if (name === "downloads") return downloads;
      if (name === "user") {
        const me = await mePromise; if (!me) return null;
        return Object.freeze({ name: me.name, email: me.email, role: me.role, can: async perm => (perm === "data.write" ? anyWrite(me.perms) : true) });
      }
      if (name === "sample") { const me = await mePromise; return me && me.ai ? sample : null; }
      return null;
    },
  });

  /* ---------- meni korisnika (dole levo) ---------- */
  const css = `
  #gx-user{position:fixed;left:14px;bottom:50px;z-index:9000;font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif}
  #gx-user>button{display:flex;align-items:center;gap:8px;max-width:192px;padding:5px 10px 5px 5px;border-radius:20px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#e5e7eb;cursor:pointer;font:inherit}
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
    window.__gxAiDirect = !!me.aiDirect;
    window.__gxAiManual = !!(me.ai && !me.aiAuto && !me.aiDirect);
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
