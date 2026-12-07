// Ocene kupaca: sa sajta gardex.eu (WooCommerce recenzije, čekaju odobrenje) i sa Google Maps (Places API).
// Kolekcija "ocene": w_<id> = sajt, g_<hash> = Google. settings/ocene: Google zbir (ocena, broj, link).
// .env: WP_URL, WP_USER, WP_APP_PASSWORD (već postoje); GOOGLE_PLACES_KEY + GOOGLE_PLACE_ID (ili settings/ocene.placeId).
// Obaveštenje mejlom za svaku novu ocenu: OCENE_NOTIFY (ili settings/firma.email, inače gardex@rene-group.com).
"use strict";
const crypto = require("node:crypto");
const E = process.env;

const WP_BASE = () => (E.WP_URL || "https://gardex.eu").replace(/\/$/, "");
const wpOk = () => !!(E.WP_USER && E.WP_APP_PASSWORD);

async function wp(method, path, body, query) {
  if (!wpOk()) throw new Error("WordPress pristup nije upisan na serveru (WP_USER / WP_APP_PASSWORD).");
  const q = query ? "?" + new URLSearchParams(query) : "";
  const r = await fetch(WP_BASE() + "/wp-json/" + path + q, {
    method, signal: AbortSignal.timeout(60000),
    headers: { Authorization: "Basic " + Buffer.from(E.WP_USER + ":" + E.WP_APP_PASSWORD.replace(/\s+/g, "")).toString("base64"), "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Gardex-dashboard" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch (_) { j = t.slice(0, 500); }
  if (!r.ok) throw new Error("WordPress " + r.status + ": " + ((j && j.message) || String(j).slice(0, 300)));
  return j;
}

const strip = s => String(s || "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "’").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
const STATUS = { hold: "čeka", approved: "objavljena", spam: "spam", trash: "odbijena" };

function createOcene({ store, gmail }) {
  const cfg = () => store.get("settings", "ocene")?.data || {};
  const placeId = () => E.GOOGLE_PLACE_ID || cfg().placeId || "";
  const googleOk = () => !!(E.GOOGLE_PLACES_KEY && placeId());
  const notifyTo = () => E.OCENE_NOTIFY || store.get("settings", "firma")?.data?.email || "gardex@rene-group.com";

  async function notify(o) {
    if (!gmail || !gmail.connected()) return;
    const stars = "★".repeat(o.ocena || 0) + "☆".repeat(5 - (o.ocena || 0));
    const gde = o.izvor === "google" ? "Google Maps" : "sajt gardex.eu" + (o.proizvod ? " – " + o.proizvod : "");
    const posle = o.izvor === "google" ? "Ocena je već javna na Google Maps. Odgovori na nju u Google Business profilu." : "Ocena čeka odobrenje. Odobri je ili odbij u dashboardu (Ocene).";
    try {
      await gmail.send({ to: notifyTo(), subject: `Nova ocena ${o.ocena}/5 · ${gde}`, body: `${stars}  ${o.ocena}/5\n${o.ime || "Kupac"} · ${gde}\n\n${o.tekst || "(bez teksta)"}\n\n${posle}` });
    } catch (e) { console.error("Ocene mejl:", e.message); }
  }

  function save(id, data) {
    const old = store.get("ocene", id);
    const isNew = !old;
    if (old && Object.keys(data).every(k => JSON.stringify(old.data[k]) === JSON.stringify(data[k]))) return { isNew: false, data: old.data };
    const merged = { ...(old?.data || {}), ...data, osvezeno: new Date().toISOString() };
    if (isNew) { merged.novo = true; merged.primljeno = merged.osvezeno; }
    store.write([{ op: "set", path: "ocene/" + id, data: merged }], "sistem");
    return { isNew, data: merged };
  }

  async function syncSite() {
    if (!wpOk()) return { ok: false, error: "WP pristup nije podešen" };
    let nove = 0;
    for (let page = 1; page <= 4; page++) {
      const list = await wp("GET", "wc/v3/products/reviews", undefined, { per_page: "50", page: String(page), status: "all" });
      if (!Array.isArray(list) || !list.length) break;
      for (const r of list) {
        const { isNew, data } = save("w_" + r.id, {
          izvor: "sajt", wpId: r.id, status: r.status, statusTxt: STATUS[r.status] || r.status,
          ime: r.reviewer || "", email: r.reviewer_email || "", ocena: +r.rating || 0, tekst: strip(r.review),
          datum: r.date_created_gmt ? r.date_created_gmt + "Z" : r.date_created, proizvod: r.product_name || "", proizvodId: r.product_id,
          link: r.product_permalink || "", verifikovan: !!r.verified,
        });
        if (isNew) { nove++; if (r.status === "hold" || r.status === "approved") await notify(data); }
      }
      if (list.length < 50) break;
    }
    return { ok: true, nove };
  }

  async function syncGoogle() {
    if (!googleOk()) return { ok: false, error: "Google nije povezan (GOOGLE_PLACES_KEY i Place ID)" };
    const r = await fetch("https://places.googleapis.com/v1/places/" + encodeURIComponent(placeId()) + "?languageCode=sl", {
      headers: { "X-Goog-Api-Key": E.GOOGLE_PLACES_KEY, "X-Goog-FieldMask": "displayName,rating,userRatingCount,googleMapsUri,reviews" },
      signal: AbortSignal.timeout(30000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Google " + r.status + ": " + (j.error?.message || ""));
    store.write([{ op: "merge", path: "settings/ocene", data: { googleNaziv: j.displayName?.text || "", googleOcena: j.rating || 0, googleBroj: j.userRatingCount || 0, googleLink: j.googleMapsUri || "", googleOsvezeno: new Date().toISOString() } }], "sistem");
    let nove = 0;
    for (const rv of j.reviews || []) {
      const id = "g_" + crypto.createHash("sha1").update(rv.name || (rv.authorAttribution?.displayName + rv.publishTime)).digest("hex").slice(0, 16);
      const { isNew, data } = save(id, {
        izvor: "google", status: "google", statusTxt: "javna na Google",
        ime: rv.authorAttribution?.displayName || "", ocena: +rv.rating || 0,
        tekst: rv.originalText?.text || rv.text?.text || "", datum: rv.publishTime || "",
        link: rv.authorAttribution?.uri || j.googleMapsUri || "",
      });
      if (isNew) { nove++; await notify(data); }
    }
    return { ok: true, nove, ocena: j.rating, broj: j.userRatingCount };
  }

  async function sync() {
    const out = {};
    try { out.sajt = await syncSite(); } catch (e) { out.sajt = { ok: false, error: e.message }; }
    if (googleOk()) { try { out.google = await syncGoogle(); } catch (e) { out.google = { ok: false, error: e.message }; } }
    else out.google = { ok: false, error: "Google nije povezan" };
    try { store.write([{ op: "merge", path: "settings/ocene", data: { sinhronizovano: new Date().toISOString(), sajtGreska: out.sajt.ok ? "" : out.sajt.error, googleGreska: out.google.ok ? "" : out.google.error } }], "sistem"); } catch (_) {}
    return out;
  }

  // Odobri / odbij / spam ocenu sa sajta; "procitano" skida oznaku nove (i za Google).
  async function act(id, action, who) {
    const doc = store.get("ocene", id);
    if (!doc) throw Object.assign(new Error("Ocena ne postoji"), { status: 404 });
    if (action === "procitano") { store.write([{ op: "merge", path: "ocene/" + id, data: { novo: false } }], who); return { ok: true }; }
    if (doc.data.izvor !== "sajt") throw Object.assign(new Error("Google ocene se ne odobravaju ovde"), { status: 400 });
    const status = { odobri: "approved", odbij: "trash", spam: "spam", vrati: "hold" }[action];
    if (!status) throw Object.assign(new Error("Nepoznata radnja"), { status: 400 });
    const r = await wp("PUT", "wc/v3/products/reviews/" + doc.data.wpId, { status });
    store.write([{ op: "merge", path: "ocene/" + id, data: { status: r.status || status, statusTxt: STATUS[r.status || status], novo: false, obradio: who, obradjeno: new Date().toISOString() } }], who);
    return { ok: true, status: r.status || status };
  }

  return { sync, act, googleOk, wpOk };
}

module.exports = { createOcene };
