// Mali PDF generator bez spoljnih paketa: A4 strane, tekst (TrueType fontovi sa svim našim slovima),
// linije i pravougaonici. Font se ugrađuje samo sa znakovima koji su korišćeni (podskup), pa je PDF mali.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");

/* ---------------- TrueType ---------------- */
const FONT_DIR = path.join(__dirname, "fonts");
const fontCache = {};

function loadFont(file) {
  if (fontCache[file]) return fontCache[file];
  const b = fs.readFileSync(path.join(FONT_DIR, file));
  const n = b.readUInt16BE(4), tables = {};
  for (let i = 0; i < n; i++) {
    const o = 12 + i * 16;
    tables[b.toString("latin1", o, o + 4)] = { off: b.readUInt32BE(o + 8), len: b.readUInt32BE(o + 12) };
  }
  const T = k => { if (!tables[k]) throw new Error("Font " + file + " nema tabelu " + k); return tables[k]; };
  const head = T("head").off, hhea = T("hhea").off, maxp = T("maxp").off;
  const upm = b.readUInt16BE(head + 18), locFmt = b.readInt16BE(head + 50);
  const bbox = [b.readInt16BE(head + 36), b.readInt16BE(head + 38), b.readInt16BE(head + 40), b.readInt16BE(head + 42)];
  const ascent = b.readInt16BE(hhea + 4), descent = b.readInt16BE(hhea + 6), nHM = b.readUInt16BE(hhea + 34);
  const numGlyphs = b.readUInt16BE(maxp + 4);
  const hmtx = T("hmtx").off, adv = new Uint16Array(numGlyphs);
  for (let g = 0; g < numGlyphs; g++) adv[g] = b.readUInt16BE(hmtx + 4 * Math.min(g, nHM - 1));
  const loca = T("loca").off, glyf = T("glyf").off;
  const gOff = g => locFmt ? b.readUInt32BE(loca + 4 * g) : b.readUInt16BE(loca + 2 * g) * 2;
  // cmap: format 12 (pun Unicode) ili 4 (BMP), Windows Unicode
  const cmapOff = T("cmap").off, map = new Map();
  const nSub = b.readUInt16BE(cmapOff + 2); let best = null;
  for (let i = 0; i < nSub; i++) {
    const o = cmapOff + 4 + i * 8, pid = b.readUInt16BE(o), eid = b.readUInt16BE(o + 2), so = cmapOff + b.readUInt32BE(o + 4), fmt = b.readUInt16BE(so);
    if (pid === 3 && (eid === 10 || eid === 1) && (fmt === 12 || fmt === 4)) { if (!best || fmt === 12) best = { so, fmt }; }
  }
  if (!best) throw new Error("Font " + file + " nema Unicode cmap");
  if (best.fmt === 4) {
    const so = best.so, seg = b.readUInt16BE(so + 6) / 2, ends = so + 14, starts = ends + seg * 2 + 2, deltas = starts + seg * 2, ranges = deltas + seg * 2;
    for (let s = 0; s < seg; s++) {
      const e = b.readUInt16BE(ends + 2 * s), st = b.readUInt16BE(starts + 2 * s), d = b.readInt16BE(deltas + 2 * s), ro = b.readUInt16BE(ranges + 2 * s);
      for (let c = st; c <= e && c !== 0xffff; c++) {
        let g;
        if (!ro) g = (c + d) & 0xffff;
        else { const p = ranges + 2 * s + ro + 2 * (c - st); g = b.readUInt16BE(p); if (g) g = (g + d) & 0xffff; }
        if (g) map.set(c, g);
      }
    }
  } else {
    const so = best.so, ng = b.readUInt32BE(so + 12);
    for (let i = 0; i < ng; i++) {
      const o = so + 16 + i * 12, st = b.readUInt32BE(o), e = b.readUInt32BE(o + 4), g0 = b.readUInt32BE(o + 8);
      for (let c = st; c <= e; c++) map.set(c, g0 + (c - st));
    }
  }
  const f = { file, b, tables, upm, bbox, ascent, descent, numGlyphs, adv, gOff, glyf, map, name: file.replace(/\.ttf$/i, "").replace(/[^A-Za-z0-9-]/g, "") };
  f.gid = cp => map.get(cp) || map.get(0xfffd) || map.get(0x3f) || 0;
  f.width = (str, size) => { let w = 0; for (const ch of String(str)) w += adv[f.gid(ch.codePointAt(0))]; return w * size / upm; };
  fontCache[file] = f;
  return f;
}

