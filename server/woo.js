// WooCommerce (gardex.eu) ↔ Gardex dashboard.
//  - nove/izmenjene porudžbine sa sajta → kolekcija "orders" (kanal "Sajt (WooCommerce)") + lager
//  - status iz dashboarda (Isporučena / Otkazana) → nazad na sajt (completed / cancelled)
// Ključevi u .env (nikad u kodu): WOO_URL, WOO_KEY (ck_…), WOO_SECRET (cs_…)
"use strict";
const crypto = require("crypto");

const E = process.env;
const BASE = (E.WOO_URL || "https://gardex.eu").replace(/\/$/, "");
const configured = () => !!(E.WOO_KEY && E.WOO_SECRET);
const AUTH = () => "Basic " + Buffer.from(E.WOO_KEY + ":" + E.WOO_SECRET).toString("base64");
const nowIso = () => new Date().toISOString();

async function wc(method, path, body) {
  const r = await fetch(BASE + "/wp-json/wc/v3/" + path, {
    method, headers: { Authorization: AUTH(), "Content-Type": "application/json", Accept: "application/json", "User-Agent": "Gardex-dashboard" },
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(45000),
  });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (_) {}
  if (!r.ok) {
    const msg = (j && (j.message || j.code)) || t.slice(0, 200) || "HTTP " + r.status;
    throw new Error((r.status === 401 || r.status === 403 ? "WooCommerce ključ nije prihvaćen: " : "WooCommerce: ") + msg);
  }
  return { j, total: parseInt(r.headers.get("x-wp-totalpages") || "1", 10) };
}

