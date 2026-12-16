// REFRIGERANT PRO dashboard (SABAH BAU d.o.o.) – server deo.
//  - WooCommerce sajt ↔ dashboard: porudžbine (svakih 5 min), proizvodi, cene i lager (izmena iz dashboarda → sajt), status porudžbine → sajt
//  - Računi i predračuni bez Minimaxa: sopstvena numeracija, PDF, javni link /d/<token>, slanje kupcu preko Gmaila (klimaplin26@gmail.com)
// Sajtovi (WordPress Multisite, svaki sa svojim WooCommerce-om): DATA_DIR/woo-sites.json (samo server; upis: deploy/rp-woo-key.sh)
// .env.rp: GOOGLE_CLIENT_ID/SECRET, GMAIL_ADDRESS
"use strict";
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { Doc } = require("./pdf");

const E = process.env;
const nowIso = () => new Date().toISOString();
const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
const num = v => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };

const EU = ["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"];
const COUNTRY = { SI: "Slovenija", HR: "Hrvaška", AT: "Avstrija", DE: "Nemčija", IT: "Italija", HU: "Madžarska", ES: "Španija", FR: "Francija", NL: "Nizozemska", BE: "Belgija", CZ: "Češka", SK: "Slovaška", PL: "Poljska", RO: "Romunija", BG: "Bolgarija", GR: "Grčija", PT: "Portugalska", RS: "Srbija", BA: "Bosna in Hercegovina", ME: "Črna gora", MK: "Severna Makedonija", CH: "Švica", GB: "Združeno kraljestvo", IE: "Irska", DK: "Danska", SE: "Švedska", FI: "Finska", LU: "Luksemburg", LT: "Litva", LV: "Latvija", EE: "Estonija", CY: "Ciper", MT: "Malta" };

const FIRMA0 = {
  naziv: "SABAH BAU gradbeništvo d.o.o.", kratko: "SABAH BAU d.o.o.", brand: "REFRIGERANT PRO",
  adresa: "Cesta Borisa Kraigherja 1", posta: "3320 Velenje", drzava: "Slovenija",
  maticna: "9594728000", davcna: "21702667", ddvId: "SI21702667", zavezanec: true, netoUvek: true,
  iban: "", banka: "", swift: "", email: "klimaplin26@gmail.com", telefon: "", sajt: "refrigerantpro.com",
  prefiks: "", godina: 2027, sledeciR: 1, sledeciP: 1, rokDana: 8,
  napomena: "", direktor: "Stevica Zubović",
};

