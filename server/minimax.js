// Minimax (moj.minimax.si) direktno preko njihovog API-ja – bez AnythingMCP-a.
// Podešavanje u .env.pg (nikad u kodu ni u četu):
//   MX_CLIENT_ID, MX_CLIENT_SECRET  – "Identifikacijska koda" i "Geslo" iz mejla Minimaxa
//   MX_USERNAME, MX_PASSWORD        – korisnik i lozinka za API (Minimax → Moj profil → nastavitve za API)
//   neobavezno: MX_ORG_ID, MX_ITEM_CODE, MX_VAT_SI, MX_VAT_EU, MX_VAT_EX (šifre stopnje DDV), MX_BASE
// Alati imaju ista imena kao ranije preko AnythingMCP-a: mx_find_customer, mx_create_customer, mx_create_invoice, mx_issue_invoice_pdf.
"use strict";

const BASE = (process.env.MX_BASE || "https://moj.minimax.si/SI").replace(/\/$/, "");
const E = process.env;

class MxErr extends Error { constructor(msg) { super(msg); this.code = "tool_error"; } }

function createMinimax() {
  const configured = !!(E.MX_CLIENT_ID && E.MX_CLIENT_SECRET && E.MX_USERNAME && E.MX_PASSWORD);
  let tok = { v: "", exp: 0 }, org = E.MX_ORG_ID || "", cache = {};

  async function token() {
    if (tok.v && Date.now() < tok.exp) return tok.v;
    const body = new URLSearchParams({ grant_type: "password", client_id: E.MX_CLIENT_ID, client_secret: E.MX_CLIENT_SECRET, username: E.MX_USERNAME, password: E.MX_PASSWORD, scope: "minimax.si" });
    const r = await fetch(BASE + "/AUT/oauth20/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(30000) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) throw new MxErr("prijava u Minimax nije uspela (" + (j.error_description || j.error || "HTTP " + r.status) + "). Proverite MX_CLIENT_ID/SECRET i API korisnika.");
    tok = { v: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 3600) - 120) * 1000 };
    return tok.v;
  }

  async function call(method, path, body, raw) {
    const r = await fetch(BASE + "/API/api/" + path.replace(/^\//, ""), {
      method, headers: { Authorization: "Bearer " + await token(), "Content-Type": "application/json", Accept: "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60000),
    });
    const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch (_) {}
    if (r.status === 401) tok = { v: "", exp: 0 };
    if (!r.ok) {
      const vm = j && (j.ValidationMessages || j.Data?.ValidationMessages);
      const msg = (Array.isArray(vm) && vm.length ? vm.map(x => x.Message || x.message || JSON.stringify(x)).join("; ") : "") || j?.Message || j?.message || j?.Error || text.slice(0, 300) || "HTTP " + r.status;
      throw new MxErr(msg + " [" + method + " " + path.split("?")[0] + "]");
    }
    return raw ? { j, headers: r.headers } : j;
  }
  // Location: .../customers/123?id=123 → 123
  const idFromLoc = l => { const p = String(l || "").split(/[?#]/)[0].replace(/\/+$/, ""); const m = p.match(/\/(\d+)$/); return m ? Number(m[1]) : null; }; // poslednji segment, ne orgs/<id>
  const rows = j => (j && (j.Rows || j.rows)) || (Array.isArray(j) ? j : []);

  async function orgId() {
    if (org) return org;
    const list = rows(await call("GET", "currentuser/orgs"));
    if (!list.length) throw new MxErr("API korisnik nema pristup nijednoj organizaciji (Minimax → Moj profil → pravice za API).");
    const re = new RegExp(E.MX_ORG_MATCH || "planet", "i");
    const pick = list.find(o => re.test(o.Organisation?.Name || o.Name || "")) || list[0];
    org = String(pick.Organisation?.ID || pick.OrganisationId || pick.ID);
    return org;
  }
  const O = async p => "orgs/" + await orgId() + "/" + p;
  const once = async (k, fn) => cache[k] || (cache[k] = await fn().catch(e => { delete cache[k]; throw e; }));

  const countryInfo = cc => once("ci" + cc, async () => { const j = await call("GET", await O(`countries/code(${encodeURIComponent(cc)})`)); return { id: j.CountryId || j.ID, name: j.Name || j.Description || j.Code || cc }; });
  const country = async cc => (await countryInfo(cc)).id;
  const currency = cc => once("cur" + cc, async () => { const j = await call("GET", await O(`currencies/code(${encodeURIComponent(cc)})`)); return j.CurrencyId || j.ID; });

  // stopnje DDV: iz .env (šifra) ali po procentu i nazivu
  const vatList = () => once("vat", async () => rows(await call("GET", await O("vatrates?PageSize=100"))));
  async function vatRate(percent, note) {
    const list = await vatList();
    const mode = percent > 0 ? "SI" : /reverse|obrnjen/i.test(note || "") ? "EU" : "EX";
    // Minimax SI: N = neobdavčeno (storitve v EU, obrnjena obveznost), O = oproščeno (izvoz/izven EU); menja se u .env.pg
    const code = E["MX_VAT_" + mode] || { SI: "S", EU: "N", EX: "O" }[mode];
    const pct = v => Number(v.Percent ?? v.VatPercent ?? v.Rate ?? NaN);
    const txt = v => [v.Code, v.Name, v.Description].filter(Boolean).join(" ");
    let v = code ? list.find(x => String(x.Code).toUpperCase() === code.toUpperCase()) : null;
    if (!v && mode === "SI") v = list.find(x => pct(x) === percent && /^S$/i.test(x.Code || "")) || list.find(x => pct(x) === percent);
    if (!v && mode === "EU") v = list.find(x => pct(x) === 0 && /obrnjen|reverse|76\.?a|storitv.*eu|eu.*storitv/i.test(txt(x)));
    if (!v && mode === "EX") v = list.find(x => pct(x) === 0 && /izvoz|izven|export|tretj|oprošč|oprosc/i.test(txt(x)));
    if (!v) throw new MxErr(`ne nalazim stopnju DDV za ${mode === "SI" ? percent + " %" : mode === "EU" ? "0 % obrnjena obveznost (EU)" : "0 % izvoz"}. Upišite šifru u .env.pg kao MX_VAT_${mode}. Dostupne: ` + list.map(x => `${x.Code} (${pct(x)} %)`).join(", "));
    return { id: v.VatRateId || v.ID, percent: pct(v) };
  }

  const item = () => once("item", async () => {
    const q = E.MX_ITEM_CODE || "";
    let list = rows(await call("GET", await O("items?PageSize=50" + (q ? "&SearchString=" + encodeURIComponent(q) : ""))));
    let it = q ? list.find(x => String(x.Code) === q) || list[0] : list.find(x => /prevoz|transport/i.test((x.Name || "") + " " + (x.Code || ""))) || list.find(x => /^S$|storitev|service/i.test(x.ItemType || "")) || list[0];
    if (!it) throw new MxErr("u Minimaxu nema nijednog artikla. Napravite artikal (storitev) npr. \"Prevoz\" pa pokušajte ponovo.");
    return { id: it.ItemId || it.ID, unit: it.UnitOfMeasurement || "kos" };
  });

  const templates = () => once("tpl", async () => {
    const list = rows(await call("GET", await O("report-templates?PageSize=100")));
    const of = t => list.filter(x => String(x.DisplayType || "").toUpperCase() === t);
    const pick = a => (a.find(x => /^D$/i.test(x.Default || "")) || a[0]);
    const ir = pick(of("IR")), dn = pick(of("DO"));
    if (!ir) throw new MxErr("nema predloška za ispis računa (report template IR) u Minimaxu.");
    return { ir: ir.ReportTemplateId || ir.ID, dn: dn ? dn.ReportTemplateId || dn.ID : null };
  });

  const payMethod = () => once("pm", async () => {
    const list = rows(await call("GET", await O("issuedinvoices/paymentmethods"))).filter(x => !/^N$/i.test(x.Usage || ""));
    const p = list.find(x => /^D$/i.test(x.Default || "")) || list.find(x => /trr|transakc|nakazil|bank/i.test((x.Name || "") + (x.Type || ""))) || null;
    return p ? p.PaymentMethodId || p.ID : null;
  });

  // "Če je država naslovnika domača država, potem se naziv države ne vnaša"
  const isHome = c => { const n = String(c.CountryName || c.Country?.Name || c.Country?.Code || "").toUpperCase(); return n === "SI" || /SLOVENIJ/.test(n) || String(c.Country?.ID || "") === String(cache.home || "_"); };
  const day = d => (d ? String(d).slice(0, 10) : new Date().toISOString().slice(0, 10)) + "T00:00:00";

  const tools = {
    // Traži po ID za DDV i po imenu (i po delovima imena, da nađe i kad se neko slovo razlikuje).
    // Siguran pogodak (isti ID za DDV ili isto ime) → CustomerId; inače Candidates (slični kupci) da korisnik izabere.
    async mx_find_customer({ search, vat, name }) {
      const legacy = !vat && !name;
      vat = String(vat || "").replace(/[\s.-]/g, "").toUpperCase(); name = String(name || "").trim();
      const s = String(search || "").trim();
      if (legacy) { if (/^[A-Z]{2}[0-9A-Z]{6,}$/i.test(s.replace(/[\s.-]/g, ""))) vat = s.replace(/[\s.-]/g, "").toUpperCase(); else name = s; }
      if (!vat && !name) return { CustomerId: null, Candidates: [] };
      const norm = v => String(v || "").replace(/[\s.-]/g, "").toUpperCase();
      const LEGAL = /^(gmbh|mbh|co|kg|ag|ug|ohg|doo|d|o|sp|zoo|srl|spa|sas|sarl|sa|bv|nv|ltd|llc|inc|kft|sro|as|oy|ab|internationale?|international|spedition|transport|logistik|logistics|und|and|in|i|niederlassung|the|der|die|das)$/;
      const toks = v => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !LEGAL.test(t));
      const lev = (x, y) => { const d = Array.from({ length: x.length + 1 }, (_, i) => [i]); for (let j = 1; j <= y.length; j++) d[0][j] = j; for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return d[x.length][y.length]; };
      const near = (x, y) => x === y || (Math.min(x.length, y.length) >= 4 && lev(x, y) <= (Math.max(x.length, y.length) >= 8 ? 2 : 1));
      const nt = toks(name);
      const score = c => {
        const cv = [c.VATIdentificationNumber, c.TaxNumber].map(norm).filter(Boolean);
        if (vat && cv.some(v => v === vat || v === vat.replace(/^[A-Z]{2}/, "") || v.replace(/^[A-Z]{2}/, "") === vat.replace(/^[A-Z]{2}/, ""))) return 100;
        if (name && norm(c.Name) === norm(name)) return 90;
        const ct = toks(c.Name); if (!nt.length || !ct.length) return 0;
        const hit = nt.filter(t => ct.some(u => near(t, u))).length;
        return Math.round(70 * hit / Math.min(nt.length, ct.length));
      };
      const qs = [...new Set([vat, vat && vat.replace(/^[A-Z]{2}/, ""), name, ...nt.slice(0, 2), ...nt.slice(0, 1).map(t => t.slice(0, 4))].filter(q => q && q.length >= 3))].slice(0, 6);
      const seen = new Map();
      for (const q of qs) {
        let list = []; try { list = rows(await call("GET", await O("customers?PageSize=30&SearchString=" + encodeURIComponent(q)))); } catch (e) { if (q === qs[0]) throw e; }
        for (const c of list) { const id = c.CustomerId || c.ID; if (id && !seen.has(id)) seen.set(id, c); }
        if ([...seen.values()].some(c => score(c) >= 90)) break;
      }
      const all = [...seen.values()].map(c => ({ c, sc: score(c) })).sort((x, y) => y.sc - x.sc);
      const sure = all.find(x => x.sc >= 90);
      if (sure) return { CustomerId: sure.c.CustomerId || sure.c.ID, Name: sure.c.Name || "", Candidates: [] };
      if (legacy && seen.size === 1 && all[0].sc > 0) return { CustomerId: all[0].c.CustomerId || all[0].c.ID, Name: all[0].c.Name || "", Candidates: [] };
      const Candidates = all.filter(x => x.sc >= 35).slice(0, 6).map(x => ({ CustomerId: x.c.CustomerId || x.c.ID, Name: x.c.Name || "", VAT: x.c.VATIdentificationNumber || x.c.TaxNumber || "", City: x.c.City || "", Address: x.c.Address || "", Score: x.sc }));
      return { CustomerId: null, Candidates };
    },
    async mx_create_customer(a) {
      const cc = String(a.CountryCode || "SI").toUpperCase(), vat = String(a.VATNumber || "").replace(/\s/g, "");
      // Minimax: "Naziv države mora obstajati" za kupca izvan Slovenije, pa ide i CountryName
      const ci = await countryInfo(cc);
      const body = { Name: a.Name, Address: a.Address || "-", PostalCode: a.PostalCode || "-", City: a.City || "-", Country: { ID: ci.id }, ...(cc === "SI" ? {} : { CountryName: ci.name }), Currency: { ID: await currency("EUR") },
        VATIdentificationNumber: vat, TaxNumber: vat.replace(/^[A-Z]{2}/i, ""), SubjectToVAT: vat ? "D" : "N", EInvoiceIssuing: "N" };
      const r = await call("POST", await O("customers"), body, true);
      const id = r.j?.CustomerId || r.j?.ID || idFromLoc(r.headers.get("location"));
      if (!id) throw new MxErr("kupac nije registrovan");
      return { CustomerId: Number(id) || id };
    },
    async mx_create_invoice(a) {
      const cust = await call("GET", await O("customers/" + a.CustomerId));
      let cName = cust.CountryName || "";
      if (!cName && cust.Country?.ID) { try { const c = await call("GET", await O("countries/" + cust.Country.ID)); cName = c.Name || c.Description || c.Code || ""; } catch (_) {} }
      if (!cName) cName = cust.Country?.Name || "";
      const [vat, it, tpl, pm, cur] = await Promise.all([vatRate(Number(a.VatRatePercent) || 0, a.Note), item(), templates(), payMethod(), currency(a.Currency || "EUR")]);
      const rowsIn = (a.Rows || []).map((r, i) => ({ RowNumber: i + 1, Item: { ID: it.id }, ItemName: String(r.Name || "Prevoz").slice(0, 250), Description: String(r.Name || ""), Quantity: Number(r.Quantity) || 1, UnitOfMeasurement: it.unit, Price: Number(r.Price) || 0, VatRate: { ID: vat.id }, VATPercent: vat.percent,
        // popust na stavci (npr. skonto): procenat i iznos u valuti
        ...(Number(r.DiscountPercent) > 0 ? { DiscountPercent: Number(r.DiscountPercent), Discount: Math.round((Number(r.Price) || 0) * (Number(r.Quantity) || 1) * Number(r.DiscountPercent)) / 100 } : {}) }));
      const total = rowsIn.reduce((s, r) => s + r.Price * r.Quantity * (1 - (r.DiscountPercent || 0) / 100), 0) * (1 + vat.percent / 100);
      const body = {
        InvoiceType: "R", Customer: { ID: Number(a.CustomerId) || a.CustomerId }, Currency: { ID: cur },
        DateIssued: day(a.DateIssued), DateTransaction: day(a.DateTransaction || a.DateIssued), DateTransactionFrom: day(a.DateTransaction || a.DateIssued), DateDue: day(a.DateDue || a.DateIssued),
        AddresseeName: cust.Name, AddresseeAddress: cust.Address, AddresseePostalCode: cust.PostalCode, AddresseeCity: cust.City, AddresseeCountry: { ID: cust.Country?.ID }, ...(isHome(cust) ? {} : { AddresseeCountryName: cName }),
        IssuedInvoiceReportTemplate: { ID: tpl.ir }, ...(tpl.dn ? { DeliveryNoteReportTemplate: { ID: tpl.dn } } : {}),
        PricesOnInvoice: "N", RecurringInvoice: "N", Notes: a.Note || "", DescriptionBelow: a.Note || "", IssuedInvoiceRows: rowsIn,
        ...(pm ? { IssuedInvoicePaymentMethods: [{ PaymentMethod: { ID: pm }, Amount: Math.round(total * 100) / 100, AlreadyPaid: "N" }] } : {}),
      };
      const r = await call("POST", await O("issuedinvoices"), body, true);
      const id = r.j?.IssuedInvoiceId || idFromLoc(r.headers.get("location"));
      if (!id) throw new MxErr("račun nije napravljen");
      const inv = await call("GET", await O("issuedinvoices/" + id));
      return { IssuedInvoiceId: inv.IssuedInvoiceId || Number(id), RowVersion: inv.RowVersion };
    },
    async mx_issue_invoice_pdf({ InvoiceId, RowVersion }) {
      InvoiceId = parseInt(InvoiceId, 10) || InvoiceId;
      const rvNow = async () => (await call("GET", await O("issuedinvoices/" + InvoiceId))).RowVersion;
      const act = async name => call("PUT", await O(`issuedinvoices/${InvoiceId}/actions/${name}?rowVersion=${encodeURIComponent(await rvNow())}`));
      let j, first;
      // 1) izdaj + PDF; 2) ako ne može: izdaj, pa PDF; 3) samo PDF (npr. već izdat)
      try { j = await act("issueAndGeneratepdf"); }
      catch (e) {
        first = e;
        try { const st = await call("GET", await O("issuedinvoices/" + InvoiceId)); if (st.Status !== "I") await act("issue"); } catch (e2) { if (!/izstavljen|issued/i.test(e2.message)) first = e2; }
        try { j = await act("generatepdf"); } catch (e3) { throw new MxErr("izdavanje/PDF nije uspelo: " + (first?.message || e3.message)); }
      }
      void RowVersion;
      const inv = await call("GET", await O("issuedinvoices/" + InvoiceId)).catch(() => ({}));
      const num = inv.InvoiceNumber != null ? (inv.Year && !String(inv.InvoiceNumber).includes("-") ? inv.Year + "-" + inv.InvoiceNumber : String(inv.InvoiceNumber)) : (j?.Data?.InvoiceNumber || String(InvoiceId));
      return { InvoiceNumber: num, PdfBase64: j?.Data?.AttachmentData || "", FileName: j?.Data?.AttachmentFileName || "" };
    },
  };

  // provera veze (za administratora): šta je Minimax pronašao, bez ičega upisanog
  async function test() {
    const out = { ok: false, korisnik: JSON.stringify(E.MX_USERNAME || ""), clientId: JSON.stringify(E.MX_CLIENT_ID || ""), duzinaLozinke: (E.MX_PASSWORD || "").length, duzinaGesla: (E.MX_CLIENT_SECRET || "").length };
    try {
      await token(); out.login = "ok";
      const list = rows(await call("GET", "currentuser/orgs"));
      out.orgs = list.map(o => ({ id: o.Organisation?.ID, name: o.Organisation?.Name }));
      out.orgId = await orgId();
      out.vatRates = (await vatList()).map(v => ({ code: v.Code, percent: v.Percent ?? v.VatPercent, name: v.Name || v.Description }));
      for (const [k, f] of [["item", item], ["templates", templates], ["paymentMethod", payMethod]]) { try { out[k] = await f(); } catch (e) { out[k] = "GREŠKA: " + e.message; } }
      for (const [k, p, n] of [["SI", 22, ""], ["EU", 0, "reverse"], ["EX", 0, "izvoz"]]) { try { out["vat" + k] = (await vatRate(p, n)).id; } catch (e) { out["vat" + k] = "GREŠKA: " + e.message; } }
      out.ok = true;
    } catch (e) { out.error = e.message; }
    return out;
  }

  // izdati računi jedne godine od broja (npr. 2026, 466): [{id, num, n, date, customer, type}], po broju
  async function issuedFrom(year, fromNo) {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const j = await call("GET", await O(`issuedinvoices?DateIssuedFrom=${year}-01-01&DateIssuedTo=${year}-12-31&PageSize=500&CurrentPage=${page}`));
      const r = rows(j);
      for (const x of r) {
        const raw = String(x.InvoiceNumber ?? ""), n = parseInt(raw.includes("-") ? raw.split("-").pop() : raw, 10);
        const yr = x.Year || (raw.includes("-") ? parseInt(raw, 10) : year);
        if (x.Status && x.Status !== "I") continue; // samo izdati, ne osnutki
        if (String(yr) !== String(year) || !(n >= fromNo)) continue;
        out.push({ id: x.IssuedInvoiceId, n, num: year + "-" + n, date: String(x.DateIssued || "").slice(0, 10), customer: x.Customer?.Name || "", type: x.InvoiceType || "" });
      }
      if (r.length < 500) break;
    }
    return out.sort((a, b) => a.n - b.n);
  }
  // PDF već izdatog računa (Minimax ga ponovo generiše, račun se ne menja)
  async function issuedPdf(id) {
    const rv = (await call("GET", await O("issuedinvoices/" + id))).RowVersion;
    const j = await call("PUT", await O(`issuedinvoices/${id}/actions/generatepdf?rowVersion=${encodeURIComponent(rv)}`));
    return { base64: j?.Data?.AttachmentData || "", fileName: j?.Data?.AttachmentFileName || "" };
  }

  // plaćeni računi (zeleno u Minimaxu) od datuma: [{id, nums:[...], paidValue, date}]
  async function paidSince(from) {
    const out = [];
    for (let page = 1; page <= 10; page++) {
      const j = await call("GET", await O(`issuedinvoices?InvoiceType=R&PaymentStatus=Placan&DateIssuedFrom=${from}&PageSize=500&CurrentPage=${page}`));
      const r = rows(j);
      for (const x of r) if (x.PaymentStatus === "Placan") out.push({ id: x.IssuedInvoiceId, nums: [x.InvoiceNumber, x.Numbering, x.Year && x.InvoiceNumber != null ? x.Year + "-" + x.InvoiceNumber : ""].filter(v => v != null && v !== "").map(String), customer: x.Customer?.Name || "", modified: x.RecordDtModified || "" });
      if (r.length < 500) break;
    }
    return out;
  }

  /* ---- prodaja (Gardex sajt): račun ili predračun sa pravilima za DDV ----
     kind: SI (22 %), EUB (firma iz EU sa ID za DDV → 0 %), OSS (fizičko lice iz EU → DDV te države), EX (izvan EU → 0 %) */
  const EU = "AT BE BG HR CY CZ DK EE FI FR DE GR EL HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE".split(" ");
  function saleKind(cc, vatId) {
    cc = String(cc || "SI").toUpperCase();
    if (cc === "SI") return "SI";
    if (!EU.includes(cc)) return "EX";
    return vatId ? "EUB" : "OSS";
  }
  async function saleVat(kind, cc) {
    const list = await vatList(), pct = v => Number(v.Percent ?? v.VatPercent ?? v.Rate ?? NaN), code = c => list.find(x => String(x.Code).toUpperCase() === c);
    if (kind === "SI") { const v = code((E.MX_VAT_SI || "S").toUpperCase()) || list.find(x => pct(x) === 22); if (v) return { id: v.VatRateId || v.ID, percent: pct(v) }; }
    if (kind === "EUB") { const v = code((E.MX_VAT_EUB || "O").toUpperCase()); if (v) return { id: v.VatRateId || v.ID, percent: pct(v) }; }
    if (kind === "EX") { const v = code((E.MX_VAT_EX || "O").toUpperCase()); if (v) return { id: v.VatRateId || v.ID, percent: pct(v) }; }
    if (kind === "OSS") {
      const cid = await country(cc).catch(() => null);
      const mine = list.filter(x => { const c = x.Country || {}; return (cid && String(c.ID) === String(cid)) || String(c.Name || c.Code || x.CountryCode || "").toUpperCase() === cc; }).filter(x => pct(x) > 0);
      if (mine.length) { const v = mine.sort((a, b) => pct(b) - pct(a))[0]; return { id: v.VatRateId || v.ID, percent: pct(v) }; }
      throw new MxErr(`u Minimaxu nema stopnje DDV za ${cc} (OSS). Uključite OSS / stopnje za tu državu u Minimaxu, ili izdajte račun ručno.`);
    }
    throw new MxErr("ne nalazim stopnju DDV (" + kind + "). Dostupne: " + list.map(x => `${x.Code} (${pct(x)} %)`).join(", "));
  }
  async function sale(a) {
    try { cache.home = cache.home || await country("SI"); } catch (_) {}
    const cc = String(a.country || "SI").toUpperCase(), vatId = String(a.vatId || "").replace(/\s/g, ""), kind = saleKind(cc, vatId);
    let cid = (await tools.mx_find_customer({ search: vatId || a.name })).CustomerId;
    if (cid && !vatId) { const c = await call("GET", await O("customers/" + cid)).catch(() => null); if (!c || String(c.Address || "").trim().toLowerCase() !== String(a.address || "").trim().toLowerCase()) cid = null; }
    if (!cid) cid = (await tools.mx_create_customer({ Name: a.name, Address: a.address, PostalCode: a.postal, City: a.city, CountryCode: cc, VATNumber: kind === "EUB" || kind === "SI" ? vatId : "" })).CustomerId;
    const vat = await saleVat(kind, cc);
    const [it, tpl, pm, cur] = await Promise.all([item(), templates(), payMethod(), currency("EUR")]);
    const cust = await call("GET", await O("customers/" + cid));
    let cName = cust.CountryName || ""; if (!cName && cust.Country?.ID) { try { const c = await call("GET", await O("countries/" + cust.Country.ID)); cName = c.Name || c.Code || ""; } catch (_) {} }
    // cena: bruto koju je kupac platio → neto po stopnji DDV (firma iz EU / izvan EU: neto sa sajta)
    const rows = a.rows.map((r, i) => {
      const net = vat.percent > 0 ? (Number(r.gross) || 0) / (1 + vat.percent / 100) : (r.net != null ? Number(r.net) : Number(r.gross) || 0);
      return { RowNumber: i + 1, Item: { ID: it.id }, ItemName: String(r.name).slice(0, 250), Description: String(r.name), Quantity: Number(r.qty) || 1, UnitOfMeasurement: r.unit || it.unit, Price: Math.round(net / (Number(r.qty) || 1) * 10000) / 10000, VatRate: { ID: vat.id }, VATPercent: vat.percent };
    });
    const total = rows.reduce((s, r) => s + r.Price * r.Quantity, 0) * (1 + vat.percent / 100);
    const note = [a.note || "", kind === "EUB" ? "Oproščeno DDV po 1. tč. 46. člena ZDDV-1 – dobava blaga v drugo državo članico. / VAT exempt intra-Community supply (Art. 138 Directive 2006/112/EC)." : kind === "EX" ? "Izvoz – oproščeno DDV. / Export – VAT exempt." : ""].filter(Boolean).join("\n");
    const day = (a.date || new Date().toISOString()).slice(0, 10) + "T00:00:00", due = new Date(Date.now() + (a.dueDays ?? 8) * 864e5).toISOString().slice(0, 10) + "T00:00:00";
    const body = {
      InvoiceType: a.type === "P" ? "P" : "R", Customer: { ID: cid }, Currency: { ID: cur }, DateIssued: day, DateTransaction: day, DateTransactionFrom: day, DateDue: a.type === "P" ? due : (a.paid ? day : due),
      AddresseeName: cust.Name, AddresseeAddress: cust.Address, AddresseePostalCode: cust.PostalCode, AddresseeCity: cust.City, AddresseeCountry: { ID: cust.Country?.ID }, ...(isHome(cust) ? {} : { AddresseeCountryName: cName }),
      IssuedInvoiceReportTemplate: { ID: tpl.ir }, ...(tpl.dn ? { DeliveryNoteReportTemplate: { ID: tpl.dn } } : {}),
      PricesOnInvoice: "N", RecurringInvoice: "N", Notes: note, DescriptionBelow: note, IssuedInvoiceRows: rows,
      ...(pm ? { IssuedInvoicePaymentMethods: [{ PaymentMethod: { ID: pm }, Amount: Math.round(total * 100) / 100, AlreadyPaid: a.paid ? "D" : "N" }] } : {}),
    };
    body.Customer = { ID: Number(cust.CustomerId || cid) || cid, Name: cust.Name };
    let id = parseInt(a.existingId, 10) || null;
    if (id) { try { await call("GET", await O("issuedinvoices/" + id)); } catch (_) { id = null; } }
    if (!id) {
      let r;
      try { r = await call("POST", await O("issuedinvoices"), body, true); }
      catch (e) { throw new MxErr(e.message + " (kupac ID " + body.Customer.ID + ")"); }
      id = r.j?.IssuedInvoiceId || idFromLoc(r.headers.get("location"));
      if (!id) throw new MxErr("dokument nije napravljen");
    }
    let pdf;
    try { pdf = await tools.mx_issue_invoice_pdf({ InvoiceId: id }); }
    catch (e) { const er = new MxErr(e.message + " (dokument " + id + " je napravljen u Minimaxu kao osnutek)"); er.draftId = id; throw er; }
    return { id: Number(id) || id, number: pdf.InvoiceNumber, pdf: pdf.PdfBase64, fileName: pdf.FileName, kind, vatPercent: vat.percent, total: Math.round(total * 100) / 100 };
  }

  return { configured, tools, test, paidSince, issuedFrom, issuedPdf, sale, saleKind, reset: () => { cache = {}; } };
}

module.exports = { createMinimax };
