// WordPress (gardex.eu) za Claude preko konektora "Gardex baza": stranice, ACF, CSS, fajlovi teme.
// .env: WP_URL, WP_USER, WP_APP_PASSWORD (Application Password administratora). Fajlovi teme preko dodatka "Gardex Claude Editor".
"use strict";
const fs = require("fs");
const path = require("path");
const E = process.env;
// Slike za upload: commit u public/wp-media-queue (deploy ih prenese na server), pa wp_media_upload.
const QUEUE = path.join(__dirname, "..", "public", "wp-media-queue");
const authHeader = () => "Basic " + Buffer.from(E.WP_USER + ":" + E.WP_APP_PASSWORD.replace(/\s+/g, "")).toString("base64");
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
  { name: "wp_gallery_list", description: "Galerija kuća na sajtu (slike sa poljem House gallery): id, grupa (exterior/interior/bathroom/kitchen), redosled, naslov, ime fajla, thumb; i 3 slike izabrane za karticu na kategoriji Hiše (promo).",
    inputSchema: { type: "object", properties: { group: { type: "string" } } }, annotations: { readOnlyHint: true } },
  { name: "wp_gallery_view", description: "Prikaži male slike (thumbnail) iz Media biblioteke da ih vidiš: ids (najviše 16).",
    inputSchema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "integer" } } } }, annotations: { readOnlyHint: true } },
  { name: "wp_gallery_set", description: "Stavi sliku u grupu galerije kuća i/ili promeni redosled: id, group (exterior|interior|bathroom|kitchen, \"\" = izbaci iz galerije), order (broj, manji ide prvi), kind (photo|render).",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" }, group: { type: "string" }, order: { type: "integer" }, kind: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_gallery_promo", description: "Izaberi 3 slike (ids, tim redom) za karticu „Poglejte prave hiše“ na kategoriji Hiše.",
    inputSchema: { type: "object", required: ["ids"], properties: { ids: { type: "array", items: { type: "integer" } } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
  { name: "wp_media_queue", description: "Lista slika spremnih za upload (folder public/wp-media-queue u repou dashboarda).", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } },
  { name: "wp_media_upload", description: "Upload slike iz reda (wp_media_queue) u Media biblioteku sajta. file, title, alt; opciono group (galerija kuća), order, kind (photo).",
    inputSchema: { type: "object", required: ["file"], properties: { file: { type: "string" }, title: { type: "string" }, alt: { type: "string" }, group: { type: "string" }, order: { type: "integer" }, kind: { type: "string" } } }, annotations: { readOnlyHint: false, destructiveHint: true } },
];

const isWc = t => t === "products" || t === "product";
async function call(name, a = {}) {
  const type = String(a.type || "pages").replace(/[^\w-]/g, "");
  switch (name) {
    case "wp_gallery_list": {
      const r = await wp("GET", "gardex-gallery/v1/photos");
      const photos = a.group ? r.photos.filter(p => p.group === a.group) : r.photos;
      return { count: photos.length, promo: r.promo, photos: photos.map(p => ({ id: p.id, group: p.group, order: p.order, title: p.title, file: p.file })) };
    }
    case "wp_gallery_view": {
      const ids = (a.ids || []).map(n => n | 0).filter(Boolean).slice(0, 16);
      const out = [];
      for (const id of ids) {
        try {
          const m = await wp("GET", "wp/v2/media/" + id, undefined, { _fields: "id,title,source_url,media_details" });
          const sz = m.media_details && m.media_details.sizes || {};
          const url = (sz.medium || sz.thumbnail || {}).source_url || m.source_url;
          const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { "User-Agent": "Gardex-dashboard" } });
          if (!r.ok) throw new Error("HTTP " + r.status);
          const buf = Buffer.from(await r.arrayBuffer());
          const mime = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
          out.push({ type: "text", text: "#" + id + " " + (m.title && m.title.rendered || "") });
          out.push({ type: "image", data: buf.toString("base64"), mimeType: mime });
        } catch (e) { out.push({ type: "text", text: "#" + id + " greška: " + e.message }); }
      }
      return { __mcp: out };
    }
    case "wp_gallery_set": {
      const body = { id: a.id | 0 };
      if (a.group !== undefined) body.group = String(a.group);
      if (a.order !== undefined) body.order = a.order | 0;
      if (a.kind !== undefined) body.kind = String(a.kind);
      return wp("POST", "gardex-gallery/v1/photo", body);
    }
    case "wp_gallery_promo": return wp("POST", "gardex-gallery/v1/promo", { ids: (a.ids || []).map(n => n | 0) });
    case "wp_media_queue": {
      let files = []; try { files = fs.readdirSync(QUEUE).filter(f => /\.(jpe?g|png|webp|mp4)$/i.test(f)); } catch (_) {}
      return files.map(f => ({ file: f, bytes: fs.statSync(path.join(QUEUE, f)).size }));
    }
    case "wp_media_upload": {
      if (!configured()) throw new Error("WordPress pristup nije upisan na serveru (deploy/wp-key.sh).");
      const name = path.basename(String(a.file || ""));
      const fp = path.join(QUEUE, name);
      if (!name || !fs.existsSync(fp)) throw new Error("Nema fajla u redu: " + name);
      const ext = name.split(".").pop().toLowerCase();
      const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : ext === "mp4" ? "video/mp4" : "image/jpeg";
      const r = await fetch(BASE() + "/wp-json/wp/v2/media", { method: "POST", signal: AbortSignal.timeout(120000),
        headers: { Authorization: authHeader(), "Content-Type": mime, "Content-Disposition": "attachment; filename=\"" + name + "\"", Accept: "application/json", "User-Agent": "Gardex-dashboard" },
        body: fs.readFileSync(fp) });
      const t = await r.text(); let m; try { m = JSON.parse(t); } catch (_) { m = { message: t.slice(0, 300) }; }
      if (!r.ok) throw new Error("WordPress " + r.status + ": " + (m.message || ""));
      const upd = {};
      if (a.title) upd.title = String(a.title);
      if (a.alt) upd.alt_text = String(a.alt);
      if (Object.keys(upd).length) await wp("POST", "wp/v2/media/" + m.id, upd);
      let gal = null;
      if (a.group || a.order !== undefined || a.kind) {
        const body = { id: m.id };
        if (a.group) body.group = String(a.group);
        if (a.order !== undefined) body.order = a.order | 0;
        body.kind = String(a.kind || (a.group ? "photo" : ""));
        if (!body.kind) delete body.kind;
        gal = await wp("POST", "gardex-gallery/v1/photo", body);
      }
      return { ok: true, id: m.id, url: m.source_url, gallery: gal };
    }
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