/* ---------------- WooCommerce (više sajtova) ---------------- */
let SITES_FILE = "";
function sites() { try { const j = JSON.parse(fs.readFileSync(SITES_FILE, "utf8")); return (Array.isArray(j) ? j : []).filter(x => x && x.kod && x.url && x.key && x.secret); } catch (_) { return []; } }
const site = kod => sites().find(x => x.kod === kod);
const wooOk = () => sites().length > 0;
async function wc(st, method, p, body) {
  if (!st) throw new Error("Sajt nije povezan (deploy/rp-woo-key.sh).");
  const base = String(st.url).replace(/\/$/, "");
  const r = await fetch(base + "/wp-json/wc/v3/" + p, {
    method, headers: { Authorization: "Basic " + Buffer.from(st.key + ":" + st.secret).toString("base64"), "Content-Type": "application/json", Accept: "application/json", "User-Agent": "RefrigerantPro-dashboard" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(45000),
  });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
  if (!r.ok) {
    const msg = (j && (j.message || j.code)) || t.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200) || "HTTP " + r.status;
    throw new Error(st.naziv + ": " + (r.status === 401 || r.status === 403 ? "WooCommerce ključ nije prihvaćen: " : "WooCommerce: ") + msg);
  }
  if (j === null) throw new Error(st.naziv + ": WooCommerce nije vratio JSON – proverite adresu sajta (" + base + ").");
  return { j, pages: parseInt(r.headers.get("x-wp-totalpages") || "1", 10) };
}
const metaVat = w => {
  for (const m of w.meta_data || []) if (/vat|uid|ddv|tax_?id|pib|partita_?iva|nif|cif/i.test(m.key || "") && typeof m.value === "string" && m.value.trim().length >= 4) return m.value.trim();
  return "";
};
function toOrder(w, st) {
  const b = w.billing || {}, s = w.shipping || {};
  const ime = [b.first_name, b.last_name].filter(Boolean).join(" ").trim();
  const stavke = (w.line_items || []).map(li => ({
    naziv: li.name, sku: li.sku || "", productId: li.product_id || 0, variationId: li.variation_id || 0,
    kol: li.quantity, neto: r2(num(li.total)), pdv: r2(num(li.total_tax)), cenaNeto: r2(num(li.total) / (li.quantity || 1)),
  }));
  for (const sh of w.shipping_lines || []) if (num(sh.total) || num(sh.total_tax)) stavke.push({ naziv: "Dostava: " + (sh.method_title || ""), sku: "", kol: 1, neto: r2(num(sh.total)), pdv: r2(num(sh.total_tax)), cenaNeto: r2(num(sh.total)), dostava: true });
  for (const fe of w.fee_lines || []) if (num(fe.total)) stavke.push({ naziv: fe.name || "Doplata", sku: "", kol: 1, neto: r2(num(fe.total)), pdv: r2(num(fe.total_tax)), cenaNeto: r2(num(fe.total)) });
  const pdv = r2(num(w.total_tax)), uk = r2(num(w.total));
  return {
    sajt: st.kod, sajtNaziv: st.naziv, wooId: w.id, broj: st.kod.toUpperCase() + "-" + (w.number || w.id), at: (w.date_created_gmt ? w.date_created_gmt + "Z" : w.date_created) || nowIso(),
    wooStatus: w.status, placeno: !!w.date_paid, placenoAt: w.date_paid_gmt ? w.date_paid_gmt + "Z" : "",
    placanje: w.payment_method_title || w.payment_method || "", placanjeKod: w.payment_method || "",
    kupac: (b.company || ime || b.email || "Kupac").trim(), firma: b.company || "", ime, email: b.email || "", telefon: b.phone || "",
    drzava: (b.country || s.country || "").toUpperCase(), ddvId: metaVat(w),
    adresa: [b.address_1, b.address_2].filter(Boolean).join(", "), mesto: [b.postcode, b.city].filter(Boolean).join(" "),
    dostava: { ime: [s.company, [s.first_name, s.last_name].filter(Boolean).join(" ")].filter(Boolean).join(" · "), adresa: [s.address_1, s.address_2].filter(Boolean).join(", "), mesto: [s.postcode, s.city].filter(Boolean).join(" "), drzava: (s.country || "").toUpperCase() },
    stavke, neto: r2(stavke.reduce((x, y) => x + y.neto, 0)), pdv, ukupno: uk, valuta: w.currency || "EUR", napomenaKupca: w.customer_note || "",
    sinhronizovano: nowIso(),
  };
}
const toProduct = (p, st) => ({
  sajt: st.kod, sajtNaziv: st.naziv, wooId: p.id, naziv: p.name, sku: p.sku || "", tip: p.type, status: p.status, link: p.permalink || "",
  cena: p.regular_price || "", akcija: p.sale_price || "", aktuelna: p.price || "",
  lager: p.manage_stock ? (p.stock_quantity ?? 0) : null, upravljaLager: !!p.manage_stock, stanje: p.stock_status || "",
  slika: (p.images && p.images[0] && p.images[0].src) || "", kategorije: (p.categories || []).map(c => c.name),
  porezKlasa: p.tax_class || "", sinhronizovano: nowIso(),
});
const toVar = v => ({
  wooId: v.id, naziv: (v.attributes || []).map(a => a.option).join(" · ") || ("#" + v.id), sku: v.sku || "",
  cena: v.regular_price || "", akcija: v.sale_price || "", aktuelna: v.price || "",
  lager: v.manage_stock === true ? (v.stock_quantity ?? 0) : null, upravljaLager: v.manage_stock === true, stanje: v.stock_status || "",
});

