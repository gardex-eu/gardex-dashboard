// Prijava, sesije, uloge i dozvole.
"use strict";
const crypto = require("node:crypto");

const SESSION_DAYS = 30;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(String(pw), salt, 64, { N: 16384, r: 8, p: 1 });
  return "scrypt$" + salt.toString("hex") + "$" + key.toString("hex");
}
function checkPassword(pw, stored) {
  const [alg, salt, hex] = String(stored || "").split("$");
  if (alg !== "scrypt" || !salt || !hex) return false;
  const key = crypto.scryptSync(String(pw), Buffer.from(salt, "hex"), 64, { N: 16384, r: 8, p: 1 });
  const ref = Buffer.from(hex, "hex");
  return ref.length === key.length && crypto.timingSafeEqual(ref, key);
}
function randomPassword() {
  const abc = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const b = crypto.randomBytes(14);
  let s = ""; for (let i = 0; i < 14; i++) s += abc[b[i] % abc.length];
  return s;
}

class Auth {
  constructor(store) { this.db = store.db; this.attempts = new Map(); }

  role(name) {
    const r = this.db.prepare("SELECT * FROM roles WHERE name=?").get(name);
    return r ? { name: r.name, label: r.label, perms: JSON.parse(r.perms) } : null;
  }
  roles() { return this.db.prepare("SELECT * FROM roles ORDER BY name").all().map(r => ({ name: r.name, label: r.label, perms: JSON.parse(r.perms) })); }
  saveRole(name, label, perms) {
    if (!/^[a-z0-9_\-]{2,30}$/.test(name)) throw new Error("Ime uloge: mala slova, brojevi, - i _");
    const prev = this.role(name);
    const clean = { admin: !!perms.admin, collections: {} };
    if (perms.driver || (prev && prev.perms.driver)) { clean.driver = true; clean.admin = false; }
    for (const [k, v] of Object.entries(perms.collections || {})) {
      if (!/^[A-Za-z0-9_\-.*]{1,64}$/.test(k)) continue;
      clean.collections[k] = v === "rw" ? "rw" : v === "r" ? "r" : "";
    }
    this.db.prepare(`INSERT INTO roles (name,label,perms) VALUES (?,?,?)
      ON CONFLICT(name) DO UPDATE SET label=excluded.label, perms=excluded.perms`).run(name, String(label || name).slice(0, 40), JSON.stringify(clean));
    if (name === "ceo" && !clean.admin) { // CEO uvek zadržava administraciju
      clean.admin = true;
      this.db.prepare("UPDATE roles SET perms=? WHERE name='ceo'").run(JSON.stringify(clean));
    }
  }
  deleteRole(name) {
    if (name === "ceo") throw new Error("Uloga CEO ne može da se obriše");
    const n = this.db.prepare("SELECT COUNT(*) c FROM users WHERE role=?").get(name).c;
    if (n) throw new Error("Ulogu koriste korisnici (" + n + "). Prvo im promeni ulogu.");
    this.db.prepare("DELETE FROM roles WHERE name=?").run(name);
  }

  // Vozač (PLANET GLOBAL): fiksne dozvole – samo sopstveni dokumenti, bez cena i klijenata.
  //  čita: roles/<ja>, drv/<ja>, join/<ja>, pub/*, cmrq.<ja>.items/*, cmrq.<ja>.blobs/*
  //  piše: join/<ja>, cmrq.<ja>.items/*, cmrq.<ja>.blobs/*
  static driverCan(uid, col, id, mode) {
    const me = String(uid);
    if (col === "cmrq." + me + ".items" || col === "cmrq." + me + ".blobs") return true;
    if (col === "join") return id === undefined ? mode === "r" : id === me;
    if (col === "roles" || col === "drv") return mode === "r" && (id === undefined || id === me);
    if (col === "pub") return mode === "r";
    return false;
  }
  // id === undefined: provera za celu kolekciju (za vozača znači "sme da vidi bar svoj dokument")
  static canDoc(user, col, id, mode) {
    if (!user || !user.perms) return false;
    if (user.perms.driver) return Auth.driverCan(user.id, col, id, mode);
    return Auth.can(user.perms, col, mode);
  }
  // vozač u listi kolekcije vidi samo svoj dokument (roles, drv, join)
  static ownOnly(user, col) { return !!(user && user.perms && user.perms.driver && ["roles", "drv", "join"].includes(col)); }

