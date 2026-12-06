// Ponude (Gardex): obračun (DDV, dostava po km od Ljubljane), PDF na jeziku kupca, slanje kupcu
// (mejl sa PDF-om, ili link preko Messengera / Instagrama / WhatsAppa) i predračun u Minimaxu kad kupac prihvati.
// Ponudu uvek odobrava čovek u dashboardu (dugme „Odobri i pošalji”); agent samo pravi nacrt.
"use strict";
const crypto = require("node:crypto");
const { Doc } = require("./pdf");

const nowIso = () => new Date().toISOString();
const num = v => { const n = parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return isNaN(n) ? 0 : n; };
const r2 = v => Math.round((Number(v) || 0) * 100) / 100;
const addDays = (iso, d) => { const x = new Date(String(iso || nowIso()).slice(0, 10) + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };

// polazište za dostavu i podrazumevana cena po km (menja se u settings/ponude)
const ORIGIN = { name: "Ljubljana", lat: 46.0569, lon: 14.5058 };
const DEF = { cenaKm: 2, vaziDana: 14 };

// standardne stope DDV u EU (za kupca – fizičko lice iz druge države EU, OSS)
const EU_VAT = { AT: 20, BE: 21, BG: 20, HR: 25, CY: 19, CZ: 21, DK: 25, EE: 24, FI: 25.5, FR: 20, DE: 19, GR: 24, EL: 24, HU: 27, IE: 23, IT: 22, LV: 21, LT: 21, LU: 17, MT: 18, NL: 21, PL: 23, PT: 23, RO: 21, SK: 23, SI: 22, ES: 21, SE: 25 };
function ddvOf(cc, pib) {
  cc = String(cc || "SI").toUpperCase().trim() || "SI";
  if (cc === "SI") return { kind: "SI", pct: 22, cc };
  if (!EU_VAT[cc]) return { kind: "EX", pct: 0, cc };
  return String(pib || "").replace(/\s/g, "") ? { kind: "EUB", pct: 0, cc } : { kind: "OSS", pct: EU_VAT[cc], cc };
}

// obračun ponude: neto po stavkama, dostava (km u jednom smeru × 2 × cena po km), DDV
function calc(p, cfg = {}) {
  const ddv = ddvOf(p.kupac?.drzava || p.isporuka?.drzava || "SI", p.kupac?.pib);
  const rows = (p.stavke || []).filter(s => num(s.kol) > 0).map(s => {
    const neto = r2(num(s.neto)), kol = num(s.kol), pop = Math.min(100, Math.max(0, num(s.popust)));
    return { ...s, neto, kol, popust: pop, iznos: r2(neto * kol * (1 - pop / 100)) };
  });
  const is = p.isporuka || {};
  let dost = null;
  if (is.nacin === "dostava") {
    const km = Math.ceil(num(is.km)), cenaKm = num(is.cenaKm) || num(cfg.cenaKm) || DEF.cenaKm;
    const iznos = is.cenaRucno !== undefined && is.cenaRucno !== null && is.cenaRucno !== "" ? r2(num(is.cenaRucno)) : r2(km * 2 * cenaKm);
    dost = { km, kmUkupno: km * 2, cenaKm, iznos, od: is.od || ORIGIN.name, do: is.mesto || "", drzava: is.drzava || "" };
  }
  const neto = r2(rows.reduce((a, r) => a + r.iznos, 0) + (dost ? dost.iznos : 0));
  const porez = r2(neto * ddv.pct / 100);
  return { rows, dost, ddv, neto, porez, ukupno: r2(neto + porez) };
}

/* ---------------- tekstovi po jezicima ---------------- */
const L = {
  sl: { title: "PONUDBA", no: "Št.", date: "Datum", valid: "Velja do", buyer: "Kupec", deliv: "Dostava", pickup: "Prevzem", desc: "Opis", qty: "Kol.", unit: "EM", price: "Cena brez DDV", disc: "Popust", amount: "Znesek brez DDV",
    dRow: (a, b) => `Dostava ${a} – ${b} (tja in nazaj)`, pickupTxt: s => `Prevzem v skladišču: ${s}`, sub: "Skupaj brez DDV", vat: p => `DDV ${p} %`, total: "Skupaj za plačilo", vatId: "ID za DDV",
    montaza: "Montaža ni vključena v ceno. Ceno montaže vam sporočimo naknadno, ker je odvisna od pogojev na lokaciji.",
    validTxt: d => `Ponudba velja do ${d}.`, pay: "Ob potrditvi ponudbe vam pošljemo predračun s podatki za plačilo.",
    EUB: "Oproščeno DDV po 1. tč. 46. člena ZDDV-1 – dobava blaga v drugo državo članico.", EX: "Izvoz – oproščeno DDV.", thanks: "Hvala za vaše povpraševanje!",
    units: { kom: "kos", "m²": "m²", m: "m", paket: "paket", km: "km" },
    subject: no => `Ponudba ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Spoštovani${ime ? " " + ime : ""},\n\nhvala za vaše povpraševanje. V priponki vam pošiljamo ponudbo št. ${no}, ki velja do ${d}.\nPonudba je dostopna tudi na povezavi: ${link}\n\nMontaža ni vključena; ceno montaže vam sporočimo naknadno, ker je odvisna od pogojev na lokaciji.\nZa potrditev ali vprašanja nam odgovorite na to sporočilo ali nas pokličite.\n\nLep pozdrav,\nGardex tim`,
    msg: (no, link) => `Pozdravljeni, hvala za povpraševanje! Pošiljamo vam ponudbo ${no}: ${link}\nMontaža ni vključena, njeno ceno vam sporočimo naknadno. Za potrditev nam samo odgovorite.\nGardex tim` },
  sr: { title: "PONUDA", no: "Br.", date: "Datum", valid: "Važi do", buyer: "Kupac", deliv: "Isporuka", pickup: "Preuzimanje", desc: "Opis", qty: "Kol.", unit: "JM", price: "Cena bez PDV", disc: "Popust", amount: "Iznos bez PDV",
    dRow: (a, b) => `Dostava ${a} – ${b} (tamo i nazad)`, pickupTxt: s => `Preuzimanje u magacinu: ${s}`, sub: "Ukupno bez PDV", vat: p => `PDV ${p} %`, total: "Ukupno za plaćanje", vatId: "PIB / VAT",
    montaza: "Montaža nije uključena u cenu. Cenu montaže javićemo naknadno, jer zavisi od uslova na lokaciji.",
    validTxt: d => `Ponuda važi do ${d}.`, pay: "Po potvrdi ponude šaljemo vam predračun sa podacima za uplatu.",
    EUB: "Oslobođeno PDV-a – isporuka dobara u drugu državu članicu EU (čl. 46 ZDDV-1).", EX: "Izvoz – oslobođeno PDV-a.", thanks: "Hvala na upitu!",
    units: { kom: "kom", "m²": "m²", m: "m", paket: "paket", km: "km" },
    subject: no => `Ponuda ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Poštovani${ime ? " " + ime : ""},\n\nhvala na upitu. U prilogu vam šaljemo ponudu br. ${no}, koja važi do ${d}.\nPonuda je dostupna i na linku: ${link}\n\nMontaža nije uključena; cenu montaže javićemo naknadno, jer zavisi od uslova na lokaciji.\nZa potvrdu ili pitanja odgovorite na ovaj mejl ili nas pozovite.\n\nSrdačan pozdrav,\nGardex tim`,
    msg: (no, link) => `Pozdrav, hvala na upitu! Šaljemo vam ponudu ${no}: ${link}\nMontaža nije uključena, cenu montaže javićemo naknadno. Za potvrdu samo odgovorite.\nGardex tim` },
  hr: { title: "PONUDA", no: "Br.", date: "Datum", valid: "Vrijedi do", buyer: "Kupac", deliv: "Isporuka", pickup: "Preuzimanje", desc: "Opis", qty: "Kol.", unit: "JM", price: "Cijena bez PDV-a", disc: "Popust", amount: "Iznos bez PDV-a",
    dRow: (a, b) => `Dostava ${a} – ${b} (tamo i natrag)`, pickupTxt: s => `Preuzimanje u skladištu: ${s}`, sub: "Ukupno bez PDV-a", vat: p => `PDV ${p} %`, total: "Ukupno za plaćanje", vatId: "OIB / VAT",
    montaza: "Montaža nije uključena u cijenu. Cijenu montaže javit ćemo naknadno jer ovisi o uvjetima na lokaciji.",
    validTxt: d => `Ponuda vrijedi do ${d}.`, pay: "Nakon potvrde ponude šaljemo vam predračun s podacima za plaćanje.",
    EUB: "Oslobođeno PDV-a – isporuka dobara u drugu državu članicu EU (čl. 46 ZDDV-1).", EX: "Izvoz – oslobođeno PDV-a.", thanks: "Hvala na upitu!",
    units: { kom: "kom", "m²": "m²", m: "m", paket: "paket", km: "km" },
    subject: no => `Ponuda ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Poštovani${ime ? " " + ime : ""},\n\nhvala na upitu. U prilogu vam šaljemo ponudu br. ${no}, koja vrijedi do ${d}.\nPonuda je dostupna i na poveznici: ${link}\n\nMontaža nije uključena; cijenu montaže javit ćemo naknadno jer ovisi o uvjetima na lokaciji.\nZa potvrdu ili pitanja odgovorite na ovaj e-mail ili nas nazovite.\n\nLijep pozdrav,\nGardex tim`,
    msg: (no, link) => `Pozdrav, hvala na upitu! Šaljemo vam ponudu ${no}: ${link}\nMontaža nije uključena, cijenu montaže javit ćemo naknadno. Za potvrdu samo odgovorite.\nGardex tim` },
  de: { title: "ANGEBOT", no: "Nr.", date: "Datum", valid: "Gültig bis", buyer: "Kunde", deliv: "Lieferung", pickup: "Abholung", desc: "Beschreibung", qty: "Menge", unit: "Einh.", price: "Preis netto", disc: "Rabatt", amount: "Betrag netto",
    dRow: (a, b) => `Lieferung ${a} – ${b} (hin und zurück)`, pickupTxt: s => `Abholung im Lager: ${s}`, sub: "Summe netto", vat: p => `MwSt. ${p} %`, total: "Gesamtbetrag", vatId: "USt-IdNr.",
    montaza: "Die Montage ist im Preis nicht enthalten. Den Preis für die Montage teilen wir Ihnen nachträglich mit, da er von den Bedingungen vor Ort abhängt.",
    validTxt: d => `Das Angebot ist gültig bis ${d}.`, pay: "Nach Ihrer Bestätigung senden wir Ihnen eine Vorausrechnung mit den Zahlungsdaten.",
    EUB: "Steuerfreie innergemeinschaftliche Lieferung (Art. 138 MwStSystRL).", EX: "Ausfuhr – steuerfrei.", thanks: "Vielen Dank für Ihre Anfrage!",
    units: { kom: "Stk.", "m²": "m²", m: "m", paket: "Paket", km: "km" },
    subject: no => `Angebot ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Guten Tag${ime ? " " + ime : ""},\n\nvielen Dank für Ihre Anfrage. Im Anhang finden Sie unser Angebot Nr. ${no}, gültig bis ${d}.\nSie finden das Angebot auch unter: ${link}\n\nDie Montage ist nicht enthalten; den Preis dafür teilen wir Ihnen nachträglich mit, da er von den Bedingungen vor Ort abhängt.\nZur Bestätigung oder bei Fragen antworten Sie einfach auf diese E-Mail oder rufen Sie uns an.\n\nMit freundlichen Grüßen\nIhr Gardex-Team`,
    msg: (no, link) => `Hallo, vielen Dank für Ihre Anfrage! Hier ist unser Angebot ${no}: ${link}\nDie Montage ist nicht enthalten, den Preis dafür teilen wir Ihnen nachträglich mit. Zur Bestätigung einfach antworten.\nIhr Gardex-Team` },
  en: { title: "QUOTATION", no: "No.", date: "Date", valid: "Valid until", buyer: "Customer", deliv: "Delivery", pickup: "Collection", desc: "Description", qty: "Qty", unit: "Unit", price: "Net price", disc: "Discount", amount: "Net amount",
    dRow: (a, b) => `Delivery ${a} – ${b} (round trip)`, pickupTxt: s => `Collection from our warehouse: ${s}`, sub: "Total excl. VAT", vat: p => `VAT ${p} %`, total: "Total to pay", vatId: "VAT ID",
    montaza: "Assembly is not included in the price. We will let you know the assembly price later, as it depends on the conditions on site.",
    validTxt: d => `This quotation is valid until ${d}.`, pay: "Once you confirm the quotation, we will send you a pro-forma invoice with the payment details.",
    EUB: "VAT exempt intra-Community supply (Art. 138 Directive 2006/112/EC).", EX: "Export – VAT exempt.", thanks: "Thank you for your enquiry!",
    units: { kom: "pcs", "m²": "m²", m: "m", paket: "pack", km: "km" },
    subject: no => `Quotation ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Dear${ime ? " " + ime : " customer"},\n\nthank you for your enquiry. Please find attached our quotation no. ${no}, valid until ${d}.\nYou can also open it here: ${link}\n\nAssembly is not included; we will let you know its price later, as it depends on the conditions on site.\nTo confirm or ask anything, simply reply to this email or give us a call.\n\nKind regards,\nGardex team`,
    msg: (no, link) => `Hello, thank you for your enquiry! Here is our quotation ${no}: ${link}\nAssembly is not included, we will let you know its price later. To confirm, just reply.\nGardex team` },
  it: { title: "OFFERTA", no: "N.", date: "Data", valid: "Valida fino al", buyer: "Cliente", deliv: "Consegna", pickup: "Ritiro", desc: "Descrizione", qty: "Qtà", unit: "U.M.", price: "Prezzo netto", disc: "Sconto", amount: "Importo netto",
    dRow: (a, b) => `Consegna ${a} – ${b} (andata e ritorno)`, pickupTxt: s => `Ritiro in magazzino: ${s}`, sub: "Totale netto", vat: p => `IVA ${p} %`, total: "Totale da pagare", vatId: "P. IVA",
    montaza: "Il montaggio non è incluso nel prezzo. Il prezzo del montaggio vi sarà comunicato in seguito, poiché dipende dalle condizioni sul posto.",
    validTxt: d => `L'offerta è valida fino al ${d}.`, pay: "Alla conferma dell'offerta vi invieremo una fattura proforma con i dati per il pagamento.",
    EUB: "Cessione intracomunitaria non imponibile IVA (art. 138 Direttiva 2006/112/CE).", EX: "Esportazione – non imponibile IVA.", thanks: "Grazie per la vostra richiesta!",
    units: { kom: "pz", "m²": "m²", m: "m", paket: "conf.", km: "km" },
    subject: no => `Offerta ${no} – GARDEX`,
    mail: (ime, no, link, d) => `Gentile${ime ? " " + ime : " cliente"},\n\ngrazie per la vostra richiesta. In allegato trovate la nostra offerta n. ${no}, valida fino al ${d}.\nL'offerta è disponibile anche al link: ${link}\n\nIl montaggio non è incluso; il prezzo vi sarà comunicato in seguito, poiché dipende dalle condizioni sul posto.\nPer confermare o per domande, rispondete a questa e-mail o chiamateci.\n\nCordiali saluti,\nIl team Gardex`,
    msg: (no, link) => `Buongiorno, grazie per la richiesta! Ecco la nostra offerta ${no}: ${link}\nIl montaggio non è incluso, il prezzo vi sarà comunicato in seguito. Per confermare basta rispondere.\nIl team Gardex` },
};
L.bs = L.sr; L.me = L.sr;
const lang = p => L[String(p.jezik || "sl").toLowerCase()] || L.sl;
const fmtDate = s => { const d = String(s || "").slice(0, 10).split("-"); return d.length === 3 ? `${d[2]}.${d[1]}.${d[0]}` : ""; };
function money(v, lg) {
  const en = lg === L.en, s = Math.abs(v).toFixed(2).split("."), int = s[0].replace(/\B(?=(\d{3})+(?!\d))/g, en ? "," : ".");
  return (v < 0 ? "-" : "") + int + (en ? "." : ",") + s[1] + " €";
}
const COUNTRY = { SI: "Slovenija", HR: "Hrvatska", AT: "Österreich", DE: "Deutschland", IT: "Italia", HU: "Magyarország", RS: "Srbija", BA: "Bosna i Hercegovina", ME: "Crna Gora", MK: "Severna Makedonija", CH: "Schweiz", CZ: "Česko", SK: "Slovensko", PL: "Polska", FR: "France", NL: "Nederland", BE: "Belgique" };

/* ---------------- PDF ---------------- */
function pdf(p, firma = {}, cfg = {}) {
  const t = lang(p), c = calc(p, cfg), d = new Doc({ r: "LiberationSans-Regular.ttf", b: "LiberationSans-Bold.ttf", h: "ArchivoBlack-Regular.ttf" });
  const M = 42, R = d.W - M, INK = "#14191e", MUT = "#5f6b76", ACC = "#1d5c88", LINE = "#d5dadf";
  const email = cfg.email || "gardex@rene-group.com";
  let y;
  const footer = () => {
    d.line(M, 806, R, 806, LINE);
    d.text(d.W / 2, 820, [firma.naziv || "RENE GROUP d.o.o.", firma.adresa || "", (firma.pib ? t.vatId + " " + firma.pib : ""), firma.sajt || "gardex.eu"].filter(Boolean).join("  ·  "), { size: 7.5, color: MUT, align: "center" });
  };
  // glava
  d.rect(0, 0, d.W, 6, INK);
  d.text(M, 52, "GARDEX", { font: "h", size: 26, color: INK });
  d.rect(M, 60, 34, 3, ACC);
  d.text(M, 76, firma.naziv || "RENE GROUP d.o.o.", { size: 8.5, color: MUT });
  const fl = [firma.adresa, firma.pib ? t.vatId + ": " + firma.pib : "", firma.tel, email, firma.sajt || "gardex.eu"].filter(Boolean);
  fl.forEach((s, i) => d.text(R, 34 + i * 11, s, { size: 8.5, color: MUT, align: "right" }));
  // naslov i broj
  y = 118;
  d.text(M, y, t.title, { font: "h", size: 17, color: INK });
  const meta = [[t.no, p.broj || "—"], [t.date, fmtDate(p.datum || nowIso())], [t.valid, fmtDate(p.vaziDo)]];
  meta.forEach(([k, v], i) => { d.text(R - 100, y - 10 + i * 13, k, { size: 8.5, color: MUT, align: "right" }); d.text(R, y - 10 + i * 13, v, { font: "b", size: 9.5, align: "right" }); });
  // kupac i isporuka
  y = 158;
  d.line(M, y, R, y, LINE);
  const k = p.kupac || {}, is = p.isporuka || {};
  d.text(M, y + 16, t.buyer.toUpperCase(), { font: "b", size: 7.5, color: MUT });
  let ky = y + 31;
  const kl = [[k.firma || k.ime, "b", 10.5], [k.firma && k.ime ? k.ime : "", "r", 9], [k.adresa, "r", 9], [[k.posta, k.mesto].filter(Boolean).join(" "), "r", 9], [k.drzava ? (COUNTRY[String(k.drzava).toUpperCase()] || k.drzava) : "", "r", 9], [k.pib ? t.vatId + ": " + k.pib : "", "r", 9], [[k.email, k.tel].filter(Boolean).join("  ·  "), "r", 8.5]];
  for (const [s, f, sz] of kl) if (s) { d.text(M, ky, s, { font: f, size: sz }); ky += sz + 3.5; }
  const X2 = 330;
  d.text(X2, y + 16, (is.nacin === "dostava" ? t.deliv : t.pickup).toUpperCase(), { font: "b", size: 7.5, color: MUT });
  let iy = y + 31;
  if (is.nacin === "dostava") {
    for (const s of [is.adresa || "", [is.mesto, is.drzava ? (COUNTRY[String(is.drzava).toUpperCase()] || is.drzava) : ""].filter(Boolean).join(", "), c.dost && c.dost.km ? `${c.dost.od} → ${is.mesto || ""}: ${c.dost.km} km` : ""]) if (s) { d.text(X2, iy, s, { size: 9 }); iy += 12.5; }
  } else {
    for (const s of d.wrap(t.pickupTxt(firma.skladiste || "Fužine 74a, 1241 Kamnik"), "r", 9, R - X2)) { d.text(X2, iy, s, { size: 9 }); iy += 12.5; }
  }
  // tabela
  y = Math.max(ky, iy) + 18;
  const anyDisc = c.rows.some(r => r.popust > 0);
  const col = { n: M + 4, desc: M + 22, qty: 352, unit: 358, price: anyDisc ? 432 : 452, disc: 470, amt: R - 4 };
  const headRow = () => {
    d.rect(M, y, R - M, 20, INK);
    const o = { font: "b", size: 8, color: "#ffffff" };
    d.text(col.n, y + 13.5, "#", o); d.text(col.desc, y + 13.5, t.desc, o); d.text(col.qty, y + 13.5, t.qty, { ...o, align: "right" }); d.text(col.unit, y + 13.5, t.unit, o);
    d.text(col.price, y + 13.5, t.price, { ...o, align: "right" }); if (anyDisc) d.text(col.disc, y + 13.5, t.disc, { ...o, align: "right" }); d.text(col.amt, y + 13.5, t.amount, { ...o, align: "right" });
    y += 20;
  };
  headRow();
  const unitOf = u => t.units[u] || u || t.units.kom;
  const fq = v => (Math.round(v * 100) / 100).toString().replace(".", t === L.en ? "." : ",");
  const lines = c.rows.map(r => ({ title: r.naziv, sub: r.opis || "", qty: fq(r.kol), unit: unitOf(r.jedinica), price: money(r.neto, t), disc: r.popust ? fq(r.popust) + " %" : "", amt: money(r.iznos, t) }));
  if (c.dost) lines.push({ title: t.dRow(c.dost.od, c.dost.do || "—"), sub: `${c.dost.km} km × 2 = ${c.dost.kmUkupno} km`, qty: String(c.dost.kmUkupno), unit: "km", price: money(c.dost.iznos / (c.dost.kmUkupno || 1), t), disc: "", amt: money(c.dost.iznos, t) });
  const descW = col.qty - 40 - col.desc;
  lines.forEach((l, i) => {
    const tl = d.wrap(l.title, "b", 9, descW), sl = l.sub ? d.wrap(l.sub, "r", 7.8, descW) : [];
    const h = 10 + tl.length * 11.5 + sl.length * 9.8;
    if (y + h > 760) { footer(); d.addPage(); y = 50; headRow(); }
    if (i % 2) d.rect(M, y, R - M, h, "#f4f6f8");
    let ty = y + 15;
    d.text(col.n, ty, String(i + 1), { size: 8.5, color: MUT });
    tl.forEach(s => { d.text(col.desc, ty, s, { font: "b", size: 9 }); ty += 11.5; });
    sl.forEach(s => { d.text(col.desc, ty - 1.5, s, { size: 7.8, color: MUT }); ty += 9.8; });
    d.text(col.qty, y + 15, l.qty, { size: 9, align: "right" }); d.text(col.unit, y + 15, l.unit, { size: 9 });
    d.text(col.price, y + 15, l.price, { size: 9, align: "right" }); if (anyDisc) d.text(col.disc, y + 15, l.disc, { size: 9, align: "right" });
    d.text(col.amt, y + 15, l.amt, { font: "b", size: 9, align: "right" });
    y += h;
  });
  d.line(M, y, R, y, LINE);
  // zbir
  if (y > 680) { footer(); d.addPage(); y = 50; }
  y += 20;
  const tot = [[t.sub, money(c.neto, t), false], [t.vat(String(c.ddv.pct).replace(".", ",")), money(c.porez, t), false]];
  tot.forEach(([a, b]) => { d.text(R - 130, y, a, { size: 9, color: MUT, align: "right" }); d.text(R - 4, y, b, { size: 9.5, align: "right" }); y += 15; });
  d.rect(R - 250, y - 4, 250, 26, INK);
  d.text(R - 130, y + 13, t.total, { font: "b", size: 10, color: "#ffffff", align: "right" });
  d.text(R - 6, y + 13.5, money(c.ukupno, t), { font: "h", size: 13, color: "#ffffff", align: "right" });
  y += 46;
  // napomene
  const notes = [t.montaza, t.validTxt(fmtDate(p.vaziDo)), t.pay];
  if (c.ddv.kind === "EUB") notes.push(t.EUB); else if (c.ddv.kind === "EX") notes.push(t.EX);
  if (p.napomena) notes.push(String(p.napomena));
  for (const n of notes) {
    const nl = d.wrap(n, "r", 8.8, R - M - 14);
    if (y + nl.length * 12 > 790) { footer(); d.addPage(); y = 50; }
    d.rect(M, y - 7, 3, 3, ACC);
    nl.forEach(s => { d.text(M + 12, y, s, { size: 8.8 }); y += 12; });
    y += 4;
  }
  y += 8;
  if (y < 780) d.text(M, y, t.thanks + "  ·  Gardex tim  ·  " + [firma.tel, email].filter(Boolean).join("  ·  "), { font: "b", size: 9, color: ACC });
  footer();
  return { buf: d.toBuffer({ title: t.title + " " + (p.broj || ""), author: firma.naziv || "RENE GROUP d.o.o." }), calc: c };
}

/* ---------------- kilometri (OpenStreetMap: Nominatim + OSRM) ---------------- */
const kmCache = new Map();
const UA = { "User-Agent": "GardexDashboard/1.0 (gardex@rene-group.com)", "Accept-Language": "sl,en" };
async function km(mesto, drzava, adresa) {
  try { return await kmRaw(mesto, drzava, adresa); }
  catch (e) { if (/fetch failed|aborted|timeout|ENOTFOUND|ECONN/i.test(e.message + (e.cause ? " " + e.cause.code : ""))) throw new Error("Servis za mape (OpenStreetMap) trenutno ne odgovara. Upiši km ručno."); throw e; }
}
async function kmRaw(mesto, drzava, adresa) {
  const q = [adresa, mesto].filter(Boolean).join(", ").trim(), cc = String(drzava || "").toLowerCase().slice(0, 2);
  if (!q) throw new Error("Upiši mesto isporuke.");
  const key = q.toLowerCase() + "|" + cc;
  if (kmCache.has(key)) return kmCache.get(key);
  const g = await fetch("https://nominatim.openstreetmap.org/search?" + new URLSearchParams({ q, format: "json", limit: "1", ...(cc ? { countrycodes: cc } : {}) }), { headers: UA, signal: AbortSignal.timeout(12000) });
  const gl = g.ok ? await g.json() : [];
  if (!gl.length) throw new Error("Ne nalazim mesto „" + q + "” na mapi. Proveri naziv ili upiši km ručno.");
  const to = gl[0];
  const r = await fetch(`https://router.project-osrm.org/route/v1/driving/${ORIGIN.lon},${ORIGIN.lat};${to.lon},${to.lat}?overview=false`, { headers: UA, signal: AbortSignal.timeout(15000) });
  const rj = r.ok ? await r.json() : {};
  const m = rj.routes && rj.routes[0] && rj.routes[0].distance;
  if (!m) throw new Error("Ruta nije izračunata. Upiši km ručno.");
  const out = { km: Math.ceil(m / 1000), od: ORIGIN.name, do: String(to.display_name || q).split(",").slice(0, 3).join(",").trim() };
  kmCache.set(key, out);
  return out;
}

/* ---------------- slanje i predračun ---------------- */
function createPonude({ store, gmail, mx, publicUrl }) {
  const cfgOf = () => ({ ...DEF, ...(store.get("settings", "ponude")?.data || {}) });
  const firmaOf = () => store.get("settings", "firma")?.data || {};
  const get = id => { const d = store.get("ponude", id); if (!d) throw Object.assign(new Error("Ponuda ne postoji"), { status: 404 }); return d.data; };
  function nextNo() {
    const y = new Date().getFullYear(), re = new RegExp("^PON-" + y + "-(\\d+)$"); let mx_ = 0;
    for (const d of store.list("ponude", { limit: 5000 }).docs) { const m = re.exec(d.data.broj || ""); if (m) mx_ = Math.max(mx_, +m[1]); }
    return "PON-" + y + "-" + String(mx_ + 1).padStart(4, "0");
  }
  const cfgWithMail = () => ({ ...cfgOf(), email: (gmail && gmail.email && gmail.email()) || "gardex@rene-group.com" });

  // pregled PDF-a pre slanja (broj još nije dodeljen)
  function preview(id) { const p = get(id); return pdf({ ...p, datum: p.datum || nowIso(), vaziDo: p.vaziDo || addDays(nowIso(), cfgOf().vaziDana) }, firmaOf(), cfgWithMail()).buf; }

  // b: {kanal: "email" | "poruka" | "link", to}
  async function send(id, b, who) {
    const p0 = get(id);
    if (p0.status === "poslata" && !b.ponovo) throw new Error("Ponuda je već poslata.");
    const cfg = cfgOf();
    const p = { ...p0, broj: p0.broj || nextNo(), datum: nowIso().slice(0, 10), vaziDo: p0.vaziDo && p0.vaziDo >= nowIso().slice(0, 10) ? p0.vaziDo : addDays(nowIso(), cfg.vaziDana) };
    const t = lang(p), out = pdf(p, firmaOf(), cfgWithMail());
    if (!out.calc.rows.length) throw new Error("Ponuda nema nijednu stavku sa količinom.");
    const token = p0.pdfToken || crypto.randomBytes(18).toString("base64url");
    const link = publicUrl + "/d/" + token, fname = (t.title.charAt(0) + t.title.slice(1).toLowerCase()) + "-" + p.broj + ".pdf";
    store.write([{ op: "set", path: "pdfs/" + token, data: { name: fname, data: out.buf.toString("base64"), createdAt: nowIso(), ponudaId: id } }], who);
    const msg = p.msgId ? store.get("msgs", p.msgId) : null, m = msg && msg.data;
    const kanal = b.kanal || (m && m.platforma !== "email" ? "poruka" : "email");
    let via = "", to = "";
    if (kanal === "email") {
      to = String(b.to || p.kupac?.email || (m && m.platforma === "email" ? (String(m.kontakt).match(/[^\s<>]+@[^\s<>]+/) || [""])[0] : "")).trim();
      if (!to) throw new Error("Nema mejla kupca. Upiši ga u ponudu ili pošalji link porukom.");
      if (!gmail || !gmail.connected()) throw new Error("Gmail nije povezan (Podešavanja → Poveži Gmail).");
      await gmail.send({ to, subject: t.subject(p.broj), body: t.mail((p.kupac?.ime || "").split(" ")[0], p.broj, link, fmtDate(p.vaziDo)), attachments: [{ filename: fname, mimeType: "application/pdf", content: out.buf.toString("base64") }] });
      via = "email";
    } else if (kanal === "poruka") {
      if (!m) throw new Error("Ponuda nije vezana za poruku kupca. Pošalji je mejlom ili kopiraj link.");
      // odgovor ide istim putem kao odobreni odgovori: WhatsApp odmah (server), Messenger/Instagram pri sledećoj proveri inbox agenta
      store.write([{ op: "merge", path: "msgs/" + p.msgId, data: { odgovor: t.msg(p.broj, link), status: "odobreno", odobrenoAt: nowIso(), greska: "", ponudaId: id } }], who);
      via = m.platforma; to = m.kontakt || m.kupac || "";
    } else via = "link";
    const ops = [{ op: "merge", path: "ponude/" + id, data: { broj: p.broj, datum: p.datum, vaziDo: p.vaziDo, status: "poslata", poslataAt: nowIso(), poslataVia: via, poslataNa: to, pdfToken: token, link, neto: out.calc.neto, ddvPct: out.calc.ddv.pct, ddvVrsta: out.calc.ddv.kind, ukupno: out.calc.ukupno, greska: "", odobrio: who, izmenjeno: nowIso() } }];
    if (p.leadId && store.get("leads", p.leadId)) ops.push({ op: "merge", path: "leads/" + p.leadId, data: { status: "ponuda", sledeciKorak: addDays(nowIso(), 3), odgovorenoAt: store.get("leads", p.leadId).data.odgovorenoAt || nowIso(), izmenjeno: nowIso() } });
    if (p.callId && store.get("calls", p.callId)) ops.push({ op: "merge", path: "calls/" + p.callId, data: { status: "ponuda_poslata", ponudaAt: nowIso(), sledeciKorak: addDays(nowIso(), 3), izmenjeno: nowIso() } });
    if (m && kanal === "email" && m.platforma === "email") ops.push({ op: "merge", path: "msgs/" + p.msgId, data: { status: "poslato", poslatoAt: nowIso(), odgovor: "Poslata ponuda " + p.broj + " (PDF) na " + to, ponudaId: id } });
    store.write(ops, who);
    return { ok: true, broj: p.broj, via, to, link, ukupno: out.calc.ukupno };
  }

  // kupac je prihvatio → predračun u Minimaxu (sa TRR i sklicem), mejlom kupcu ako ima mejl
  async function predracun(id, who) {
    if (!mx || !mx.configured) throw new Error("Minimax API nije podešen na serveru.");
    const p = get(id);
    if (p.predracunBroj) throw new Error("Predračun " + p.predracunBroj + " je već napravljen.");
    const c = calc(p, cfgOf()), k = p.kupac || {};
    const rows = c.rows.map(r => ({ name: r.naziv + (r.popust ? ` (-${r.popust} %)` : ""), qty: r.kol, net: r.iznos, gross: r2(r.iznos * (1 + c.ddv.pct / 100)), unit: r.jedinica || "kom" }));
    if (c.dost) rows.push({ name: `Dostava / Delivery ${c.dost.od} – ${c.dost.do} (${c.dost.kmUkupno} km)`, qty: 1, net: c.dost.iznos, gross: r2(c.dost.iznos * (1 + c.ddv.pct / 100)), unit: "kom" });
    const r = await mx.sale({ type: "P", name: k.firma || k.ime, address: k.adresa || "", postal: k.posta || "", city: k.mesto || "", country: k.drzava || "SI", vatId: k.pib || "", email: k.email || "", rows, note: "Ponudba / Quotation " + (p.broj || ""), dueDays: 8 });
    const token = crypto.randomBytes(18).toString("base64url"), docId = "mx-" + r.id, ops = [];
    if (r.pdf) ops.push({ op: "set", path: "pdfs/" + token, data: { name: "Predracun-" + r.number + ".pdf", data: r.pdf, createdAt: nowIso(), ponudaId: id } });
    ops.push({ op: "set", path: "docs/" + docId, data: { tip: "predracun", izvor: "minimax", broj: r.number, datum: nowIso(), ponudaId: id, ponudaBroj: p.broj || "", kupac: { ime: k.firma || k.ime || "", adresa: [k.adresa, [k.posta, k.mesto].filter(Boolean).join(" "), k.drzava].filter(Boolean).join(", "), tel: k.tel || "", pib: k.pib || "" }, stavke: rows.map(x => ({ naziv: x.name, kol: x.qty, bruto: x.gross })), ukupno: r.total, placeno: false, placenoAt: "", ddv: r.kind + " " + r.vatPercent + " %", pdfToken: r.pdf ? token : "" } });
    ops.push({ op: "merge", path: "ponude/" + id, data: { status: "prihvacena", prihvacenaAt: nowIso(), predracunId: docId, predracunBroj: r.number, predracunToken: r.pdf ? token : "", izmenjeno: nowIso() } });
    store.write(ops, who);
    let poslat = "";
    if (r.pdf && k.email && gmail && gmail.connected()) {
      try {
        await gmail.send({ to: k.email, subject: `Predračun ${r.number} – ponudba ${p.broj || ""} | Pro-forma invoice ${r.number} · GARDEX`, body: `Spoštovani,\n\nhvala za potrditev ponudbe ${p.broj || ""}. V priponki vam pošiljamo predračun št. ${r.number} s podatki za plačilo (TRR in sklic sta na predračunu).\n\n—\n\nThank you for confirming quotation ${p.broj || ""}. Please find attached pro-forma invoice no. ${r.number} with the payment details.\n\nLep pozdrav / Kind regards,\nGardex tim`, attachments: [{ filename: "Predracun-" + r.number + ".pdf", mimeType: "application/pdf", content: r.pdf }] });
        poslat = k.email;
        store.write([{ op: "merge", path: "ponude/" + id, data: { predracunPoslatNa: k.email, predracunPoslatAt: nowIso() } }], who);
      } catch (e) { store.write([{ op: "merge", path: "ponude/" + id, data: { greska: "Predračun napravljen, mejl nije poslat: " + e.message } }], who); }
    }
    return { ok: true, number: r.number, total: r.total, poslat, link: r.pdf ? publicUrl + "/d/" + token : "" };
  }

  return { preview, send, predracun, km, calc: p => calc(p, cfgOf()) };
}

module.exports = { createPonude, calc, ddvOf, pdf, km, EU_VAT };
