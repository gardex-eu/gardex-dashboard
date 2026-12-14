// PLANET GLOBAL: tri mesečne tabele (Flota, Logistika, Zarada po kombiju) – isti obračun kao u dashboardu,
// ovde za Excel koji server svako veče čuva na Drive.
"use strict";
const xlsx = require("./xlsx");

const N = v => { const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : 0; };
const addDays = (d, n) => { if (!d) return ""; const x = new Date(String(d).slice(0, 10) + "T12:00:00Z"); x.setUTCDate(x.getUTCDate() + (N(n) || 0)); return x.toISOString().slice(0, 10); };
const monthOf = o => String(o.month || (o.from && o.from.date) || o.orderDate || o.createdAt || "").slice(0, 7);
// "SI 1420 Trbovlje" → "SI-1420"; ako je upisan code, koristi ga
function code(stop) {
  if (!stop) return "";
  if (stop.code) return String(stop.code);
  const t = String(stop.city || stop.text || "").trim();
  let m = t.match(/\b([A-Z]{2})[\s-]*(\d{3,6})\b/); if (m) return m[1] + "-" + m[2];
  m = t.match(/^([A-Z]{2})[\s-]+([A-Z0-9]{2,8})/); if (m) return m[1] + "-" + m[2];
  return t.split("\n")[0].slice(0, 14);
}
const COSTS = [["plata", "Plata"], ["doprinosi", "Doprinosi"], ["amortizacija", "Amortizacija"], ["kazne", "Kazne"], ["servis", "Servis"], ["gume", "Gume"], ["ostalo", "Ostalo"]];

function logStatus(j, today) {
  const ok = j.carrierDocsOk || "";
  const due = ok ? addDays(ok, 45) : j.carrierDue || ""; // uvek 45 dana od potvrde dokumenata
  let st = "";
  if (due && !j.carrierPaid) { if (due < today) st = "late"; else if (addDays(today, 5) >= due) st = "soon"; }
  return { due, st };
}

function compute({ trips, jobs, vehicles, fuel, costs, shared, expenses = [], payroll = [], month, today }) {
  const veh = [...vehicles].sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "sl", { numeric: true }));
  const vName = id => veh.find(v => v.id === id);
  // Flota
  const T = trips.filter(t => monthOf(t) === month).sort((a, b) => String(a.orderDate || a.from?.date || "").localeCompare(String(b.orderDate || b.from?.date || "")));
  const groups = [];
  for (const v of [...veh, { id: "", name: "Bez vozila", plate: "" }]) {
    const rows = T.filter(t => (t.vehicleId || "") === v.id || (!v.id && !vName(t.vehicleId)));
    if (!rows.length) continue;
    groups.push({ vehicle: v, driver: v.driver || "", plate: v.plate || v.name || "", rows,
      kg: rows.reduce((a, t) => a + N(t.weightKg), 0), eur: rows.reduce((a, t) => a + N(t.price), 0),
      open: rows.filter(t => !t.paid).reduce((a, t) => a + N(t.price), 0) });
  }
  // Logistika
  const J = jobs.filter(j => monthOf(j) === month).sort((a, b) => String(a.no || "").localeCompare(String(b.no || ""), "sl", { numeric: true }));
  // Zarada po kombiju
  const sh = (shared && shared.items) || [];
  // Troškovnik: troškovi sa kombijem idu tom kombiju, troškovi firme (bez kombija) dele se kao zajednički
  const EX = (expenses || []).filter(e => e.kind === "cost" && e.month === month && (e.currency || "EUR") === "EUR");
  const tkFirm = EX.filter(e => !e.vehicleId).reduce((a, e) => a + N(e.amount), 0);
  const shTotal = sh.reduce((a, x) => a + N(x.amount), 0), share = veh.length ? (shTotal + tkFirm) / veh.length : 0;
  const zarada = veh.map(v => {
    const c = costs[month + "_" + v.id] || {};
    const tr = T.filter(t => t.vehicleId === v.id);
    const gor = fuel.filter(f => f.vehicleId === v.id && String(f.month || f.date || "").slice(0, 7) === month && (!f.currency || f.currency === "EUR")).reduce((a, f) => a + N(f.total), 0);
    // plata iz obračuna vozača (kartica vozača u Troškovniku), kad u Zaradi nije upisana ručno; samo isplaćeni obračuni
    const pr = (payroll || []).find(p => p.month === month && p.paidAt && String(p.driver || "").trim() === String(v.driver || "").trim() && v.driver);
    const plAuto = pr ? N(pr.period) + (pr.items || []).filter(x => x.type === "plus").reduce((a, x) => a + N(x.amount), 0) : 0;
    const vals = Object.fromEntries(COSTS.map(([k]) => [k, c[k] !== undefined && c[k] !== "" ? N(c[k]) : (k === "amortizacija" ? N(v.amort) : k === "plata" ? plAuto : 0)]));
    const tk = EX.filter(e => e.vehicleId === v.id).reduce((a, e) => a + N(e.amount), 0);
    const cost = Object.values(vals).reduce((a, x) => a + x, 0) + gor + tk + share;
    const prihod = tr.reduce((a, t) => a + N(t.price), 0);
    return { v, ture: tr.length, prihod, ...vals, gorivo: gor, troskovnik: tk, share, cost, zarada: prihod - cost };
  });
  return { groups, jobs: J, zarada, shared: tkFirm ? [...sh, { name: "Troškovnik: troškovi firme (bez kombija)", amount: Math.round(tkFirm * 100) / 100 }] : sh, shTotal: shTotal + tkFirm, share, today };
}