// podskup fonta: isti ID-jevi znakova, ali prazni svi koji nisu korišćeni
function subsetFont(f, used) {
  const b = f.b, all = new Set([0, ...used]);
  const stack = [...all];
  while (stack.length) { // složeni znakovi (č = c + ˇ) vuku svoje delove
    const g = stack.pop(), s = f.glyf + f.gOff(g), e = f.glyf + f.gOff(g + 1);
    if (e - s < 10 || b.readInt16BE(s) >= 0) continue;
    let p = s + 10, more = true;
    while (more) {
      const flags = b.readUInt16BE(p), c = b.readUInt16BE(p + 2);
      if (!all.has(c)) { all.add(c); stack.push(c); }
      p += 4 + ((flags & 1) ? 4 : 2) + ((flags & 8) ? 2 : (flags & 0x40) ? 4 : (flags & 0x80) ? 8 : 0);
      more = !!(flags & 0x20);
    }
  }
  const parts = [], loca = Buffer.alloc(4 * (f.numGlyphs + 1)); let pos = 0;
  for (let g = 0; g < f.numGlyphs; g++) {
    loca.writeUInt32BE(pos, 4 * g);
    if (!all.has(g)) continue;
    const s = f.glyf + f.gOff(g), e = f.glyf + f.gOff(g + 1);
    if (e > s) { const d = b.subarray(s, e); parts.push(d); pos += d.length; const padN = (4 - (d.length % 4)) % 4; if (padN) { parts.push(Buffer.alloc(padN)); pos += padN; } }
  }
  loca.writeUInt32BE(pos, 4 * f.numGlyphs);
  const tab = k => f.tables[k] ? Buffer.from(b.subarray(f.tables[k].off, f.tables[k].off + f.tables[k].len)) : null;
  const head = tab("head"); head.writeUInt32BE(0, 8); head.writeInt16BE(1, 50);
  const out = { head, hhea: tab("hhea"), maxp: tab("maxp"), hmtx: tab("hmtx"), loca, glyf: Buffer.concat(parts) };
  for (const k of ["cvt ", "fpgm", "prep"]) { const t = tab(k); if (t) out[k] = t; }
  const names = Object.keys(out).sort(), nt = names.length;
  let es = 0; while ((1 << (es + 1)) <= nt) es++;
  const dir = Buffer.alloc(12 + 16 * nt);
  dir.writeUInt32BE(0x00010000, 0); dir.writeUInt16BE(nt, 4); dir.writeUInt16BE(16 << es, 6); dir.writeUInt16BE(es, 8); dir.writeUInt16BE(nt * 16 - (16 << es), 10);
  const sum = buf => { let s = 0; const p = Buffer.concat([buf, Buffer.alloc((4 - buf.length % 4) % 4)]); for (let i = 0; i < p.length; i += 4) s = (s + p.readUInt32BE(i)) >>> 0; return s; };
  let off = dir.length; const bodies = [];
  names.forEach((k, i) => {
    const t = out[k], o = 12 + 16 * i;
    dir.write(k, o, 4, "latin1"); dir.writeUInt32BE(sum(t), o + 4); dir.writeUInt32BE(off, o + 8); dir.writeUInt32BE(t.length, o + 12);
    const padded = Buffer.concat([t, Buffer.alloc((4 - t.length % 4) % 4)]); bodies.push(padded); off += padded.length;
  });
  return Buffer.concat([dir, ...bodies]);
}

/* ---------------- dokument ---------------- */
const A4 = [595.28, 841.89];
const n2 = v => (Math.round(v * 100) / 100).toString();
function rgb(c) {
  if (Array.isArray(c)) return c;
  const h = String(c || "#000").replace("#", ""); const x = h.length === 3 ? h.split("").map(z => z + z).join("") : h;
  return [0, 2, 4].map(i => parseInt(x.slice(i, i + 2), 16) / 255);
}

class Doc {
  constructor(fonts) {
    this.fonts = {}; this.used = {};
    for (const [k, file] of Object.entries(fonts)) { this.fonts[k] = loadFont(file); this.used[k] = new Map(); }
    this.pages = []; this.addPage();
  }
  get W() { return A4[0]; } get H() { return A4[1]; }
  addPage() { this.page = []; this.pages.push(this.page); return this; }
  width(str, font, size) { return this.fonts[font].width(str, size); }
  // y = rastojanje od vrha strane do osnovne linije teksta
  text(x, y, str, o = {}) {
    str = String(str ?? ""); if (!str) return;
    const fk = o.font || "r", f = this.fonts[fk], size = o.size || 10;
    if (o.align === "right") x -= f.width(str, size); else if (o.align === "center") x -= f.width(str, size) / 2;
    let hex = "";
    for (const ch of str) { const cp = ch.codePointAt(0), g = f.gid(cp); if (!this.used[fk].has(g)) this.used[fk].set(g, cp); hex += g.toString(16).padStart(4, "0"); }
    const [r, gg, bb] = rgb(o.color || "#111111");
    this.page.push(`BT ${n2(r)} ${n2(gg)} ${n2(bb)} rg /F${fk} ${n2(size)} Tf ${n2(x)} ${n2(this.H - y)} Td <${hex}> Tj ET`);
  }
  // prelom teksta po rečima na zadatu širinu; vraća linije
  wrap(str, font, size, w) {
    const out = [];
    for (const para of String(str ?? "").split("\n")) {
      let line = "";
      for (const word of para.split(/ +/)) {
        const t = line ? line + " " + word : word;
        if (this.width(t, font, size) <= w || !line) line = t; else { out.push(line); line = word; }
      }
      out.push(line);
    }
    return out;
  }
  rect(x, y, w, h, fill) { const [r, g, b] = rgb(fill); this.page.push(`${n2(r)} ${n2(g)} ${n2(b)} rg ${n2(x)} ${n2(this.H - y - h)} ${n2(w)} ${n2(h)} re f`); }
  line(x1, y1, x2, y2, color = "#d0d0d0", w = 0.6) { const [r, g, b] = rgb(color); this.page.push(`${n2(r)} ${n2(g)} ${n2(b)} RG ${n2(w)} w ${n2(x1)} ${n2(this.H - y1)} m ${n2(x2)} ${n2(this.H - y2)} l S`); }