  static can(perms, col, mode) {
    if (!perms) return false;
    if (perms.driver) return false;
    const c = perms.collections || {};
    const v = c[col] !== undefined ? c[col] : (c["*"] || "");
    return mode === "w" ? v === "rw" : v === "r" || v === "rw";
  }

  users() {
    return this.db.prepare("SELECT id,email,name,role,active,created,last_login FROM users ORDER BY id").all();
  }
  addUser(email, name, role, password) {
    email = String(email || "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Neispravan email");
    if (!this.role(role)) throw new Error("Nepoznata uloga: " + role);
    const pw = password || randomPassword();
    if (pw.length < 10) throw new Error("Lozinka mora imati bar 10 znakova");
    this.db.prepare("INSERT INTO users (email,name,role,pass,active,created) VALUES (?,?,?,?,1,?)")
      .run(email, String(name || email).slice(0, 80), role, hashPassword(pw), new Date().toISOString());
    return pw;
  }
  updateUser(id, { name, role, active }) {
    const u = this.db.prepare("SELECT * FROM users WHERE id=?").get(id);
    if (!u) throw new Error("Korisnik ne postoji");
    if (role !== undefined && !this.role(role)) throw new Error("Nepoznata uloga");
    const next = { name: name !== undefined ? String(name).slice(0, 80) : u.name, role: role !== undefined ? role : u.role, active: active !== undefined ? (active ? 1 : 0) : u.active };
    // Uvek mora da ostane bar jedan aktivan administrator
    if ((u.role !== next.role || !next.active) && this.role(u.role)?.perms.admin) {
      const admins = this.users().filter(x => x.active && x.id !== u.id && this.role(x.role)?.perms.admin);
      if (!admins.length && !(next.active && this.role(next.role)?.perms.admin)) throw new Error("Mora ostati bar jedan aktivan administrator (CEO)");
    }
    this.db.prepare("UPDATE users SET name=?, role=?, active=? WHERE id=?").run(next.name, next.role, next.active, id);
    if (!next.active) this.db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
  }
  setPassword(id, pw) {
    const p = pw || randomPassword();
    if (p.length < 10) throw new Error("Lozinka mora imati bar 10 znakova");
    this.db.prepare("UPDATE users SET pass=? WHERE id=?").run(hashPassword(p), id);
    this.db.prepare("DELETE FROM sessions WHERE user_id=?").run(id);
    return p;
  }

  limited(ip) {
    const now = Date.now(); const a = (this.attempts.get(ip) || []).filter(t => now - t < 15 * 60 * 1000);
    this.attempts.set(ip, a);
    return a.length >= 10;
  }
  login(email, pw, ip) {
    if (this.limited(ip)) return { error: "Previše pokušaja. Sačekaj 15 minuta." };
    const u = this.db.prepare("SELECT * FROM users WHERE email=?").get(String(email || "").trim().toLowerCase());
    if (!u || !u.active || !checkPassword(pw, u.pass)) {
      this.attempts.get(ip).push(Date.now());
      return { error: "Pogrešan email ili lozinka" };
    }
    const token = crypto.randomBytes(32).toString("hex");
    const now = new Date();
    this.db.prepare("INSERT INTO sessions (token,user_id,created,expires) VALUES (?,?,?,?)")
      .run(token, u.id, now.toISOString(), new Date(now.getTime() + SESSION_DAYS * 864e5).toISOString());
    this.db.prepare("UPDATE users SET last_login=? WHERE id=?").run(now.toISOString(), u.id);
    this.db.prepare("DELETE FROM sessions WHERE expires < ?").run(now.toISOString());
    return { token, maxAge: SESSION_DAYS * 86400 };
  }
  logout(token) { this.db.prepare("DELETE FROM sessions WHERE token=?").run(token); }
  session(token) {
    if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
    const s = this.db.prepare(`SELECT u.id,u.email,u.name,u.role,u.active,s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?`).get(token);
    if (!s || !s.active || s.expires < new Date().toISOString()) return null;
    const r = this.role(s.role);
    return { id: s.id, email: s.email, name: s.name, role: s.role, roleLabel: r ? r.label : s.role, perms: r ? r.perms : { collections: {} } };
  }
}

module.exports = { Auth, hashPassword, checkPassword, randomPassword };
