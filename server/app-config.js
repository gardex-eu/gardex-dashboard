// Koja aplikacija radi u ovom kontejneru: "gardex" (podrazumevano) ili "planetglobal".
// Isti server, druga stranica, druga baza, drugi naziv na prijavi.
"use strict";
const path = require("node:path");

const APP = (process.env.APP || "gardex").toLowerCase();
const ROOT = path.join(__dirname, "..");

const APPS = {
  gardex: {
    name: "gardex",
    title: "Gardex kontrolni centar",
    sub: "RENE GROUP d.o.o.",
    letter: "G",
    short: "Gardex",
    publicDir: path.join(ROOT, "public"),
    roles: [
      ["ceo", "CEO", { admin: true, collections: { "*": "rw" } }],
      ["manager", "Manager", { admin: false, collections: { "*": "rw" } }],
      ["pregled", "Samo pregled", { admin: false, collections: { "*": "r" } }],
    ],
    cols: null, // admin.html ima svoj spisak
  },
  planetglobal: {
    name: "planetglobal",
    title: "PLANET GLOBAL dashboard",
    sub: "PLANET GLOBAL d.o.o.",
    letter: "P",
    short: "PLANET GLOBAL",
    publicDir: path.join(ROOT, "apps", "planetglobal", "public"),
    roles: [
      ["ceo", "Vlasnik", { admin: true, collections: { "*": "rw" } }],
      ["dispecer", "Dispečer", { admin: false, collections: { "*": "rw" } }],
      ["pregled", "Samo pregled", { admin: false, collections: { "*": "r" } }],
      // Vozač: fiksne dozvole (vidi samo svoje ture i šalje CMR / sipanje), vidi server/auth.js
      ["vozac", "Vozač", { admin: false, driver: true, collections: {} }],
    ],
    cols: [
      ["*", "Sve ostalo"], ["vehicles", "Vozila"], ["trips", "Ture (flota)"], ["jobs", "Logistika (poslovi)"],
      ["contacts", "Kontakti i mailing"], ["fuel", "Gorivo"], ["groups", "Dotovari"], ["meta", "Podešavanja i brojači"],
      ["costs", "Troškovi kombija (zarada)"], ["shared", "Zajednički troškovi"], ["invdocs", "Dokumenti sa invoice mejla"], ["reports", "Excel izveštaji"], ["expenses", "Troškovnik"], ["payroll", "Plate vozača"],
      ["roles", "Vozači – pristup"], ["join", "Prijave vozača"], ["drv", "Ture za aplikaciju vozača"], ["pub", "Javni podaci"],
    ],
  },
  refrigerantpro: {
    name: "refrigerantpro",
    title: "REFRIGERANT PRO dashboard",
    sub: "SABAH BAU d.o.o.",
    letter: "R",
    short: "Refrigerant Pro",
    publicDir: path.join(ROOT, "apps", "refrigerantpro", "public"),
    roles: [
      ["ceo", "Vlasnik", { admin: true, collections: { "*": "rw" } }],
      ["manager", "Manager", { admin: false, collections: { "*": "rw" } }],
      ["pregled", "Samo pregled", { admin: false, collections: { "*": "r" } }],
    ],
    cols: [
      ["*", "Sve ostalo"], ["orders", "Porudžbine"], ["products", "Proizvodi, cene i lager"], ["invoices", "Računi i predračuni"],
      ["pdfs", "PDF dokumenti"], ["settings", "Podešavanja (podaci firme)"], ["istorija", "Istorija izmena cena"],
    ],
  },
};

const cfg = APPS[APP] || APPS.gardex;
cfg.dbFile = process.env.DB_FILE || "gardex.db";
module.exports = cfg;