/* ---------- Excel ---------- */
const BLACK = "111214", GOLD = "C9A24A", GOLDL = "F4EAD2", CREAM = "FBF8F1", INPUT = "FFF6BF", GREEN = "DDF3E4", RED = "F9D2CE", REDROW = "F28B82", YEL = "FFE9A8";
const EUR = '#,##0 "€";-#,##0 "€";"-"', KG = '#,##0;-#,##0;"-"';
const S = {
  title: { font: { b: true, sz: 14, color: GOLD }, fill: BLACK, align: { v: "center", indent: 1 } },
  titleFill: { fill: BLACK },
  note: { font: { i: true, sz: 9, color: "5F5E5A" }, align: { v: "center", wrap: true, indent: 1 } },
  head: { font: { b: true, color: BLACK }, fill: GOLD, border: 1, align: { h: "center", v: "center", wrap: true } },
  group: { font: { b: true }, fill: GOLDL, border: 1 },
  tot: (fmt, extra) => ({ font: { b: true, sz: 11, color: GOLD }, fill: BLACK, numFmt: fmt, ...(extra || {}) }),
};
const cellS = (bg, o = {}) => ({ border: 1, fill: bg || undefined, font: { b: !!o.b, color: o.color || (o.blue ? "0000FF" : "000000") }, numFmt: o.fmt, align: o.c ? { h: "center" } : undefined });
const mon = m => { const MN = ["januar", "februar", "mart", "april", "maj", "jun", "jul", "avgust", "septembar", "oktobar", "novembar", "decembar"]; return MN[+m.slice(5, 7) - 1] + " " + m.slice(0, 4); };

function titleRows(text, note, n) {
  const t = { h: 30, cells: [{ v: text, s: S.title }, ...Array(n - 1).fill({ s: S.titleFill })] };
  const nt = { h: 30, cells: [{ v: note, s: S.note }] };
  return [t, nt];
}
const yn = (v, bg) => ({ v: v ? "DA" : "NE", s: { border: 1, fill: v ? GREEN : RED, font: { b: true, color: v ? "1D7A46" : "B42318" }, align: { h: "center" } } });

