// WordPress (gardex.eu) za Claude preko konektora "Gardex baza": stranice, ACF, CSS, fajlovi teme.
// .env: WP_URL, WP_USER, WP_APP_PASSWORD (Application Password administratora). Fajlovi teme preko dodatka "Gardex Claude Editor".
"use strict";
const E = process.env;
const BASE = () => (E.WP_URL || "https://gardex.eu").replace(/\/$/, "");
const configured = () => !!(E.WP_USER && E.WP_APP_PASSWORD);

async function wp(method, path, body, query) {
  if (!configured()) throw new Error("WordPress pristup nije upisan na serveru (deploy/wp-key.sh).");
  const q = query && Object.keys(query).length ? "?" + new URLSearchParams(Object.entries(query).filter(([, v]) => v != null && v !== "").map(([k, v]) => [k, String(v)])) : "";
  const r = await fetch(BASE() + "/wp-json/" + String(path).replace(/^\/+/, "") + q, {
    method, headers: { Authorization: "Basic " + Buffer.from(E.WP_USER + ":" + E.WP_APP_PASSWORD.replace(/\s+/g, "")).toString("base64"), "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Gardex-dashboard" },
    body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000),
  });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = t.slice(0, 2000); }
  if (!r.ok) throw new Error("WordPress " + r.status + ": " + ((j && j.message) || (typeof j === "string" ? j : JSON.stringify(j).slice(0, 400))));
  return j;
}

// skraćuje velike odgovore (npr. lista stranica sa celim HTML-om)
const slim = p => ({ id: p.id, type: p.type, status: p.status, slug: p.slug, link: p.link, lang: p.lang, title: p.title?.rendered ?? p.title, modified: p.modified, template: p.template, parent: p.parent });

