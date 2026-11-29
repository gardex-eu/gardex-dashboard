// Komande na serveru:
//   docker compose exec app node server/cli.js add-user <email> "<Ime>" <ceo|manager|pregled|dispecer|vozac>
//   docker compose exec app node server/cli.js reset-password <email>
//   docker compose exec app node server/cli.js users
//   docker compose exec app node server/cli.js import /data/import.json
//   docker compose exec app node server/cli.js backup
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { Store } = require("./store");
const { Auth } = require("./auth");

const APPCFG = require("./app-config");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "..", "data");
const store = new Store(path.join(DATA_DIR, APPCFG.dbFile), APPCFG.roles);
const auth = new Auth(store);
const [cmd, ...a] = process.argv.slice(2);

try {
  switch (cmd) {
    case "add-user": {
      const [email, name, role = "manager"] = a;
      const pw = auth.addUser(email, name, role);
      console.log(`Korisnik ${email} (${role}) napravljen.\nPrivremena lozinka: ${pw}\nPosle prve prijave promeni lozinku (meni dole levo → Promeni lozinku).`);
      break;
    }
    case "reset-password": {
      const u = store.db.prepare("SELECT id FROM users WHERE email=?").get(String(a[0] || "").toLowerCase());
      if (!u) throw new Error("Nema korisnika " + a[0]);
      console.log("Nova privremena lozinka: " + auth.setPassword(u.id));
      break;
    }
    case "users": console.table(auth.users()); break;
    case "import": {
      // Format: {collections: {kolekcija: [{id, data}]}} ili {kolekcija: {id: data}}
      const j = JSON.parse(fs.readFileSync(a[0], "utf8"));
      const cols = j.collections || j;
      let n = 0;
      for (const [col, docs] of Object.entries(cols)) {
        const list = Array.isArray(docs) ? docs : Object.entries(docs).map(([id, data]) => ({ id, data }));
        for (let i = 0; i < list.length; i += 200) {
          const ops = list.slice(i, i + 200).map(d => ({ op: "set", path: col + "/" + d.id, data: d.data || {} }));
          store.write(ops, "import"); n += ops.length;
        }
        console.log(`${col}: ${list.length}`);
      }
      console.log(`Uvezeno ukupno ${n} dokumenata.`);
      break;
    }
    case "backup": console.log("Sačuvano: " + store.backup(path.join(DATA_DIR, "backups"))); break;
    default:
      console.log("Komande: add-user <email> \"<Ime>\" <uloga> | reset-password <email> | users | import <fajl.json> | backup");
  }
} catch (e) { console.error("Greška: " + e.message); process.exitCode = 1; }