function sheetFlota(d, month) {
  const H = ["Datum naloga", "Vozač", "Kombi", "Kg", "Cena €", "Utovar", "Istovar", "Nalogodavac", "Referenca naloga", "Naš račun br.", "Naplaćeno", "Datum naplate"];
  const n = H.length, rows = titleRows(`PLANET GLOBAL · Flota · ${mon(month)}`, "Jedan red = jedan transportni nalog, grupisano po vozaču. Žuta polja (račun, naplaćeno, datum naplate) se upisuju u dashboardu.", n);
  const merges = [`A1:L1`, `A2:L2`];
  rows.push({ h: 32, cells: H.map(v => ({ v, s: S.head })) });
  let kg = 0, eur = 0, open = 0;
  for (const g of d.groups) {
    const r = rows.length + 1; merges.push(`A${r}:L${r}`);
    rows.push({ cells: [{ v: g.driver ? `${g.driver} · ${g.plate}` : g.plate, s: S.group }, ...Array(n - 1).fill({ s: S.group })] });
    g.rows.forEach((t, i) => {
      const bg = i % 2 ? CREAM : null;
      rows.push({ cells: [
        { v: t.orderDate || t.from?.date, date: true, s: { ...cellS(bg, { blue: 1, c: 1 }), numFmt: "date" } }, { v: g.driver, s: cellS(bg) }, { v: g.plate, s: cellS(bg) },
        { v: N(t.weightKg) || null, s: cellS(bg, { blue: 1, fmt: KG }) }, { v: N(t.price) || null, s: cellS(bg, { blue: 1, fmt: EUR }) },
        { v: code(t.from), s: cellS(bg, { blue: 1, c: 1 }) }, { v: code(t.to), s: cellS(bg, { blue: 1, c: 1 }) },
        { v: t.client?.name || "", s: cellS(bg, { blue: 1 }) }, { v: t.orderNo || "", s: cellS(bg, { blue: 1 }) },
        { v: t.invoiceNo || "", s: cellS(INPUT, { blue: 1 }) }, yn(!!t.paid), { v: t.paid ? (t.paidAt || "") : "", date: true, s: { ...cellS(INPUT, { blue: 1, c: 1 }), numFmt: "date" } }] });
    });
    const r2 = rows.length + 1; merges.push(`A${r2}:C${r2}`);
    rows.push({ cells: [{ v: `Zbir ${g.driver || g.plate}`, s: S.group }, { s: S.group }, { s: S.group }, { v: g.kg, s: { ...S.group, numFmt: KG } }, { v: g.eur, s: { ...S.group, numFmt: EUR } }, { v: `${g.rows.length} tura`, s: S.group }, { s: S.group }, { v: `Nenaplaćeno: ${Math.round(g.open).toLocaleString("de-DE")} €`, s: S.group }, ...Array(4).fill({ s: S.group })] });
    rows.push({ cells: [] });
    kg += g.kg; eur += g.eur; open += g.open;
  }
  if (!d.groups.length) rows.push({ cells: [{ v: "Nema tura u ovom mesecu.", s: S.note }] });
  const rt = rows.length + 1; merges.push(`A${rt}:C${rt}`);
  rows.push({ h: 20, cells: [{ v: "UKUPNO MESEC", s: S.tot() }, { s: S.tot() }, { s: S.tot() }, { v: kg, s: S.tot(KG) }, { v: eur, s: S.tot(EUR) }, { s: S.tot() }, { s: S.tot() }, { v: `Nenaplaćeno ukupno: ${Math.round(open).toLocaleString("de-DE")} €`, s: S.tot() }, ...Array(4).fill({ s: S.tot() })] });
  return { name: "Flota", widths: [13, 12, 11, 9, 11, 11, 11, 30, 18, 14, 11, 13], rows, merges, freezeRow: 3 };
}

