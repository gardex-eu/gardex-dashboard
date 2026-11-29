// Baza dokumenata (SQLite, ugrađen u Node 22) – ista logika kao baza claude.ai artifakta:
// kolekcija/dokument, JSON podaci, verzija po dokumentu (ifVersion).
"use strict";
const { DatabaseSync } = require("node:sqlite");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const NAME_RE = /^[A-Za-z0-9_\-.~:@+]{1,200}$/; // isti znakovi kao baza claude.ai artifakta
const FIELD_RE = /^[A-Za-z0-9_]{1,64}$/;

class StoreError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function nowIso() { return new Date().toISOString(); }
function isPlain(o) { return o && typeof o === "object" && !Array.isArray(o); }
function deepMerge(a, b) {
  const out = { ...(isPlain(a) ? a : {}) };
  for (const [k, v] of Object.entries(b || {})) {
    out[k] = isPlain(v) && isPlain(out[k]) ? deepMerge(out[k], v) : v;
  }
  return out;
}
function newId() {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const b = crypto.randomBytes(20);
  let s = "";
  for (let i = 0; i < 20; i++) s += abc[b[i] % abc.length];
  return s;
}

class Store extends EventEmitter {
  constructor(file, seedRoles) {
    super();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS docs (
        col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL, updated TEXT NOT NULL,
        PRIMARY KEY (col, id));
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
        role TEXT NOT NULL, pass TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
        created TEXT NOT NULL, last_login TEXT);
      CREATE TABLE IF NOT EXISTS roles (
        name TEXT PRIMARY KEY, label TEXT NOT NULL, perms TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (
        token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT NOT NULL, expires TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, who TEXT NOT NULL,
        op TEXT NOT NULL, path TEXT NOT NULL);
    `);
    const n = this.db.prepare("SELECT COUNT(*) c FROM roles").get().c;
    if (!n) {
      const ins = this.db.prepare("INSERT INTO roles (name,label,perms) VALUES (?,?,?)");
      const seed = seedRoles || [
        ["ceo", "CEO", { admin: true, collections: { "*": "rw" } }],
        ["manager", "Manager", { admin: false, collections: { "*": "rw" } }],
        ["pregled", "Samo pregled", { admin: false, collections: { "*": "r" } }],
      ];
      for (const [name, label, perms] of seed) ins.run(name, label, JSON.stringify(perms));
    }
  }

  static split(p) {
    const parts = String(p || "").split("/");
    if (parts.length !== 2 || !NAME_RE.test(parts[0]) || !NAME_RE.test(parts[1]))
      throw new StoreError("invalid_argument", "Neispravna putanja: " + p + " (očekuje se kolekcija/id)");
    return parts;
  }

  _row(r) {
    return r ? { id: r.id, data: JSON.parse(r.data), version: r.version, updated: r.updated } : null;
  }

  get(col, id) {
    if (!NAME_RE.test(col) || !NAME_RE.test(id)) throw new StoreError("invalid_argument", "Neispravna putanja");
    return this._row(this.db.prepare("SELECT * FROM docs WHERE col=? AND id=?").get(col, id));
  }

  list(col, opts = {}) {
    if (!NAME_RE.test(col)) throw new StoreError("invalid_argument", "Neispravna kolekcija");
    const limit = Math.max(1, Math.min(5000, parseInt(opts.limit, 10) || 1000));
    const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
    let order = "id ASC";
    if (opts.orderBy) {
      if (!FIELD_RE.test(opts.orderBy)) throw new StoreError("invalid_argument", "Neispravno polje za sortiranje");
      const dir = String(opts.dir || "asc").toLowerCase() === "desc" ? "DESC" : "ASC";
      order = `json_extract(data,'$.${opts.orderBy}') ${dir}, id ${dir}`;
    }
    const where = ["col=?"]; const args = [col];
    for (const w of opts.where || []) {
      if (!FIELD_RE.test(w.field)) throw new StoreError("invalid_argument", "Neispravno polje: " + w.field);
      const op = { "==": "=", "=": "=", "!=": "!=", "<": "<", "<=": "<=", ">": ">", ">=": ">=" }[w.op || "=="];
      if (!op) throw new StoreError("invalid_argument", "Nepoznat operator: " + w.op);
      let v = w.value; if (typeof v === "boolean") v = v ? 1 : 0;
      if (v === null) { where.push(`json_extract(data,'$.${w.field}') IS ${op === "!=" ? "NOT " : ""}NULL`); continue; }
      where.push(`json_extract(data,'$.${w.field}') ${op} ?`); args.push(v);
    }
    const total = this.db.prepare(`SELECT COUNT(*) c FROM docs WHERE ${where.join(" AND ")}`).get(...args).c;
    const rows = this.db.prepare(`SELECT * FROM docs WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, limit, offset);
    return { docs: rows.map(r => this._row(r)), total, nextOffset: offset + rows.length < total ? offset + rows.length : null };
  }

  collections() {
    return this.db.prepare("SELECT col, COUNT(*) n FROM docs GROUP BY col ORDER BY col").all();
  }

  // ops: [{op:"set"|"merge"|"update"|"add"|"delete", path, data, ifVersion}]
  write(ops, who = "system", canWrite = () => true) {
    if (!Array.isArray(ops) || !ops.length) throw new StoreError("invalid_argument", "Nema operacija");
    if (ops.length > 200) throw new StoreError("invalid_argument", "Najviše 200 operacija odjednom");
    const results = []; const touched = new Set();
    const t = nowIso();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const o of ops) {
        let col, id;
        if (o.op === "add") {
          col = String(o.path || o.collection || "").replace(/\/$/, "");
          if (!NAME_RE.test(col)) throw new StoreError("invalid_argument", "Neispravna kolekcija za add: " + col);
          id = newId();
        } else {
          [col, id] = Store.split(o.path);
        }
        if (!canWrite(col, id)) throw new StoreError("permission_denied", "Nemaš pravo izmene u: " + col);
        const cur = this.db.prepare("SELECT * FROM docs WHERE col=? AND id=?").get(col, id);
        if (o.ifVersion !== undefined && o.ifVersion !== null && cur && Number(o.ifVersion) !== cur.version)
          throw new StoreError("conflict", `Dokument ${col}/${id} je u međuvremenu izmenjen (verzija ${cur.version}, poslato ${o.ifVersion}). Pročitaj ga ponovo.`);
        if (o.op !== "delete" && o.op !== "add" && o.data !== undefined && !isPlain(o.data))
          throw new StoreError("invalid_argument", "data mora biti objekat");
        let data;
        switch (o.op) {
          case "add": case "set": data = isPlain(o.data) ? o.data : {}; break;
          case "merge": data = deepMerge(cur ? JSON.parse(cur.data) : {}, o.data); break;
          case "update":
            if (!cur) throw new StoreError("not_found", `Dokument ${col}/${id} ne postoji`);
            data = { ...JSON.parse(cur.data), ...(o.data || {}) }; break;
          case "delete":
            this.db.prepare("DELETE FROM docs WHERE col=? AND id=?").run(col, id);
            results.push({ path: col + "/" + id, op: "delete", deleted: !!cur });
            this.db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(t, who, "delete", col + "/" + id);
            touched.add(col); continue;
          default: throw new StoreError("invalid_argument", "Nepoznata operacija: " + o.op);
        }
        delete data.id;
        const json = JSON.stringify(data);
        if (json.length > 900000) throw new StoreError("invalid_argument", "Dokument je prevelik");
        const version = cur ? cur.version + 1 : 1;
        this.db.prepare(`INSERT INTO docs (col,id,data,version,created,updated) VALUES (?,?,?,?,?,?)
          ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, version=excluded.version, updated=excluded.updated`)
          .run(col, id, json, version, cur ? cur.created : t, t);
        this.db.prepare("INSERT INTO audit (at,who,op,path) VALUES (?,?,?,?)").run(t, who, o.op, col + "/" + id);
        results.push({ path: col + "/" + id, id, op: o.op, version });
        touched.add(col);
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    for (const c of touched) this.emit("change", c);
    return results;
  }

  backup(dir, keep = 14) {
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, "gardex-" + new Date().toISOString().slice(0, 10) + ".db");
    if (fs.existsSync(f)) fs.unlinkSync(f);
    this.db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(dir).filter(x => /^gardex-\d{4}-\d\d-\d\d\.db$/.test(x)).sort();
    while (old.length > keep) fs.unlinkSync(path.join(dir, old.shift()));
    return f;
  }
}

module.exports = { Store, StoreError, newId, nowIso, deepMerge };
