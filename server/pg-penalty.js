"use strict";
/* Kazna prevozniku (PLANET GLOBAL, Logistika): CMR i račun moraju stići preko linka u roku od 24 h posle istovara.
   Ako ne stignu: −30 € na poslu (ostaje i kad dokumenti stignu kasnije) + CREDIT NOTE −30 € u PDF-u,
   u istom Drive folderu kao CMR i račun prevoznika. */
const DOCS_HOURS = 24, PENALTY = 30;
const START = Date.parse("2026-12-14T15:00:00Z"); // samo rokovi koji ističu posle uvođenja pravila
const CO = ["PLANET GLOBAL d.o.o.", "Lucan 38, 6320 Portoroz, Slovenia", "VAT ID: SI88863425 · Reg. no.: 8664129000", "planetglobal.dispo@gmail.com"];

function docsDeadline(j) {
  const t = j.track || {};
  if (t.deliveredAt) return Date.parse(t.deliveredAt) + DOCS_HOURS * 36e5;
  if (j.to?.date) return Date.parse(j.to.date + "T23:59:00+01:00") + DOCS_HOURS * 36e5; // bez potvrde istovara: od kraja dana istovara
  return NaN;
}
function docsOkBy(j, deadline) {
  const t = j.track || {}, first = l => Math.min(...(l || []).map(f => Date.parse(f.at)).filter(Number.isFinite));
  if ((t.cmr || []).length && (t.invoice || []).length && Math.max(first(t.cmr), first(t.invoice)) <= deadline) return true;
  if (j.carrierDocsAt && Date.parse(j.carrierDocsAt + "T23:59:59+01:00") <= deadline) return true; // invoice mejl (samo datum)
  return false;
}
// jednostavan PDF (Helvetica, WinAnsi): latinica sa kvačicama se piše bez kvačica (č → c), umlauti ostaju
function pdfText(s) {
  const map = { "€": "\x80", "–": "\x96", "—": "\x97", "’": "\x92", "“": "\x93", "”": "\x94", "•": "\x95" };
  let out = "";
  for (const ch of String(s ?? "")) {
    if (map[ch]) { out += map[ch]; continue; }
    const c = ch.codePointAt(0);
    if (c < 256) { out += ch; continue; }
    const b = ch.normalize("NFD").replace(/[̀-ͯ]/g, ""); out += b.length === 1 && b.codePointAt(0) < 256 ? b : (ch === "đ" ? "dj" : ch === "Đ" ? "Dj" : "?");
  }
  return out.replace(/[\\()]/g, m => "\\" + m);
}
function makePdf(lines) { // lines: [{t, x, y, size, bold}]
  const ops = ["BT"];
  for (const l of lines) ops.push(`/${l.bold ? "F2" : "F1"} ${l.size || 10} Tf 1 0 0 1 ${l.x} ${l.y} Tm (${pdfText(l.t)}) Tj`);
  ops.push("ET");
  const rules = lines.filter(l => l.rule).map(l => `${l.x} ${l.y} m ${l.x2} ${l.y} l S`).join("\n");
  const content = Buffer.from(ops.join("\n") + "\n0.6 w\n" + rules + "\n", "latin1");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    null,
  ];
  const parts = [Buffer.from("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n", "latin1")], offs = [];
  let len = parts[0].length;
  objs.forEach((o, i) => {
    const b = o === null ? Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< /Length ${content.length} >>\nstream\n`, "latin1"), content, Buffer.from("endstream\nendobj\n", "latin1")]) : Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, "latin1");
    offs.push(len); parts.push(b); len += b.length;
  });
  const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("") + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  parts.push(Buffer.from(xref, "latin1"));
  return Buffer.concat(parts);
}
const dmy = ms => { const d = new Date(ms); const p = d.toLocaleString("sv-SE", { timeZone: "Europe/Ljubljana" }); return p.slice(8, 10) + "." + p.slice(5, 7) + "." + p.slice(0, 4) + " " + p.slice(11, 16); };
const eur = n => (Math.round(n * 100) / 100).toFixed(2).replace(".", ",") + " EUR";
function creditNotePdf(j, cnNo, deadline) {
  const L = [], y0 = 790; let y = y0;
  const add = (t, o = {}) => { L.push({ t, x: o.x ?? 50, y: o.y ?? y, size: o.size, bold: o.bold }); };
  CO.forEach((t, i) => add(t, { y: y0 - i * 13, bold: i === 0, size: i === 0 ? 13 : 9 }));
  add("CREDIT NOTE", { x: 400, y: y0, bold: true, size: 18 });
  add("No. " + cnNo, { x: 400, y: y0 - 20, size: 10 });
  add("Date: " + dmy(Date.now()).slice(0, 10), { x: 400, y: y0 - 34, size: 10 });
  y = 700; add("To (carrier):", { bold: true, size: 10 }); y -= 14;
  for (const t of [j.carrier?.name, ...(String(j.carrier?.address || "").split(/\n|, (?=\d)/)), j.carrier?.vat ? "VAT ID: " + j.carrier.vat : ""].filter(Boolean)) { add(t, { size: 10 }); y -= 13; }
  y -= 14; L.push({ rule: true, x: 50, x2: 545, y });
  y -= 22; add("Transport order: " + (j.no || ""), { size: 10, bold: true });
  y -= 14; add("Route: " + [j.from?.city, j.to?.city].filter(Boolean).map(s => String(s).split("\n")[0]).join(" - ") + (j.from?.date ? "  ·  loading " + j.from.date.split("-").reverse().join(".") : ""), { size: 10 });
  if (j.carrier?.truck) { y -= 14; add("Truck: " + j.carrier.truck, { size: 10 }); }
  y -= 30; add("Description", { bold: true, size: 10 }); add("Amount", { x: 470, bold: true, size: 10 });
  y -= 6; L.push({ rule: true, x: 50, x2: 545, y });
  y -= 16; add("Missing status - CMR and invoice not received within " + DOCS_HOURS + " hours after unloading", { size: 10 }); add("-" + eur(PENALTY), { x: 470, size: 10, bold: true });
  y -= 13; add(((j.track || {}).deliveredAt ? "Unloading confirmed: " + dmy(Date.parse(j.track.deliveredAt)) : "Unloading date: " + String(j.to?.date || "").split("-").reverse().join(".")) + "  ·  deadline: " + dmy(deadline), { size: 9 });
  y -= 10; L.push({ rule: true, x: 50, x2: 545, y });
  y -= 18; add("Total:", { x: 380, bold: true, size: 11 }); add("-" + eur(PENALTY), { x: 470, bold: true, size: 11 });
  const price = Number(j.sellPrice) || 0;
  if (price) { y -= 30; add("Agreed order price: " + eur(price) + "   ·   Deduction: -" + eur(PENALTY) + "   ·   Amount payable: " + eur(price - PENALTY), { size: 10 }); }
  y -= 26;
  for (const t of ["As stated in the transport order, the CMR and the invoice must be uploaded via the order link within " + DOCS_HOURS + " hours", "after unloading. They were not received in time, so EUR " + PENALTY + " is deducted from the agreed order price.", "This deduction remains even if the documents are sent later. Please take it into account in your invoice."]) { add(t, { size: 9 }); y -= 12; }
  y -= 24; add("PLANET GLOBAL d.o.o.", { bold: true, size: 10 });
  return makePdf(L);
}
module.exports = { DOCS_HOURS, PENALTY, START, docsDeadline, docsOkBy, creditNotePdf, makePdf };