function sheetLog(d, month) {
  const H = ["Naš br.", "Datum naloga", "Kg", "Cena € (klijent)", "Utovar", "Istovar", "Nalogodavac", "Referenca naloga", "Naš račun br.", "Naplaćeno", "Prodato kome", "Prodajna cena €", "Profit €", "CUT €", "Dokumenti primljeni", "Odobreno / knjiženo", "Rok plaćanja", "Platili prevozniku"];
  const n = H.length, rows = titleRows(`PLANET GLOBAL · Logistika · ${mon(month)}`, "Jedan red = jedan posao. Profit = cena − prodajna cena. CUT = plaćamo onome ko je dao turu, odbija se od profita. Rok = odobreno + rok prevoznika (45 dana). Crveno: rok je prošao, a prevoznik nije plaćen. Žuto: do roka 5 dana ili manje.", n);
  const merges = [`A1:R1`, `A2:R2`];
  rows.push({ h: 32, cells: H.map(v => ({ v, s: S.head })) });
  let cut = 0, kg = 0, eur = 0, sell = 0, prof = 0, owed = 0, weOwe = 0;
  d.jobs.forEach((j, i) => {
    const { due, st } = logStatus(j, d.today);
    const bg = st === "late" ? REDROW : st === "soon" ? YEL : i % 2 ? CREAM : null;
    const pen = N(j.carrierPenalty), inBg = st ? bg : INPUT, p = N(j.sellPrice) ? N(j.price) - (N(j.sellPrice) - pen) : null; // kazna prevozniku umanjuje trošak
    const o = st === "late" ? { b: 1, color: "7A0E07" } : {};
    rows.push({ cells: [
      { v: j.no || "", s: cellS(bg, { b: 1, ...o }) }, { v: j.orderDate || j.from?.date, date: true, s: { ...cellS(bg, { blue: !st, c: 1, ...o }), numFmt: "date" } },
      { v: N(j.weightKg) || null, s: cellS(bg, { blue: !st, fmt: KG, ...o }) }, { v: N(j.price) || null, s: cellS(bg, { blue: !st, fmt: EUR, ...o }) },
      { v: code(j.from), s: cellS(bg, { blue: !st, c: 1, ...o }) }, { v: code(j.to), s: cellS(bg, { blue: !st, c: 1, ...o }) },
      { v: j.client?.name || "", s: cellS(bg, { blue: !st, ...o }) }, { v: j.orderNo || "", s: cellS(bg, { blue: !st, ...o }) },
      { v: j.invoiceNo || "", s: cellS(inBg, { blue: !st, ...o }) }, st ? { v: j.clientPaid ? "DA" : "NE", s: cellS(bg, { c: 1, ...o }) } : yn(!!j.clientPaid),
      { v: j.carrier?.name || "", s: cellS(inBg, { blue: !st, ...o }) }, { v: N(j.sellPrice) || null, s: cellS(inBg, { blue: !st, fmt: EUR, ...o }) },
      { v: p, s: cellS(bg, { b: 1, fmt: EUR, ...o }) }, { v: N(j.cut) || null, s: cellS(inBg, { blue: !st, fmt: EUR, ...o }) }, { v: j.carrierDocsAt || "", date: true, s: { ...cellS(bg, { blue: !st, c: 1, ...o }), numFmt: "date" } },
      { v: j.carrierDocsOk || "", date: true, s: { ...cellS(inBg, { blue: !st, c: 1, ...o }), numFmt: "date" } }, { v: due, date: true, s: { ...cellS(bg, { b: 1, c: 1, ...o }), numFmt: "date" } },
      st ? { v: j.carrierPaid ? "DA" : "NE", s: cellS(bg, { c: 1, ...o }) } : yn(!!j.carrierPaid)] });
    kg += N(j.weightKg); eur += N(j.price); sell += N(j.sellPrice); prof += p || 0; cut += N(j.cut);
    if (!j.clientPaid) owed += N(j.price); if (!j.carrierPaid) weOwe += Math.max(0, N(j.sellPrice) - pen);
  });
  if (!d.jobs.length) rows.push({ cells: [{ v: "Nema poslova u ovom mesecu.", s: S.note }] });
  rows.push({ cells: [] });
  rows.push({ h: 20, cells: [{ v: "UKUPNO MESEC", s: S.tot() }, { s: S.tot() }, { v: kg, s: S.tot(KG) }, { v: eur, s: S.tot(EUR) }, { s: S.tot() }, { s: S.tot() }, { v: `Klijenti duguju: ${Math.round(owed).toLocaleString("de-DE")} €`, s: S.tot() }, ...Array(4).fill({ s: S.tot() }), { v: sell, s: S.tot(EUR) }, { v: prof, s: S.tot(EUR) }, { v: cut, s: S.tot(EUR) }, { v: `Posle CUT: ${Math.round(prof - cut).toLocaleString("de-DE")} € · Mi dugujemo: ${Math.round(weOwe).toLocaleString("de-DE")} €`, s: S.tot() }, ...Array(3).fill({ s: S.tot() })] });
  return { name: "Logistika", widths: [13, 12, 8, 11, 10, 10, 26, 15, 13, 10, 26, 11, 10, 10, 12, 12, 13, 11], rows, merges, freezeRow: 3 };
}