const ST_IN = { completed: "isporucena", cancelled: "otkazana", refunded: "otkazana", failed: "otkazana", processing: "potvrdjena", "on-hold": "nova", pending: "nova" };
const TAKES_STOCK = s => ["processing", "on-hold", "completed"].includes(s);
const PAY = m => ({ bacs: "Uplata na račun (TRR)", cod: "Pouzeće", cheque: "Uplata na račun (TRR)" }[m] || (/stripe|paypal|ppcp|card|mollie|braintree|square|woocommerce_payments/i.test(m || "") ? "Kartica" : "Uplata na račun (TRR)"));
const norm = v => String(v || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");

function createWoo(store, mxRef, gmail) {
  let busy = false;
  const state = () => store.get("settings", "woo")?.data || {};
  const setState = d => store.write([{ op: "merge", path: "settings/woo", data: d }], "woo");

  function matchProduct(prods, li) {
    const ids = [li.variation_id, li.product_id].filter(Boolean).map(String), sku = norm(li.sku), nm = norm(li.name);
    return prods.find(p => p.data.wooId && ids.includes(String(p.data.wooId)))
      || (sku && prods.find(p => norm(p.data.sifra) === sku))
      || prods.find(p => ids.some(i => new RegExp("(^|-)" + i + "$").test(p.id)))
      || (nm && prods.find(p => norm(p.data.naziv) === nm))
      || (nm && nm.length > 6 && prods.find(p => { const pn = norm(p.data.naziv); return pn.length > 6 && (nm.startsWith(pn) || pn.startsWith(nm)); }))
      || null;
  }

  function stockOps(prods, stavke, sign, ref, out) {
    for (const s of stavke) {
      const p = prods.find(x => x.id === s.productId); if (!p) continue;
      const novo = (Number(p.data.stanje) || 0) + sign * (Number(s.kol) || 0);
      p.data.stanje = novo;
      out.push({ op: "merge", path: "products/" + p.id, data: { stanje: novo, izmenjeno: nowIso() } });
      out.push({ op: "add", path: "moves", data: { at: nowIso(), productId: p.id, naziv: p.data.naziv, promena: sign * s.kol, stanjePosle: novo, razlog: sign < 0 ? "Prodaja (sajt)" : "Otkazano (sajt)", ref } });
    }
  }

  function toOrder(w, prods) {
    const b = w.billing || {}, sh = (w.shipping && (w.shipping.address_1 || w.shipping.city)) ? w.shipping : b;
    const ime = [b.first_name, b.last_name].filter(Boolean).join(" ");
    const stavke = (w.line_items || []).map(li => {
      const p = matchProduct(prods, li);
      const kol = Number(li.quantity) || 0, bruto = (Number(li.total) || 0) + (Number(li.total_tax) || 0);
      return { productId: p ? p.id : "", naziv: p ? p.data.naziv : li.name, wooNaziv: li.name, sku: li.sku || "", kol, cena: kol ? Math.round(bruto / kol * 100) / 100 : 0, bruto, neto: Number(li.total) || 0, jedinica: p?.data.jedinica || "kom" };
    });
    const ship = Number(w.shipping_total || 0) + Number(w.shipping_tax || 0);
    if (ship > 0) stavke.push({ productId: "", naziv: "Dostava" + (w.shipping_lines?.[0]?.method_title ? " – " + w.shipping_lines[0].method_title : ""), kol: 1, cena: Math.round(ship * 100) / 100, bruto: ship, neto: Number(w.shipping_total || 0), jedinica: "kom" });
    const meta = k => (w.meta_data || []).find(m => new RegExp(k, "i").test(m.key))?.value || "";
    return {
      broj: "WEB-" + w.number, datum: (w.date_created_gmt ? w.date_created_gmt + "Z" : w.date_created) || nowIso(),
      kupac: b.company ? b.company + (ime ? " (" + ime + ")" : "") : ime || b.email || "Kupac sa sajta",
      telefon: b.phone || "", email: b.email || "",
      adresa: [sh.address_1, sh.address_2, [sh.postcode, sh.city].filter(Boolean).join(" "), sh.country].filter(Boolean).join(", "),
      pib: String(meta("vat|davcn|ddv|tax_id|pib") || ""),
      kanal: "Sajt (WooCommerce)", placanje: PAY(w.payment_method), placanjeSajt: w.payment_method_title || "",
      placeno: !!w.date_paid, napomena: w.customer_note || "", stavke, ukupno: Number(w.total) || 0, valuta: w.currency || "EUR",
      kupacFirma: b.company || "", drzava: (b.country || sh.country || "SI").toUpperCase(), ulica: [b.address_1, b.address_2].filter(Boolean).join(", "), posta: b.postcode || "", mesto: b.city || "", placanjeKod: w.payment_method || "",
      wooId: w.id, wooStatus: w.status, wooLink: BASE + "/wp-admin/post.php?post=" + w.id + "&action=edit", unosi: "sajt",
    };
  }

  /* ---- automatski Minimax: kartica + plaćeno → račun (+ dobavnica); TRR → predračun; kupcu link preko WooCommerce napomene ---- */
  const isCard = o => /stripe|paypal|ppcp|card|mollie|braintree|square|woocommerce_payments|vivawallet|nlb|monri/i.test(o.placanjeKod || "");
  const pubUrl = () => (E.PUBLIC_URL || (E.DASHBOARD_DOMAIN ? "https://" + E.DASHBOARD_DOMAIN : "")).replace(/\/$/, "");
  function nextNo(col, tip, prefix) {
    const y = new Date().getFullYear(), re = new RegExp("^" + prefix + "-" + y + "-(\\d+)$"); let mx = 0;
    for (const d of store.list(col, { limit: 5000, where: [{ field: "tip", op: "==", value: tip }] }).docs) { const m = re.exec(d.data.broj || ""); if (m) mx = Math.max(mx, +m[1]); }
    return prefix + "-" + y + "-" + String(mx + 1).padStart(4, "0");
  }
  // kupcu: mejl sa gardex@rene-group.com sa PDF-om u prilogu (ako je Gmail povezan), inače napomena preko WooCommerce-a
  function mailText(o, tip, broj, link) {
    const r = tip === "racun";
    const subject = r ? `Račun ${broj} – naročilo ${o.broj} | Invoice ${broj} – order ${o.broj} · GARDEX` : `Predračun ${broj} – naročilo ${o.broj} | Pro-forma invoice ${broj} – order ${o.broj} · GARDEX`;
    const body = r
      ? `Spoštovani,\n\nhvala za vaš nakup na gardex.eu! V priponki vam pošiljamo račun št. ${broj} za naročilo ${o.broj}.\nO odpremi blaga vas bomo obvestili.\n\n—\n\nDear customer,\n\nthank you for your purchase at gardex.eu! Please find attached invoice no. ${broj} for order ${o.broj}.\nWe will let you know when your goods are shipped.\n\nLep pozdrav / Kind regards,\nGARDEX · RENE GROUP d.o.o.\ngardex@rene-group.com · gardex.eu`
      : `Spoštovani,\n\nhvala za vaše naročilo na gardex.eu! V priponki vam pošiljamo predračun št. ${broj} za naročilo ${o.broj} s podatki za plačilo (TRR in sklic sta na predračunu).\nBlago pripravimo takoj po prejemu plačila.\n\n—\n\nDear customer,\n\nthank you for your order at gardex.eu! Please find attached pro-forma invoice no. ${broj} for order ${o.broj} with the payment details (IBAN and reference are on the document).\nWe will prepare your goods as soon as payment is received.\n\nLep pozdrav / Kind regards,\nGARDEX · RENE GROUP d.o.o.\ngardex@rene-group.com · gardex.eu`;
    const note = r ? `Spoštovani, račun št. ${broj} za naročilo ${o.broj}: ${link}\n\nYour invoice no. ${broj} for order ${o.broj}: ${link}\n\nGARDEX · gardex@rene-group.com`
      : `Spoštovani, predračun št. ${broj} za naročilo ${o.broj} (s podatki za plačilo): ${link}\nBlago pripravimo po prejemu plačila.\n\nYour pro-forma invoice no. ${broj} for order ${o.broj}: ${link}\nWe will prepare your goods once payment is received.\n\nGARDEX · gardex@rene-group.com`;
    return { subject, body, note };
  }
  async function deliver(o, tip, broj, token, to) {
    const pdf = token && store.get("pdfs", token)?.data;
    const link = pubUrl() + "/d/" + token, t = mailText(o, tip, broj, link);
    if (gmail && gmail.connected() && to && pdf) {
      const r = await gmail.send({ to, subject: t.subject, body: t.body, attachments: [{ filename: pdf.name, mimeType: "application/pdf", content: pdf.data }] });
      if (o.wooId) { try { await wc("POST", "orders/" + o.wooId + "/notes", { note: `${tip === "racun" ? "Račun" : "Predračun"} ${broj} poslan stranki na ${to} (iz ${r.from || "Gmail"}).`, customer_note: false }); } catch (_) {} }
      return { via: "gmail", to };
    }
    if (!o.wooId) throw new Error("Gmail ni povezan, porudžbina nije sa sajta.");
    await wc("POST", "orders/" + o.wooId + "/notes", { note: t.note, customer_note: true });
    return { via: "woo", to };
  }

  async function autoDocs(orderId, mx, who = "woo", force = false) {
    if (!mx || !mx.configured) return null;
    const d = store.get("orders", orderId); if (!d) return null;
    const o = d.data;
    if (o.status === "otkazana" || o.racunBroj || (o.predracunBroj && !(isCard(o) && o.placeno))) return null;
    const card = isCard(o) && o.placeno, trr = /bacs|cheque/i.test(o.placanjeKod || "");
    if (!card && !trr && !force) return null;
    const type = card ? "R" : "P";
    try {
      const rows = (o.stavke || []).filter(x => x.kol > 0 && (x.bruto || x.cena)).map(x => ({ name: x.wooNaziv || x.naziv, qty: x.kol, gross: x.bruto != null ? x.bruto : x.cena * x.kol, net: x.neto, unit: x.jedinica }));
      if (!rows.length) throw new Error("porudžbina nema stavki sa cenom");
      const r = await mx.sale({ type, name: o.kupacFirma || o.kupac, address: o.ulica || o.adresa, postal: o.posta, city: o.mesto, country: o.drzava, vatId: o.pib, email: o.email, rows, paid: card, date: o.datum, note: "Naročilo / Order " + o.broj, dueDays: 8, existingId: o.mxDraftId || null });
      const token = crypto.randomBytes(18).toString("base64url");
      const ops = [];
      if (r.pdf) ops.push({ op: "set", path: "pdfs/" + token, data: { name: (type === "R" ? "Racun-" : "Predracun-") + r.number + ".pdf", data: r.pdf, createdAt: nowIso(), orderId } });
      const tip = type === "R" ? "racun" : "predracun", docId = "mx-" + r.id;
      ops.push({ op: "set", path: "docs/" + docId, data: { tip, izvor: "minimax", broj: r.number, datum: nowIso(), orderId, orderBroj: o.broj, kupac: { ime: o.kupac, adresa: o.adresa || "", tel: o.telefon || "", pib: o.pib || "" }, stavke: o.stavke || [], ukupno: r.total, placeno: card, placenoAt: card ? nowIso() : "", ddv: r.kind + " " + r.vatPercent + " %", pdfToken: r.pdf ? token : "" } });
      const upd = type === "R" ? { racunId: docId, racunBroj: r.number, mxGreska: "", mxDraftId: "" } : { predracunId: docId, predracunBroj: r.number, mxGreska: "", mxDraftId: "" };
      if (type === "R" && !o.otpremnicaBroj) {
        const f = store.get("settings", "firma")?.data || {}, broj = nextNo("docs", "dobavnica", "D"), did = "dob-" + orderId;
        ops.push({ op: "set", path: "docs/" + did, data: { tip: "dobavnica", broj, datum: nowIso(), orderId, orderBroj: o.broj, kupac: { ime: o.kupac, adresa: o.adresa || "", tel: o.telefon || "", pib: o.pib || "" }, stavke: o.stavke || [], napomena: o.napomena || "", firma: { ...f } } });
        upd.otpremnicaId = did; upd.otpremnicaBroj = broj;
      }
      ops.push({ op: "merge", path: "orders/" + orderId, data: upd });
      store.write(ops, who);
      if (r.pdf) {
        try { const dv = await deliver(o, tip, r.number, token, o.email); store.write([{ op: "merge", path: "orders/" + orderId, data: { dokPoslatAt: nowIso(), dokPoslatVia: dv.via } }], who); }
        catch (e) { store.write([{ op: "merge", path: "orders/" + orderId, data: { mxGreska: "Dokument napravljen, ali mejl kupcu nije poslat: " + e.message } }], who); }
      }
      return { ok: true, type, number: r.number };
    } catch (e) {
      store.write([{ op: "merge", path: "orders/" + orderId, data: { mxGreska: "Minimax: " + e.message, mxGreskaAt: nowIso(), ...(e.draftId ? { mxDraftId: e.draftId } : {}) } }], who);
      return { ok: false, error: e.message };
    }
  }

  // ponovo pošalji kupcu link do računa/predračuna (na mejl koji je SADA na porudžbini na sajtu)
  async function resend(orderId, who) {
    const o = store.get("orders", orderId)?.data; if (!o || !o.wooId) return { ok: false, error: "Porudžbina nije sa sajta." };
    const docId = o.racunId && String(o.racunId).startsWith("mx-") ? o.racunId : o.predracunId;
    const d = docId && store.get("docs", docId)?.data; if (!d || !d.pdfToken) return { ok: false, error: "Nema Minimax dokumenta za slanje." };
    let to = o.email;
    if (o.wooId) { try { const { j: w } = await wc("GET", "orders/" + o.wooId); to = w.billing?.email || to; } catch (_) {} }
    const dv = await deliver(o, d.tip, d.broj, d.pdfToken, to);
    store.write([{ op: "merge", path: "orders/" + orderId, data: { dokPoslatAt: nowIso(), dokPoslatVia: dv.via, email: to, mxGreska: "" } }], who);
    return { ok: true, to, via: dv.via };
  }

  async function sync(who = "woo") {
    if (!configured()) return { ok: false, error: "WooCommerce ključevi nisu upisani na serveru." };
    if (busy) return { ok: false, error: "Sinhronizacija je već u toku." };
    busy = true;
    const res = { ok: true, nove: [], izmenjene: [], nazadNaSajt: [], bezProizvoda: [] };
    try {
      const st = state(), first = !st.lastModified; // prvi uvoz (30 dana unazad) ne dira lager
      const since = st.lastModified || new Date(Date.now() - 30 * 864e5).toISOString();
      const prods = store.list("products", { limit: 5000 }).docs;
      for (let page = 1; page <= 20; page++) {
        const { j: list, total } = await wc("GET", `orders?per_page=50&page=${page}&orderby=modified&order=asc&dates_are_gmt=true&modified_after=${encodeURIComponent(since.replace(/\.\d+Z$/, "").replace(/Z$/, ""))}`);
        for (const w of list || []) {
          const id = "woo-" + w.id, cur = store.get("orders", id), ops = [];
          if (!cur) {
            if (["checkout-draft", "trash"].includes(w.status)) continue;
            const o = toOrder(w, prods);
            o.status = ST_IN[w.status] || "nova";
            if (TAKES_STOCK(w.status) && !first) { stockOps(prods, o.stavke, -1, o.broj, ops); o.lagerSkinut = true; }
            else if (first) { o.lagerSkinut = TAKES_STOCK(w.status) || w.status === "completed"; o.uvozBezLagera = true; }
            ops.unshift({ op: "set", path: "orders/" + id, data: o });
            res.nove.push(o.broj + " · " + o.kupac);
            if (!first) res._auto = (res._auto || []).concat(id);
            for (const s of o.stavke) if (!s.productId && !/^Dostava/.test(s.naziv)) res.bezProizvoda.push(o.broj + ": " + s.naziv);
          } else if (cur.data.wooStatus !== w.status) {
            // status je promenjen na sajtu (ne diramo ručne izmene u dashboardu ako se sajt nije menjao)
            const o = cur.data, upd = { wooStatus: w.status, placeno: o.placeno || !!w.date_paid };
            const novi = ST_IN[w.status];
            if (novi && novi !== o.status && !(o.status === "isporucena" && novi === "potvrdjena")) upd.status = novi;
            const fin = upd.status || o.status;
            if (fin === "otkazana" && o.lagerSkinut) { stockOps(prods, o.stavke || [], +1, o.broj, ops); upd.lagerSkinut = false; }
            else if (fin !== "otkazana" && !o.lagerSkinut && TAKES_STOCK(w.status)) { stockOps(prods, o.stavke || [], -1, o.broj, ops); upd.lagerSkinut = true; }
            ops.unshift({ op: "merge", path: "orders/" + id, data: upd });
            res.izmenjene.push(o.broj + ": " + w.status);
            if (w.date_paid && !o.racunBroj && isCard(o)) res._auto = (res._auto || []).concat(id);
          }
          for (let i = 0; i < ops.length; i += 150) store.write(ops.slice(i, i + 150), who);
          if (w.date_modified_gmt && w.date_modified_gmt + "Z" > (st.lastModified || "")) st.lastModified = w.date_modified_gmt + "Z";
        }
        if (page >= total) break;
      }
      for (const id of res._auto || []) { const r = await autoDocs(id, mxRef, who); if (r) (res.dokumenti = res.dokumenti || []).push(id + ": " + (r.ok ? (r.type === "R" ? "račun " : "predračun ") + r.number : "GREŠKA " + r.error)); }
      delete res._auto;
      // dashboard → sajt: Isporučena → completed, Otkazana → cancelled
      const mine = store.list("orders", { limit: 5000, where: [{ field: "kanal", op: "==", value: "Sajt (WooCommerce)" }] }).docs.filter(d => d.data.wooId);
      for (const d of mine) {
        const o = d.data, want = o.status === "isporucena" ? "completed" : o.status === "otkazana" ? "cancelled" : null;
        if (!want || o.wooStatus === want || (want === "cancelled" && ["refunded", "failed"].includes(o.wooStatus))) continue;
        try {
          const { j } = await wc("PUT", "orders/" + o.wooId, { status: want });
          const ops = [{ op: "merge", path: "orders/" + d.id, data: { wooStatus: j.status } }];
          if (want === "cancelled" && o.lagerSkinut) { stockOps(prods, o.stavke || [], +1, o.broj, ops); ops[0].data.lagerSkinut = false; }
          store.write(ops, who);
          res.nazadNaSajt.push(o.broj + " → " + want);
        } catch (e) { res.nazadNaSajt.push(o.broj + ": GREŠKA " + e.message); }
      }
      setState({ lastModified: st.lastModified || since, lastRun: nowIso(), status: "ok", greska: "", poslednje: res.nove.slice(-10) });
      store.write([{ op: "merge", path: "settings/sync", data: { woo: { lastRun: nowIso(), status: "ok", poruka: res.nove.length ? "Nove porudžbine: " + res.nove.join(", ") : "Nema novih porudžbina." + (res.nazadNaSajt.length ? " Na sajt: " + res.nazadNaSajt.join(", ") : "") } } }], who);
    } catch (e) {
      res.ok = false; res.error = e.message;
      try { setState({ lastRun: nowIso(), status: "greska", greska: e.message }); store.write([{ op: "merge", path: "settings/sync", data: { woo: { lastRun: nowIso(), status: "greska", poruka: e.message } } }], who); } catch (_) {}
    } finally { busy = false; }
    return res;
  }

  async function test() {
    if (!configured()) return { ok: false, error: "WOO_KEY / WOO_SECRET nisu upisani u .env" };
    try {
      const { j } = await wc("GET", "system_status");
      const { j: o } = await wc("GET", "orders?per_page=1");
      const { j: p } = await wc("GET", "products?per_page=100&status=publish");
      const prods = store.list("products", { limit: 5000 }).docs;
      const map = (p || []).map(x => { const m = matchProduct(prods, { product_id: x.id, sku: x.sku, name: x.name }); return { sajt: x.name, sku: x.sku || "", dashboard: m ? m.data.naziv : "— nije povezano" }; });
      return { ok: true, sajt: BASE, woo: j?.environment?.version || "", poslednjaPorudzbina: o?.[0] ? "#" + o[0].number + " (" + o[0].status + ")" : "nema", proizvodi: map };
    } catch (e) { return { ok: false, error: e.message }; }
  }

  return { configured, sync, test, resend, autoDocs: (id, who) => autoDocs(id, mxRef, who, true) };
}

module.exports = { createWoo };
