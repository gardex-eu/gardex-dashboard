// REFRIGERANT PRO: WooCommerce sajtovi (ključevi samo na serveru, DATA_DIR/woo-sites.json).
//   echo '{"kod":"de","naziv":"…","url":"https://…","key":"ck_…","secret":"cs_…"}' | node server/rp-sites.js add
//   node server/rp-sites.js list | remove <kod>
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "woo-sites.json");
const read = () => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (_) { return []; } };
const save = l => { fs.writeFileSync(file, JSON.stringify(l, null, 1), { mode: 0o600 }); };
const [cmd, arg] = process.argv.slice(2);
(async () => {
  if (cmd === "add") {
    let t = ""; for await (const c of process.stdin) t += c;
    const s = JSON.parse(t);
    s.kod = String(s.kod || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
    s.url = String(s.url || "").trim().replace(/\/wp-admin.*$/, "").replace(/\/$/, "");
    if (!s.kod || !/^https:\/\//.test(s.url) || !/^ck_/.test(s.key) || !/^cs_/.test(s.secret)) throw new Error("Neispravni podaci (kod, https adresa, ck_, cs_).");
    const r = await fetch(s.url + "/wp-json/wc/v3/orders?per_page=1", { headers: { Authorization: "Basic " + Buffer.from(s.key + ":" + s.secret).toString("base64"), Accept: "application/json" } });
    const body = await r.text();
    if (!r.ok) throw new Error("Sajt je odbio ključ (HTTP " + r.status + "): " + body.replace(/<[^>]+>/g, " ").slice(0, 160));
    let n = 0; try { n = JSON.parse(body).length; } catch (_) { throw new Error("Adresa ne vraća WooCommerce podatke – proverite adresu sajta."); }
    const l = read().filter(x => x.kod !== s.kod); l.push({ kod: s.kod, naziv: s.naziv || s.kod.toUpperCase(), url: s.url, key: s.key, secret: s.secret, at: new Date().toISOString() });
    save(l); console.log("✓ " + (s.naziv || s.kod) + " povezan (" + s.url + "). Porudžbine stižu u dashboard za par minuta.");
  } else if (cmd === "remove") { save(read().filter(x => x.kod !== arg)); console.log("Uklonjen: " + arg); }
  else { for (const x of read()) console.log(x.kod.padEnd(6), (x.naziv || "").padEnd(32), x.url); }
})().catch(e => { console.error("GREŠKA: " + e.message); process.exitCode = 1; });