function sheetZarada(d, month) {
  const H = ["Kombi", "Vozač", "Broj tura", "Prihod €", "Plata €", "Doprinosi €", "Amortizacija €", "Gorivo €", "Troškovnik €", "Kazne €", "Servis €", "Gume €", "Ostalo €", "Udeo zajedničkih €", "Ukupno troškovi €", "Zarada €"];
  const n = H.length, rows = titleRows(`PLANET GLOBAL · Zarada po kombiju · ${mon(month)}`, "Prihod i broj tura iz Flote, gorivo iz kartice Gorivo, Troškovnik iz kartice Troškovnik, ostali troškovi se upisuju u dashboardu. Zajednički troškovi se dele jednako na sve kombije.", n);
  const merges = [`A1:P1`, `A2:P2`];
  rows.push({ h: 32, cells: H.map(v => ({ v, s: S.head })) });
  const sum = {};
  d.zarada.forEach((z, i) => {
    const bg = i % 2 ? CREAM : null;
    const k = ["ture", "prihod", "plata", "doprinosi", "amortizacija", "gorivo", "troskovnik", "kazne", "servis", "gume", "ostalo", "share", "cost", "zarada"];
    for (const x of k) sum[x] = (sum[x] || 0) + z[x];
    rows.push({ cells: [
      { v: z.v.plate || z.v.name, s: cellS(bg, { b: 1 }) }, { v: z.v.driver || "", s: cellS(bg) }, { v: z.ture, s: cellS(bg, { c: 1, fmt: KG }) },
      { v: z.prihod, s: cellS(bg, { fmt: EUR, color: "008000" }) },
      ...["plata", "doprinosi", "amortizacija"].map(x => ({ v: z[x], s: cellS(INPUT, { blue: 1, fmt: EUR }) })),
      { v: z.gorivo, s: cellS(bg, { fmt: EUR, color: "008000" }) }, { v: z.troskovnik, s: cellS(bg, { fmt: EUR, color: "008000" }) },
      ...["kazne", "servis", "gume", "ostalo"].map(x => ({ v: z[x], s: cellS(INPUT, { blue: 1, fmt: EUR }) })),
      { v: z.share, s: cellS(bg, { fmt: EUR }) }, { v: z.cost, s: cellS(bg, { b: 1, fmt: EUR }) },
      { v: z.zarada, s: { border: 1, numFmt: EUR, fill: z.zarada < 0 ? RED : z.zarada > 0 ? GREEN : bg || undefined, font: { b: true, color: z.zarada < 0 ? "B42318" : "1D7A46" } } }] });
  });
  rows.push({ h: 20, cells: [{ v: "UKUPNO FIRMA", s: S.tot() }, { s: S.tot() }, { v: sum.ture || 0, s: S.tot(KG) }, ...["prihod", "plata", "doprinosi", "amortizacija", "gorivo", "troskovnik", "kazne", "servis", "gume", "ostalo", "share", "cost", "zarada"].map(x => ({ v: sum[x] || 0, s: S.tot(EUR) }))] });
  rows.push({ cells: [] }); rows.push({ cells: [] });
  let r = rows.length + 1; merges.push(`A${r}:D${r}`);
  rows.push({ h: 22, cells: [{ v: "ZAJEDNIČKI TROŠKOVI", s: { font: { b: true, sz: 11, color: GOLD }, fill: BLACK } }, { s: S.titleFill }, { s: S.titleFill }, { s: S.titleFill }] });
  r = rows.length + 1; merges.push(`A${r}:B${r}`);
  rows.push({ cells: [{ v: "Stavka", s: S.head }, { s: S.head }, { v: "Iznos €", s: S.head }, { v: "Po kombiju €", s: S.head }] });
  const nv = d.zarada.length || 1;
  for (const it of d.shared) {
    r = rows.length + 1; merges.push(`A${r}:B${r}`);
    rows.push({ cells: [{ v: it.name || "", s: cellS(INPUT, { blue: 1 }) }, { s: cellS(INPUT) }, { v: N(it.amount), s: cellS(INPUT, { blue: 1, fmt: EUR }) }, { v: N(it.amount) / nv, s: cellS(null, { fmt: EUR }) }] });
  }
  r = rows.length + 1; merges.push(`A${r}:B${r}`);
  rows.push({ cells: [{ v: "Ukupno zajednički", s: S.group }, { s: S.group }, { v: d.shTotal, s: { ...S.group, numFmt: EUR } }, { v: d.share, s: { ...S.group, numFmt: EUR } }] });
  return { name: "Zarada po kombiju", widths: [12, 11, 9, 11, 10, 11, 12, 10, 11, 9, 9, 9, 9, 12, 13, 12], rows, merges, freezeRow: 3 };
}

function workbook(data, month) {
  const d = compute({ ...data, month });
  return xlsx.build([sheetFlota(d, month), sheetLog(d, month), sheetZarada(d, month)]);
}

// tri posebna fajla (svaka tabela svoj Excel), da se sa svake kartice otvara pravi
function workbooks(data, month) {
  const d = compute({ ...data, month });
  return { flota: xlsx.build([sheetFlota(d, month)]), logistika: xlsx.build([sheetLog(d, month)]), zarada: xlsx.build([sheetZarada(d, month)]) };
}

module.exports = { compute, workbook, workbooks, code, logStatus, monthOf, COSTS };