  toBuffer(meta = {}) {
    const objs = []; const add = s => { objs.push(s); return objs.length; };
    const catalogId = add(null), pagesId = add(null);
    const fontIds = {};
    for (const [k, f] of Object.entries(this.fonts)) {
      const used = this.used[k]; if (!used.size) continue;
      const ff = zlib.deflateSync(subsetFont(f, used.keys()));
      const ffId = add({ dict: `/Length ${ff.length} /Length1 ${ff.length} /Filter /FlateDecode`, stream: ff });
      const sc = 1000 / f.upm, tag = "GXAAA" + String.fromCharCode(65 + Object.keys(fontIds).length) + "+";
      const descId = add(`<< /Type /FontDescriptor /FontName /${tag}${f.name} /Flags 32 /FontBBox [${f.bbox.map(v => Math.round(v * sc)).join(" ")}] /ItalicAngle 0 /Ascent ${Math.round(f.ascent * sc)} /Descent ${Math.round(f.descent * sc)} /CapHeight ${Math.round(f.ascent * sc * 0.7)} /StemV 80 /FontFile2 ${ffId} 0 R >>`);
      const gids = [...used.keys()].sort((a, b) => a - b);
      const W = gids.map(g => `${g} [${Math.round(f.adv[g] * sc)}]`).join(" ");
      const cidId = add(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${tag}${f.name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descId} 0 R /W [${W}] /CIDToGIDMap /Identity >>`);
      const u16 = cp => { const s = String.fromCodePoint(cp); let h = ""; for (let i = 0; i < s.length; i++) h += s.charCodeAt(i).toString(16).padStart(4, "0"); return h; };
      const lines = gids.map(g => `<${g.toString(16).padStart(4, "0")}> <${u16(used.get(g))}>`);
      let bf = ""; for (let i = 0; i < lines.length; i += 100) { const ch = lines.slice(i, i + 100); bf += `${ch.length} beginbfchar\n${ch.join("\n")}\nendbfchar\n`; }
      const cmap = Buffer.from(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${bf}endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`, "latin1");
      const tuId = add({ dict: `/Length ${cmap.length}`, stream: cmap });
      fontIds[k] = add(`<< /Type /Font /Subtype /Type0 /BaseFont /${tag}${f.name} /Encoding /Identity-H /DescendantFonts [${cidId} 0 R] /ToUnicode ${tuId} 0 R >>`);
    }
    const fontRes = Object.entries(fontIds).map(([k, id]) => `/F${k} ${id} 0 R`).join(" ");
    const pageIds = [];
    for (const p of this.pages) {
      const c = zlib.deflateSync(Buffer.from(p.join("\n"), "latin1"));
      const cId = add({ dict: `/Length ${c.length} /Filter /FlateDecode`, stream: c });
      pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${A4[0]} ${A4[1]}] /Resources << /Font << ${fontRes} >> >> /Contents ${cId} 0 R >>`));
    }
    objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map(i => i + " 0 R").join(" ")}] /Count ${pageIds.length} >>`;
    objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    const pdfStr = s => "(" + String(s || "").replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7e]/g, c => ({ "č": "c", "ć": "c", "š": "s", "ž": "z", "đ": "d", "Č": "C", "Ć": "C", "Š": "S", "Ž": "Z", "Đ": "D" }[c] || "?")) + ")";
    const infoId = add(`<< /Title ${pdfStr(meta.title)} /Author ${pdfStr(meta.author)} /Producer (Gardex) >>`);
    const chunks = [Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1")]; let len = chunks[0].length; const xref = [];
    objs.forEach((o, i) => {
      xref.push(len);
      const head = Buffer.from(`${i + 1} 0 obj\n`, "latin1");
      const body = typeof o === "string" ? Buffer.from(o + "\nendobj\n", "latin1") : Buffer.concat([Buffer.from(`<< ${o.dict} >>\nstream\n`, "latin1"), o.stream, Buffer.from("\nendstream\nendobj\n", "latin1")]);
      chunks.push(head, body); len += head.length + body.length;
    });
    const xr = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${xref.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${len}\n%%EOF\n`;
    chunks.push(Buffer.from(xr, "latin1"));
    return Buffer.concat(chunks);
  }
}

module.exports = { Doc, loadFont };