/* ---------------- PDF računa ---------------- */
const fmt = v => new Intl.NumberFormat("sl-SI", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(r2(v));
const dSI = iso => { const d = new Date(iso); return isNaN(d) ? "" : `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}`; };
function vatNote(o, f) {
  const c = o.drzava || "SI";
  if (!f.zavezanec) return "DDV ni obračunan na podlagi 1. odstavka 94. člena ZDDV-1 (mali davčni zavezanec).";
  if (o.pdv > 0) return "";
  if (c !== "SI" && EU.includes(c)) return "Obrnjena davčna obveznost – oproščeno DDV po 1. tč. 46. člena ZDDV-1 (čl. 138 Direktive 2006/112/ES). Reverse charge.";
  if (c && !EU.includes(c)) return "Izvoz – oproščeno DDV po 52. členu ZDDV-1. Export, VAT exempt.";
  return "";
}
function invoicePdf(inv, o, f) {
  const d = new Doc({ r: "LiberationSans-Regular.ttf", b: "LiberationSans-Bold.ttf", h: "ArchivoBlack-Regular.ttf" });
  const INK = "#13212a", ACC = "#0b6e79", MUT = "#5b6570", LINE = "#d3d9de", M = 46, R = d.W - 46;
  const P = inv.tip === "P";
  d.rect(0, 0, d.W, 6, INK);
  d.text(M, 50, (f.brand || "REFRIGERANT PRO"), { font: "h", size: 22, color: INK });
  d.rect(M, 58, 34, 3, ACC);
  d.text(M, 74, f.naziv, { size: 8.5, color: MUT });
  const right = [f.adresa, f.posta + (f.drzava ? ", " + f.drzava : ""), "Matična št.: " + f.maticna, (f.ddvId ? "ID za DDV: " + f.ddvId : "Davčna št.: " + f.davcna), [f.email, f.telefon].filter(Boolean).join(" · "), f.sajt].filter(Boolean);
  right.forEach((s, i) => d.text(R, 32 + i * 11, s, { size: 8.5, color: MUT, align: "right" }));
  let y = 128;
  d.text(M, y, P ? "PREDRAČUN / PRO FORMA" : "RAČUN / INVOICE", { font: "h", size: 16, color: INK });
  const meta = [["Št. / No.", inv.broj], ["Datum izdaje / Date", dSI(inv.datum)], [P ? "Velja do / Valid until" : "Datum opravljene storitve", P ? dSI(inv.rok) : dSI(inv.datumDobave || inv.datum)], ...(P ? [] : [["Rok plačila / Due", inv.placeno ? "plačano / paid" : dSI(inv.rok)]]), ["Naročilo / Order", o.broj]];
  meta.forEach(([k, v], i) => { d.text(R - 110, y - 12 + i * 13, k, { size: 8.5, color: MUT, align: "right" }); d.text(R, y - 12 + i * 13, v, { font: "b", size: 9.5, align: "right" }); });
  y += 14 + meta.length * 8;
  d.line(M, y, R, y, LINE); y += 16;
  d.text(M, y, "KUPEC / BUYER", { font: "b", size: 7.5, color: MUT });
  let ky = y + 14;
  for (const [s, fo] of [[o.firma || o.kupac, "b"], [o.firma && o.ime ? o.ime : "", "r"], [o.adresa, "r"], [[o.mesto, COUNTRY[o.drzava] || o.drzava].filter(Boolean).join(", "), "r"], [o.ddvId ? "ID za DDV / VAT: " + o.ddvId : "", "r"], [o.email, "r"]]) if (s) { d.text(M, ky, s, { font: fo, size: fo === "b" ? 10 : 9 }); ky += 12.5; }
  const X2 = M + 270;
  if (o.dostava && (o.dostava.adresa || o.dostava.ime)) {
    d.text(X2, y, "DOSTAVA / DELIVERY", { font: "b", size: 7.5, color: MUT });
    let dy = y + 14;
    for (const s of [o.dostava.ime, o.dostava.adresa, [o.dostava.mesto, COUNTRY[o.dostava.drzava] || o.dostava.drzava].filter(Boolean).join(", ")]) if (s) { d.text(X2, dy, s, { size: 9 }); dy += 12.5; }
    ky = Math.max(ky, dy);
  }
  y = ky + 14;
  const col = { n: M + 6, desc: M + 24, qty: M + 300, price: M + 375, vat: M + 425, amt: R - 6 };
  d.rect(M, y, R - M, 20, INK);
  const ho = { font: "b", size: 8, color: "#ffffff" };
  d.text(col.n, y + 13.5, "#", ho); d.text(col.desc, y + 13.5, "Opis / Description", ho); d.text(col.qty, y + 13.5, "Kol.", { ...ho, align: "right" });
  d.text(col.price, y + 13.5, "Cena brez DDV", { ...ho, align: "right" }); d.text(col.vat, y + 13.5, "DDV", { ...ho, align: "right" }); d.text(col.amt, y + 13.5, "Znesek brez DDV", { ...ho, align: "right" });
  y += 20;
  const rates = {};
  (o.stavke || []).forEach((s, i) => {
    const rate = s.neto ? Math.round(s.pdv / s.neto * 100) : 0;
    rates[rate] = rates[rate] || { osnova: 0, pdv: 0 }; rates[rate].osnova += s.neto; rates[rate].pdv += s.pdv;
    const lines = d.wrap(s.naziv + (s.sku ? "  (" + s.sku + ")" : ""), "b", 9, col.qty - col.desc - 40);
    const h = Math.max(22, 10 + lines.length * 11.5);
    if (y + h > 700) { d.addPage(); y = 50; }
    if (i % 2) d.rect(M, y, R - M, h, "#f4f6f8");
    d.text(col.n, y + 14.5, String(i + 1), { size: 8.5, color: MUT });
    lines.forEach((l, k) => d.text(col.desc, y + 14.5 + k * 11.5, l, { font: "b", size: 9 }));
    d.text(col.qty, y + 14.5, String(s.kol), { size: 9, align: "right" });
    d.text(col.price, y + 14.5, fmt(s.cenaNeto), { size: 9, align: "right" });
    d.text(col.vat, y + 14.5, rate + " %", { size: 9, align: "right" });
    d.text(col.amt, y + 14.5, fmt(s.neto), { font: "b", size: 9, align: "right" });
    y += h;
  });
  d.line(M, y, R, y, LINE); y += 18;
  if (y > 640) { d.addPage(); y = 60; }
  const tot = [["Skupaj brez DDV / Net total", fmt(o.neto) + " €"]];
  for (const [rate, v] of Object.entries(rates)) if (Number(rate) > 0) tot.push([`DDV ${rate} % od ${fmt(v.osnova)} €`, fmt(v.pdv) + " €"]);
  if (!o.pdv) tot.push(["DDV / VAT", "0,00 €"]);
  tot.forEach(([a, b]) => { d.text(R - 130, y, a, { size: 9, color: MUT, align: "right" }); d.text(R - 6, y, b, { size: 9.5, align: "right" }); y += 15; });
  d.rect(R - 250, y - 4, 250, 26, INK);
  d.text(R - 240, y + 13, P ? "ZA PLAČILO / TO PAY" : "SKUPAJ / TOTAL", { font: "b", size: 10, color: "#ffffff" });
  d.text(R - 8, y + 13, fmt(o.ukupno) + " €", { font: "b", size: 12, color: "#ffffff", align: "right" });
  y += 44;
  const note = [vatNote(o, f), inv.placeno && !P ? "Račun je plačan (" + (o.placanje || "plačilo") + "). / Paid." : "", f.napomena].filter(Boolean).join("\n");
  if (note) { for (const l of d.wrap(note, "r", 8.5, R - M)) { d.text(M, y, l, { size: 8.5, color: MUT }); y += 11.5; } y += 6; }
  if (!inv.placeno || P) {
    d.rect(M, y, R - M, 58, "#eef6f7"); let py = y + 15;
    d.text(M + 10, py, "PLAČILO / PAYMENT", { font: "b", size: 7.5, color: ACC }); py += 13;
    d.text(M + 10, py, "IBAN: " + (f.iban || "—") + (f.swift ? "   ·   BIC/SWIFT: " + f.swift : "") + (f.banka ? "   ·   " + f.banka : ""), { font: "b", size: 9 }); py += 13;
    d.text(M + 10, py, "Sklic / Reference: " + inv.sklic + "   ·   Prejemnik: " + f.naziv, { size: 9 });
    y += 70;
  }
  d.text(M, y + 10, "Račun izdal / Issued by: " + (inv.izdao || f.direktor || ""), { size: 8.5, color: MUT });
  d.line(M, 806, R, 806, LINE);
  d.text(d.W / 2, 820, [f.naziv, f.adresa + ", " + f.posta, "Matična št. " + f.maticna, f.ddvId ? "ID za DDV " + f.ddvId : "Davčna št. " + f.davcna, f.iban ? "IBAN " + f.iban : ""].filter(Boolean).join("  ·  "), { size: 7, color: MUT, align: "center" });
  return d.toBuffer({ title: (P ? "Predračun " : "Račun ") + inv.broj, author: f.naziv });
}

/* ---------------- modul ---------------- */
function create({ store, gmail, readBody, send, fail, publicUrl, dataDir }) {
  SITES_FILE = path.join(dataDir, "woo-sites.json");
  const firma = () => ({ ...FIRMA0, ...(store.get("settings", "firma")?.data || {}) });
  const W = (ops, who) => store.write(ops, who || "rp");
  const setSync = (k, d) => { try { W([{ op: "merge", path: "settings/sync", data: { [k]: { lastRun: nowIso(), ...d } } }]); } catch (_) {} };
  let busyO = false, busyP = false;

  async function syncOrders(who = "woo") {
    if (!wooOk()) return { ok: false, error: "WooCommerce nije povezan." };
    if (busyO) return { ok: false, error: "Sinhronizacija je već u toku." };
    busyO = true; const res = { ok: true, nove: [], izmenjene: [], greske: [] };
    try {
      for (const st of sites()) {
        try {
          const state = store.get("settings", "woo_" + st.kod)?.data || {};
          const since = state.ordersModified || new Date(Date.now() - 90 * 864e5).toISOString();
          let last = since;
          for (let page = 1; page <= 40; page++) {
            const { j: list, pages } = await wc(st, "GET", `orders?per_page=50&page=${page}&orderby=modified&order=asc&dates_are_gmt=true&modified_after=${encodeURIComponent(since.replace(/\.\d+Z$/, "").replace(/Z$/, ""))}`);
            const ops = [];
            for (const w of list || []) {
              const mod = w.date_modified_gmt ? w.date_modified_gmt + "Z" : "";
              if (mod > last) last = mod;
              if (["checkout-draft", "trash"].includes(w.status)) continue;
              const id = "woo-" + st.kod + "-" + w.id, cur = store.get("orders", id), o = toOrder(w, st);
              if (!cur) { ops.push({ op: "set", path: "orders/" + id, data: o }); res.nove.push(o.broj + " · " + o.kupac); }
              else { ops.push({ op: "merge", path: "orders/" + id, data: o }); if (cur.data.wooStatus !== w.status) res.izmenjene.push(o.broj + ": " + w.status); }
            }
            if (ops.length) W(ops, who);
            if (page >= pages) break;
          }
          W([{ op: "merge", path: "settings/woo_" + st.kod, data: { ordersModified: last, ordersRun: nowIso(), greska: "" } }]);
        } catch (e) { res.greske.push(e.message); W([{ op: "merge", path: "settings/woo_" + st.kod, data: { ordersRun: nowIso(), greska: e.message } }]); }
      }
      if (res.greske.length) res.ok = false, res.error = res.greske.join(" · ");
      setSync("woo", { status: res.greske.length ? "greska" : "ok", poruka: [res.nove.length ? "Nove porudžbine: " + res.nove.join(", ") : "Nema novih porudžbina.", ...res.greske].join(" · ") });
    } finally { busyO = false; }
    return res;
  }

  async function syncProducts(who = "woo") {
    if (!wooOk()) return { ok: false, error: "WooCommerce nije povezan." };
    if (busyP) return { ok: false, error: "Već u toku." };
    busyP = true; const res = { ok: true, proizvoda: 0, greske: [] };
    try {
      const seen = new Set(), done = new Set();
      for (const st of sites()) {
        try {
          for (let page = 1; page <= 20; page++) {
            const { j: list, pages } = await wc(st, "GET", `products?per_page=50&page=${page}&status=any`);
            for (const p of list || []) {
              if (p.status === "trash") continue;
              const d = toProduct(p, st);
              if (p.type === "variable") {
                const vs = [];
                for (let vp = 1; vp <= 5; vp++) { const { j: vl, pages: vpg } = await wc(st, "GET", `products/${p.id}/variations?per_page=100&page=${vp}`); vs.push(...(vl || []).map(toVar)); if (vp >= vpg) break; }
                d.varijacije = vs;
              }
              const id = "woo-" + st.kod + "-" + p.id;
              W([{ op: "set", path: "products/" + id, data: d }], who); seen.add(id); res.proizvoda++;
            }
            if (page >= pages) break;
          }
          done.add(st.kod);
        } catch (e) { res.greske.push(e.message); }
      }
      const gone = store.list("products", { limit: 5000 }).docs.filter(x => done.has(x.data.sajt) && !seen.has(x.id)).map(x => ({ op: "delete", path: "products/" + x.id }));
      if (gone.length) W(gone, who);
      if (res.greske.length) res.ok = false, res.error = res.greske.join(" · ");
      setSync("proizvodi", { status: res.greske.length ? "greska" : "ok", poruka: [res.proizvoda + " proizvoda sa " + done.size + " sajtova", ...res.greske].join(" · ") });
    } finally { busyP = false; }
    return res;
  }

  // izmena cene / akcije / lagera → sajt, pa osveži dokument
  async function saveProduct(docId, vid, b, who) {
    const cur = store.get("products", docId);
    if (!cur) throw new Error("Proizvod ne postoji");
    const st = site(cur.data.sajt), pid = cur.data.wooId;
    const body = {};
    if (b.cena !== undefined) body.regular_price = String(b.cena === "" ? "" : r2(num(b.cena)));
    if (b.akcija !== undefined) body.sale_price = b.akcija === "" || b.akcija === null ? "" : String(r2(num(b.akcija)));
    if (b.lager !== undefined && b.lager !== null && b.lager !== "") { body.manage_stock = true; body.stock_quantity = Math.max(0, Math.round(num(b.lager))); }
    if (!Object.keys(body).length) return { ok: true };
    if (vid) {
      const { j } = await wc(st, "PUT", `products/${pid}/variations/${vid}`, body);
      const vars = (cur.data.varijacije || []).map(v => v.wooId === j.id ? toVar(j) : v);
      W([{ op: "merge", path: "products/" + docId, data: { varijacije: vars, sinhronizovano: nowIso() } }], who);
    } else {
      const { j } = await wc(st, "PUT", `products/${pid}`, body);
      W([{ op: "merge", path: "products/" + docId, data: toProduct(j, st) }], who);
    }
    W([{ op: "add", path: "istorija", data: { at: nowIso(), ko: who, sajt: cur.data.sajtNaziv, proizvod: cur.data.naziv, varijacija: vid ? ((cur.data.varijacije || []).find(v => v.wooId === Number(vid)) || {}).naziv || vid : "", izmena: body } }], who);
    return { ok: true };
  }

  async function setOrderStatus(id, status, note, who) {
    const cur = store.get("orders", id); if (!cur) throw new Error("Porudžbina ne postoji");
    const allowed = ["pending", "on-hold", "processing", "completed", "cancelled", "refunded"];
    if (!allowed.includes(status)) throw new Error("Nepoznat status");
    const st = site(cur.data.sajt);
    const { j } = await wc(st, "PUT", "orders/" + cur.data.wooId, { status });
    if (note) { try { await wc(st, "POST", `orders/${cur.data.wooId}/notes`, { note: String(note).slice(0, 2000), customer_note: true }); } catch (_) {} }
    W([{ op: "merge", path: "orders/" + id, data: toOrder(j, st) }], who);
    return { ok: true, status: j.status };
  }

  // račun (R) ili predračun (P) iz porudžbine; isti dokument se ne izdaje dva puta
  function issue(orderId, tip, who) {
    const od = store.get("orders", orderId); if (!od) throw new Error("Porudžbina ne postoji");
    const o = od.data, f = firma();
    const field = tip === "P" ? "predracunId" : "racunId";
    if (o[field]) { const ex = store.get("invoices", o[field]); if (ex) return ex; }
    if (tip === "R" && !f.iban && !o.placeno) throw new Error("Upišite IBAN u Podešavanja → Podaci firme pre izdavanja računa.");
    if (tip === "P" && !f.iban) throw new Error("Upišite IBAN u Podešavanja → Podaci firme pre izdavanja predračuna.");
    const year = num(f.godina) || new Date().getFullYear();
    if (f.netoUvek && o.pdv) { // fakturiše se neto (obrnuta davčna obveznost): stavke bez DDV
      o.stavke = (o.stavke || []).map(s => ({ ...s, pdv: 0 })); o.pdv = 0; o.ukupno = o.neto;
    }
    const cKey = (tip === "P" ? "P" : "R") + year;
    const ctr = store.get("settings", "brojaci")?.data || {};
    let n = ctr[cKey] || (tip === "P" ? num(f.sledeciP) : num(f.sledeciR)) || 1;
    const broj = (f.prefiks || "") + (tip === "P" ? "P-" : "") + year + "-" + n;
    const datum = nowIso(), rok = new Date(Date.now() + (num(f.rokDana) || 8) * 864e5).toISOString();
    const token = crypto.randomBytes(18).toString("base64url");
    const inv = { tip, broj, datum, rok, orderId, porudzbina: o.broj, kupac: o.kupac, email: o.email, drzava: o.drzava, ddvId: o.ddvId, neto: o.neto, pdv: o.pdv, ukupno: o.ukupno, placeno: tip === "R" ? !!o.placeno : false, sklic: "SI00 " + broj.replace(/[^0-9-]/g, ""), izdao: who, token, poslato: false, stavke: o.stavke };
    const pdf = invoicePdf(inv, o, f);
    const invId = (tip === "P" ? "P" : "R") + "-" + year + "-" + n;
    W([
      { op: "merge", path: "settings/brojaci", data: { [cKey]: n + 1 } },
      { op: "set", path: "invoices/" + invId, data: inv },
      { op: "set", path: "pdfs/" + token, data: { name: (tip === "P" ? "Predracun-" : "Racun-") + broj + ".pdf", data: pdf.toString("base64"), at: datum, invoiceId: invId } },
      { op: "merge", path: "orders/" + orderId, data: { [field]: invId, [tip === "P" ? "predracunBroj" : "racunBroj"]: broj } },
    ], who);
    return store.get("invoices", invId);
  }

  async function sendInvoice(invId, who, to) {
    const d = store.get("invoices", invId); if (!d) throw new Error("Dokument ne postoji");
    const inv = d.data, f = firma(), pdf = store.get("pdfs", inv.token);
    if (!gmail.connected()) throw new Error("Gmail nije povezan (Podešavanja → Poveži Gmail).");
    const addr = String(to || inv.email || "").trim(); if (!addr) throw new Error("Kupac nema email adresu.");
    const P = inv.tip === "P", si = inv.drzava === "SI" || !inv.drzava;
    const link = (publicUrl || "") + "/d/" + inv.token;
    const subject = (P ? (si ? "Predračun " : "Pro forma invoice ") : (si ? "Račun " : "Invoice ")) + inv.broj + " · " + (f.brand || "Refrigerant Pro");
    const body = si
      ? `Pozdravljeni,\n\nv prilogu vam pošiljamo ${P ? "predračun" : "račun"} **${inv.broj}** za naročilo ${inv.porudzbina}.\nZnesek: **${fmt(inv.ukupno)} €**${P ? `\n\nProsimo za plačilo na IBAN ${f.iban}${f.swift ? " (BIC " + f.swift + ")" : ""}, sklic ${inv.sklic}. Blago pošljemo po prejemu plačila.` : ""}\n\nDokument: ${link}\n\nLep pozdrav,\n${f.brand || "Refrigerant Pro"} · ${f.naziv}`
      : `Hello,\n\nplease find attached ${P ? "the pro forma invoice" : "the invoice"} **${inv.broj}** for your order ${inv.porudzbina}.\nAmount: **${fmt(inv.ukupno)} €**${P ? `\n\nPlease pay to IBAN ${f.iban}${f.swift ? " (BIC " + f.swift + ")" : ""}, reference ${inv.sklic}. We ship after payment is received.` : ""}\n\nDocument: ${link}\n\nBest regards,\n${f.brand || "Refrigerant Pro"} · ${f.naziv}`;
    const r = await gmail.send({ to: addr, subject, body, fromName: f.brand || "Refrigerant Pro", attachments: pdf ? [{ filename: pdf.data.name, mimeType: "application/pdf", content: pdf.data.data }] : [] });
    W([{ op: "merge", path: "invoices/" + invId, data: { poslato: true, poslatoAt: nowIso(), poslatoNa: addr, gmailId: r.id, greska: "" } }], who);
    return { ok: true, to: addr };
  }

  function regen(invId, who) { // ponovo napravi PDF (npr. posle upisa IBAN-a), broj ostaje
    const d = store.get("invoices", invId); if (!d) throw new Error("Dokument ne postoji");
    const o = store.get("orders", d.data.orderId); if (!o) throw new Error("Porudžbina ne postoji");
    const f = firma(), od = { ...o.data };
    if (f.netoUvek && od.pdv) { od.stavke = (od.stavke || []).map(s => ({ ...s, pdv: 0 })); od.pdv = 0; od.ukupno = od.neto; }
    const pdf = invoicePdf(d.data, od, f);
    W([{ op: "merge", path: "pdfs/" + d.data.token, data: { data: pdf.toString("base64"), at: nowIso() } }], who);
    return { ok: true };
  }

  async function test() {
    if (!wooOk()) return { ok: false, error: "Nijedan sajt nije povezan (deploy/rp-woo-key.sh)." };
    const out = [];
    for (const st of sites()) {
      try {
        const { j: o } = await wc(st, "GET", "orders?per_page=1");
        out.push({ sajt: st.naziv, url: st.url, ok: true, poslednjaPorudzbina: o?.[0] ? "#" + o[0].number + " (" + o[0].status + ")" : "nema" });
      } catch (e) { out.push({ sajt: st.naziv, url: st.url, ok: false, greska: e.message }); }
    }
    return { ok: out.every(x => x.ok), sajtovi: out };
  }

  const can = (user, col) => user.perms.admin || (user.perms.collections && (user.perms.collections[col] === "rw" || user.perms.collections["*"] === "rw"));
  async function route(req, res, p, m, user) {
    let mm;
    try {
      if (p === "/api/rp/status" && m === "GET") return send(res, 200, { woo: wooOk(), sajtovi: sites().map(x => ({ kod: x.kod, naziv: x.naziv, url: x.url, stanje: store.get("settings", "woo_" + x.kod)?.data || {} })), gmail: gmail.connected(), gmailEmail: gmail.email(), gmailConfigured: gmail.configured(), sync: store.get("settings", "sync")?.data || {} });
      if (p === "/api/rp/woo/test" && m === "GET") return send(res, 200, await test());
      if (p === "/api/rp/sync" && m === "POST") {
        if (!can(user, "orders")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const a = await syncOrders(user.email), b = await syncProducts(user.email);
        return send(res, 200, { ok: a.ok && b.ok, porudzbine: a, proizvodi: b });
      }
      if ((mm = p.match(/^\/api\/rp\/product\/(woo-[a-z0-9]{1,8}-\d+)(?:\/var\/(\d+))?$/)) && m === "POST") {
        if (!can(user, "products")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const b = await readBody(req, 20000);
        return send(res, 200, await saveProduct(mm[1], mm[2], b, user.email));
      }
      if ((mm = p.match(/^\/api\/rp\/order\/([A-Za-z0-9_-]{1,40})\/(status|racun|predracun)$/)) && m === "POST") {
        if (!can(user, "orders")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const b = await readBody(req, 20000);
        if (mm[2] === "status") return send(res, 200, await setOrderStatus(mm[1], String(b.status || ""), b.note, user.email));
        const inv = issue(mm[1], mm[2] === "racun" ? "R" : "P", user.name || user.email);
        let sent = null;
        if (b.send) { try { sent = await sendInvoice(inv.id, user.email, b.to); } catch (e) { W([{ op: "merge", path: "invoices/" + inv.id, data: { greska: e.message } }], user.email); sent = { ok: false, error: e.message }; } }
        return send(res, 200, { ok: true, id: inv.id, broj: inv.data.broj, link: "/d/" + inv.data.token, sent });
      }
      if ((mm = p.match(/^\/api\/rp\/invoice\/([A-Za-z0-9_-]{1,40})\/(send|regen)$/)) && m === "POST") {
        if (!can(user, "invoices")) return fail(res, 403, "permission_denied", "Nemaš pravo");
        const b = await readBody(req, 20000);
        if (mm[2] === "regen") return send(res, 200, regen(mm[1], user.email));
        try { return send(res, 200, await sendInvoice(mm[1], user.email, b.to)); }
        catch (e) { W([{ op: "merge", path: "invoices/" + mm[1], data: { greska: e.message } }], user.email); return send(res, 200, { ok: false, error: e.message }); }
      }
      return fail(res, 404, "not_found", "Nepoznata ruta");
    } catch (e) { return send(res, 200, { ok: false, error: e.message }); }
  }

  function start() {
    if (!store.get("settings", "firma")) W([{ op: "set", path: "settings/firma", data: FIRMA0 }]);
    const run = () => syncOrders().then(r => { if (r.nove?.length) console.log("RP Woo:", r.nove.join(", ")); else if (!r.ok && wooOk()) console.error("RP Woo:", r.error); }).catch(e => console.error("RP Woo:", e.message));
    const runP = () => syncProducts().catch(e => console.error("RP proizvodi:", e.message));
    setTimeout(() => { run(); runP(); }, 15 * 1000);
    setInterval(run, 5 * 60 * 1000);
    setInterval(runP, 30 * 60 * 1000);
  }
  const status = () => ({ woo: wooOk(), gmail: gmail.connected() });
  return { route, start, status, _test: { toOrder, invoicePdf, issue } };
}

module.exports = { create, FIRMA0 };