const TOOLS = [
  { name: "wp_info", description: "WordPress gardex.eu: aktivna tema, verzija, jezici (Polylang), ACF, da li je dodatak Gardex Claude Editor aktivan.",
    inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wp_list", description: "Lista sadržaja sajta. type: pages | posts | products (WooCommerce) | bilo koji REST tip (npr. projects). search, lang (sl/de/en…), per_page, page. Vraća kratke zapise (id, naslov, slug, link, jezik, template).",
    inputSchema: { type: "object", properties: { type: { type: "string" }, search: { type: "string" }, lang: { type: "string" }, per_page: { type: "integer" }, page: { type: "integer" }, status: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "wp_get", description: "Jedan zapis sa sadržajem (content.raw kad je moguće), ACF poljima i meta podacima. type: pages | posts | products | … , id.",
    inputSchema: { type: "object", required: ["id"], properties: { type: { type: "string" }, id: { type: "integer" } } }, annotations: { readOnlyHint: true } },
  { name: "wp_update", description: "Izmena stranice/objave/proizvoda (WordPress REST). data: npr. {title, content, excerpt, status, slug} ili za proizvod WooCommerce polja {name, description, short_description, regular_price, images}. Pre izmene uvek pročitaj zapis (wp_get) i reci korisniku šta menjaš.",
    inputSchema: { type: "object", required: ["id", "data"], properties: { type: { type: "string" }, id: { type: "integer" }, data: { type: "object" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_acf_get", description: "ACF polja: post_id (broj stranice) ili bez njega za opcije teme („Gardex settings“). Vraća vrednosti i tipove polja.",
    inputSchema: { type: "object", properties: { post_id: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "wp_acf_set", description: "Izmena ACF polja: post_id (ili prazno za opcije teme), fields: {ime_polja: vrednost}.",
    inputSchema: { type: "object", required: ["fields"], properties: { post_id: { type: "string" }, fields: { type: "object" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_css_get", description: "Dodatni CSS sajta (Customizer).", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wp_css_set", description: "Zameni ceo dodatni CSS sajta (pošalji kompletan CSS, ne samo izmenu). Ako sajt posle izmene ne radi, vraća se automatski.",
    inputSchema: { type: "object", required: ["css"], properties: { css: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_theme_files", description: "Lista fajlova aktivne teme (php, css, js, json, html, svg…).", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wp_theme_read", description: "Sadržaj jednog fajla teme. path relativno od foldera teme (npr. style.css, template-parts/header.php).",
    inputSchema: { type: "object", required: ["path"], properties: { path: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "wp_theme_write", description: "Upis celog fajla teme (pošalji kompletan novi sadržaj). Pre upisa se pravi backup; ako sajt posle izmene pukne (PHP greška, 500), izmena se automatski vraća. note: kratak opis izmene.",
    inputSchema: { type: "object", required: ["path", "content"], properties: { path: { type: "string" }, content: { type: "string" }, note: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_theme_backups", description: "Lista backup-ova fajlova teme (najnoviji prvi).", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wp_theme_restore", description: "Vrati fajl teme iz backup-a (id iz wp_theme_backups).",
    inputSchema: { type: "object", required: ["backup"], properties: { backup: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
];

const isWc = t => t === "products" || t === "product";
async function call(name, a = {}) {
  const type = String(a.type || "pages").replace(/[^\w-]/g, "");
  switch (name) {
    case "wp_info": {
      let ed = null; try { ed = await wp("GET", "gardex-claude/v1/info"); } catch (e) { ed = { editor: "nije aktivan: " + e.message }; }
      return { configured: configured(), site: BASE(), ...ed };
    }
    case "wp_list": {
      if (isWc(type)) { const l = await wp("GET", "wc/v3/products", undefined, { search: a.search, per_page: a.per_page || 50, page: a.page, status: a.status, lang: a.lang }); return l.map(p => ({ id: p.id, name: p.name, sku: p.sku, status: p.status, price: p.price, permalink: p.permalink, lang: p.lang })); }
      const l = await wp("GET", "wp/v2/" + type, undefined, { search: a.search, per_page: a.per_page || 50, page: a.page, lang: a.lang, status: a.status || "publish,draft,private", context: "edit", _fields: "id,type,status,slug,link,lang,title,modified,template,parent" });
      return l.map(slim);
    }
    case "wp_get": {
      if (isWc(type)) return wp("GET", "wc/v3/products/" + (a.id | 0));
      const p = await wp("GET", "wp/v2/" + type + "/" + (a.id | 0), undefined, { context: "edit" });
      return { ...slim(p), content: p.content?.raw ?? p.content?.rendered, excerpt: p.excerpt?.raw ?? p.excerpt?.rendered, acf: p.acf, meta: p.meta, translations: p.translations };
    }
    case "wp_update": {
      if (isWc(type)) { const p = await wp("PUT", "wc/v3/products/" + (a.id | 0), a.data || {}); return { ok: true, id: p.id, name: p.name, permalink: p.permalink }; }
      const p = await wp("POST", "wp/v2/" + type + "/" + (a.id | 0), a.data || {});
      return { ok: true, ...slim(p) };
    }
    case "wp_acf_get": return wp("GET", "gardex-claude/v1/acf", undefined, { post_id: a.post_id });
    case "wp_acf_set": return wp("POST", "gardex-claude/v1/acf", { post_id: a.post_id || "", fields: a.fields || {} });
    case "wp_css_get": return wp("GET", "gardex-claude/v1/css");
    case "wp_css_set": return wp("POST", "gardex-claude/v1/css", { css: String(a.css || "") });
    case "wp_theme_files": return wp("GET", "gardex-claude/v1/files");
    case "wp_theme_read": return wp("GET", "gardex-claude/v1/file", undefined, { path: a.path });
    case "wp_theme_write": return wp("POST", "gardex-claude/v1/file", { path: a.path, content: String(a.content ?? ""), note: a.note || "" });
    case "wp_theme_backups": return wp("GET", "gardex-claude/v1/backups");
    case "wp_theme_restore": return wp("POST", "gardex-claude/v1/restore", { backup: a.backup });
  }
  throw new Error("Nepoznat alat: " + name);
}

module.exports = { WP_TOOLS: TOOLS, wpCall: call, wpConfigured: configured };
